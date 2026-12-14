import { isAbortError, type BillingGuard, type HttpEngine } from '@factory/actor-core';

const RPC_BASE = 'https://adstransparency.google.com/anji/_/rpc';
const TRANSPARENCY_ORIGIN = 'https://adstransparency.google.com';

/**
 * Official Google Geo Target Criteria IDs used by Google Ads Transparency Center RPC.
 */
export const REGION_GEO_CODES: Record<string, number> = {
  US: 2840,
  GB: 2826,
  UK: 2826,
  CA: 2124,
  AU: 2036,
  DE: 2276,
  FR: 2250,
  ES: 2724,
  IT: 2380,
  NL: 2528,
  SE: 2752,
  CH: 2756,
  PL: 2616,
  BR: 2076,
  MX: 2484,
  AR: 2032,
  IN: 2356,
  JP: 2392,
  KR: 2410,
  SG: 2702,
  HK: 2344,
  TW: 2158,
  AE: 2784,
  IL: 2376,
  ZA: 2710,
  NZ: 2554,
  IE: 2372,
  AT: 2040,
  BE: 2056,
  DK: 2208,
  FI: 2246,
  NO: 2578,
  PT: 2620,
  GR: 2300,
  CZ: 2203,
  RO: 2642,
  HU: 2348,
  TR: 2792,
  SA: 2682,
  TH: 2764,
  VN: 2704,
  ID: 2360,
  MY: 2458,
  PH: 2608,
  CL: 2152,
  CO: 2170,
};

const GEO_CODE_TO_ISO: Record<number, string> = Object.entries(REGION_GEO_CODES).reduce(
  (acc, [iso, id]) => {
    if (iso !== 'UK') acc[id] = iso;
    return acc;
  },
  {} as Record<number, string>,
);

export type AdFormatName = 'TEXT' | 'IMAGE' | 'VIDEO';
export type AdFormatFilter = 'ALL' | AdFormatName;

const FORMAT_NAME_TO_CODE: Record<AdFormatName, number> = {
  TEXT: 1,
  IMAGE: 2,
  VIDEO: 3,
};

const FORMAT_CODE_TO_NAME: Record<number, AdFormatName> = {
  1: 'TEXT',
  2: 'IMAGE',
  3: 'VIDEO',
};

export interface AdvertiserSuggestion {
  advertiserId: string;
  advertiserName: string;
  legalCountry: string | null;
  verified: boolean | null;
  estimatedAdsMin: number | null;
  estimatedAdsMax: number | null;
}

export interface CreativeEnrichmentDetails {
  legalEntityName: string | null;
  headline: string | null;
  adCopy: string | null;
  displayUrl: string | null;
  landingPageUrl: string | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  variationCount: number;
  regionalBreakdown: Array<{
    regionCode: string;
    geoCriteriaId: number;
    impressionsLowerBound: number | null;
    firstShownDate: string | null;
    lastShownDate: string | null;
  }>;
}

export interface GoogleAdCreativeRecord {
  [key: string]: unknown;
  searchQuery: string;
  searchType: 'domain' | 'advertiserId' | 'advertiserName';
  advertiserId: string;
  advertiserName: string;
  advertiserVerified: boolean | null;
  advertiserLegalCountry: string | null;
  domain: string | null;
  landingPageUrl: string | null;
  creativeId: string;
  format: AdFormatName | 'UNKNOWN';
  firstShownAt: string | null;
  lastShownAt: string | null;
  totalDaysShown: number | null;
  targetRegion: string;
  transparencyUrl: string;
  previewImageUrl: string | null;
  previewScriptUrl: string | null;
  enrichedDetails: CreativeEnrichmentDetails | null;
  scrapedAt: string;
}

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.startsWith('//')
        ? `https:${trimmed}`
        : `https://${trimmed}`;
    const parsed = new URL(withProto);
    const host = parsed.hostname.replace(/\.+$/, '').replace(/^www\./i, '').toLowerCase();
    if (parsed.username || parsed.password || !host.includes('.')) return '';
    return host;
  } catch {
    return '';
  }
}

function unixSecondsToIso(secRaw: unknown): string | null {
  if (secRaw === undefined || secRaw === null) return null;
  const sec = Number(secRaw);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const date = new Date(sec * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function yyyymmddToIsoDate(numRaw: unknown): string | null {
  const s = String(numRaw ?? '');
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  bull: '•',
  trade: '™',
  reg: '®',
  copy: '©',
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&(nbsp|ndash|mdash|rsquo|lsquo|rdquo|ldquo|hellip|bull|trade|reg|copy);/gi, (_, name: string) => {
      return NAMED_HTML_ENTITIES[name.toLowerCase()] ?? ' ';
    })
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, dec: string) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/[\u2066\u2067\u2068\u2069\u200e\u200f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses `SearchService/SearchSuggestions` protobuf-JSON payload.
 */
export function parseSearchSuggestionsResponse(raw: unknown): {
  advertisers: AdvertiserSuggestion[];
  domains: string[];
} {
  const root = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(root['1']) ? (root['1'] as Array<Record<string, any>>) : [];
  const advertisers: AdvertiserSuggestion[] = [];
  const domains: string[] = [];

  for (const entry of list) {
    const adv = entry?.['1'];
    if (adv && typeof adv['2'] === 'string' && adv['2'].startsWith('AR')) {
      const minAds = adv['4']?.['2']?.['1'] !== undefined ? Number(adv['4']['2']['1']) : null;
      const maxAds = adv['4']?.['2']?.['2'] !== undefined ? Number(adv['4']['2']['2']) : null;
      advertisers.push({
        advertiserId: adv['2'],
        advertiserName: String(adv['1'] ?? ''),
        legalCountry: typeof adv['3'] === 'string' ? adv['3'] : null,
        verified: typeof adv['5'] === 'boolean' ? adv['5'] : null,
        estimatedAdsMin: Number.isFinite(minAds) ? minAds : null,
        estimatedAdsMax: Number.isFinite(maxAds) ? maxAds : null,
      });
    }
    const dom = entry?.['2']?.['1'];
    if (typeof dom === 'string' && dom.trim()) {
      domains.push(dom.trim().toLowerCase());
    }
  }

  return { advertisers, domains };
}

/**
 * Parses `SearchService/SearchCreatives` protobuf-JSON payload into structured ad creative records.
 */
export function parseSearchCreativesResponse(
  raw: unknown,
  context: {
    searchQuery: string;
    searchType: 'domain' | 'advertiserId' | 'advertiserName';
    targetRegion: string;
    knownLegalCountry?: string | null;
    knownVerified?: boolean | null;
  },
): {
  creatives: GoogleAdCreativeRecord[];
  nextPageToken: string | null;
} {
  const root = (raw ?? {}) as Record<string, any>;
  const items = Array.isArray(root['1']) ? (root['1'] as Array<Record<string, any>>) : [];
  const nextPageToken = typeof root['2'] === 'string' && root['2'].length > 0 ? root['2'] : null;

  const creatives: GoogleAdCreativeRecord[] = [];
  const nowIso = new Date().toISOString();

  for (const item of items) {
    const advertiserId = typeof item?.['1'] === 'string' ? item['1'] : '';
    const creativeId = typeof item?.['2'] === 'string' ? item['2'] : '';
    if (!/^AR\d+$/.test(advertiserId) || !/^CR\d+$/.test(creativeId)) {
      continue;
    }

    const formatCode = Number(item['4']);
    const format: AdFormatName | 'UNKNOWN' = FORMAT_CODE_TO_NAME[formatCode] ?? 'UNKNOWN';
    const advertiserName = typeof item['12'] === 'string' ? item['12'].trim() : '';
    if (!advertiserName) continue;
    const rawDomainCandidate =
      typeof item['14'] === 'string' && item['14'].trim()
        ? normalizeDomain(item['14'])
        : context.searchType === 'domain'
          ? normalizeDomain(context.searchQuery)
          : '';
    const domain = rawDomainCandidate || null;

    const previewNode = item['3'] ?? {};
    const inlineImgHtml =
      typeof previewNode?.['3']?.['2'] === 'string' ? previewNode['3']['2'] : '';
    const imgMatch = inlineImgHtml.match(/src=["']([^"']+)["']/i);
    const previewImageUrl = imgMatch?.[1] ? imgMatch[1].replace(/&amp;/gi, '&') : null;
    const previewScriptUrl =
      typeof previewNode?.['1']?.['4'] === 'string'
        ? previewNode['1']['4'].replace(/&amp;/gi, '&')
        : null;

    const rawDays = item['13'];
    const parsedDays =
      typeof rawDays === 'number'
        ? rawDays
        : typeof rawDays === 'string' && /^\d+$/.test(rawDays.trim())
          ? Number(rawDays.trim())
          : NaN;
    const totalDaysShown = Number.isFinite(parsedDays) ? Math.trunc(parsedDays) : null;

    creatives.push({
      searchQuery: context.searchQuery,
      searchType: context.searchType,
      advertiserId,
      advertiserName,
      advertiserVerified: context.knownVerified ?? null,
      advertiserLegalCountry: context.knownLegalCountry ?? null,
      domain,
      landingPageUrl: domain ? `https://${domain}` : null,
      creativeId,
      format,
      firstShownAt: unixSecondsToIso(item['6']?.['1']),
      lastShownAt: unixSecondsToIso(item['7']?.['1']),
      totalDaysShown,
      targetRegion: context.targetRegion,
      transparencyUrl: `https://adstransparency.google.com/advertiser/${advertiserId}/creative/${creativeId}`,
      previewImageUrl,
      previewScriptUrl,
      enrichedDetails: null,
      scrapedAt: nowIso,
    });
  }

  return { creatives, nextPageToken };
}

/**
 * Extracts ad copy, headline, display URL, landing URL, and YouTube video ID from Google's `content.js` preview wrapper.
 */
export function parsePreviewJsContent(jsSource: string): {
  headline: string | null;
  adCopy: string | null;
  displayUrl: string | null;
  landingPageUrl: string | null;
  youtubeVideoId: string | null;
} {
  if (!jsSource || typeof jsSource !== 'string') {
    return {
      headline: null,
      adCopy: null,
      displayUrl: null,
      landingPageUrl: null,
      youtubeVideoId: null,
    };
  }

  const unescaped = jsSource.replace(
    /((?:\\x[0-9a-fA-F]{2})+)|\\u([0-9a-fA-F]{4})|\\(["'\\/nrt])/g,
    (_, hexSeq: string | undefined, unicodeHex: string | undefined, esc: string | undefined) => {
      if (hexSeq) {
        const rawHex = hexSeq.replace(/\\x/g, '');
        return Buffer.from(rawHex, 'hex').toString('utf8');
      }
      if (unicodeHex) {
        return String.fromCharCode(parseInt(unicodeHex, 16));
      }
      if (esc === 'n') return '\n';
      if (esc === 'r') return '\r';
      if (esc === 't') return '\t';
      return esc ?? '';
    },
  );

  const ytMatch =
    unescaped.match(
      /(?:youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/|ytimg\.com\/vi(?:_webp)?\/|["']?video_?id["']?\s*:\s*["'])([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/i,
    ) ??
    jsSource.match(
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|ytimg\.com\/vi\/|"video_id":\s*"|videoId\\x22:\\x22)([A-Za-z0-9_-]{11})/,
    );
  const youtubeVideoId = ytMatch?.[1] ?? null;

  const startMatch = unescaped.match(/<!doctype|<html/i);
  const endMatch = [...unescaped.matchAll(/<\/html>/gi)].at(-1);
  const htmlStart = startMatch?.index ?? -1;
  const htmlEnd = endMatch?.index ?? -1;
  const htmlBody = htmlStart >= 0 && htmlEnd > htmlStart ? unescaped.slice(htmlStart, htmlEnd + 7) : '';

  const pickExternalLandingUrl = (rawCandidate: string): string | null => {
    try {
      const candidate = rawCandidate.replace(/&amp;/gi, '&').trim();
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      const isAdServerHost =
        /(?:^|\.)(?:googleadservices\.com|googlesyndication\.com|doubleclick\.net|googleusercontent\.com|adstransparency\.google\.com|support\.google\.com|policies\.google\.com)$/i.test(
          host,
        ) || (/(?:^|\.)google\./i.test(host) && /^\/(?:aclk|pagead|url)\b/i.test(parsed.pathname));
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !isAdServerHost) {
        return candidate;
      }
    } catch {
      // ignore malformed URL
    }
    return null;
  };

  // Extract external destination URL if embedded in adurl= / dest_url= or direct <a href="...">
  let landingPageUrl: string | null = null;
  for (const match of unescaped.matchAll(/(?:adurl=|dest_url=)([^"&'\\\s<>]+)/gi)) {
    try {
      const decoded = decodeURIComponent(match[1]!);
      const picked = pickExternalLandingUrl(decoded);
      if (picked) {
        landingPageUrl = picked;
        break;
      }
    } catch {
      // ignore malformed URI escape
    }
  }
  if (!landingPageUrl && htmlBody) {
    for (const match of htmlBody.matchAll(/<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["']/gi)) {
      const picked = pickExternalLandingUrl(match[1]!);
      if (picked) {
        landingPageUrl = picked;
        break;
      }
    }
  }

  if (!htmlBody) {
    return {
      headline: null,
      adCopy: null,
      displayUrl: null,
      landingPageUrl,
      youtubeVideoId,
    };
  }

  const segments = htmlBody
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .split(/<[^>]+>/g)
    .map((s) => decodeHtmlEntities(s))
    .filter(
      (s) =>
        s.length >= 3 &&
        !/^(Single Ad Rendering Service|Product Listing Ad Rendering Service|Sponsored|Ad|Ads)$/i.test(
          s,
        ),
    );

  let displayUrl: string | null = null;
  let headline: string | null = null;
  const copyParts: string[] = [];

  for (const seg of segments) {
    if (!displayUrl && /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(seg)) {
      displayUrl = seg;
      if (!landingPageUrl) {
        landingPageUrl = /^https?:\/\//i.test(seg) ? seg : `https://${seg}`;
      }
      continue;
    }
    if (!headline && seg.length <= 95) {
      headline = seg;
      continue;
    }
    if (copyParts.length < 3) {
      copyParts.push(seg);
    }
  }

  return {
    headline,
    adCopy: copyParts.length > 0 ? copyParts.join(' — ') : null,
    displayUrl,
    landingPageUrl,
    youtubeVideoId,
  };
}

/**
 * Parses `LookupService/GetCreativeById` response and merges optional `content.js` preview details.
 */
export function parseCreativeDetailResponse(
  raw: unknown,
  previewJsSource?: string,
): CreativeEnrichmentDetails {
  const item = ((raw as Record<string, any>)?.['1'] ?? {}) as Record<string, any>;
  const legalEntityName =
    typeof item?.['22']?.['1'] === 'string' ? item['22']['1'].trim() : null;
  const variations = Array.isArray(item?.['5']) ? item['5'] : [];
  const rawRegions = Array.isArray(item?.['17']) ? item['17'] : [];

  const regionalBreakdown = rawRegions
    .filter((r: any) => r?.['1'] !== undefined && r?.['1'] !== null && Number.isFinite(Number(r['1'])))
    .map((r: any) => {
      const geoId = Number(r['1']);
      const lowerBound = r['3'] !== undefined ? Number(r['3']) : null;
      return {
        regionCode: GEO_CODE_TO_ISO[geoId] ?? `GEO_${geoId}`,
        geoCriteriaId: geoId,
        impressionsLowerBound: Number.isFinite(lowerBound) ? lowerBound : null,
        firstShownDate: yyyymmddToIsoDate(r['4']),
        lastShownDate: yyyymmddToIsoDate(r['5']),
      };
    });

  const parsedJs = previewJsSource
    ? parsePreviewJsContent(previewJsSource)
    : {
        headline: null,
        adCopy: null,
        displayUrl: null,
        landingPageUrl: null,
        youtubeVideoId: null,
      };

  return {
    legalEntityName,
    headline: parsedJs.headline,
    adCopy: parsedJs.adCopy,
    displayUrl: parsedJs.displayUrl,
    landingPageUrl: parsedJs.landingPageUrl,
    youtubeVideoId: parsedJs.youtubeVideoId,
    youtubeUrl: parsedJs.youtubeVideoId
      ? `https://www.youtube.com/watch?v=${parsedJs.youtubeVideoId}`
      : null,
    variationCount: variations.length,
    regionalBreakdown,
  };
}

export interface ScrapeAdsOptions {
  http: HttpEngine;
  billing?: BillingGuard;
  region?: string;
  adFormat?: AdFormatFilter;
  maxAds?: number;
  enrichDetails?: boolean;
  excludeCreativeKeys?: Set<string>;
  isAborting?: () => boolean;
}

async function postTransparencyRpc(
  http: HttpEngine,
  servicePath: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const res = await http.postFormJson(
    `${RPC_BASE}/${servicePath}?authuser=`,
    { 'f.req': JSON.stringify(payload) },
    {
      http2: false,
      useBrowserHeaders: false,
      headers: {
        origin: TRANSPARENCY_ORIGIN,
        referer: `${TRANSPARENCY_ORIGIN}/`,
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    },
  );
  if (res.statusCode !== 200 || !res.data) {
    throw new Error(`Transparency RPC ${servicePath} returned HTTP ${res.statusCode}`);
  }
  return res.data;
}

export async function lookupAdvertisersByQuery(
  http: HttpEngine,
  query: string,
): Promise<AdvertiserSuggestion[]> {
  const data = await postTransparencyRpc(http, 'SearchService/SearchSuggestions', {
    '1': query.trim(),
    '2': 10,
    '3': 10,
  });
  return parseSearchSuggestionsResponse(data).advertisers;
}

export function hasMeaningfulEnrichment(details: CreativeEnrichmentDetails | null | undefined): boolean {
  if (!details) return false;
  return (
    Boolean(details.legalEntityName) ||
    Boolean(details.headline) ||
    Boolean(details.adCopy) ||
    Boolean(details.landingPageUrl) ||
    Boolean(details.youtubeVideoId) ||
    (Array.isArray(details.regionalBreakdown) && details.regionalBreakdown.length > 0)
  );
}

export async function enrichCreativeRecord(
  http: HttpEngine,
  creative: GoogleAdCreativeRecord,
  geoCode = 2840,
): Promise<CreativeEnrichmentDetails | null> {
  try {
    const rpcData = await postTransparencyRpc(http, 'LookupService/GetCreativeById', {
      '1': creative.advertiserId,
      '2': creative.creativeId,
      '5': { '1': 1, '2': 0, '3': geoCode },
    });

    let jsSource: string | undefined;
    const rawScriptUrl =
      creative.previewScriptUrl ??
      ((rpcData as Record<string, any>)?.['1']?.['5']?.[0]?.['1']?.['4'] as string | undefined);
    const scriptUrl = rawScriptUrl ? rawScriptUrl.replace(/&amp;/gi, '&') : undefined;

    if (scriptUrl && scriptUrl.startsWith('https://')) {
      const scriptHost = new URL(scriptUrl).hostname.toLowerCase();
      if (/(?:^|\.)(?:googleusercontent\.com|googlesyndication\.com|2mdn\.net|doubleclick\.net)$/i.test(scriptHost)) {
        const jsRes = await http.request({
          url: scriptUrl,
          method: 'GET',
          http2: false,
          maxRetries: 1,
        });
        if (jsRes.statusCode === 200) {
          jsSource = jsRes.text;
        }
      }
    }

    const parsed = parseCreativeDetailResponse(rpcData, jsSource);
    return hasMeaningfulEnrichment(parsed) ? parsed : null;
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}

/**
 * Scrapes Google Ads Transparency creatives for a domain, advertiser ID (`AR...`), or advertiser name.
 */
export async function scrapeGoogleAdsForTarget(
  target: {
    query: string;
    type: 'domain' | 'advertiserId' | 'advertiserName';
  },
  options: ScrapeAdsOptions,
): Promise<GoogleAdCreativeRecord[]> {
  const {
    http,
    billing,
    region = 'US',
    adFormat = 'ALL',
    maxAds = 20,
    enrichDetails = false,
    excludeCreativeKeys,
    isAborting,
  } = options;

  const affordableAds = billing ? billing.estimateMaxAffordableItems('ad-scraped') : Infinity;
  const affordableEnriched =
    enrichDetails && billing
      ? billing.estimateMaxAffordableBundle({ 'ad-scraped': 1, 'ad-detail-enriched': 1 })
      : enrichDetails
        ? Infinity
        : 0;
  // When enrichDetails is requested and affordable, cap fetching to the combined $0.005/ad budget
  // so we never waste RPCs or leak unpaid enrichment.
  const effectiveMaxAds = Math.min(
    maxAds,
    enrichDetails && affordableEnriched > 0 ? affordableEnriched : affordableAds,
  );
  if (effectiveMaxAds <= 0) return [];
  let enrichSlotsRemaining = affordableEnriched;

  const normalizedRegion = region.trim().toUpperCase();
  const geoCode =
    normalizedRegion === 'ALL' || normalizedRegion === 'ANYWHERE'
      ? undefined
      : REGION_GEO_CODES[normalizedRegion];
  if (geoCode === undefined && normalizedRegion !== 'ALL' && normalizedRegion !== 'ANYWHERE') {
    throw new Error(`Unsupported region "${region}". Use a supported country or ALL.`);
  }

  let resolvedAdvertiserId: string | undefined;
  let resolvedDomain: string | undefined;
  let knownLegalCountry: string | null = null;
  let knownVerified: boolean | null = null;

  if (target.type === 'advertiserId') {
    resolvedAdvertiserId = target.query.trim();
  } else if (target.type === 'domain') {
    // Query SearchCreatives directly with domain filter (cuts RPC burst in half & avoids 429!)
    resolvedDomain = normalizeDomain(target.query);
    if (!resolvedDomain) return [];
  } else {
    const suggestions = await lookupAdvertisersByQuery(http, target.query);
    // Pick suggestion with highest estimated ad volume or first verified match
    const best = [...suggestions].sort(
      (a, b) => (b.estimatedAdsMax ?? 0) - (a.estimatedAdsMax ?? 0),
    )[0];
    if (!best) {
      return [];
    }
    resolvedAdvertiserId = best.advertiserId;
    knownLegalCountry = best.legalCountry;
    knownVerified = best.verified;
  }

  const results: GoogleAdCreativeRecord[] = [];
  const seenCreatives = new Set<string>();
  const seenTokens = new Set<string>();
  let pageToken: string | null = null;

  while (results.length < effectiveMaxAds) {
    if (isAborting?.() || billing?.isBudgetExhausted()) break;

    const remaining = effectiveMaxAds - results.length;
    const pageSize = Math.min(40, Math.max(10, remaining));

    const filterSpec: Record<string, unknown> = {};
    if (adFormat !== 'ALL' && FORMAT_NAME_TO_CODE[adFormat]) {
      filterSpec['4'] = FORMAT_NAME_TO_CODE[adFormat];
    }
    if (geoCode !== undefined) {
      filterSpec['8'] = [geoCode];
    }
    if (resolvedAdvertiserId) {
      filterSpec['13'] = { '1': [resolvedAdvertiserId] };
    } else if (resolvedDomain) {
      filterSpec['12'] = { '1': resolvedDomain, '2': true };
    }

    const reqPayload: Record<string, unknown> = {
      '2': pageSize,
      '3': filterSpec,
      '7': { '1': 1, '2': 0, '3': geoCode ?? 2840 },
    };
    if (pageToken) {
      reqPayload['4'] = pageToken;
    }

    const rpcData = await postTransparencyRpc(http, 'SearchService/SearchCreatives', reqPayload);
    const parsed = parseSearchCreativesResponse(rpcData, {
      searchQuery: target.query,
      searchType: target.type,
      targetRegion: normalizedRegion,
      knownLegalCountry,
      knownVerified,
    });

    if (parsed.creatives.length === 0) break;

    const sizeBeforePage = seenCreatives.size;
    const pageCandidates: GoogleAdCreativeRecord[] = [];
    for (const creative of parsed.creatives) {
      if (results.length + pageCandidates.length >= effectiveMaxAds || isAborting?.() || billing?.isBudgetExhausted()) {
        break;
      }
      const id = `${creative.advertiserId}/${creative.creativeId}`;
      if (seenCreatives.has(id)) continue;
      seenCreatives.add(id);
      if (excludeCreativeKeys?.has(id)) continue;
      pageCandidates.push(creative);
    }

    if (enrichDetails && enrichSlotsRemaining > 0 && pageCandidates.length > 0) {
      const ENRICH_WAVE_SIZE = 3;
      const toEnrich = pageCandidates.slice(0, enrichSlotsRemaining);
      for (let i = 0; i < toEnrich.length; i += ENRICH_WAVE_SIZE) {
        if (isAborting?.() || billing?.isBudgetExhausted() || enrichSlotsRemaining <= 0) break;
        const wave = toEnrich.slice(i, i + Math.min(ENRICH_WAVE_SIZE, enrichSlotsRemaining));
        const waveDetails = await Promise.all(
          wave.map((creative) => enrichCreativeRecord(http, creative, geoCode ?? 2840)),
        );
        for (let j = 0; j < wave.length; j++) {
          const details = waveDetails[j];
          const creative = wave[j]!;
          if (details && enrichSlotsRemaining > 0) {
            enrichSlotsRemaining -= 1;
            creative.enrichedDetails = details;
            if (details.landingPageUrl) {
              creative.landingPageUrl = details.landingPageUrl;
              if (!creative.domain) {
                creative.domain = normalizeDomain(details.landingPageUrl) || null;
              }
            }
          }
        }
      }
    }

    for (const creative of pageCandidates) {
      results.push(creative);
    }

    if (seenCreatives.size === sizeBeforePage || !parsed.nextPageToken || seenTokens.has(parsed.nextPageToken)) break;
    seenTokens.add(parsed.nextPageToken);
    pageToken = parsed.nextPageToken;
  }

  return results;
}
