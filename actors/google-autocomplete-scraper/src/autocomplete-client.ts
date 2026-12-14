import { isAbortError, type HttpEngine } from '@factory/actor-core';

export type AutocompleteSource = 'web' | 'youtube' | 'news' | 'shopping';
export type ExpansionMode = 'NONE' | 'QUESTIONS' | 'ALPHABET_AZ' | 'BOTH';

export interface AutocompleteKeywordRecord {
  [key: string]: unknown;
  seedKeyword: string;
  querySent: string;
  modifier: string;
  suggestion: string;
  rank: number;
  source: AutocompleteSource;
  country: string;
  language: string;
  scrapedAt: string;
}

const SOURCE_DS_PARAM: Record<AutocompleteSource, string | undefined> = {
  web: undefined,
  youtube: 'yt',
  news: 'n',
  shopping: 'sh',
};

const QUESTION_MODIFIERS: Array<{ label: string; build: (seed: string) => string }> = [
  { label: 'base', build: (s) => s },
  { label: 'how', build: (s) => `how ${s}` },
  { label: 'what', build: (s) => `what ${s}` },
  { label: 'best', build: (s) => `best ${s}` },
  { label: 'vs', build: (s) => `${s} vs` },
  { label: 'for', build: (s) => `${s} for` },
  { label: 'alternative', build: (s) => `${s} alternative` },
];

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'.split('');

export function buildExpandedQueries(
  seed: string,
  mode: ExpansionMode,
): Array<{ modifier: string; query: string }> {
  const clean = seed.trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  if (mode === 'NONE') {
    return [{ modifier: 'base', query: clean }];
  }

  const out: Array<{ modifier: string; query: string }> = [];
  if (mode === 'QUESTIONS' || mode === 'BOTH') {
    for (const qm of QUESTION_MODIFIERS) {
      out.push({ modifier: qm.label, query: qm.build(clean) });
    }
  } else {
    out.push({ modifier: 'base', query: clean });
  }

  if (mode === 'ALPHABET_AZ' || mode === 'BOTH') {
    for (const letter of ALPHABET) {
      out.push({ modifier: `a-z:${letter}`, query: `${clean} ${letter}` });
    }
  }

  return out;
}

function cleanSuggestionText(raw: string): string {
  return raw
    .replace(/<\/?b>/gi, '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex?: string, dec?: string) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseGoogleSuggestPayload(payload: unknown): string[] {
  if (!Array.isArray(payload) || !Array.isArray(payload[1])) return [];
  const rawList = payload[1] as unknown[];
  const meta =
    payload[4] && typeof payload[4] === 'object' && !Array.isArray(payload[4])
      ? (payload[4] as Record<string, unknown>)
      : undefined;
  const suggestTypes = Array.isArray(meta?.['google:suggesttype'])
    ? (meta['google:suggesttype'] as unknown[])
    : undefined;

  const out: string[] = [];
  for (let idx = 0; idx < rawList.length; idx++) {
    const entry = rawList[idx];
    if (typeof entry !== 'string') continue;
    if (suggestTypes?.[idx] === 'NAVIGATION') continue;
    const cleaned = cleanSuggestionText(entry);
    if (!cleaned || /^https?:\/\/\S+$/i.test(cleaned)) continue;
    out.push(cleaned);
  }
  return out;
}

export async function expandGoogleAutocomplete(
  http: HttpEngine,
  params: {
    seedKeyword: string;
    expansionMode: ExpansionMode;
    source: AutocompleteSource;
    country: string;
    language: string;
    maxSuggestions: number;
    seenSuggestions?: Set<string>;
    shouldStop?: () => boolean;
  },
): Promise<AutocompleteKeywordRecord[]> {
  if (params.maxSuggestions <= 0) return [];
  const cleanSeed = params.seedKeyword.trim().replace(/\s+/g, ' ');
  const queries = buildExpandedQueries(cleanSeed, params.expansionMode);
  const collected: AutocompleteKeywordRecord[] = [];
  const seen = params.seenSuggestions ?? new Set<string>();
  const ds = SOURCE_DS_PARAM[params.source];

  let succeededModifiers = 0;
  let lastError: unknown;
  let cursor = 0;

  while (cursor < queries.length) {
    if (collected.length >= params.maxSuggestions || params.shouldStop?.()) break;
    const remaining = params.maxSuggestions - collected.length;
    const waveSize = remaining >= 10 ? 3 : 1;
    const wave = queries.slice(cursor, cursor + waveSize);
    cursor += wave.length;

    const outcomes = await Promise.all(
      wave.map(async (item) => {
        try {
          const res = await http.getJson<unknown>(
            'https://suggestqueries.google.com/complete/search',
            {
              searchParams: {
                client: 'chrome',
                hl: params.language,
                gl: params.country.toLowerCase(),
                ie: 'utf-8',
                oe: 'utf-8',
                q: item.query,
                ...(ds ? { ds } : {}),
              },
              http2: false,
              useBrowserHeaders: false,
              maxRetries: 2,
            },
          );
          return { item, res, error: null as unknown };
        } catch (err) {
          return { item, res: null, error: err };
        }
      }),
    );

    for (const { item, res, error } of outcomes) {
      if (error) {
        if (isAbortError(error)) throw error;
        lastError = error;
        continue;
      }
      if (!res || res.statusCode !== 200 || !res.data) continue;
      succeededModifiers += 1;
      const suggestions = parseGoogleSuggestPayload(res.data);
      const nowIso = new Date().toISOString();

      for (let i = 0; i < suggestions.length; i++) {
        if (collected.length >= params.maxSuggestions || params.shouldStop?.()) break;
        const suggestion = suggestions[i]!;
        const normKey = suggestion.toLowerCase();
        if (seen.has(normKey)) continue;
        seen.add(normKey);

        collected.push({
          seedKeyword: cleanSeed,
          querySent: item.query,
          modifier: item.modifier,
          suggestion,
          rank: i + 1,
          source: params.source,
          country: params.country.toUpperCase(),
          language: params.language,
          scrapedAt: nowIso,
        });
      }
    }
  }

  if (queries.length > 0 && succeededModifiers === 0 && lastError) {
    throw lastError;
  }

  return collected;
}
