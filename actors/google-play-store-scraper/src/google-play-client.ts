import { analyzeReviewSentiment, type HttpEngine, type ReviewSentiment } from '@factory/actor-core';

export interface GooglePlayAppRecord {
  [key: string]: unknown;
  recordType: 'app';
  appId: string;
  title: string;
  developer: string;
  genre: string;
  rating: number | null;
  ratingCount: number;
  reviewCount: number;
  installs: string | null;
  priceText: string | null;
  updatedAt: string | null;
  iconUrl: string | null;
  description: string;
  playStoreUrl: string;
  country: string;
  language: string;
  scrapedAt: string;
}

export interface GooglePlayReviewRecord {
  [key: string]: unknown;
  recordType: 'review';
  appId: string;
  reviewId: string;
  author: string;
  rating: number;
  content: string;
  thumbsUpCount: number;
  appVersion: string;
  sentiment: ReviewSentiment;
  sentimentScore: number;
  painPointTags: string[];
  developerReplyText: string | null;
  developerReplyAt: string | null;
  updatedAt: string | null;
  country: string;
  language: string;
  scrapedAt: string;
}

const ANDROID_PACKAGE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/;

export function extractGooglePlayAppId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    ANDROID_PACKAGE_ID_RE.test(trimmed) &&
    !/^(?:www\.)?play\.google\.com$/i.test(trimmed)
  ) {
    return trimmed;
  }
  if (/^market:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const id = u.searchParams.get('id')?.trim();
      if (id && ANDROID_PACKAGE_ID_RE.test(id)) return id;
    } catch {
      return null;
    }
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    if (/(?:^|\.)play\.google\.com$/i.test(u.hostname)) {
      const id = u.searchParams.get('id')?.trim();
      if (id && ANDROID_PACKAGE_ID_RE.test(id)) {
        return id;
      }
    }
  } catch {
    // Invalid URL
  }
  return null;
}

function decodePlayHtml(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, dec: string) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePlayCountry(country: string): string {
  const up = country.trim().toUpperCase();
  return up === 'UK' ? 'GB' : up;
}

function unixSecondsToIso(sec: unknown): string | null {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return null;
  const date = new Date(n * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function extractWizDetailNode(html: string): any[] | null {
  const parseBlock = (block: string): any[] | null => {
    const m =
      block.match(/data:([\s\S]*?),\s*sideChannel:/) ??
      block.match(/sideChannel:\s*\{[\s\S]*?\},\s*data:([\s\S]*?)\}\);/);
    if (!m?.[1]) return null;
    try {
      const arr = JSON.parse(m[1]);
      const candidate = arr?.[1]?.[2];
      if (Array.isArray(candidate) && typeof candidate?.[0]?.[0] === 'string' && candidate[0][0].trim().length > 0) {
        return candidate;
      }
    } catch {
      // Ignore malformed AF_initDataCallback block
    }
    return null;
  };

  // Fast path: historical Wiz ds:5 payload
  const ds5Match = html.match(/AF_initDataCallback\(\{key:\s*['"]ds:5['"][\s\S]*?\}\);\s*(?:<\/script>|$)/);
  if (ds5Match) {
    const direct = parseBlock(ds5Match[0]);
    if (direct) return direct;
  }

  // Dynamic fallback: scan all AF_initDataCallback blocks in case Google shifts Wiz key numbers
  for (const match of html.matchAll(/AF_initDataCallback\(\{[\s\S]*?\}\);\s*(?:<\/script>|$)/g)) {
    const node = parseBlock(match[0]);
    if (
      node &&
      (typeof node?.[68]?.[0] === 'string' ||
        typeof node?.[51]?.[0]?.[1] === 'number' ||
        typeof node?.[72]?.[0]?.[1] === 'string')
    ) {
      return node;
    }
  }
  return null;
}

function parseJsonLdSoftwareApp(
  html: string,
  appId: string,
  cc: string,
  language: string,
): GooglePlayAppRecord | null {
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = (m[1] ?? '').trim();
    if (!raw || raw.length > 300_000) continue;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        if (!/SoftwareApplication/i.test(String(node?.['@type'] ?? ''))) continue;
        const title = typeof node?.name === 'string' ? decodePlayHtml(node.name) : '';
        if (!title) continue;
        const rawRating = Number(node?.aggregateRating?.ratingValue);
        const rating = Number.isFinite(rawRating) && rawRating > 0 ? Math.round(rawRating * 100) / 100 : null;
        const ratingCount = Math.max(0, Math.trunc(Number(node?.aggregateRating?.ratingCount ?? 0) || 0));
        const offer = Array.isArray(node?.offers) ? node.offers[0] : node?.offers;
        const priceNum = offer?.price !== undefined ? Number(offer.price) : NaN;
        const priceText =
          Number.isFinite(priceNum)
            ? priceNum === 0
              ? 'Free'
              : `${offer?.priceCurrency ?? ''} ${priceNum}`.trim()
            : null;
        return {
          recordType: 'app',
          appId,
          title,
          developer: typeof node?.author?.name === 'string' ? decodePlayHtml(node.author.name) : '',
          genre: typeof node?.applicationCategory === 'string' ? decodePlayHtml(node.applicationCategory) : '',
          rating,
          ratingCount,
          reviewCount: 0,
          installs: null,
          priceText,
          updatedAt: null,
          iconUrl: typeof node?.image === 'string' ? node.image : null,
          description: typeof node?.description === 'string' ? decodePlayHtml(node.description).slice(0, 1500) : '',
          playStoreUrl: `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}&hl=${encodeURIComponent(language)}&gl=${encodeURIComponent(cc)}`,
          country: cc,
          language,
          scrapedAt: new Date().toISOString(),
        };
      }
    } catch {
      // Ignore invalid JSON-LD
    }
  }
  return null;
}

export function parseGooglePlayDetailHtml(
  html: string,
  appId: string,
  country: string,
  language: string,
): GooglePlayAppRecord | null {
  const cc = normalizePlayCountry(country);
  const a = extractWizDetailNode(html);
  if (!a) {
    return parseJsonLdSoftwareApp(html, appId, cc, language);
  }

  const title = typeof a?.[0]?.[0] === 'string' ? a[0][0].trim() : '';
  if (!title) return parseJsonLdSoftwareApp(html, appId, cc, language);

  const rawScore = Number(a?.[51]?.[0]?.[1]);
  const rating = Number.isFinite(rawScore) && rawScore > 0 ? Math.round(rawScore * 100) / 100 : null;
  const ratingCount = Math.max(0, Math.trunc(Number(a?.[51]?.[2]?.[1] ?? 0) || 0));
  const reviewCount = Math.max(0, Math.trunc(Number(a?.[51]?.[3]?.[1] ?? 0) || 0));
  const developer = typeof a?.[68]?.[0] === 'string' ? a[68][0].trim() : '';
  const genre = typeof a?.[79]?.[0]?.[0]?.[0] === 'string' ? a[79][0][0][0].trim() : '';
  const installs =
    typeof a?.[12]?.[9]?.[0] === 'string' && a[12][9][0].trim()
      ? a[12][9][0].trim()
      : typeof a?.[13]?.[0] === 'string' && a[13][0].trim()
        ? a[13][0].trim()
        : null;
  const updatedAt =
    typeof a?.[145]?.[0]?.[0] === 'string' && a[145][0][0].trim()
      ? a[145][0][0].trim()
      : unixSecondsToIso(a?.[145]?.[0]?.[1]?.[0]);
  const iconUrl = typeof a?.[95]?.[0]?.[3]?.[2] === 'string' ? a[95][0][3][2] : null;
  const descRaw = typeof a?.[72]?.[0]?.[1] === 'string' ? a[72][0][1] : '';
  const description = decodePlayHtml(descRaw).slice(0, 1500);
  const priceText = typeof a?.[57]?.[0]?.[0]?.[0]?.[0]?.[1]?.[0]?.[2] === 'string'
    ? a[57][0][0][0][0][1][0][2]
    : null;

  return {
    recordType: 'app',
    appId,
    title,
    developer,
    genre,
    rating,
    ratingCount,
    reviewCount,
    installs,
    priceText,
    updatedAt,
    iconUrl,
    description,
    playStoreUrl: `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}&hl=${encodeURIComponent(language)}&gl=${encodeURIComponent(cc)}`,
    country: cc,
    language,
    scrapedAt: new Date().toISOString(),
  };
}

export function parseGooglePlayReviewsBatchResponse(
  rawText: string,
  appId: string,
  country: string,
  language: string,
): { reviews: GooglePlayReviewRecord[]; nextToken: string | null } {
  const lines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('[['));

  for (const line of lines) {
    try {
      const outer = JSON.parse(line);
      const rpcEntry = Array.isArray(outer)
        ? outer.find(
            (x: any) =>
              Array.isArray(x) &&
              x[0] === 'wrb.fr' &&
              (x[1] === 'oCPfdb' || typeof x[1] !== 'string') &&
              typeof x[2] === 'string',
          )
        : null;
      if (!rpcEntry) continue;

      const inner = JSON.parse(rpcEntry[2]);
      const rawReviews = Array.isArray(inner?.[0]) ? inner[0] : [];
      const nextToken =
        typeof inner?.[1]?.[1] === 'string' && inner[1][1].length > 0 ? inner[1][1] : null;
      const nowIso = new Date().toISOString();

      const reviews: GooglePlayReviewRecord[] = [];
      for (const r of rawReviews) {
        if (!Array.isArray(r)) continue;
        const reviewId = typeof r[0] === 'string' ? r[0].trim() : '';
        const author =
          typeof r[1]?.[0] === 'string' && r[1][0].trim() ? r[1][0].trim() : 'Google Play User';
        const rating = Number(r[2]);
        const content = typeof r[4] === 'string' ? r[4].trim() : '';
        if (!reviewId || !content || !Number.isFinite(rating) || rating < 1 || rating > 5) continue;

        const updatedAt = unixSecondsToIso(r[5]?.[0]);
        const thumbsUpCount = Math.max(0, Math.trunc(Number(r[6] ?? 0) || 0));
        const replyBlock = Array.isArray(r[7]) ? r[7] : null;
        const developerReplyText =
          typeof replyBlock?.[1] === 'string' && replyBlock[1].trim()
            ? replyBlock[1].trim()
            : null;
        const developerReplyAt = unixSecondsToIso(replyBlock?.[2]?.[0]);
        const appVersion = typeof r[10] === 'string' ? r[10].trim() : '';

        const nlp = analyzeReviewSentiment(content, rating);

        reviews.push({
          recordType: 'review',
          appId,
          reviewId,
          author,
          rating,
          content,
          thumbsUpCount,
          appVersion,
          sentiment: nlp.sentiment,
          sentimentScore: nlp.sentimentScore,
          painPointTags: nlp.painPointTags,
          developerReplyText,
          developerReplyAt,
          updatedAt,
          country: normalizePlayCountry(country),
          language,
          scrapedAt: nowIso,
        });
      }

      return { reviews, nextToken };
    } catch {
      // Try next line
    }
  }

  return { reviews: [], nextToken: null };
}

export async function fetchGooglePlayAppDetails(
  http: HttpEngine,
  params: { appId: string; country: string; language: string },
): Promise<GooglePlayAppRecord | null> {
  const cc = normalizePlayCountry(params.country);
  const res = await http.request({
    url: 'https://play.google.com/store/apps/details',
    searchParams: {
      id: params.appId,
      hl: params.language,
      gl: cc,
    },
    http2: false,
    maxRetries: 2,
  });
  if (res.statusCode !== 200 || !res.text) return null;
  return parseGooglePlayDetailHtml(res.text, params.appId, cc, params.language);
}

export async function searchGooglePlayAppIds(
  http: HttpEngine,
  params: { term: string; country: string; language: string; limit: number },
): Promise<string[]> {
  const cleanTerm = params.term.trim();
  if (!cleanTerm || params.limit <= 0) return [];
  const cc = normalizePlayCountry(params.country);
  const res = await http.request({
    url: 'https://play.google.com/store/search',
    searchParams: {
      q: cleanTerm,
      c: 'apps',
      hl: params.language,
      gl: cc,
    },
    http2: false,
    maxRetries: 2,
  });
  if (res.statusCode !== 200 || !res.text) return [];
  const ids = new Set<string>();
  for (const m of res.text.matchAll(/\/store\/apps\/details\?id=([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+)/g)) {
    if (m[1]) ids.add(m[1]);
    if (ids.size >= params.limit) break;
  }
  return Array.from(ids);
}

export async function fetchGooglePlayReviews(
  http: HttpEngine,
  params: {
    appId: string;
    country: string;
    language: string;
    maxReviews: number;
    sortBy?: 'newest' | 'relevant';
    minRating?: number;
    maxRating?: number;
    onlyWithPainPoints?: boolean;
    shouldStop?: () => boolean;
  },
): Promise<GooglePlayReviewRecord[]> {
  if (params.maxReviews <= 0) return [];
  const collected: GooglePlayReviewRecord[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  const sortCode = params.sortBy === 'relevant' ? 1 : 2; // 2 = Newest, 1 = Most Relevant
  const hasFilters = Boolean(
    params.minRating !== undefined || params.maxRating !== undefined || params.onlyWithPainPoints,
  );
  let nextToken: string | null = null;
  const maxPages = hasFilters
    ? Math.min(60, Math.max(12, Math.ceil((params.maxReviews * 8) / 100) + 4))
    : Math.min(60, Math.ceil(params.maxReviews / 35) + 3);

  for (let page = 0; page < maxPages; page++) {
    if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
    const pageSize = hasFilters
      ? 150
      : Math.min(150, Math.max(40, params.maxReviews - collected.length));
    const rpcPayload = JSON.stringify([
      null,
      [2, sortCode, [pageSize, null, nextToken], null, []],
      [params.appId, 7],
    ]);
    const fReq = JSON.stringify([[['oCPfdb', rpcPayload, null, 'generic']]]);

    const cc = normalizePlayCountry(params.country);
    const res = await http.request({
      url: 'https://play.google.com/_/PlayStoreUi/data/batchexecute',
      method: 'POST',
      searchParams: {
        rpcids: 'oCPfdb',
        hl: params.language,
        gl: cc,
      },
      form: { 'f.req': fReq },
      http2: false,
      maxRetries: 2,
    });

    if (res.statusCode !== 200 || !res.text) break;
    const parsed = parseGooglePlayReviewsBatchResponse(
      res.text,
      params.appId,
      cc,
      params.language,
    );
    if (parsed.reviews.length === 0) break;

    const seenBeforePage = seenIds.size;
    for (const rev of parsed.reviews) {
      if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
      if (seenIds.has(rev.reviewId)) continue;
      seenIds.add(rev.reviewId);
      if (params.minRating !== undefined && rev.rating < params.minRating) continue;
      if (params.maxRating !== undefined && rev.rating > params.maxRating) continue;
      if (params.onlyWithPainPoints && rev.painPointTags.length === 0) continue;
      collected.push(rev);
    }

    if (
      seenIds.size === seenBeforePage ||
      !parsed.nextToken ||
      seenTokens.has(parsed.nextToken)
    ) {
      break;
    }
    seenTokens.add(parsed.nextToken);
    nextToken = parsed.nextToken;
  }

  return collected;
}
