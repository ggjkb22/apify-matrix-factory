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
  extractContactsForDomain,
  normalizeTargetUrl,
  parseBulkDomainsText,
  type WebsiteContactRecord,
} from './contact-client.js';

const inputFields = z.object({
  urls: cleanStringList(0).describe(
    'Company domains or URLs to enrich with emails, phones, social links, and tech stack',
  ),
  bulkDomainsText: z
    .string()
    .optional()
    .describe('Optional CSV / newline / comma-separated bulk list of company domains or URLs (merged & auto-deduplicated with urls)'),
  maxPagesPerDomain: z.number().int().min(1).max(8).default(3),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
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

    const WAVE_SIZE = 4;
    let cursor = 0;
    let failedTargets = 0;
    let lastError: unknown;

    while (cursor < dedupedTargets.length) {
      if (isAborting()) break;
      const affordable = billing.estimateMaxAffordableItems('domain-enriched');
      if (affordable <= 0) break;
      const step = Math.min(WAVE_SIZE, affordable);
      const wave = dedupedTargets.slice(cursor, cursor + step);
      cursor += wave.length;

      const outcomes = await Promise.all(
        wave.map(async (target) => {
          try {
            const rec = await extractContactsForDomain(http, {
              urlOrDomain: target,
              maxPagesPerDomain: input.maxPagesPerDomain,
              shouldStop: () => isAborting() || billing.estimateMaxAffordableItems('domain-enriched') <= 0,
            });
            return { target, rec, error: null as unknown };
          } catch (err) {
            return { target, rec: null as WebsiteContactRecord | null, error: err };
          }
        }),
      );

      for (const { target, rec, error } of outcomes) {
        if (error) {
          if (isAbortError(error)) throw error;
          failedTargets += 1;
          lastError = error;
          log.warning(
            `[WebsiteContacts] Error on "${target}" (${error instanceof Error ? error.message : String(error)}).`,
          );
          continue;
        }
        if (isAborting() || billing.estimateMaxAffordableItems('domain-enriched') <= 0) break;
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
    }

    if (dedupedTargets.length > 0 && failedTargets === dedupedTargets.length && enriched === 0 && lastError) {
      throw lastError;
    }

    return { targetsRequested: dedupedTargets.length, failedTargets, domainsEnriched: enriched };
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
      handler: async ({ args, http, billing, isAborting }) => {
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
          shouldStop: () => Boolean(isAborting?.()) || billing.isBudgetExhausted(),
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
