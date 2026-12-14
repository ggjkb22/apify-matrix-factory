import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  withTargetDefaults,
  type BillingGuard,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  hasMeaningfulEnrichment,
  normalizeDomain,
  scrapeGoogleAdsForTarget,
  type AdFormatFilter,
  type CreativeEnrichmentDetails,
  type GoogleAdCreativeRecord,
} from './google-ads-client.js';

function extractTransparencyAdvertiserId(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^AR\d+$/i.test(trimmed)) return trimmed.toUpperCase();
  const urlMatch = trimmed.match(/adstransparency\.google\.com\/advertiser\/(AR\d+)/i);
  return urlMatch?.[1] ? urlMatch[1].toUpperCase() : null;
}

const inputFields = z.object({
  domains: cleanStringList(0).describe(
    'Advertiser domains to search in Google Ads Transparency Center (e.g., "shopify.com", "monday.com")',
  ),
  advertiserNames: cleanStringList(0).describe(
    'Optional advertiser brand or legal names (resolved via SearchSuggestions RPC)',
  ),
  advertiserIds: z
    .preprocess(
      (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '') : v),
      z
        .array(
          z
            .string()
            .trim()
            .transform((s) => extractTransparencyAdvertiserId(s) ?? s.toUpperCase())
            .pipe(z.string().regex(/^AR\d+$/, 'Advertiser ID must start with AR followed by digits')),
        )
        .default([]),
    )
    .describe('Optional exact Google Advertiser IDs (e.g., "AR01625195283841286145")'),
  region: z
    .string()
    .trim()
    .min(1)
    .default('US')
    .describe('ISO country code (e.g., "US", "GB", "DE", "CA", "AU", "FR", "JP") or "ALL" for worldwide'),
  adFormat: z
    .enum(['ALL', 'TEXT', 'IMAGE', 'VIDEO'])
    .default('ALL')
    .describe('Filter creatives by format'),
  maxAdsPerTarget: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(15)
    .describe('Maximum creatives to extract per target domain/advertiser'),
  enrichDetails: z
    .boolean()
    .default(false)
    .describe('Fetch deep creative breakdown (headline, ad copy, YouTube video link, per-country impressions); triggers optional ad-detail-enriched event'),
  maxTotalChargeUsd: z
    .number()
    .positive()
    .optional()
    .describe('Optional hard USD spend cap for this run'),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const GoogleAdsInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['domains', 'advertiserNames', 'advertiserIds'], {
    domains: ['shopify.com'],
  }),
  inputFields,
);

export type GoogleAdsInput = z.infer<typeof GoogleAdsInputSchema>;

export async function chargeDeliveredDetails(billing: BillingGuard, creative: GoogleAdCreativeRecord): Promise<void> {
  if (creative.enrichedDetails) {
    await billing.charge({ eventName: 'ad-detail-enriched', count: 1, payload: creative.enrichedDetails });
  }
}

function isCreativeValid(item: GoogleAdCreativeRecord): { valid: boolean; reason?: string } {
  if (!item.advertiserId?.startsWith('AR')) {
    return { valid: false, reason: 'Invalid or missing advertiserId (AR...)' };
  }
  if (!item.creativeId?.startsWith('CR')) {
    return { valid: false, reason: 'Invalid or missing creativeId (CR...)' };
  }
  if (!item.advertiserName || item.advertiserName.trim().length === 0) {
    return { valid: false, reason: 'Missing advertiserName' };
  }
  if (!item.transparencyUrl?.startsWith('https://adstransparency.google.com/')) {
    return { valid: false, reason: 'Missing canonical transparencyUrl' };
  }
  return { valid: true };
}

export const googleAdsActorDefinition: DualModeActorDefinition<typeof GoogleAdsInputSchema> = {
  name: 'google-ads-transparency-scraper',
  version: '1.0.0',
  description:
    'Extract verified active ads, formats (Text/Image/Video), timestamps, landing domains, and creative intelligence from Google Ads Transparency Center via pure HTTP + MCP.',
  inputSchema: GoogleAdsInputSchema,
  events: {
    'ad-scraped': {
      priceUsd: 0.002, // $2.00 / 1,000 ads on FREE tier
      title: 'Ad Creative Scraped',
      description: 'Charged once per verified Google Ads creative record returned.',
      requiredFields: ['advertiserId', 'creativeId', 'advertiserName', 'transparencyUrl'],
      validator: isCreativeValid,
    },
    'ad-detail-enriched': {
      priceUsd: 0.003, // +$3.00 / 1,000 enriched creatives ($5.00/1k combined)
      title: 'Ad Creative Detail Enriched',
      description: 'Optional add-on charged only when enrichDetails=true returns deep creative copy/regional breakdown.',
      validator: (detail: unknown) => {
        if (!detail || typeof detail !== 'object') {
          return { valid: false, reason: 'Empty enrichment object' };
        }
        return hasMeaningfulEnrichment(detail as CreativeEnrichmentDetails)
          ? { valid: true }
          : { valid: false, reason: 'Enrichment returned no meaningful creative metadata' };
      },
    },
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 3,
    timeoutMs: 20_000,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    const targets: Array<{ query: string; type: 'domain' | 'advertiserId' | 'advertiserName' }> = [];
    const seenTargets = new Set<string>();
    const pushTarget = (query: string, type: 'domain' | 'advertiserId' | 'advertiserName') => {
      const dedupeKey = `${type}:${query.toLowerCase()}`;
      if (!seenTargets.has(dedupeKey)) {
        seenTargets.add(dedupeKey);
        targets.push({ query, type });
      }
    };

    for (const d of input.domains) {
      const advId = extractTransparencyAdvertiserId(d);
      if (advId) {
        pushTarget(advId, 'advertiserId');
        continue;
      }
      const clean = normalizeDomain(d);
      if (clean) pushTarget(clean, 'domain');
    }
    for (const id of input.advertiserIds) {
      if (id.trim()) pushTarget(id.trim(), 'advertiserId');
    }
    for (const name of input.advertiserNames) {
      const trimmed = name.trim();
      if (!trimmed) continue;
      const advId = extractTransparencyAdvertiserId(trimmed);
      if (advId) {
        pushTarget(advId, 'advertiserId');
      } else {
        pushTarget(trimmed, 'advertiserName');
      }
    }

    let totalEmitted = 0;
    let succeededTargets = 0;
    let failedTargets = 0;
    let lastError: unknown;
    const seen = new Set<string>();
    for (const target of targets) {
      if (isAborting() || billing.estimateMaxAffordableItems('ad-scraped') <= 0) break;
      log.info(
        `[GoogleAds] Scraping ${target.type}="${target.query}" (region=${input.region}, format=${input.adFormat}, max=${input.maxAdsPerTarget}, enrich=${input.enrichDetails})`,
      );

      let creatives: GoogleAdCreativeRecord[];
      try {
        creatives = await scrapeGoogleAdsForTarget(target, {
          http,
          billing,
          region: input.region,
          adFormat: input.adFormat as AdFormatFilter,
          maxAds: input.maxAdsPerTarget,
          enrichDetails: input.enrichDetails,
          excludeCreativeKeys: seen,
          isAborting,
        });
        succeededTargets += 1;
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[GoogleAds] Target ${target.type}="${target.query}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
        continue;
      }

      let targetPushed = 0;
      for (const creative of creatives) {
        if (isAborting()) break;
        const id = `${creative.advertiserId}/${creative.creativeId}`;
        if (seen.has(id)) continue;
        // Never leak unpaid enrichment to Dataset when budget cannot cover both events
        const recordToPush: GoogleAdCreativeRecord =
          creative.enrichedDetails &&
          billing.estimateMaxAffordableBundle({ 'ad-scraped': 1, 'ad-detail-enriched': 1 }) <= 0
            ? { ...creative, enrichedDetails: null }
            : creative;
        const { pushed } = await billing.chargeAndPush(recordToPush, {
          eventName: 'ad-scraped',
        });
        if (pushed) {
          seen.add(id);
          await chargeDeliveredDetails(billing, recordToPush);
          targetPushed += 1;
          totalEmitted += 1;
        }
      }

      log.info(
        `[GoogleAds] Completed ${target.type}="${target.query}" -> pushed ${targetPushed} verified creatives.`,
      );
    }

    if (targets.length > 0 && succeededTargets === 0 && totalEmitted === 0 && lastError) {
      throw lastError;
    }

    return { targetsProcessed: targets.length, failedTargets, totalCreativesEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_google_ads_by_domain',
      description:
        'Search Google Ads Transparency Center for live competitor ads by domain (e.g. "shopify.com"), advertiser name, or AR advertiser ID. Returns verified advertiser info, creative IDs, formats (TEXT/IMAGE/VIDEO), active timestamps, target regions, and optional ad copy/video links.',
      inputShape: {
        domain: z
          .string()
          .min(1)
          .describe('Competitor domain (e.g. "shopify.com", "monday.com"), advertiser name, or AR... ID'),
        region: z
          .string()
          .default('US')
          .describe('ISO country code such as "US", "GB", "DE", or "ALL"'),
        adFormat: z
          .enum(['ALL', 'TEXT', 'IMAGE', 'VIDEO'])
          .default('ALL')
          .describe('Creative format filter'),
        maxAds: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(10)
          .describe('Maximum number of verified ads to return'),
        enrichDetails: z
          .boolean()
          .default(false)
          .describe('Set true to also fetch ad headline/copy, YouTube video ID, and regional impression breakdown'),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const rawQuery = args.domain.trim();
        if (!rawQuery) {
          throw new Error('domain must not be empty');
        }
        const extractedAdvId = extractTransparencyAdvertiserId(rawQuery);
        const normalizedDom = !extractedAdvId && !rawQuery.includes(' ') ? normalizeDomain(rawQuery) : '';
        const searchType: 'domain' | 'advertiserId' | 'advertiserName' = extractedAdvId
          ? 'advertiserId'
          : normalizedDom && /\.(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/i.test(normalizedDom)
            ? 'domain'
            : 'advertiserName';
        const effectiveQuery =
          searchType === 'advertiserId'
            ? extractedAdvId!
            : searchType === 'domain'
              ? normalizedDom
              : rawQuery;

        const creatives = await scrapeGoogleAdsForTarget(
          { query: effectiveQuery, type: searchType },
          {
            http,
            billing,
            region: args.region,
            adFormat: args.adFormat,
            maxAds: args.maxAds,
            enrichDetails: args.enrichDetails,
            isAborting,
          },
        );

        return {
          items: creatives,
          chargeEventName: 'ad-scraped',
          onItemCharged: (creative) => chargeDeliveredDetails(billing, creative),
          summaryText: `Found ${creatives.length} active Google Ads creatives for "${rawQuery}" (region: ${args.region}, format: ${args.adFormat}).`,
        };
      },
    }),
  ],
};
