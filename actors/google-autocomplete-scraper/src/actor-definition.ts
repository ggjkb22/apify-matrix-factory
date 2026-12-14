import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  expandGoogleAutocomplete,
  type AutocompleteKeywordRecord,
} from './autocomplete-client.js';

const ExpansionModeSchema = z.preprocess((val) => {
  if (typeof val === 'string') {
    const upper = val.trim().toUpperCase();
    if (upper === 'AZ') return 'ALPHABET_AZ';
    if (upper === 'FULL') return 'BOTH';
    return upper;
  }
  return val;
}, z.enum(['NONE', 'QUESTIONS', 'ALPHABET_AZ', 'BOTH']));

const SourceSchema = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
  z.enum(['web', 'youtube', 'news', 'shopping']),
);

export const GoogleAutocompleteInputSchema = z.object({
  seedKeywords: cleanStringList(1)
    .default(['ai agent', 'shopify'])
    .describe('Seed SEO keywords to expand via Google Autocomplete'),
  expansionMode: ExpansionModeSchema.default('QUESTIONS'),
  source: SourceSchema.default('web'),
  country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
  language: z.string().trim().min(2).max(10).default('en'),
  maxSuggestionsPerSeed: z.number().int().min(1).max(500).default(30),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const googleAutocompleteActorDefinition: DualModeActorDefinition<
  typeof GoogleAutocompleteInputSchema
> = {
  name: 'google-autocomplete-scraper',
  version: '1.0.0',
  description:
    'Ultra-fast (<1KB/req) pure-HTTP Google, YouTube, News & Shopping autocomplete SEO long-tail keyword expander with A–Z and question modifiers + Standby MCP Server.',
  inputSchema: GoogleAutocompleteInputSchema,
  events: {
    'keyword-expanded': {
      priceUsd: 0.00025, // $0.25 / 1,000 expanded keywords
      title: 'Autocomplete Keyword Expanded',
      description: 'Charged once per unique autocomplete keyword suggestion returned.',
      requiredFields: ['seedKeyword', 'suggestion'],
      validator: (item: AutocompleteKeywordRecord) =>
        Boolean(item.suggestion && item.suggestion.length > 0)
          ? { valid: true }
          : { valid: false, reason: 'Empty suggestion string' },
    },
  },
  httpOptions: {
    maxConcurrency: 8,
    maxRetries: 2,
    timeoutMs: 12_000,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let totalEmitted = 0;
    let seedsProcessed = 0;
    let seedsFailed = 0;
    let lastError: unknown;
    const seenSeeds = new Set<string>();
    const uniqueSeeds: string[] = [];
    for (const rawSeed of input.seedKeywords) {
      const clean = rawSeed.trim().replace(/\s+/g, ' ');
      const lower = clean.toLowerCase();
      if (!clean || seenSeeds.has(lower)) continue;
      seenSeeds.add(lower);
      uniqueSeeds.push(clean);
    }

    const globalSeenSuggestions = new Set<string>();

    for (const seed of uniqueSeeds) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const effectiveMax = Math.min(
        input.maxSuggestionsPerSeed,
        billing.estimateMaxAffordableItems('keyword-expanded'),
      );
      if (effectiveMax <= 0) break;

      let rows: AutocompleteKeywordRecord[];
      try {
        rows = await expandGoogleAutocomplete(http, {
          seedKeyword: seed,
          expansionMode: input.expansionMode,
          source: input.source,
          country: input.country,
          language: input.language,
          maxSuggestions: effectiveMax,
          seenSuggestions: new Set(globalSeenSuggestions),
          shouldStop: () => isAborting() || billing.isBudgetExhausted(),
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        seedsFailed += 1;
        lastError = err;
        log.warning(
          `[GoogleAutocomplete] Seed "${seed}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
        continue;
      }
      seedsProcessed += 1;

      let seedCount = 0;
      for (const row of rows) {
        if (isAborting() || billing.isBudgetExhausted()) break;
        const normKey = row.suggestion.toLowerCase();
        if (globalSeenSuggestions.has(normKey)) continue;
        const { pushed } = await billing.chargeAndPush(row, { eventName: 'keyword-expanded' });
        if (pushed) {
          globalSeenSuggestions.add(normKey);
          seedCount += 1;
          totalEmitted += 1;
        }
      }
      log.info(
        `[GoogleAutocomplete] Seed "${seed}" (${input.source}/${input.expansionMode}) -> pushed ${seedCount} unique keywords.`,
      );
    }

    if (uniqueSeeds.length > 0 && seedsProcessed === 0 && totalEmitted === 0 && lastError) {
      throw lastError;
    }

    return { seedsProcessed, seedsFailed, totalKeywordsEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'expand_google_autocomplete_keywords',
      description:
        'Generate deduplicated long-tail SEO keyword suggestions from Google Web, YouTube, News, or Shopping Autocomplete with optional question or A–Z expansion.',
      inputShape: {
        seedKeyword: z.string().trim().min(1).describe('Base keyword (e.g. "ai workflow")'),
        expansionMode: z
          .enum(['NONE', 'QUESTIONS', 'ALPHABET_AZ', 'BOTH'])
          .default('QUESTIONS')
          .describe('Keyword expansion strategy: NONE, QUESTIONS, ALPHABET_AZ, or BOTH'),
        source: z
          .enum(['web', 'youtube', 'news', 'shopping'])
          .default('web')
          .describe('Google autocomplete vertical'),
        country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
        language: z.string().trim().min(2).max(10).default('en'),
        maxSuggestions: z.number().int().min(1).max(100).default(25),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const effectiveMax = Math.min(
          args.maxSuggestions,
          billing.estimateMaxAffordableItems('keyword-expanded'),
        );
        const rows =
          effectiveMax > 0
            ? await expandGoogleAutocomplete(http, {
                seedKeyword: args.seedKeyword,
                expansionMode: args.expansionMode,
                source: args.source,
                country: args.country,
                language: args.language,
                maxSuggestions: effectiveMax,
                shouldStop: () => Boolean(isAborting?.()) || billing.isBudgetExhausted(),
              })
            : [];
        return {
          items: rows,
          chargeEventName: 'keyword-expanded',
          summaryText: `Expanded ${rows.length} unique ${args.source} autocomplete keywords for "${args.seedKeyword}" (${args.country.toUpperCase()}/${args.language}).`,
        };
      },
    }),
  ],
};
