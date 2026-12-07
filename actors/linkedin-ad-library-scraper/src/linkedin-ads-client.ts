import type { HttpEngine } from '@factory/actor-core';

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
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, num: string) => {
      const cp = hex ? parseInt(hex, 16) : Number(num);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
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
      /href=["'](https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in|showcase)\/[^"'\s?]+)/i,
    );
    const advertiserUrl = advertiserLinkMatch?.[1] ?? null;

    // Advertiser name appears in aria-label="View organization page for ..." or first bold heading
    const advAriaMatch = card.match(/aria-label=["']View (?:organization|member) page for ([^"']+)["']/i);
    const boldNameMatch = card.match(
      /<div[^>]*font-bold[^>]*>([\s\S]*?)<\/div>|<a[^>]*font-bold[^>]*>([\s\S]*?)<\/a>/i,
    );
    const promotedMatch = card.match(/Promoted by\s*<strong[^>]*>([\s\S]*?)<\/strong>/i);

    const advertiserName =
      (advAriaMatch?.[1] ? decodeHtml(advAriaMatch[1]) : '') ||
      (boldNameMatch ? stripTags(boldNameMatch[1] || boldNameMatch[2] || '') : '') ||
      (promotedMatch?.[1] ? stripTags(promotedMatch[1]) : '');
    if (!advertiserName) continue;
    seenIds.add(adId);

    const promotedBy = promotedMatch?.[1] ? stripTags(promotedMatch[1]) : null;

    const copyMatch = card.match(/<p[^>]*commentary__content[^>]*>([\s\S]*?)<\/p>/i);
    const adCopy = copyMatch?.[1] ? stripTags(copyMatch[1]).replace(/\s*…\s*$/, '…') : null;

    const headlineMatch = card.match(/<h2[^>]*>([\s\S]*?)<\/h2>|<div[^>]*ad-preview__headline[^>]*>([\s\S]*?)<\/div>/i);
    const headline = headlineMatch ? stripTags(headlineMatch[1] || headlineMatch[2] || '') || null : null;

    const imgMatch =
      card.match(/class=["'][^"']*ad-preview[^"']*["'][^>]*data-delayed-url=["']([^"']+)["']/i) ??
      card.match(/data-delayed-url=["'](https?:\/\/media\.licdn\.com\/[^"']+)["']/i) ??
      card.match(/<img[^>]*src=["'](https?:\/\/media\.licdn\.com\/[^"']+)["']/i);
    const previewImageUrl = imgMatch?.[1] ? decodeHtml(imgMatch[1]) : null;

    let adFormat: string | null = 'Single Image Ad';
    if (/video_thumbnail|videocover|<video\b|video-ad/i.test(card)) {
      adFormat = 'Video Ad';
    } else if (/carousel/i.test(card)) {
      adFormat = 'Carousel Ad';
    } else if (/document/i.test(card)) {
      adFormat = 'Document Ad';
    } else if (/spotlight|follower/i.test(card)) {
      adFormat = 'Spotlight / Follower Ad';
    } else if (!previewImageUrl) {
      adFormat = 'Text / Message Ad';
    }

    const ctaMatch = card.match(
      /data-tracking-control-name=["'][^"']*cta[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|button)>/i,
    );
    const ctaText = ctaMatch?.[1] ? stripTags(ctaMatch[1]) || null : null;

    const landingMatch = card.match(
      /<a\b(?=[^>]*data-tracking-control-name=["'][^"']*(?:cta|preview_headline|link)[^"']*["'])[^>]*href=["'](https?:\/\/(?!(?:www\.)?linkedin\.com\/ad-library)[^"']+)["']/i,
    );
    const landingUrl = landingMatch?.[1] ? decodeHtml(landingMatch[1]) : null;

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
  const copyMatch = html.match(/<p[^>]*commentary__content[^>]*>([\s\S]*?)<\/p>/i);
  const fullCopy = copyMatch?.[1] ? stripTags(copyMatch[1]) : ad.adCopy;

  const cleanText = stripTags(
    html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '),
  );

  const paidForMatch = cleanText.match(/Paid for by\s+(.+?)(?:\s+About\b|\s+Total impressions|\s+Impressions|\s+Targeting|$)/i);
  const paidForBy = paidForMatch?.[1]?.trim().slice(0, 120) || ad.paidForBy;

  const formatMatch = cleanText.match(/About the ad\s+(Video Ad|Single Image Ad|Carousel Ad|Document Ad|Text Ad|Message Ad|Conversation Ad|Event Ad|Job Ad|Spotlight Ad|Follower Ad)/i);
  const adFormat = formatMatch?.[1] ?? ad.adFormat;

  const impressionsMatch = cleanText.match(/(?:Total impressions|Impressions)\s*[:\-]?\s*([0-9.,<>KM\s–-]{2,32})/i);
  const impressionsRange = impressionsMatch?.[1]?.trim() || ad.impressionsRange;

  return {
    ...ad,
    adCopy: fullCopy,
    paidForBy,
    adFormat,
    impressionsRange,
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
  const seenIds = new Set<string>(params.excludeAdIds);
  const seenTokens = new Set<string>();

  const firstRes = await http.request({
    url: 'https://www.linkedin.com/ad-library/search',
    searchParams,
    http2: false,
    maxRetries: 2,
    timeoutMs: 18_000,
  });

  if (firstRes.statusCode !== 200 || !firstRes.text) {
    return [];
  }

  let parsed = parseLinkedInAdSearchHtml(firstRes.text, {
    query: params.query,
    queryType: params.queryType,
  });

  for (const ad of parsed.ads) {
    if (collected.length >= params.maxAds) break;
    if (seenIds.has(ad.adId)) continue;
    seenIds.add(ad.adId);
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
    if (nextRes.statusCode !== 200 || !nextRes.text) break;
    parsed = parseLinkedInAdSearchHtml(nextRes.text, {
      query: params.query,
      queryType: params.queryType,
    });
    if (parsed.ads.length === 0) break;
    let addedOnPage = 0;
    for (const ad of parsed.ads) {
      if (collected.length >= params.maxAds) break;
      if (seenIds.has(ad.adId)) continue;
      seenIds.add(ad.adId);
      addedOnPage += 1;
      collected.push(ad);
    }
    if (addedOnPage === 0) break;
    nextToken = parsed.paginationToken;
  }

  if (params.enrichDetails && collected.length > 0) {
    const enrichedList: LinkedInAdRecord[] = [];
    for (const ad of collected) {
      if (params.shouldStop?.()) break;
      try {
        const det = await http.request({
          url: ad.detailUrl,
          http2: false,
          maxRetries: 1,
          timeoutMs: 12_000,
        });
        if (det.statusCode === 200 && det.text) {
          enrichedList.push(enrichAdFromDetailHtml(ad, det.text));
        } else {
          enrichedList.push(ad);
        }
      } catch {
        enrichedList.push(ad);
      }
    }
    return enrichedList;
  }

  return collected;
}
