import { isAbortError, isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

export class LinkedInAdLibraryBlockedError extends Error {}

export interface LinkedInAdRecord {
  [key: string]: unknown;
  adId: string;
  query: string;
  queryType: 'advertiser' | 'keyword';
  advertiserName: string;
  advertiserUrl: string | null;
  promotedBy: string | null;
  paidForBy: string | null;
  adFormat: string | null;
  adCopy: string | null;
  headline: string | null;
  ctaText: string | null;
  landingUrl: string | null;
  previewImageUrl: string | null;
  impressionsRange: string | null;
  detailUrl: string;
  enriched: boolean;
  scrapedAt: string;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, num: string) => {
      const cp = hex ? parseInt(hex, 16) : Number(num);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function unwrapLinkedInRedirectUrl(rawUrl: string): string | null {
  const decoded = decodeHtml(rawUrl);
  if (!/^https?:\/\//i.test(decoded)) return null;
  try {
    const parsed = new URL(decoded);
    if (
      /(?:^|\.)linkedin\.com$/i.test(parsed.hostname) &&
      /^\/(?:redir\/redirect|safety\/go)\b/i.test(parsed.pathname)
    ) {
      const target = parsed.searchParams.get('url')?.trim();
      if (target && /^https?:\/\//i.test(target)) {
        return new URL(target).toString();
      }
    }
    if (
      /(?:^|\.)linkedin\.com$/i.test(parsed.hostname) &&
      /^\/ad-library\b/i.test(parsed.pathname)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractSearchResultCards(html: string): string[] {
  const cards: string[] = [];
  const startRe = /<li\b[^>]*search-result[^>]*>/gi;
  const starts: Array<{ index: number; endOfOpen: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(html)) !== null) {
    starts.push({ index: m.index, endOfOpen: m.index + m[0].length });
  }
  const liTagRe = /<\/?li\b[^>]*>/gi;
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!;
    const upperBound = starts[i + 1]?.index ?? html.length;
    liTagRe.lastIndex = start.endOfOpen;
    let depth = 1;
    let end = upperBound;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = liTagRe.exec(html)) !== null && tagMatch.index < upperBound) {
      if (tagMatch[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          end = tagMatch.index + tagMatch[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }
    cards.push(html.slice(start.index, end));
  }
  return cards;
}

function stripTags(html: string): string {
  return decodeHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '));
}

export function parseLinkedInAdSearchHtml(
  html: string,
  meta: { query: string; queryType: 'advertiser' | 'keyword' },
): { ads: LinkedInAdRecord[]; paginationToken: string | null } {
  const ads: LinkedInAdRecord[] = [];
  const seenIds = new Set<string>();
  const nowIso = new Date().toISOString();

  // Extract optional pagination token for LinkedIn Ad Library infinite scroll
  const tokenMatch =
    html.match(/data-pagination-token=["']([^"']+)["']/i) ??
    html.match(/paginationToken=([a-zA-Z0-9_%-]+)/);
  let paginationToken: string | null = null;
  if (tokenMatch?.[1]) {
    try { paginationToken = decodeURIComponent(decodeHtml(tokenMatch[1])); } catch { /* Invalid continuation. */ }
  }

  // LinkedIn SSR renders each ad card inside `<li ... search-result ...>...</li>` (may contain nested `<li>` carousel slides)
  const cardBlocks = extractSearchResultCards(html);

  for (const card of cardBlocks) {
    const idMatch = card.match(/\/ad-library\/detail\/(\d{6,20})/);
    const adId = idMatch?.[1];
    if (!adId || seenIds.has(adId)) continue;

    const advertiserLinkMatch = card.match(
      /href=["'](https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in|showcase)\/[^"'\s?#]+)/i,
    );
    const advertiserUrl = advertiserLinkMatch?.[1] ?? null;

    // Advertiser name appears in aria-label="View organization page for ..." or first bold heading
    const advAriaMatch = card.match(/aria-label=["']View (?:organization|member) page for ([^"']+)["']/i);
    const boldNameMatch = card.match(
      /<(div|a)\b[^>]*\bclass=["'][^"']*\bfont-bold\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i,
    );
    const promotedMatch = card.match(/Promoted by\s*<strong\b[^>]*>([\s\S]*?)<\/strong>/i);

    const advertiserName =
      (advAriaMatch?.[1] ? decodeHtml(advAriaMatch[1]) : '') ||
      (boldNameMatch?.[2] ? stripTags(boldNameMatch[2]) : '') ||
      (promotedMatch?.[1] ? stripTags(promotedMatch[1]) : '');
    if (!advertiserName) continue;
    seenIds.add(adId);

    const promotedBy = promotedMatch?.[1] ? stripTags(promotedMatch[1]) || null : null;

    const copyMatch = card.match(
      /<p\b[^>]*\bclass=["'][^"']*commentary__content[^"']*["'][^>]*>([\s\S]*?)<\/p>/i,
    );
    const adCopy = copyMatch?.[1] ? stripTags(copyMatch[1]).replace(/\s*…\s*$/, '…') || null : null;

    const headlineMatch = card.match(
      /<h2\b[^>]*>([\s\S]*?)<\/h2>|<div\b[^>]*\bclass=["'][^"']*ad-preview__headline[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    );
    const headline = headlineMatch ? stripTags(headlineMatch[1] || headlineMatch[2] || '') || null : null;

    const imgMatch =
      card.match(/class=["'][^"']*ad-preview[^"']*["'][^>]*data-delayed-url=["']([^"']+)["']/i) ??
      card.match(/data-delayed-url=["'](https?:\/\/media\.licdn\.com\/[^"']+)["']/i) ??
      card.match(/<img[^>]*src=["'](https?:\/\/media\.licdn\.com\/[^"']+)["']/i);
    const previewImageUrl = imgMatch?.[1] ? decodeHtml(imgMatch[1]) : null;

    // Strip ad copy & headline text before format detection so copy mentioning "document" or "followers" does not misclassify the creative
    const formatMarkup = card
      .replace(/<p\b[^>]*\bclass=["'][^"']*commentary__content[^"']*["'][^>]*>[\s\S]*?<\/p>/gi, ' ')
      .replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/gi, ' ')
      .replace(/<div\b[^>]*\bclass=["'][^"']*ad-preview__headline[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, ' ');

    let adFormat: string | null = 'Single Image Ad';
    if (/video_thumbnail|videocover|<video\b|video-ad/i.test(formatMarkup)) {
      adFormat = 'Video Ad';
    } else if (/carousel/i.test(formatMarkup)) {
      adFormat = 'Carousel Ad';
    } else if (/document-ad|document_ad|ad-preview--document|ssplayer|slideshare|data-document/i.test(formatMarkup)) {
      adFormat = 'Document Ad';
    } else if (/spotlight-ad|spotlight_ad|follower-ad|follower_ad|follow-company/i.test(formatMarkup)) {
      adFormat = 'Spotlight / Follower Ad';
    } else if (!previewImageUrl) {
      adFormat = 'Text / Message Ad';
    }

    const ctaMatch = card.match(
      /<(a|button)\b[^>]*\bdata-tracking-control-name=["'][^"']*cta[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i,
    );
    const ctaText = ctaMatch?.[2] ? stripTags(ctaMatch[2]) || null : null;

    const trackedLandingMatch = card.match(
      /<a\b(?=[^>]*\bdata-tracking-control-name=["'][^"']*(?:cta|preview_headline|link)[^"']*["'])[^>]*\bhref=["'](https?:\/\/[^"']+)["']/i,
    );
    let landingUrl = trackedLandingMatch?.[1] ? unwrapLinkedInRedirectUrl(trackedLandingMatch[1]) : null;
    if (!landingUrl) {
      const externalLinkMatch = card.match(
        /<a\b[^>]*\bhref=["'](https?:\/\/(?!(?:[\w-]+\.)?(?:linkedin\.com|licdn\.com)(?:[/?#]|$))[^"']+)["']/i,
      );
      if (externalLinkMatch?.[1]) {
        landingUrl = unwrapLinkedInRedirectUrl(externalLinkMatch[1]);
      }
    }

    ads.push({
      adId,
      query: meta.query,
      queryType: meta.queryType,
      advertiserName,
      advertiserUrl,
      promotedBy,
      paidForBy: null,
      adFormat,
      adCopy,
      headline,
      ctaText,
      landingUrl,
      previewImageUrl,
      impressionsRange: null,
      detailUrl: `https://www.linkedin.com/ad-library/detail/${adId}`,
      enriched: false,
      scrapedAt: nowIso,
    });
  }

  return { ads, paginationToken };
}

export function enrichAdFromDetailHtml(ad: LinkedInAdRecord, html: string): LinkedInAdRecord {
  const copyMatch = html.match(
    /<p\b[^>]*\bclass=["'][^"']*commentary__content[^"']*["'][^>]*>([\s\S]*?)<\/p>/i,
  );
  const fullCopy = copyMatch?.[1] ? stripTags(copyMatch[1]) || ad.adCopy : ad.adCopy;

  const cleanText = stripTags(
    html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '),
  );

  const paidForMatch = cleanText.match(
    /Paid for by\s+(.+?)(?:\s+About\b|\s+Total impressions|\s+Impressions|\s+Targeting|$)/i,
  );
  const paidForBy = paidForMatch?.[1]?.trim().slice(0, 120) || ad.paidForBy;

  const formatMatch = cleanText.match(
    /About the ad\s+(Video Ad|Single Image Ad|Carousel Ad|Document Ad|Text Ad|Message Ad|Conversation Ad|Event Ad|Job Ad|Spotlight Ad|Follower Ad)/i,
  );
  const adFormat = formatMatch?.[1] ?? ad.adFormat;

  const impressionsMatch = cleanText.match(
    /(?:Total impressions|Impressions)\s*[:\-]?\s*((?:[<>≤≥]\s*)?\d[\d,.]*(?:\s*[kKmMbB](?![a-zA-Z]))?(?:\s*\+|(?:\s*(?:[-–—]|to)\s*\d[\d,.]*(?:\s*[kKmMbB](?![a-zA-Z]))?))?)/i,
  );
  const impressionsRange = impressionsMatch?.[1]?.trim() || ad.impressionsRange;

  let landingUrl = ad.landingUrl;
  if (!landingUrl) {
    const detLandingMatch = html.match(
      /<a\b(?=[^>]*\bdata-tracking-control-name=["'][^"']*(?:cta|preview_headline|link)[^"']*["'])[^>]*\bhref=["'](https?:\/\/[^"']+)["']/i,
    );
    if (detLandingMatch?.[1]) {
      landingUrl = unwrapLinkedInRedirectUrl(detLandingMatch[1]);
    }
  }

  let ctaText = ad.ctaText;
  if (!ctaText) {
    const detCtaMatch = html.match(
      /<(a|button)\b[^>]*\bdata-tracking-control-name=["'][^"']*cta[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i,
    );
    if (detCtaMatch?.[2]) {
      ctaText = stripTags(detCtaMatch[2]) || null;
    }
  }

  return {
    ...ad,
    adCopy: fullCopy,
    paidForBy,
    adFormat,
    impressionsRange,
    landingUrl,
    ctaText,
    enriched: true,
  };
}

export async function scrapeLinkedInAdLibraryQuery(
  http: HttpEngine,
  params: {
    query: string;
    queryType: 'advertiser' | 'keyword';
    country: string;
    dateOption: 'last-30-days' | 'current-year' | 'last-year' | 'all-time';
    maxAds: number;
    enrichDetails: boolean;
    excludeAdIds?: Set<string>;
    shouldStop?: () => boolean;
  },
): Promise<LinkedInAdRecord[]> {
  if (params.maxAds <= 0 || params.shouldStop?.()) return [];
  const searchParams: Record<string, string> = {};
  if (params.queryType === 'advertiser') {
    searchParams.accountOwner = params.query;
  } else {
    searchParams.keyword = params.query;
  }

  const cc = params.country.trim().toUpperCase();
  if (cc && cc !== 'ALL' && cc.length === 2) {
    searchParams.countries = cc;
  }
  if (params.dateOption && params.dateOption !== 'all-time') {
    searchParams.dateOption = params.dateOption;
  }

  const collected: LinkedInAdRecord[] = [];
  const excludedIds = params.excludeAdIds;
  const querySeenIds = new Set<string>();
  const seenTokens = new Set<string>();

  const fetchSearchPage = (proxyTier?: 'direct' | 'datacenter') =>
    http.request({
      url: 'https://www.linkedin.com/ad-library/search',
      searchParams,
      http2: false,
      maxRetries: 2,
      timeoutMs: 18_000,
      ...(proxyTier ? { proxyTier } : {}),
    });

  const isBlockedLinkedInResponse = (res: Awaited<ReturnType<typeof fetchSearchPage>>): boolean =>
    res.statusCode === 999 ||
    res.statusCode === 403 ||
    res.statusCode === 429 ||
    res.statusCode >= 500 ||
    !res.text ||
    isUnusableHtmlPage(res.text, res.headers) ||
    /linkedin\.com\/(?:authwall|login|checkpoint)\b/i.test(res.url);

  let firstRes = await fetchSearchPage();
  if (isBlockedLinkedInResponse(firstRes) && firstRes.proxyTierUsed === 'direct') {
    firstRes = await fetchSearchPage('datacenter');
  }

  if (isBlockedLinkedInResponse(firstRes) || firstRes.statusCode !== 200) {
    throw new LinkedInAdLibraryBlockedError(
      `LinkedIn Ad Library blocked or returned HTTP ${firstRes.statusCode} (url=${firstRes.url})`,
    );
  }

  let parsed = parseLinkedInAdSearchHtml(firstRes.text, {
    query: params.query,
    queryType: params.queryType,
  });

  for (const ad of parsed.ads) {
    querySeenIds.add(ad.adId);
    if (collected.length >= params.maxAds) break;
    if (excludedIds?.has(ad.adId)) continue;
    collected.push(ad);
  }

  // Follow pagination if more ads are requested and LinkedIn provided a pagination token
  let nextToken = parsed.paginationToken;
  for (let page = 1; page <= 8 && nextToken && collected.length < params.maxAds; page++) {
    if (params.shouldStop?.() || seenTokens.has(nextToken)) break;
    seenTokens.add(nextToken);
    const nextRes = await http.request({
      url: 'https://www.linkedin.com/ad-library/api/searchResults',
      searchParams: {
        ...searchParams,
        paginationToken: nextToken,
        start: page * 24,
        count: 24,
      },
      http2: false,
      maxRetries: 1,
      timeoutMs: 15_000,
    });
    if (
      nextRes.statusCode !== 200 ||
      !nextRes.text ||
      isUnusableHtmlPage(nextRes.text, nextRes.headers)
    ) {
      break;
    }
    parsed = parseLinkedInAdSearchHtml(nextRes.text, {
      query: params.query,
      queryType: params.queryType,
    });
    if (parsed.ads.length === 0) break;
    let newForThisQuery = 0;
    for (const ad of parsed.ads) {
      if (querySeenIds.has(ad.adId)) continue;
      querySeenIds.add(ad.adId);
      newForThisQuery += 1;
      if (collected.length >= params.maxAds) continue;
      if (excludedIds?.has(ad.adId)) continue;
      collected.push(ad);
    }
    if (newForThisQuery === 0) break;
    nextToken = parsed.paginationToken;
  }

  if (params.enrichDetails && collected.length > 0) {
    const enrichedList: LinkedInAdRecord[] = [];
    const waveSize = 3;
    for (let i = 0; i < collected.length; i += waveSize) {
      if (params.shouldStop?.()) break;
      const batch = collected.slice(i, i + waveSize);
      const batchResults = await Promise.all(
        batch.map(async (ad) => {
          try {
            const det = await http.request({
              url: ad.detailUrl,
              http2: false,
              maxRetries: 1,
              timeoutMs: 12_000,
            });
            if (
              det.statusCode === 200 &&
              det.text &&
              !isUnusableHtmlPage(det.text, det.headers) &&
              !/linkedin\.com\/(?:authwall|login)\b/i.test(det.url) &&
              /ad-library|commentary__content|About the ad|Paid for by/i.test(det.text)
            ) {
              return enrichAdFromDetailHtml(ad, det.text);
            }
            return ad;
          } catch (err) {
            if (isAbortError(err)) throw err;
            return ad;
          }
        }),
      );
      enrichedList.push(...batchResults);
    }
    return enrichedList;
  }

  return collected;
}
