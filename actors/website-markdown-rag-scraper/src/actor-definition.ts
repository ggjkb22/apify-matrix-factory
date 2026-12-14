import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  extractMarkdownPage,
  discoverSitemapPages,
  type MarkdownPageRecord,
} from './markdown-client.js';

export const WebsiteMarkdownInputSchema = z.object({
  urls: cleanStringList(1)
    .default([
      'https://docs.apify.com/platform/actors',
      'https://modelcontextprotocol.io/introduction',
    ])
    .describe('Webpage URLs (or XML sitemap URLs) to convert into LLM-ready Markdown'),
  crawlSitemap: z.boolean().default(false),
  maxPagesPerSite: z.number().int().min(1).max(200).default(10),
  maxCharsPerPage: z.number().int().min(500).max(250_000).default(50_000),
  includeLinks: z.boolean().default(true),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const websiteMarkdownRagActorDefinition: DualModeActorDefinition<
  typeof WebsiteMarkdownInputSchema
> = {
  name: 'website-markdown-rag-scraper',
  version: '1.0.0',
  description:
    'Convert any webpage or XML sitemap into clean, boilerplate-free Markdown with OpenGraph metadata, headings, links, and LLM token counts via pure HTTP + Standby MCP Server.',
  inputSchema: WebsiteMarkdownInputSchema,
  events: {
    'page-extracted': {
      priceUsd: 0.0015, // $1.50 / 1,000 LLM-ready Markdown pages
      title: 'Webpage Converted to Markdown',
      description: 'Charged once per reachable webpage successfully converted into clean Markdown.',
      requiredFields: ['url', 'title', 'markdown'],
      validator: (item: MarkdownPageRecord) =>
        Boolean(item.url && item.markdown && item.wordCount >= 5)
          ? { valid: true }
          : { valid: false, reason: 'Empty or unreadable webpage content' },
    },
  },
  httpOptions: {
    maxConcurrency: 8,
    maxRetries: 1,
    timeoutMs: 15_000,
    maxResponseBytes: 5 * 1024 * 1024,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    const queue: string[] = [];
    const seenUrls = new Set<string>();
    const sitemaps = new Set<string>();
    const discoveredPerSite = new Map<string, number>();

    const enqueue = (u: string) => {
      const key = new URL(u);
      key.hash = '';
      if (!seenUrls.has(key.href)) {
        seenUrls.add(key.href);
        queue.push(key.href);
        return true;
      }
      return false;
    };

    for (const seed of input.urls) {
      if (isAborting() || billing.estimateMaxAffordableItems('page-extracted') <= 0) break;
      const trimmed = seed.trim();
      if (!trimmed || (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed))) {
        continue;
      }
      const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

      if (!URL.canParse(withProto)) continue;
      const parsed = new URL(withProto);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        continue;
      }
      if (/\.xml$/i.test(parsed.pathname)) {
        sitemaps.add(parsed.href);
      } else {
        if (enqueue(parsed.href)) {
          discoveredPerSite.set(parsed.origin, (discoveredPerSite.get(parsed.origin) ?? 0) + 1);
        }
        if (input.crawlSitemap) sitemaps.add(`${parsed.origin}/sitemap.xml`);
      }
    }

    for (const sitemap of sitemaps) {
      if (isAborting() || billing.estimateMaxAffordableItems('page-extracted') <= 0) break;
      const origin = new URL(sitemap).origin;
      let count = discoveredPerSite.get(origin) ?? 0;
      if (count >= input.maxPagesPerSite) continue;
      const affordable = billing.estimateMaxAffordableItems('page-extracted');
      const discoverCap =
        affordable === Infinity
          ? input.maxPagesPerSite
          : Math.min(input.maxPagesPerSite, Math.max(1, affordable * 2));
      try {
        const pages = await discoverSitemapPages(
          http,
          sitemap,
          discoverCap,
          () => isAborting() || billing.estimateMaxAffordableItems('page-extracted') <= 0,
        );
        for (const page of pages) {
          if (count >= input.maxPagesPerSite) break;
          if (URL.canParse(page) && enqueue(page)) count++;
        }
        discoveredPerSite.set(origin, count);
      } catch (error) {
        if (isAbortError(error)) throw error;
        log.warning(`[WebMarkdown] Failed to read sitemap ${sitemap}: ${String(error)}`);
      }
    }

    let pagesExtracted = 0;
    let failedUrls = 0;
    let lastError: unknown;
    const emittedFinalUrls = new Set<string>();
    const normalizeFinalKey = (rawUrl: string): string => {
      try {
        const u = new URL(rawUrl);
        u.hash = '';
        return u.href;
      } catch {
        return rawUrl;
      }
    };

    for (const url of queue) {
      if (isAborting() || billing.estimateMaxAffordableItems('page-extracted') <= 0) break;
      if (emittedFinalUrls.has(normalizeFinalKey(url))) continue;
      let page: MarkdownPageRecord | null;
      try {
        page = await extractMarkdownPage(http, {
          url,
          maxChars: input.maxCharsPerPage,
          includeLinks: input.includeLinks,
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedUrls += 1;
        lastError = err;
        log.warning(
          `[WebMarkdown] Error on "${url}" (${err instanceof Error ? err.message : String(err)}).`,
        );
        continue;
      }
      if (!page) {
        log.warning(`[WebMarkdown] Skipped unreadable page "${url}" — $0.00 charged.`);
        continue;
      }
      const finalKey = normalizeFinalKey(page.url);
      if (emittedFinalUrls.has(finalKey)) {
        continue;
      }
      const { pushed } = await billing.chargeAndPush(page, { eventName: 'page-extracted' });
      if (pushed) {
        emittedFinalUrls.add(finalKey);
        pagesExtracted += 1;
        log.info(
          `[WebMarkdown] ${page.url} -> ${page.wordCount} words (~${page.estimatedTokens} tokens).`,
        );
      }
    }

    if (queue.length > 0 && failedUrls === queue.length && pagesExtracted === 0 && lastError) {
      throw lastError;
    }

    return { urlsQueued: queue.length, failedUrls, pagesExtracted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'fetch_webpage_markdown',
      description:
        'Fetch any webpage URL via fast pure HTTP and convert its main content into clean, boilerplate-free Markdown with title, headings, metadata, and estimated LLM token count.',
      inputShape: {
        url: z.string().trim().min(1).describe('Webpage URL to fetch and convert to Markdown'),
        maxChars: z.number().int().min(500).max(100_000).default(25_000),
        includeLinks: z.boolean().default(true),
      },
      handler: async ({ args, http, billing }) => {
        if (billing.estimateMaxAffordableItems('page-extracted') <= 0) {
          return {
            items: [],
            chargeEventName: 'page-extracted',
            summaryText: `Budget insufficient to extract Markdown from "${args.url}".`,
          };
        }
        const page = await extractMarkdownPage(http, {
          url: args.url,
          maxChars: args.maxChars,
          includeLinks: args.includeLinks ?? true,
        });
        return {
          items: page ? [page] : [],
          chargeEventName: 'page-extracted',
          summaryText: page
            ? `Converted "${page.title}" (${page.wordCount} words, ~${page.estimatedTokens} tokens) to clean Markdown.`
            : `Could not extract readable Markdown from "${args.url}" ($0.00 charged).`,
        };
      },
    }),
  ],
};
