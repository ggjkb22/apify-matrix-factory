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
  DnsLookupError,
  normalizeCandidateEmail,
  parseBulkEmailsText,
  verifySingleEmail,
  type DomainDnsProfile,
  type EmailVerificationRecord,
} from './email-verifier-client.js';

const inputFields = z.object({
  emails: cleanStringList(0).describe('List of email addresses to validate'),
  bulkEmailsText: z
    .string()
    .optional()
    .describe('Optional CSV / newline / raw text paste of emails (auto-extracted & deduplicated)'),
  checkSpfDmarc: z.boolean().default(true),
  onlyDeliverable: z.boolean().default(false),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const EmailVerifierInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['emails', 'bulkEmailsText'], {
    emails: ['jan@apify.com', 'hello@apify.com', 'demo@mailinator.com', 'contact@gmial.com'],
  }),
  inputFields,
);

export const emailVerifierActorDefinition: DualModeActorDefinition<
  typeof EmailVerifierInputSchema
> = {
  name: 'email-verifier-validator',
  version: '1.0.0',
  description:
    'Bulk verify emails with live DNS-over-HTTPS MX, SPF & DMARC checks, disposable domain detection, role/free flags, typo suggestions, and 0–100 deliverability scores + Standby MCP Server.',
  inputSchema: EmailVerifierInputSchema,
  events: {
    'email-verified': {
      priceUsd: 0.0008, // $0.80 / 1,000 verified emails
      title: 'Email Verified',
      description: 'Charged once per unique email address verified against syntax & live DNS records.',
      requiredFields: ['email', 'status'],
      validator: (item: EmailVerificationRecord) =>
        Boolean(item.email && item.status)
          ? { valid: true }
          : { valid: false, reason: 'Missing email or status' },
    },
  },
  httpOptions: {
    maxConcurrency: 12,
    maxRetries: 2,
    timeoutMs: 10_000,
    maxResponseBytes: 1024 * 1024,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    const bulkEmails = parseBulkEmailsText(input.bulkEmailsText);
    const rawList = bulkEmails.length > 0 ? [...bulkEmails, ...input.emails] : input.emails;
    const uniqueEmails = Array.from(
      new Set(rawList.map((e) => normalizeCandidateEmail(e)).filter(Boolean)),
    );

    const dnsCache = new Map<string, DomainDnsProfile>();
    const inflightDns = new Map<string, Promise<DomainDnsProfile>>();
    let verifiedCount = 0;
    let validCount = 0;
    let dnsFailures = 0;
    let dnsLookupsAttempted = 0;

    // Process in concurrent waves of 6 while deduplicating in-flight DNS per domain
    const waveSize = 6;
    for (let i = 0; i < uniqueEmails.length; ) {
      if (isAborting() || billing.estimateMaxAffordableItems('email-verified') <= 0) break;
      const affordable = billing.estimateMaxAffordableItems('email-verified');
      const step = input.onlyDeliverable ? waveSize : Math.min(waveSize, Math.max(1, affordable));
      const batch = uniqueEmails.slice(i, i + step);
      i += batch.length;

      const settled = await Promise.all(
        batch.map(async (email) => {
          try {
            const rec = await verifySingleEmail(http, email, {
              checkSpfDmarc: input.checkSpfDmarc,
              dnsCache,
              inflightDns,
            });
            return { ok: true as const, rec };
          } catch (error) {
            if (isAbortError(error) || !(error instanceof DnsLookupError)) throw error;
            return { ok: false as const, error };
          }
        }),
      );

      for (const item of settled) {
        if (isAborting() || billing.estimateMaxAffordableItems('email-verified') <= 0) break;
        if (!item.ok) {
          log.warning(item.error.message);
          dnsFailures += 1;
          dnsLookupsAttempted += 1;
          continue;
        }
        const rec = item.rec;
        if (rec.isValidSyntax) {
          dnsLookupsAttempted += 1;
        }
        if (input.onlyDeliverable && (rec.status === 'invalid' || rec.status === 'disposable')) {
          continue;
        }
        const { pushed } = await billing.chargeAndPush(rec, { eventName: 'email-verified' });
        if (pushed) {
          verifiedCount += 1;
          if (rec.status === 'valid') validCount += 1;
        }
      }
    }

    if (dnsFailures > 0 && dnsLookupsAttempted > 0 && dnsFailures === dnsLookupsAttempted) {
      throw new DnsLookupError('DNS verification unavailable for all requested addresses.');
    }
    log.info(
      `[EmailVerifier] Completed ${verifiedCount}/${uniqueEmails.length} unique emails (${validCount} valid, ${dnsCache.size} unique domains cached).`,
    );

    return {
      uniqueEmailsRequested: uniqueEmails.length,
      emailsEmitted: verifiedCount,
      validEmails: validCount,
      dnsFailures,
      uniqueDomainsLookedUp: dnsCache.size,
    };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'verify_emails',
      description:
        'Verify one or more email addresses via live DNS MX, SPF & DMARC checks, disposable domain detection, role/free flags, typo suggestions, and 0–100 deliverability scores.',
      inputShape: {
        emails: z
          .array(z.string().min(1))
          .min(1)
          .max(50)
          .describe('Array of email addresses to validate (e.g., ["hello@apify.com"])'),
        checkSpfDmarc: z.boolean().default(true),
        onlyDeliverable: z.boolean().default(false),
      },
      handler: async ({ args, http, billing, log, isAborting }) => {
        const dnsCache = new Map<string, DomainDnsProfile>();
        const inflightDns = new Map<string, Promise<DomainDnsProfile>>();
        const unique = Array.from(
          new Set((args.emails as string[]).map((e: string) => normalizeCandidateEmail(e)).filter(Boolean)),
        );
        const affordable = billing.estimateMaxAffordableItems('email-verified');
        if (affordable <= 0 || unique.length === 0) {
          return {
            items: [],
            chargeEventName: 'email-verified',
            summaryText: 'Verified 0 emails.',
          };
        }

        const items: EmailVerificationRecord[] = [];
        let dnsFailures = 0;
        let dnsLookupsAttempted = 0;
        const waveSize = 6;

        for (let i = 0; i < unique.length && items.length < affordable; ) {
          if (isAborting?.()) break;
          const remainingBudget = affordable - items.length;
          const step = args.onlyDeliverable ? waveSize : Math.min(waveSize, remainingBudget);
          const batch = unique.slice(i, i + step);
          i += batch.length;

          const settled = await Promise.all(
            batch.map(async (email) => {
              try {
                const rec = await verifySingleEmail(http, email, {
                  checkSpfDmarc: args.checkSpfDmarc,
                  dnsCache,
                  inflightDns,
                });
                return { ok: true as const, rec };
              } catch (error) {
                if (isAbortError(error) || !(error instanceof DnsLookupError)) throw error;
                log.warning(error.message);
                return { ok: false as const, error };
              }
            }),
          );

          for (const s of settled) {
            if (!s.ok) {
              dnsFailures += 1;
              dnsLookupsAttempted += 1;
              continue;
            }
            if (s.rec.isValidSyntax) {
              dnsLookupsAttempted += 1;
            }
            if (args.onlyDeliverable && (s.rec.status === 'invalid' || s.rec.status === 'disposable')) {
              continue;
            }
            if (items.length < affordable) {
              items.push(s.rec);
            }
          }
        }

        if (dnsFailures > 0 && dnsLookupsAttempted > 0 && dnsFailures === dnsLookupsAttempted) {
          throw new DnsLookupError('DNS verification unavailable for all requested addresses.');
        }
        const valid = items.filter((i) => i.status === 'valid').length;
        return {
          items,
          chargeEventName: 'email-verified',
          summaryText: `Verified ${items.length} emails: ${valid} valid, ${items.length - valid} risky/disposable/invalid${dnsFailures ? ` (${dnsFailures} skipped due to transient DNS error)` : ''}.`,
        };
      },
    }),
  ],
};
