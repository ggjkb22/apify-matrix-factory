import { z } from 'zod';
import { defineMcpTool, withTargetDefaults, type DualModeActorDefinition, type McpToolResult } from '@factory/actor-core';
import {
  extractGooglePlayAppId,
  fetchGooglePlayAppDetails,
  fetchGooglePlayReviews,
  searchGooglePlayAppIds,
  type GooglePlayAppRecord,
  type GooglePlayReviewRecord,
} from './google-play-client.js';

const inputFields = z.object({
  appIdsOrUrls: z
    .array(z.string().min(1))
    .default([])
    .describe('Google Play URLs or Android package IDs (e.g., com.instagram.android)'),
  searchTerms: z
    .array(z.string().min(1))
    .default([])
    .describe('Optional Play Store ASO search keywords'),
  country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
  language: z.string().trim().min(2).max(10).default('en'),
  includeReviews: z.boolean().default(true),
  maxAppsPerSearch: z.number().int().min(1).max(30).default(8),
  maxReviewsPerApp: z.number().int().min(1).max(2000).default(25),
  reviewSortBy: z.enum(['newest', 'relevant']).default('newest'),
  minRating: z.number().int().min(1).max(5).optional(),
  maxRating: z.number().int().min(1).max(5).optional(),
  onlyWithPainPoints: z.boolean().default(false),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
});

export const GooglePlayInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['appIdsOrUrls', 'searchTerms'], {
    appIdsOrUrls: ['https://play.google.com/store/apps/details?id=com.instagram.android'],
  }),
  inputFields.refine((i) => i.minRating === undefined || i.maxRating === undefined || i.minRating <= i.maxRating, {
    path: ['maxRating'],
    message: 'maxRating must be at least minRating',
  }),
);

export const googlePlayActorDefinition: DualModeActorDefinition<typeof GooglePlayInputSchema> = {
  name: 'google-play-store-scraper',
  version: '1.1.0',
  description:
    'Extract Google Play Android app metadata, ratings, install counts, ASO search rankings, and paginated 1–5 star customer reviews via pure HTTP + Standby MCP.',
  inputSchema: GooglePlayInputSchema,
  events: {
    'app-scraped': {
      priceUsd: 0.0025, // $2.50 / 1,000 apps
      title: 'Google Play App Scraped',
      description: 'Charged once per verified Google Play app metadata record returned.',
      requiredFields: ['appId', 'title', 'playStoreUrl'],
      validator: (item: GooglePlayAppRecord) =>
        Boolean(item.appId && item.title)
          ? { valid: true }
          : { valid: false, reason: 'Missing appId or title' },
    },
    'review-scraped': {
      priceUsd: 0.0005, // $0.50 / 1,000 reviews
      title: 'Google Play Review Scraped',
      description: 'Charged once per verified Google Play customer review returned.',
      requiredFields: ['appId', 'reviewId', 'content'],
      validator: (item: GooglePlayReviewRecord) =>
        Boolean(item.reviewId && item.content && item.rating >= 1 && item.rating <= 5)
          ? { valid: true }
          : { valid: false, reason: 'Incomplete Google Play review' },
    },
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 2,
    timeoutMs: 15_000,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let appsEmitted = 0;
    let reviewsEmitted = 0;
    const directIds = new Set<string>();
    const emittedApps = new Set<string>();

    for (const rawTarget of input.appIdsOrUrls) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const appId = extractGooglePlayAppId(rawTarget);
      if (!appId) {
        log.warning(`[GooglePlay] Invalid package ID/URL "${rawTarget}" — skipped ($0.00).`);
        continue;
      }

      if (directIds.has(appId)) continue;
      directIds.add(appId);
      if (billing.estimateMaxAffordableItems('app-scraped') > 0) {
        const appMeta = await fetchGooglePlayAppDetails(http, {
          appId,
          country: input.country,
          language: input.language,
        });
        if (appMeta) {
          const { pushed } = await billing.chargeAndPush(appMeta, { eventName: 'app-scraped' });
          if (pushed) {
            emittedApps.add(appId);
            appsEmitted += 1;
          }
        }
      }

      if (input.includeReviews && !isAborting() && !billing.isBudgetExhausted()) {
        const effectiveMaxReviews = Math.min(
          input.maxReviewsPerApp,
          billing.estimateMaxAffordableItems('review-scraped'),
        );
        if (effectiveMaxReviews <= 0) continue;
        const reviews = await fetchGooglePlayReviews(http, {
          appId,
          country: input.country,
          language: input.language,
          maxReviews: effectiveMaxReviews,
          sortBy: input.reviewSortBy,
          minRating: input.minRating,
          maxRating: input.maxRating,
          onlyWithPainPoints: input.onlyWithPainPoints,
          shouldStop: () => isAborting() || billing.isBudgetExhausted(),
        });
        let appReviewsPushed = 0;
        for (const rev of reviews) {
          if (isAborting() || billing.isBudgetExhausted()) break;
          const { pushed } = await billing.chargeAndPush(rev, { eventName: 'review-scraped' });
          if (pushed) {
            appReviewsPushed += 1;
            reviewsEmitted += 1;
          }
        }
        log.info(`[GooglePlay] App ${appId} (${input.country.toUpperCase()}): pushed ${appReviewsPushed} reviews.`);
      }
    }

    const seenTerms = new Set<string>();
    for (const rawTerm of input.searchTerms) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const term = rawTerm.trim().replace(/\s+/g, ' ');
      const lowerTerm = term.toLowerCase();
      if (!term || seenTerms.has(lowerTerm)) continue;
      seenTerms.add(lowerTerm);

      const affordableApps = billing.estimateMaxAffordableItems('app-scraped');
      if (affordableApps <= 0) break;

      const ids = await searchGooglePlayAppIds(http, {
        term,
        country: input.country,
        language: input.language,
        limit: input.maxAppsPerSearch,
      });
      for (const appId of ids) {
        if (isAborting() || billing.isBudgetExhausted()) break;
        if (emittedApps.has(appId)) continue;
        if (billing.estimateMaxAffordableItems('app-scraped') <= 0) break;
        const appMeta = await fetchGooglePlayAppDetails(http, {
          appId,
          country: input.country,
          language: input.language,
        });
        if (appMeta) {
          const { pushed } = await billing.chargeAndPush(appMeta, { eventName: 'app-scraped' });
          if (pushed) {
            emittedApps.add(appId);
            appsEmitted += 1;
          }
        }
      }
    }

    return { appsEmitted, reviewsEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'scrape_google_play_and_reviews',
      description:
        'Fetch Android app details and paginated customer reviews (optionally filtered to 1–3 star complaints) from Google Play Store by package ID, URL, or search keyword.',
      inputShape: {
        queryOrAppId: z
          .string()
          .trim()
          .min(1)
          .describe('Google Play URL, Android package ID (e.g. "com.instagram.android"), or search keyword'),
        country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
        language: z.string().trim().min(2).max(10).default('en'),
        maxResults: z.number().int().min(1).max(100).default(15),
        minRating: z.number().int().min(1).max(5).optional(),
        maxRating: z.number().int().min(1).max(5).optional(),
        onlyWithPainPoints: z.boolean().default(false),
        reviewSortBy: z.enum(['newest', 'relevant']).default('newest'),
        includeAppMetadata: z.boolean().default(false),
      },
      handler: async ({ args, http, billing }): Promise<McpToolResult<GooglePlayAppRecord | GooglePlayReviewRecord>> => {
        if (args.minRating !== undefined && args.maxRating !== undefined && args.minRating > args.maxRating) {
          throw new Error('maxRating must be at least minRating');
        }
        const appId = extractGooglePlayAppId(args.queryOrAppId);
        if (appId) {
          const wantAppMeta = args.includeAppMetadata && billing.estimateMaxAffordableItems('app-scraped') > 0;
          const effectiveMaxReviews = Math.min(
            args.maxResults,
            billing.estimateMaxAffordableItems('review-scraped'),
          );
          const [appMeta, reviews] = await Promise.all([
            wantAppMeta
              ? fetchGooglePlayAppDetails(http, {
                  appId,
                  country: args.country,
                  language: args.language,
                })
              : Promise.resolve(null),
            effectiveMaxReviews > 0
              ? fetchGooglePlayReviews(http, {
                  appId,
                  country: args.country,
                  language: args.language,
                  maxReviews: effectiveMaxReviews,
                  minRating: args.minRating,
                  maxRating: args.maxRating,
                  onlyWithPainPoints: args.onlyWithPainPoints,
                  sortBy: args.reviewSortBy,
                  shouldStop: () => billing.isBudgetExhausted(),
                })
              : Promise.resolve([]),
          ]);
          const items: Array<GooglePlayAppRecord | GooglePlayReviewRecord> = [
            ...(appMeta ? [appMeta] : []),
            ...reviews,
          ];
          return {
            items,
            getChargeEventName: (item) => (item.recordType === 'app' ? 'app-scraped' : 'review-scraped'),
            summaryText: `Extracted ${reviews.length} Google Play reviews${appMeta ? ` + app metadata for "${appMeta.title}"` : ''} (${appId}, ${args.country.toUpperCase()}).`,
          };
        }
        const effectiveAppLimit = Math.min(
          30,
          args.maxResults,
          billing.estimateMaxAffordableItems('app-scraped'),
        );
        if (effectiveAppLimit <= 0) {
          return {
            items: [],
            chargeEventName: 'app-scraped',
            summaryText: `Found 0 Google Play apps matching "${args.queryOrAppId}" (${args.country.toUpperCase()}).`,
          };
        }
        const ids = await searchGooglePlayAppIds(http, {
          term: args.queryOrAppId,
          country: args.country,
          language: args.language,
          limit: effectiveAppLimit,
        });
        const apps: GooglePlayAppRecord[] = [];
        for (const id of ids) {
          if (apps.length >= effectiveAppLimit || billing.isBudgetExhausted()) break;
          const a = await fetchGooglePlayAppDetails(http, {
            appId: id,
            country: args.country,
            language: args.language,
          });
          if (a) apps.push(a);
        }
        return {
          items: apps,
          chargeEventName: 'app-scraped',
          summaryText: `Found ${apps.length} Google Play apps matching "${args.queryOrAppId}" (${args.country.toUpperCase()}).`,
        };
      },
    }),
  ],
};
