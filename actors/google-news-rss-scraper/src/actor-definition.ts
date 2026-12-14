import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  searchGoogleNewsArticles,
  type GoogleNewsArticleRecord,
} from './google-news-client.js';

const TimeWindowSchema = z.preprocess((val) => {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^any$/i.test(trimmed)) return 'ANY';
    if (/^24h$/i.test(trimmed)) return '1d';
    return trimmed.toLowerCase();
  }
  return val;
}, z.enum(['ANY', '1h', '1d', '7d', '30d']));

export const GoogleNewsInputSchema = z.object({
  queries: cleanStringList(1)
    .default(['artificial intelligence', 'Shopify'])
    .describe('Keywords, brand names, stock tickers, or boolean queries (e.g. "OpenAI OR Anthropic")'),
  country: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
    .default('US')
    .describe('2-letter ISO country edition (US, GB, CA, AU, DE, FR, JP, SG, HK, TW, IN...)'),
  language: z
    .string()
    .trim()
    .optional()
    .describe('Optional BCP-47 language override (e.g. en-US, zh-CN, ja, de). Defaults automatically from country.'),
  timeWindow: TimeWindowSchema.default('7d').describe('Recency window for breaking news monitoring'),
  maxArticlesPerQuery: z.number().int().min(1).max(100).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const googleNewsActorDefinition: DualModeActorDefinition<typeof GoogleNewsInputSchema> = {
  name: 'google-news-rss-scraper',
  version: '1.0.0',
  description:
    'Real-time Google News keyword, brand, and market intelligence extractor with time-window filters (1h/1d/7d/30d), multi-country editions, deduplication, and Standby MCP Server.',
  inputSchema: GoogleNewsInputSchema,
  events: {
    'article-scraped': {
      priceUsd: 0.0004, // $0.40 / 1,000 news articles
      title: 'News Article Scraped',
      description: 'Charged once per verified deduplicated Google News article returned.',
      requiredFields: ['headline', 'publisher', 'googleNewsUrl'],
      validator: (item: GoogleNewsArticleRecord) =>
        Boolean(item.headline && item.googleNewsUrl.startsWith('https://'))
          ? { valid: true }
          : { valid: false, reason: 'Invalid article headline or link' },
    },
  },
  httpOptions: {
    maxConcurrency: 8,
    maxRetries: 3,
    timeoutMs: 15_000,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    const seenGuids = new Set<string>();
    const seenQueries = new Set<string>();
    const uniqueQueries: string[] = [];
    for (const rawQ of input.queries) {
      const clean = rawQ.trim().replace(/\s+/g, ' ');
      const lower = clean.toLowerCase();
      if (!clean || seenQueries.has(lower)) continue;
      seenQueries.add(lower);
      uniqueQueries.push(clean);
    }

    let totalEmitted = 0;
    let queriesProcessed = 0;
    let queriesFailed = 0;

    for (const q of uniqueQueries) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const effectiveMax = Math.min(
        input.maxArticlesPerQuery,
        billing.estimateMaxAffordableItems('article-scraped'),
      );
      if (effectiveMax <= 0) break;

      let articles: GoogleNewsArticleRecord[];
      try {
        articles = await searchGoogleNewsArticles(http, {
          query: q,
          country: input.country,
          language: input.language,
          timeWindow: input.timeWindow,
          maxArticles: effectiveMax,
          excludeGuids: seenGuids,
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        queriesFailed += 1;
        log.warning(
          `[GoogleNews] Failed query "${q}": ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      queriesProcessed += 1;

      let queryPushed = 0;
      for (const art of articles) {
        if (isAborting() || billing.isBudgetExhausted()) break;
        if (seenGuids.has(art.guid)) continue;

        const { pushed } = await billing.chargeAndPush(art, { eventName: 'article-scraped' });
        if (pushed) {
          seenGuids.add(art.guid);
          queryPushed += 1;
          totalEmitted += 1;
        }
      }
      log.info(`[GoogleNews] Query "${q}" (${input.country.toUpperCase()}/${input.timeWindow}) -> pushed ${queryPushed} articles.`);
    }

    if (queriesFailed > 0 && queriesProcessed === 0 && !isAborting()) {
      throw new Error(`All ${queriesFailed} Google News queries failed.`);
    }

    return { queriesProcessed, queriesFailed, totalArticlesEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_google_news',
      description:
        'Fetch real-time Google News headlines, publishers, timestamps, and links for any brand, topic, stock ticker, or competitor within a chosen time window (1h/1d/7d/30d).',
      inputShape: {
        query: z.string().trim().min(1).describe('Topic, brand, or boolean news search query'),
        country: z
          .string()
          .trim()
          .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
          .default('US')
          .describe('2-letter ISO country edition'),
        language: z.string().trim().optional().describe('Optional BCP-47 language override (e.g. en-US, zh-CN, ja)'),
        timeWindow: z
          .enum(['ANY', '1h', '1d', '7d', '30d'])
          .default('7d')
          .describe('Recency window: ANY, 1h, 1d, 7d, or 30d'),
        maxArticles: z.number().int().min(1).max(50).default(10),
      },
      handler: async ({ args, http, billing }) => {
        const effectiveMax = Math.min(
          args.maxArticles,
          billing.estimateMaxAffordableItems('article-scraped'),
        );
        const articles =
          effectiveMax > 0
            ? await searchGoogleNewsArticles(http, {
                query: args.query,
                country: args.country,
                language: args.language,
                timeWindow: args.timeWindow,
                maxArticles: effectiveMax,
              })
            : [];
        return {
          items: articles,
          chargeEventName: 'article-scraped',
          summaryText: `Found ${articles.length} recent Google News articles for "${args.query}" (${args.country.toUpperCase()}, window: ${args.timeWindow}).`,
        };
      },
    }),
  ],
};
