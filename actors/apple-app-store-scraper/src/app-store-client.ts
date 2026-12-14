import { analyzeReviewSentiment, type HttpEngine, type ReviewSentiment } from '@factory/actor-core';

export interface AppStoreAppRecord {
  [key: string]: unknown;
  recordType: 'app';
  appId: string;
  bundleId: string;
  name: string;
  developer: string;
  developerId: string | null;
  country: string;
  primaryGenre: string;
  genres: string[];
  price: number;
  formattedPrice: string;
  currency: string;
  averageRating: number | null;
  ratingCount: number;
  version: string;
  releaseDate: string | null;
  currentVersionReleaseDate: string | null;
  minimumOsVersion: string | null;
  contentRating: string | null;
  fileSizeMb: number | null;
  appStoreUrl: string;
  iconUrl: string | null;
  description: string;
  releaseNotes: string | null;
  scrapedAt: string;
}

export interface AppStoreReviewRecord {
  [key: string]: unknown;
  recordType: 'review';
  appId: string;
  country: string;
  reviewId: string;
  author: string;
  rating: number;
  title: string;
  content: string;
  appVersion: string;
  voteCount: number;
  voteSum: number;
  sentiment: ReviewSentiment;
  sentimentScore: number;
  painPointTags: string[];
  updatedAt: string | null;
  reviewUrl: string | null;
  scrapedAt: string;
}

/**
 * Extracts numeric Apple App Store ID from URL (`https://apps.apple.com/us/app/instagram/id389801252`),
 * prefixed ID (`id389801252`), or bare numeric string (`389801252`).
 * Rejects non-Apple URLs so unrelated `?id=123456` links are never misclassified.
 */
export function extractAppStoreId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const bareMatch = trimmed.match(/^(?:id)?(\d{5,15})$/i);
  if (bareMatch?.[1]) return bareMatch[1];

  const looksLikeUrl =
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ||
    /^(?:www\.)?(?:apps|itunes)\.apple\.com\//i.test(trimmed);

  if (looksLikeUrl) {
    try {
      const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
        ? trimmed.replace(/^itms(?:-apps)?:\/\//i, 'https://')
        : `https://${trimmed}`;
      const url = new URL(normalized);
      if (!/(?:^|\.)apple\.com$/i.test(url.hostname)) return null;
      // Exclude developer/artist profile URLs (/developer/.../id12345) which are not apps
      if (/\/developer\//i.test(url.pathname)) return null;
      const pathMatch = url.pathname.match(/\/id(\d{5,15})(?:\/|$)/i);
      if (pathMatch?.[1]) return pathMatch[1];
      const queryId = url.searchParams.get('id')?.trim();
      if (queryId && /^(?:id)?(\d{5,15})$/i.test(queryId)) {
        return queryId.replace(/^id/i, '');
      }
      return null;
    } catch {
      return null;
    }
  }

  return null;
}

function normalizeAppleCountry(country: string): string {
  const lower = country.trim().toLowerCase();
  return lower === 'uk' ? 'gb' : lower;
}

const APPLE_NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
};

function decodeReviewText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (full, hex?: string, dec?: string, named?: string) => {
      if (hex !== undefined || dec !== undefined) {
        const code = hex !== undefined ? parseInt(hex, 16) : Number(dec);
        return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
          ? String.fromCodePoint(code)
          : full;
      }
      if (named) {
        const mapped = APPLE_NAMED_ENTITIES[named.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return full;
    })
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeReviewDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed;
}

export function normalizeAppStoreResult(
  raw: Record<string, any>,
  country: string,
): AppStoreAppRecord | null {
  const cc = normalizeAppleCountry(country);
  if (typeof raw?.kind === 'string' && !/software/i.test(raw.kind)) return null;
  if (typeof raw?.wrapperType === 'string' && raw.wrapperType !== 'software' && raw.wrapperType !== 'track') {
    return null;
  }
  const appId = raw?.trackId != null ? String(raw.trackId).trim() : '';
  const name = typeof raw?.trackName === 'string' ? raw.trackName.trim() : '';
  if (!/^\d+$/.test(appId) || !name) return null;

  const bytesNum = Number(raw.fileSizeBytes);
  const fileSizeMb =
    Number.isFinite(bytesNum) && bytesNum > 0
      ? Math.round((bytesNum / (1024 * 1024)) * 100) / 100
      : null;

  return {
    recordType: 'app',
    appId,
    bundleId: String(raw.bundleId ?? ''),
    name,
    developer: String(raw.artistName ?? ''),
    developerId: raw.artistId !== undefined ? String(raw.artistId) : null,
    country: cc.toUpperCase(),
    primaryGenre: String(raw.primaryGenreName ?? ''),
    genres: Array.isArray(raw.genres) ? raw.genres.map(String) : [],
    price: typeof raw.price === 'number' ? raw.price : 0,
    formattedPrice: String(raw.formattedPrice ?? (raw.price ? `$${raw.price}` : 'Free')),
    currency: String(raw.currency ?? 'USD'),
    averageRating:
      typeof raw.averageUserRating === 'number'
        ? Math.round(raw.averageUserRating * 100) / 100
        : null,
    ratingCount:
      typeof raw.userRatingCount === 'number' && Number.isFinite(raw.userRatingCount)
        ? Math.max(0, Math.round(raw.userRatingCount))
        : 0,
    version: String(raw.version ?? ''),
    releaseDate: typeof raw.releaseDate === 'string' ? raw.releaseDate : null,
    currentVersionReleaseDate:
      typeof raw.currentVersionReleaseDate === 'string' ? raw.currentVersionReleaseDate : null,
    minimumOsVersion: typeof raw.minimumOsVersion === 'string' ? raw.minimumOsVersion : null,
    contentRating: typeof raw.trackContentRating === 'string' ? raw.trackContentRating : null,
    fileSizeMb,
    appStoreUrl: String(raw.trackViewUrl ?? `https://apps.apple.com/${cc}/app/id${appId}`),
    iconUrl:
      typeof raw.artworkUrl512 === 'string' && raw.artworkUrl512
        ? raw.artworkUrl512
        : typeof raw.artworkUrl100 === 'string' && raw.artworkUrl100
          ? raw.artworkUrl100
          : null,
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    releaseNotes: typeof raw.releaseNotes === 'string' ? raw.releaseNotes.trim() : null,
    scrapedAt: new Date().toISOString(),
  };
}

export function parseAppStoreReviewsFeed(
  feedJson: unknown,
  appId: string,
  country: string,
): AppStoreReviewRecord[] {
  const entries = (feedJson as Record<string, any>)?.feed?.entry;
  const list = Array.isArray(entries) ? entries : entries ? [entries] : [];
  const reviews: AppStoreReviewRecord[] = [];
  const nowIso = new Date().toISOString();

  for (const e of list) {
    // Apple RSS sometimes includes the app metadata as entry[0] without im:rating
    const ratingRaw = e?.['im:rating']?.label;
    if (ratingRaw === undefined) continue;
    const ratingNum = Number(ratingRaw);
    const rating = Number.isFinite(ratingNum) ? Math.round(ratingNum) : NaN;
    const reviewId = String(e?.id?.label ?? '').trim();
    const contentNode = Array.isArray(e?.content)
      ? (e.content.find((c: any) => c?.attributes?.type === 'text') ?? e.content[0])
      : e?.content;
    const content = decodeReviewText(String(contentNode?.label ?? ''));
    if (!reviewId || !content || !Number.isFinite(rating) || rating < 1 || rating > 5) continue;

    const title = decodeReviewText(String(e?.title?.label ?? ''));
    const nlp = analyzeReviewSentiment(`${title} ${content}`, rating);

    const linkList = Array.isArray(e?.link) ? e.link : e?.link ? [e.link] : [];
    const linkNode = linkList.find((l: any) => l?.attributes?.rel === 'alternate') ?? linkList[0];
    const authorName = decodeReviewText(String(e?.author?.name?.label ?? '')) || 'App Store User';
    const cc = normalizeAppleCountry(country);
    reviews.push({
      recordType: 'review',
      appId,
      country: cc.toUpperCase(),
      reviewId,
      author: authorName,
      rating,
      title,
      content,
      appVersion: String(e?.['im:version']?.label ?? ''),
      voteCount: Math.trunc(Number(e?.['im:voteCount']?.label ?? 0)) || 0,
      voteSum: Math.trunc(Number(e?.['im:voteSum']?.label ?? 0)) || 0,
      sentiment: nlp.sentiment,
      sentimentScore: nlp.sentimentScore,
      painPointTags: nlp.painPointTags,
      updatedAt: normalizeReviewDate(e?.updated?.label),
      reviewUrl:
        typeof linkNode?.attributes?.href === 'string' && /^https?:\/\//i.test(linkNode.attributes.href)
          ? linkNode.attributes.href
          : null,
      scrapedAt: nowIso,
    });
  }

  return reviews;
}

export async function searchAppStoreApps(
  http: HttpEngine,
  params: { term: string; country: string; limit: number },
): Promise<AppStoreAppRecord[]> {
  const cc = normalizeAppleCountry(params.country);
  const res = await http.getJson<{ results?: Array<Record<string, any>> }>(
    'https://itunes.apple.com/search',
    {
      http2: false,
      useBrowserHeaders: false,
      searchParams: {
        term: params.term,
        country: cc,
        entity: 'software',
        limit: Math.min(200, Math.max(1, params.limit)),
      },
    },
  );
  if (res.statusCode !== 200 || !Array.isArray(res.data?.results)) {
    return [];
  }
  const seenApps = new Set<string>();
  return res.data.results
    .map((r) => normalizeAppStoreResult(r, cc))
    .filter((x): x is AppStoreAppRecord => {
      if (!x || seenApps.has(x.appId)) return false;
      seenApps.add(x.appId);
      return true;
    });
}

export async function lookupAppStoreAppById(
  http: HttpEngine,
  appId: string,
  country: string,
): Promise<AppStoreAppRecord | null> {
  const cc = normalizeAppleCountry(country);
  const res = await http.getJson<{ results?: Array<Record<string, any>> }>(
    'https://itunes.apple.com/lookup',
    {
      http2: false,
      useBrowserHeaders: false,
      searchParams: {
        id: appId,
        country: cc,
      },
    },
  );
  if (res.statusCode !== 200 || !Array.isArray(res.data?.results)) {
    return null;
  }
  for (const candidate of res.data.results) {
    const normalized = normalizeAppStoreResult(candidate, cc);
    if (normalized) return normalized;
  }
  return null;
}

export const APPLE_STOREFRONT_IDS: Record<string, string> = {
  us: '143441',
  fr: '143442',
  de: '143443',
  gb: '143444',
  uk: '143444',
  at: '143445',
  be: '143446',
  fi: '143447',
  gr: '143448',
  ie: '143449',
  it: '143450',
  lu: '143451',
  nl: '143452',
  pt: '143453',
  es: '143454',
  ca: '143455',
  se: '143456',
  no: '143457',
  dk: '143458',
  ch: '143459',
  au: '143460',
  nz: '143461',
  jp: '143462',
  hk: '143463',
  sg: '143464',
  cn: '143465',
  kr: '143466',
  in: '143467',
  mx: '143468',
  ru: '143469',
  tw: '143470',
  vn: '143471',
  za: '143472',
  my: '143473',
  ph: '143474',
  th: '143475',
  id: '143476',
  pl: '143478',
  sa: '143479',
  tr: '143480',
  ae: '143481',
  il: '143491',
  br: '143503',
  ar: '143505',
  cl: '143483',
  co: '143501',
};

export function parseMzStoreReviewsResponse(
  payload: unknown,
  appId: string,
  country: string,
): AppStoreReviewRecord[] {
  const list = (payload as Record<string, any>)?.userReviewList;
  if (!Array.isArray(list)) return [];
  const nowIso = new Date().toISOString();
  const reviews: AppStoreReviewRecord[] = [];

  const cc = normalizeAppleCountry(country);
  for (const r of list) {
    const reviewId = r?.userReviewId !== undefined ? String(r.userReviewId).trim() : '';
    const content = typeof r?.body === 'string' ? decodeReviewText(r.body) : '';
    const ratingNum = Number(r?.rating);
    const rating = Number.isFinite(ratingNum) ? Math.round(ratingNum) : NaN;
    if (!reviewId || !content || !Number.isFinite(rating) || rating < 1 || rating > 5) continue;

    const title = typeof r?.title === 'string' ? decodeReviewText(r.title) : '';
    const nlp = analyzeReviewSentiment(`${title} ${content}`, rating);

    reviews.push({
      recordType: 'review',
      appId,
      country: cc.toUpperCase(),
      reviewId,
      author: typeof r?.name === 'string' && r.name.trim() ? decodeReviewText(r.name) : 'App Store User',
      rating,
      title,
      content,
      appVersion: typeof r?.appVersion === 'string' ? r.appVersion : '',
      voteCount: Math.trunc(Number(r?.voteCount ?? 0)) || 0,
      voteSum: Math.trunc(Number(r?.voteSum ?? 0)) || 0,
      sentiment: nlp.sentiment,
      sentimentScore: nlp.sentimentScore,
      painPointTags: nlp.painPointTags,
      updatedAt: normalizeReviewDate(r?.date),
      reviewUrl:
        typeof r?.viewUsersUserReviewsUrl === 'string' && /^https?:\/\//i.test(r.viewUsersUserReviewsUrl)
          ? r.viewUsersUserReviewsUrl
          : null,
      scrapedAt: nowIso,
    });
  }

  return reviews;
}

function extractNextReviewsPageUrl(feedJson: unknown): string | null {
  const links = (feedJson as Record<string, any>)?.feed?.link;
  const linkList = Array.isArray(links) ? links : links ? [links] : [];
  if (linkList.length === 0) return null;
  const next = linkList.find((l) => l?.attributes?.rel === 'next');
  const href = typeof next?.attributes?.href === 'string' ? next.attributes.href : null;
  if (!href) return null;
  const normalized = href.replace(/\/xml(\?|$)/i, '/json$1');
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' || !/(?:^|\.)apple\.com$/i.test(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function fetchAppStoreReviews(
  http: HttpEngine,
  params: {
    appId: string;
    country: string;
    maxReviews: number;
    minRating?: number;
    maxRating?: number;
    onlyWithPainPoints?: boolean;
    sortBy?: 'mostrecent' | 'mosthelpful';
    shouldStop?: () => boolean;
  },
): Promise<AppStoreReviewRecord[]> {
  if (params.maxReviews <= 0) return [];
  const collected: AppStoreReviewRecord[] = [];
  const seenIds = new Set<string>();
  const cc = normalizeAppleCountry(params.country);
  if (!/^[a-z]{2}$/.test(cc)) return [];
  if (
    params.minRating !== undefined &&
    params.maxRating !== undefined &&
    params.minRating > params.maxRating
  ) {
    return [];
  }
  const storefrontId = APPLE_STOREFRONT_IDS[cc];
  const hasFilter =
    params.minRating !== undefined ||
    params.maxRating !== undefined ||
    Boolean(params.onlyWithPainPoints);

  // Primary engine: Apple's live MZStore JSON endpoint (real-time, deep pagination, zero RSS cache-miss bugs)
  let mzStoreResponded = false;
  if (storefrontId) {
    const sortCode = params.sortBy === 'mosthelpful' ? 1 : 4; // 4 = Most Recent, 1 = Most Helpful
    const pageSize = 100;
    const maxPages = hasFilter
      ? 25
      : Math.min(25, Math.ceil((params.maxReviews * 3) / pageSize) + 2);

    for (let page = 0; page < maxPages; page++) {
      if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
      const startIndex = page * pageSize;
      const endIndex = startIndex + pageSize;
      const url = `https://itunes.apple.com/WebObjects/MZStore.woa/wa/userReviewsRow?id=${params.appId}&displayable-kind=11&startIndex=${startIndex}&endIndex=${endIndex}&sort=${sortCode}`;

      const res = await http.getJson(url, {
        http2: false,
        useBrowserHeaders: false,
        headers: {
          'user-agent': 'iTunes/12.13 (Macintosh; OS X 14.0)',
          'x-apple-store-front': `${storefrontId},29`,
        },
        maxRetries: 2,
      });

      const rawList = (res.data as Record<string, any> | undefined)?.userReviewList;
      if (res.statusCode !== 200 || !Array.isArray(rawList)) break;
      if (rawList.length === 0) break;
      mzStoreResponded = true;

      const pageReviews = parseMzStoreReviewsResponse(res.data, params.appId, cc);
      if (pageReviews.length === 0 && rawList.length < 15) break;

      const seenBeforePage = seenIds.size;
      for (const rev of pageReviews) {
        if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
        if (seenIds.has(rev.reviewId)) continue;
        seenIds.add(rev.reviewId);
        if (params.minRating !== undefined && rev.rating < params.minRating) continue;
        if (params.maxRating !== undefined && rev.rating > params.maxRating) continue;
        if (params.onlyWithPainPoints && rev.painPointTags.length === 0) continue;
        collected.push(rev);
      }

      if (rawList.length < 15 || (pageReviews.length > 0 && seenIds.size === seenBeforePage)) {
        break;
      }
    }

    if (mzStoreResponded || collected.length > 0) {
      return collected;
    }
  }

  // Fallback for rare storefronts not in APPLE_STOREFRONT_IDS: Apple RSS feed
  const visitedUrls = new Set<string>();
  const sortByParam = params.sortBy === 'mosthelpful' ? 'mostHelpful' : 'mostRecent';
  let nextUrl: string | null =
    `https://itunes.apple.com/${cc}/rss/customerreviews/id=${params.appId}/sortBy=${sortByParam}/json`;

  for (let page = 1; page <= 10 && nextUrl; page++) {
    if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
    if (visitedUrls.has(nextUrl)) break;
    visitedUrls.add(nextUrl);

    const res = await http.getJson(nextUrl, {
      http2: false,
      useBrowserHeaders: false,
      headers: {
        'user-agent': 'iTunes/12.13 (Macintosh; OS X 14.0)',
      },
      maxRetries: 2,
    });
    if (res.statusCode !== 200 || !res.data) break;

    const pageReviews = parseAppStoreReviewsFeed(res.data, params.appId, cc);
    if (pageReviews.length === 0) break;

    const seenBeforePage = seenIds.size;
    for (const rev of pageReviews) {
      if (collected.length >= params.maxReviews || params.shouldStop?.()) break;
      if (seenIds.has(rev.reviewId)) continue;
      seenIds.add(rev.reviewId);
      if (params.minRating !== undefined && rev.rating < params.minRating) continue;
      if (params.maxRating !== undefined && rev.rating > params.maxRating) continue;
      if (params.onlyWithPainPoints && rev.painPointTags.length === 0) continue;
      collected.push(rev);
    }
    if (seenIds.size === seenBeforePage) break;

    nextUrl = extractNextReviewsPageUrl(res.data);
  }

  return collected;
}
