import { z } from 'zod';
import { defineMcpTool, withTargetDefaults, type DualModeActorDefinition } from '@factory/actor-core';
import {
  DnsLookupError,
  parseBulkEmailsText,
  verifySingleEmail,
  type DomainDnsProfile,
  type EmailVerificationRecord,
} from './email-verifier-client.js';

const inputFields = z.object({
  emails: z
    .array(z.string().min(1))
    .default([])
    .describe('List of email addresses to validate'),
  bulkEmailsText: z
    .string()
    .optional()
    .describe('Optional CSV / newline / raw text paste of emails (auto-extracted & deduplicated)'),
  checkSpfDmarc: z.boolean().default(true),
  onlyDeliverable: z.boolean().default(false),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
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
      new Set(rawList.map((e) => e.trim().toLowerCase()).filter(Boolean)),
    );

    const dnsCache = new Map<string, DomainDnsProfile>();
    let verifiedCount = 0;
    let validCount = 0;
    let dnsFailures = 0;

    for (const email of uniqueEmails) {
      if (isAborting()) break;
      let rec: EmailVerificationRecord;
      try {
        rec = await verifySingleEmail(http, email, {
          checkSpfDmarc: input.checkSpfDmarc,
          dnsCache,
        });
      } catch (error) {
        if (!(error instanceof DnsLookupError)) throw error;
        log.warning(error.message);
        dnsFailures++;
        continue;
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

    if (dnsFailures > 0 && dnsFailures === uniqueEmails.length) {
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
      },
      handler: async ({ args, http }) => {
        const dnsCache = new Map<string, DomainDnsProfile>();
        const unique = Array.from(
          new Set((args.emails as string[]).map((e: string) => e.trim().toLowerCase()).filter(Boolean)),
        );
        const items: EmailVerificationRecord[] = [];
        for (const email of unique) {
          items.push(
            await verifySingleEmail(http, email, {
              checkSpfDmarc: args.checkSpfDmarc,
              dnsCache,
            }),
          );
        }
        const valid = items.filter((i) => i.status === 'valid').length;
        return {
          items,
          chargeEventName: 'email-verified',
          summaryText: `Verified ${items.length} emails: ${valid} valid, ${items.length - valid} risky/disposable/invalid.`,
        };
      },
    }),
  ],
};
