import { z } from 'zod';
import { defineMcpTool, withTargetDefaults, type DualModeActorDefinition } from '@factory/actor-core';
import {
  extractContactsForDomain,
  normalizeTargetUrl,
  parseBulkDomainsText,
  type WebsiteContactRecord,
} from './contact-client.js';

const inputFields = z.object({
  urls: z
    .array(z.string().min(1))
    .default([])
    .describe('Company domains or URLs to enrich with emails, phones, social links, and tech stack'),
  bulkDomainsText: z
    .string()
    .optional()
    .describe('Optional CSV / newline / comma-separated bulk list of company domains or URLs (merged & auto-deduplicated with urls)'),
  maxPagesPerDomain: z.number().int().min(1).max(8).default(3),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
});

export const WebsiteContactsInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['urls', 'bulkDomainsText'], {
    urls: ['https://apify.com', 'https://www.shopify.com'],
  }),
  inputFields,
);

export const websiteContactsActorDefinition: DualModeActorDefinition<
  typeof WebsiteContactsInputSchema
> = {
  name: 'website-contact-email-scraper',
  version: '1.0.0',
  description:
    'Extract verified business emails, phones, company names, contact forms, social links, and 33+ tech stack signals from any list or CSV paste of domains via pure HTTP + Standby MCP.',
  inputSchema: WebsiteContactsInputSchema,
  events: {
    'domain-enriched': {
      priceUsd: 0.0008, // $0.80 / 1,000 enriched domains
      title: 'Domain Contact Enriched',
      description: 'Charged once per reachable company domain enriched with contacts/metadata.',
      requiredFields: ['domain', 'title'],
      validator: (item: WebsiteContactRecord) =>
        Boolean(item.domain && item.pagesCrawled > 0)
          ? { valid: true }
          : { valid: false, reason: 'Domain unreachable or zero pages crawled' },
    },
  },
  httpOptions: {
    maxConcurrency: 8,
    maxRetries: 1,
    timeoutMs: 12_000,
    maxResponseBytes: 4 * 1024 * 1024,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let enriched = 0;
    const bulkParsed = parseBulkDomainsText(input.bulkDomainsText);
    const rawTargets = bulkParsed.length > 0 ? [...bulkParsed, ...input.urls] : input.urls;
    const seenDomains = new Set<string>();
    const dedupedTargets: string[] = [];

    for (const t of rawTargets) {
      const norm = normalizeTargetUrl(t);
      if (!norm) continue;
      if (seenDomains.has(norm.domain)) continue;
      seenDomains.add(norm.domain);
      dedupedTargets.push(t);
    }

    for (const target of dedupedTargets) {
      if (isAborting() || billing.estimateMaxAffordableItems('domain-enriched') <= 0) break;
      let rec: WebsiteContactRecord | null;
      try {
        rec = await extractContactsForDomain(http, {
          urlOrDomain: target,
          maxPagesPerDomain: input.maxPagesPerDomain,
          shouldStop: () => isAborting() || billing.estimateMaxAffordableItems('domain-enriched') <= 0,
        });
      } catch (err) {
        log.warning(
          `[WebsiteContacts] Error on "${target}" (${err instanceof Error ? err.message : String(err)}).`,
        );
        continue;
      }
      if (!rec) {
        log.warning(`[WebsiteContacts] Skipped unreachable target "${target}" — $0.00 charged.`);
        continue;
      }
      const { pushed } = await billing.chargeAndPush(rec, { eventName: 'domain-enriched' });
      if (pushed) {
        enriched += 1;
        log.info(
          `[WebsiteContacts] ${rec.domain}: ${rec.emails.length} emails, ${rec.phones.length} phones, ${rec.techStack.length} tech signals (${rec.pagesCrawled} pages).`,
        );
      }
    }

    return { targetsRequested: dedupedTargets.length, domainsEnriched: enriched };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'extract_website_contacts',
      description:
        'Enrich any company domain with business emails, phone numbers, social media links (LinkedIn, X, Instagram, Facebook, YouTube, TikTok, GitHub), and detected website tech stack.',
      inputShape: {
        urlOrDomain: z.string().min(1).describe('Company domain or URL (e.g., "apify.com")'),
        maxPages: z.number().int().min(1).max(6).default(3),
      },
      handler: async ({ args, http, billing }) => {
        if (billing.estimateMaxAffordableItems('domain-enriched') <= 0) {
          return {
            items: [],
            chargeEventName: 'domain-enriched',
            summaryText: `Budget insufficient to enrich "${args.urlOrDomain}".`,
          };
        }
        const rec = await extractContactsForDomain(http, {
          urlOrDomain: args.urlOrDomain,
          maxPagesPerDomain: args.maxPages,
          shouldStop: () => billing.isBudgetExhausted(),
        });
        return {
          items: rec ? [rec] : [],
          chargeEventName: 'domain-enriched',
          summaryText: rec
            ? `Enriched ${rec.domain}: primaryEmail=${rec.primaryEmail ?? 'none'}, ${rec.emails.length} emails, tech=[${rec.techStack.join(', ')}].`
            : `Could not reach "${args.urlOrDomain}" ($0.00 charged).`,
        };
      },
    }),
  ],
};
