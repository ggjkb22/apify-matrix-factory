import { z } from 'zod';
import { defineMcpTool, type DualModeActorDefinition } from '@factory/actor-core';
import {
  expandGoogleAutocomplete,
  type AutocompleteKeywordRecord,
} from './autocomplete-client.js';

export const GoogleAutocompleteInputSchema = z.object({
  seedKeywords: z
    .array(z.string().min(1))
    .min(1)
    .default(['ai agent', 'shopify'])
    .describe('Seed SEO keywords to expand via Google Autocomplete'),
  expansionMode: z.enum(['NONE', 'QUESTIONS', 'ALPHABET_AZ', 'BOTH']).default('QUESTIONS'),
  source: z.enum(['web', 'youtube', 'news', 'shopping']).default('web'),
  country: z.string().length(2).default('US'),
  language: z.string().min(2).max(10).default('en'),
  maxSuggestionsPerSeed: z.number().int().min(1).max(500).default(30),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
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
      priceUsd: 0.0008, // $0.80 / 1,000 expanded keywords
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

    for (const seed of new Set(input.seedKeywords.map((s) => s.trim()).filter(Boolean))) {
      if (isAborting()) break;
      const rows = await expandGoogleAutocomplete(http, {
        seedKeyword: seed,
        expansionMode: input.expansionMode,
        source: input.source,
        country: input.country,
        language: input.language,
        maxSuggestions: input.maxSuggestionsPerSeed,
      });

      let seedCount = 0;
      for (const row of rows) {
        if (isAborting()) break;
        const { pushed } = await billing.chargeAndPush(row, { eventName: 'keyword-expanded' });
        if (pushed) {
          seedCount += 1;
          totalEmitted += 1;
        }
      }
      log.info(
        `[GoogleAutocomplete] Seed "${seed}" (${input.source}/${input.expansionMode}) -> pushed ${seedCount} unique keywords.`,
      );
    }

    return { seedsProcessed: input.seedKeywords.length, totalKeywordsEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'expand_google_autocomplete_keywords',
      description:
        'Generate deduplicated long-tail SEO keyword suggestions from Google Web, YouTube, News, or Shopping Autocomplete with optional question or A–Z expansion.',
      inputShape: {
        seedKeyword: z.string().min(1).describe('Base keyword (e.g. "ai workflow")'),
        expansionMode: z.enum(['NONE', 'QUESTIONS', 'ALPHABET_AZ', 'BOTH']).default('QUESTIONS'),
        source: z.enum(['web', 'youtube', 'news', 'shopping']).default('web'),
        country: z.string().length(2).default('US'),
        maxSuggestions: z.number().int().min(1).max(100).default(25),
      },
      handler: async ({ args, http }) => {
        const rows = await expandGoogleAutocomplete(http, {
          seedKeyword: args.seedKeyword,
          expansionMode: args.expansionMode,
          source: args.source,
          country: args.country,
          language: 'en',
          maxSuggestions: args.maxSuggestions,
        });
        return {
          items: rows,
          chargeEventName: 'keyword-expanded',
          summaryText: `Expanded ${rows.length} unique ${args.source} autocomplete keywords for "${args.seedKeyword}" (${args.country}).`,
        };
      },
    }),
  ],
};
