import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  withTargetDefaults,
  type DualModeActorDefinition,
  type McpToolResult,
} from '@factory/actor-core';
import {
  extractAppStoreId,
  fetchAppStoreReviews,
  lookupAppStoreAppById,
  searchAppStoreApps,
  type AppStoreAppRecord,
  type AppStoreReviewRecord,
} from './app-store-client.js';

const inputFields = z.object({
  appIdsOrUrls: cleanStringList(0).describe('Apple App Store URLs or numeric App IDs (e.g., 389801252)'),
  searchTerms: cleanStringList(0).describe('Optional App Store search keywords (e.g., "ai note taker", "habit tracker")'),
  country: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
    .default('us')
    .describe('2-letter ISO App Store storefront country code (us, gb, jp, de, ca, au, cn, fr...)'),
  includeReviews: z
    .boolean()
    .default(true)
    .describe('Fetch verified customer reviews for each targeted App ID'),
  maxAppsPerSearch: z.number().int().min(1).max(200).default(10),
  maxReviewsPerApp: z.number().int().min(1).max(2000).default(25),
  reviewSortBy: z.enum(['mostrecent', 'mosthelpful']).default('mostrecent'),
  minRating: z.number().int().min(1).max(5).optional(),
  maxRating: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe('Optional max star filter (e.g., set 3 to mine 1–3 star competitor pain points)'),
  onlyWithPainPoints: z
    .boolean()
    .default(false)
    .describe('When true, only emit & charge for reviews that match actionable product pain-point tags'),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const AppStoreInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['appIdsOrUrls', 'searchTerms'], {
    appIdsOrUrls: ['https://apps.apple.com/us/app/instagram/id389801252'],
  }),
  inputFields.refine((i) => i.minRating === undefined || i.maxRating === undefined || i.minRating <= i.maxRating, {
    path: ['maxRating'],
    message: 'maxRating must be at least minRating',
  }),
);

export const appleAppStoreActorDefinition: DualModeActorDefinition<typeof AppStoreInputSchema> = {
  name: 'apple-app-store-scraper',
  version: '1.0.0',
  description:
    'Extract Apple App Store app metadata, ASO keyword search rankings, and customer reviews (with 1–5 star filtering) across 175+ storefronts via pure HTTP + Standby MCP.',
  inputSchema: AppStoreInputSchema,
  events: {
    'app-scraped': {
      priceUsd: 0.0025, // $2.50 / 1,000 apps
      title: 'App Metadata Scraped',
      description: 'Charged once per verified App Store app metadata record returned.',
      requiredFields: ['appId', 'name', 'developer', 'appStoreUrl'],
      validator: (item: AppStoreAppRecord) =>
        Boolean(item.appId && item.name)
          ? { valid: true }
          : { valid: false, reason: 'Missing appId or name' },
    },
    'review-scraped': {
      priceUsd: 0.0005, // $0.50 / 1,000 reviews
      title: 'App Customer Review Scraped',
      description: 'Charged once per verified App Store customer review returned.',
      requiredFields: ['appId', 'reviewId', 'content'],
      validator: (item: AppStoreReviewRecord) =>
        Boolean(item.reviewId && item.content && item.rating >= 1 && item.rating <= 5)
          ? { valid: true }
          : { valid: false, reason: 'Incomplete review record' },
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
    let appsEmitted = 0;
    let reviewsEmitted = 0;
    let attemptedTargets = 0;
    let succeededTargets = 0;
    let failedTargets = 0;
    let lastError: unknown;
    const directIds = new Set<string>();
    const emittedApps = new Set<string>();

    // 1. Direct App IDs / URLs lookup + optional reviews
    for (const rawTarget of input.appIdsOrUrls) {
      if (isAborting()) break;
      const appId = extractAppStoreId(rawTarget);
      if (!appId) {
        log.warning(`[AppStore] Invalid App Store URL/ID "${rawTarget}" — skipped ($0.00).`);
        continue;
      }

      if (directIds.has(appId)) continue;
      directIds.add(appId);
      attemptedTargets += 1;

      try {
        if (billing.estimateMaxAffordableItems('app-scraped') > 0) {
          const appMeta = await lookupAppStoreAppById(http, appId, input.country);
          if (appMeta) {
            const { pushed } = await billing.chargeAndPush(appMeta, { eventName: 'app-scraped' });
            if (pushed) {
              emittedApps.add(appId);
              appsEmitted += 1;
            }
          }
        }

        if (input.includeReviews && !isAborting()) {
          const affordableReviews = Math.min(
            input.maxReviewsPerApp,
            billing.estimateMaxAffordableItems('review-scraped'),
          );
          if (affordableReviews > 0) {
            const reviews = await fetchAppStoreReviews(http, {
              appId,
              country: input.country,
              maxReviews: affordableReviews,
              minRating: input.minRating,
              maxRating: input.maxRating,
              onlyWithPainPoints: input.onlyWithPainPoints,
              sortBy: input.reviewSortBy,
              shouldStop: () => isAborting() || billing.estimateMaxAffordableItems('review-scraped') <= 0,
            });
            let appReviewsPushed = 0;
            for (const rev of reviews) {
              if (isAborting() || billing.estimateMaxAffordableItems('review-scraped') <= 0) break;
              const { pushed } = await billing.chargeAndPush(rev, { eventName: 'review-scraped' });
              if (pushed) {
                appReviewsPushed += 1;
                reviewsEmitted += 1;
              }
            }
            log.info(`[AppStore] App ${appId} (${input.country.toUpperCase()}): pushed ${appReviewsPushed} reviews.`);
          }
        }
        succeededTargets += 1;
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[AppStore] App ${appId} failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
      }
    }

    // 2. ASO Keyword Searches
    const seenTerms = new Set<string>();
    for (const rawTerm of input.searchTerms) {
      if (isAborting() || billing.estimateMaxAffordableItems('app-scraped') <= 0) break;
      const term = rawTerm.trim();
      if (!term) continue;
      const termKey = term.toLowerCase();
      if (seenTerms.has(termKey)) continue;
      seenTerms.add(termKey);
      attemptedTargets += 1;

      const affordableApps = billing.estimateMaxAffordableItems('app-scraped');
      if (affordableApps <= 0) break;
      const fetchLimit = Math.min(200, Math.min(input.maxAppsPerSearch, affordableApps) + emittedApps.size);
      try {
        const foundApps = await searchAppStoreApps(http, {
          term,
          country: input.country,
          limit: fetchLimit,
        });
        let pushedForTerm = 0;
        for (const app of foundApps) {
          if (
            isAborting() ||
            pushedForTerm >= input.maxAppsPerSearch ||
            billing.estimateMaxAffordableItems('app-scraped') <= 0
          ) {
            break;
          }
          if (emittedApps.has(app.appId)) continue;
          const { pushed } = await billing.chargeAndPush(app, { eventName: 'app-scraped' });
          if (pushed) {
            emittedApps.add(app.appId);
            appsEmitted += 1;
            pushedForTerm += 1;
          }
        }
        succeededTargets += 1;
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[AppStore] Search "${term}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
      }
    }

    if (attemptedTargets > 0 && succeededTargets === 0 && appsEmitted === 0 && reviewsEmitted === 0 && lastError) {
      throw lastError;
    }

    return { appsEmitted, reviewsEmitted, failedTargets };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_app_store_and_reviews',
      description:
        'Search Apple App Store apps by keyword or fetch app metadata + latest customer reviews (optionally filtered to 1–3 star pain points) for a given App Store URL or numeric App ID.',
      inputShape: {
        queryOrAppId: z
          .string()
          .min(1)
          .describe('App Store URL, numeric App ID (e.g. "389801252"), or search keyword (e.g. "ai calendar")'),
        country: z
          .string()
          .trim()
          .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
          .default('us')
          .describe('2-letter ISO country code'),
        maxResults: z.number().int().min(1).max(100).default(15),
        minRating: z.number().int().min(1).max(5).optional(),
        maxRating: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Optional max star filter (e.g. 3 for negative reviews only)'),
        onlyWithPainPoints: z.boolean().default(false),
        reviewSortBy: z.enum(['mostrecent', 'mosthelpful']).default('mostrecent'),
        includeAppMetadata: z.boolean().default(false),
      },
      handler: async ({ args, http, billing, isAborting }): Promise<McpToolResult<AppStoreAppRecord | AppStoreReviewRecord>> => {
        if (args.minRating !== undefined && args.maxRating !== undefined && args.minRating > args.maxRating) {
          throw new Error('maxRating must be at least minRating');
        }
        const appId = extractAppStoreId(args.queryOrAppId);
        if (appId) {
          const canAffordApp = args.includeAppMetadata && billing.estimateMaxAffordableItems('app-scraped') > 0;
          const maxReviews = canAffordApp
            ? Math.min(
                args.maxResults,
                billing.estimateMaxAffordableBundle(
                  { 'review-scraped': 1 },
                  { datasetItemsPerBundle: 1, reserveEvents: { 'app-scraped': 1 }, reserveDatasetItems: 1 },
                ),
              )
            : Math.min(args.maxResults, billing.estimateMaxAffordableItems('review-scraped'));
          const [appMeta, reviews] = await Promise.all([
            canAffordApp ? lookupAppStoreAppById(http, appId, args.country) : Promise.resolve(null),
            maxReviews > 0
              ? fetchAppStoreReviews(http, {
                  appId,
                  country: args.country,
                  maxReviews,
                  minRating: args.minRating,
                  maxRating: args.maxRating,
                  onlyWithPainPoints: args.onlyWithPainPoints,
                  sortBy: args.reviewSortBy,
                  shouldStop: () => Boolean(isAborting?.()) || billing.estimateMaxAffordableItems('review-scraped') <= 0,
                })
              : Promise.resolve([]),
          ]);
          const items: Array<AppStoreAppRecord | AppStoreReviewRecord> = [
            ...(appMeta ? [appMeta] : []),
            ...reviews,
          ];
          return {
            items,
            getChargeEventName: (item) => (item.recordType === 'app' ? 'app-scraped' : 'review-scraped'),
            summaryText: `Extracted ${reviews.length} App Store reviews${appMeta ? ` + app metadata for "${appMeta.name}"` : ''} (app ID ${appId}, ${args.country.toUpperCase()}).`,
          };
        }
        const maxApps = Math.min(args.maxResults, billing.estimateMaxAffordableItems('app-scraped'));
        if (maxApps <= 0) {
          return {
            items: [],
            chargeEventName: 'app-scraped',
            summaryText: `Budget insufficient for App Store search "${args.queryOrAppId}".`,
          };
        }
        const apps = await searchAppStoreApps(http, {
          term: args.queryOrAppId,
          country: args.country,
          limit: maxApps,
        });
        return {
          items: apps,
          chargeEventName: 'app-scraped',
          summaryText: `Found ${apps.length} App Store apps matching "${args.queryOrAppId}" (${args.country.toUpperCase()}).`,
        };
      },
    }),
  ],
};
