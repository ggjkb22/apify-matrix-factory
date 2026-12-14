import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  withTargetDefaults,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  scrapeLinkedInAdLibraryQuery,
  type LinkedInAdRecord,
} from './linkedin-ads-client.js';

const LinkedInCountrySchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^(?:ALL|[A-Z]{2})$/, 'Use "ALL" or a 2-letter ISO country code'));

const McpLinkedInCountrySchema = z
  .string()
  .trim()
  .regex(/^(?:ALL|[A-Za-z]{2})$/i, 'Use "ALL" or a 2-letter ISO country code')
  .default('ALL')
  .describe('Country filter: "ALL" or 2-letter ISO code (e.g. "US", "GB", "DE")');

const inputFields = z.object({
  advertisers: cleanStringList(0).describe('Company / advertiser names to search in LinkedIn Ad Library'),
  keywords: cleanStringList(0).describe('Optional keywords to search across LinkedIn ad copy'),
  country: LinkedInCountrySchema.default('ALL'),
  dateOption: z
    .enum(['last-30-days', 'current-year', 'last-year', 'all-time'])
    .default('last-30-days'),
  maxAdsPerQuery: z.number().int().min(1).max(200).default(20),
  enrichDetails: z.boolean().default(false),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const LinkedInAdsInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['advertisers', 'keywords'], {
    advertisers: ['Shopify'],
  }),
  inputFields,
);

export const linkedinAdLibraryActorDefinition: DualModeActorDefinition<
  typeof LinkedInAdsInputSchema
> = {
  name: 'linkedin-ad-library-scraper',
  version: '1.0.0',
  description:
    'Extract B2B competitor ad creatives, full copy, advertiser disclosures, media previews, and CTA links from LinkedIn Ad Library without cookies or browsers + Standby MCP Server.',
  inputSchema: LinkedInAdsInputSchema,
  events: {
    'ad-scraped': {
      priceUsd: 0.002, // $2.00 / 1,000 B2B ads
      title: 'LinkedIn Ad Creative Scraped',
      description: 'Charged once per verified LinkedIn Ad Library creative returned.',
      requiredFields: ['adId', 'advertiserName', 'detailUrl'],
      validator: (item: LinkedInAdRecord) =>
        Boolean(item.adId && item.advertiserName)
          ? { valid: true }
          : { valid: false, reason: 'Missing adId or advertiserName' },
    },
  },
  httpOptions: {
    maxConcurrency: 4,
    maxRetries: 2,
    timeoutMs: 18_000,
    escalateToDatacenterOnBlock: true,
    maxResponseBytes: 4 * 1024 * 1024,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let adsEmitted = 0;
    const seenIds = new Set<string>();

    const rawTasks: Array<{ query: string; queryType: 'advertiser' | 'keyword' }> = [
      ...input.advertisers.map((query) => ({ query: query.trim(), queryType: 'advertiser' as const })),
      ...input.keywords.map((query) => ({ query: query.trim(), queryType: 'keyword' as const })),
    ];
    const seenTasks = new Set<string>();
    const tasks = rawTasks.filter((t) => {
      if (!t.query) return false;
      const key = `${t.queryType}:${t.query.toLowerCase()}`;
      if (seenTasks.has(key)) return false;
      seenTasks.add(key);
      return true;
    });

    let succeededQueries = 0;
    let failedQueries = 0;
    let lastError: unknown;

    for (const t of tasks) {
      if (isAborting()) break;
      const affordable = billing.estimateMaxAffordableItems('ad-scraped');
      if (affordable <= 0) break;
      let ads: LinkedInAdRecord[];
      try {
        ads = await scrapeLinkedInAdLibraryQuery(http, {
          query: t.query,
          queryType: t.queryType,
          country: input.country,
          dateOption: input.dateOption,
          maxAds: Math.min(input.maxAdsPerQuery, affordable),
          enrichDetails: input.enrichDetails,
          excludeAdIds: seenIds,
          shouldStop: isAborting,
        });
        succeededQueries += 1;
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedQueries += 1;
        lastError = err;
        log.warning(
          `[LinkedInAds] ${t.queryType}="${t.query}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
        continue;
      }

      if (ads.length === 0) {
        log.warning(`[LinkedInAds] No ads found for ${t.queryType}="${t.query}" — $0.00 charged.`);
        continue;
      }

      let queryPushed = 0;
      for (const ad of ads) {
        if (isAborting()) break;
        if (seenIds.has(ad.adId)) continue;
        seenIds.add(ad.adId);
        const { pushed } = await billing.chargeAndPush(ad, { eventName: 'ad-scraped' });
        if (pushed) {
          queryPushed += 1;
          adsEmitted += 1;
        }
      }
      log.info(`[LinkedInAds] ${t.queryType}="${t.query}": pushed ${queryPushed} creatives.`);
    }

    if (tasks.length > 0 && succeededQueries === 0 && adsEmitted === 0 && lastError) {
      throw lastError;
    }

    return { queriesProcessed: tasks.length, failedQueries, adsEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_linkedin_ad_library',
      description:
        'Search LinkedIn Ad Library by B2B advertiser name or keyword to extract active competitor ad creatives, copy, format, and detail URLs without cookies.',
      inputShape: {
        query: z.string().trim().min(1).describe('Company/advertiser name (e.g., "Shopify") or keyword'),
        queryType: z.enum(['advertiser', 'keyword']).default('advertiser'),
        country: McpLinkedInCountrySchema,
        dateOption: z
          .enum(['last-30-days', 'current-year', 'last-year', 'all-time'])
          .default('last-30-days'),
        maxAds: z.number().int().min(1).max(40).default(10),
        enrichDetails: z.boolean().default(false),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const affordable = billing.estimateMaxAffordableItems('ad-scraped');
        const ads = await scrapeLinkedInAdLibraryQuery(http, {
          query: args.query,
          queryType: args.queryType,
          country: args.country.toUpperCase(),
          dateOption: args.dateOption,
          maxAds: Math.min(args.maxAds, affordable),
          enrichDetails: args.enrichDetails,
          shouldStop: () => Boolean(isAborting?.()) || billing.isBudgetExhausted(),
        });
        return {
          items: ads,
          chargeEventName: 'ad-scraped',
          summaryText: `Found ${ads.length} LinkedIn Ad Library creatives for ${args.queryType} "${args.query}".`,
        };
      },
    }),
  ],
};
