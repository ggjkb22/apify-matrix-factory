import { z } from 'zod';
import { defineMcpTool, type DualModeActorDefinition } from '@factory/actor-core';
import {
  searchGoogleNewsArticles,
  type GoogleNewsArticleRecord,
} from './google-news-client.js';

export const GoogleNewsInputSchema = z.object({
  queries: z
    .array(z.string().min(1))
    .min(1)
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
  timeWindow: z
    .enum(['ANY', '1h', '1d', '7d', '30d'])
    .default('7d')
    .describe('Recency window for breaking news monitoring'),
  maxArticlesPerQuery: z.number().int().min(1).max(100).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
});

export const googleNewsActorDefinition: DualModeActorDefinition<typeof GoogleNewsInputSchema> = {
  name: 'google-news-rss-scraper',
  version: '1.0.0',
  description:
    'Real-time Google News keyword, brand, and market intelligence extractor with time-window filters (1h/1d/7d/30d), multi-country editions, deduplication, and Standby MCP Server.',
  inputSchema: GoogleNewsInputSchema,
  events: {
    'article-scraped': {
      priceUsd: 0.002, // $2.00 / 1,000 news articles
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
    let totalEmitted = 0;
    let queriesProcessed = 0;
    let queriesFailed = 0;

    for (const q of input.queries) {
      if (isAborting()) break;
      let articles: GoogleNewsArticleRecord[];
      try {
        articles = await searchGoogleNewsArticles(http, {
          query: q,
          country: input.country,
          language: input.language,
          timeWindow: input.timeWindow,
          maxArticles: input.maxArticlesPerQuery,
          excludeGuids: seenGuids,
        });
      } catch (err) {
        queriesFailed += 1;
        log.warning(
          `[GoogleNews] Failed query "${q}": ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      queriesProcessed += 1;

      let queryPushed = 0;
      for (const art of articles) {
        if (isAborting()) break;
        if (seenGuids.has(art.guid)) continue;
        seenGuids.add(art.guid);

        const { pushed } = await billing.chargeAndPush(art, { eventName: 'article-scraped' });
        if (pushed) {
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
        query: z.string().min(1).describe('Topic, brand, or boolean news search query'),
        country: z
          .string()
          .trim()
          .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
          .default('US')
          .describe('2-letter ISO country edition'),
        language: z.string().trim().optional().describe('Optional BCP-47 language override (e.g. en-US, zh-CN, ja)'),
        timeWindow: z.enum(['ANY', '1h', '1d', '7d', '30d']).default('7d'),
        maxArticles: z.number().int().min(1).max(50).default(10),
      },
      handler: async ({ args, http }) => {
        const articles = await searchGoogleNewsArticles(http, {
          query: args.query,
          country: args.country,
          language: args.language,
          timeWindow: args.timeWindow,
          maxArticles: args.maxArticles,
        });
        return {
          items: articles,
          chargeEventName: 'article-scraped',
          summaryText: `Found ${articles.length} recent Google News articles for "${args.query}" (${args.country.toUpperCase()}, window: ${args.timeWindow}).`,
        };
      },
    }),
  ],
};
