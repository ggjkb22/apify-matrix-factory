import { isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

export interface GoogleNewsArticleRecord {
  [key: string]: unknown;
  query: string;
  guid: string;
  title: string;
  headline: string;
  publisher: string;
  publisherUrl: string | null;
  googleNewsUrl: string;
  publishedAt: string | null;
  timeWindow: string;
  country: string;
  language: string;
  summary: string;
  scrapedAt: string;
}

const COUNTRY_TO_DEFAULT_LANG: Record<string, string> = {
  US: 'en-US',
  GB: 'en-GB',
  IE: 'en-IE',
  CA: 'en-CA',
  AU: 'en-AU',
  NZ: 'en-NZ',
  ZA: 'en-ZA',
  PH: 'en-PH',
  MY: 'en-MY',
  IN: 'en-IN',
  SG: 'en-SG',
  DE: 'de',
  AT: 'de-AT',
  CH: 'de-CH',
  FR: 'fr',
  BE: 'nl-BE',
  NL: 'nl',
  ES: 'es',
  IT: 'it',
  PT: 'pt-PT',
  PL: 'pl',
  SE: 'sv',
  NO: 'no',
  DK: 'da',
  FI: 'fi',
  TR: 'tr',
  JP: 'ja',
  KR: 'ko',
  ID: 'id',
  VN: 'vi',
  TH: 'th',
  BR: 'pt-BR',
  MX: 'es-419',
  AR: 'es-419',
  CL: 'es-419',
  CO: 'es-419',
  TW: 'zh-TW',
  HK: 'zh-HK',
  CN: 'zh-CN',
};

const COUNTRY_TO_CEID_LANG: Record<string, string> = {
  TW: 'zh-Hant',
  HK: 'zh-Hant',
  CN: 'zh-Hans',
  BR: 'pt-419',
  PT: 'pt-150',
  MX: 'es-419',
  AR: 'es-419',
  CL: 'es-419',
  CO: 'es-419',
};

const NAMED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
};

function decodeSinglePassEntities(raw: string): string {
  return raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (full, hex?: string, dec?: string, named?: string) => {
    if (hex !== undefined || dec !== undefined) {
      const code = hex !== undefined ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : '\uFFFD';
    }
    if (named) {
      const mapped = NAMED_ENTITIES[named.toLowerCase()];
      if (mapped !== undefined) return mapped;
    }
    return full;
  });
}

function decodeXmlContent(raw: string): string {
  // Preserve literal text inside <![CDATA[...]]> without decoding entities inside it;
  // decode a single layer of XML/HTML entities outside CDATA blocks.
  const parts: string[] = [];
  const cdataRegex = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = cdataRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parts.push(decodeSinglePassEntities(raw.slice(lastIndex, match.index)));
    }
    parts.push(match[1] ?? '');
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    parts.push(decodeSinglePassEntities(raw.slice(lastIndex)));
  }
  return parts.join('').trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(re);
  return m?.[1] ? decodeXmlContent(m[1]) : '';
}

export function parseGoogleNewsRssXml(
  xml: string,
  meta: { query: string; country: string; language: string; timeWindow: string },
): GoogleNewsArticleRecord[] {
  if (!xml || typeof xml !== 'string') return [];
  const items: GoogleNewsArticleRecord[] = [];
  const seenGuids = new Set<string>();
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const nowIso = new Date().toISOString();
  let m: RegExpExecArray | null;

  while ((m = itemRegex.exec(xml)) !== null) {
    const block = m[1] ?? '';
    const rawTitle = extractXmlTag(block, 'title');
    const googleNewsUrl = extractXmlTag(block, 'link');
    const guid = extractXmlTag(block, 'guid') || googleNewsUrl;
    const pubDateRaw = extractXmlTag(block, 'pubDate');
    const rawDescriptionMatch = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const unescapedDescriptionHtml = rawDescriptionMatch?.[1] ? decodeXmlContent(rawDescriptionMatch[1]) : '';

    const sourceMatch = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const publisher = sourceMatch?.[2] ? decodeXmlContent(sourceMatch[2]) : '';
    const sourceUrlMatch = sourceMatch?.[1]?.match(/url=["']([^"']+)["']/i);
    const publisherUrl = sourceUrlMatch?.[1] ? decodeSinglePassEntities(sourceUrlMatch[1]).trim() : null;

    if (!rawTitle || !googleNewsUrl || seenGuids.has(guid)) continue;
    seenGuids.add(guid);

    // Split Google News "Headline - Publisher" suffix cleanly
    let headline = rawTitle;
    if (publisher && rawTitle.endsWith(` - ${publisher}`)) {
      headline = rawTitle.slice(0, -(` - ${publisher}`.length)).trim() || rawTitle;
    }

    let publishedAt: string | null = null;
    if (pubDateRaw) {
      const parsedMs = Date.parse(pubDateRaw);
      if (Number.isFinite(parsedMs)) {
        publishedAt = new Date(parsedMs).toISOString();
      }
    }

    const summary = decodeSinglePassEntities(unescapedDescriptionHtml.replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();

    items.push({
      query: meta.query,
      guid,
      title: rawTitle,
      headline,
      publisher: publisher || 'Google News Source',
      publisherUrl,
      googleNewsUrl,
      publishedAt,
      timeWindow: meta.timeWindow,
      country: meta.country.toUpperCase(),
      language: meta.language,
      summary,
      scrapedAt: nowIso,
    });
  }

  return items;
}

export async function searchGoogleNewsArticles(
  http: HttpEngine,
  params: {
    query: string;
    country?: string;
    language?: string;
    timeWindow?: 'ANY' | '1h' | '1d' | '7d' | '30d';
    maxArticles?: number;
    excludeGuids?: Set<string>;
  },
): Promise<GoogleNewsArticleRecord[]> {
  if (params.maxArticles !== undefined && params.maxArticles <= 0) return [];
  const rawCountry = (params.country || 'US').trim().toUpperCase();
  const country = rawCountry === 'UK' ? 'GB' : rawCountry;
  const language = (params.language || COUNTRY_TO_DEFAULT_LANG[country] || 'en-US').trim();
  const langBase =
    (/^zh[-_](?:tw|hk|hant)/i.test(language)
      ? 'zh-Hant'
      : /^zh/i.test(language)
        ? 'zh-Hans'
        : /^pt[-_](?:br|419)/i.test(language)
          ? 'pt-419'
          : /^pt[-_](?:pt|150)/i.test(language)
            ? 'pt-150'
            : /^es[-_]419/i.test(language)
              ? 'es-419'
              : !params.language
                ? COUNTRY_TO_CEID_LANG[country]
                : undefined) ?? language.split(/[-_]/)[0]!;
  const timeWindow = params.timeWindow ?? '7d';
  const maxArticles = Math.min(100, Math.max(1, params.maxArticles ?? 20));

  const queryWithWhen =
    timeWindow !== 'ANY' && !/\bwhen:\d+[hdmy]\b/i.test(params.query)
      ? `${params.query.trim()} when:${timeWindow}`
      : params.query.trim();

  const fetchFeed = (proxyTier?: 'direct' | 'datacenter') =>
    http.request({
      url: 'https://news.google.com/rss/search',
      method: 'GET',
      http2: false,
      useBrowserHeaders: false,
      ...(proxyTier ? { proxyTier } : {}),
      searchParams: {
        q: queryWithWhen,
        hl: language,
        gl: country,
        ceid: `${country}:${langBase}`,
      },
      headers: {
        accept: 'application/rss+xml, application/xml, text/xml, */*',
        'user-agent': 'Mozilla/5.0 (compatible; NewsReader/1.0)',
      },
    });

  let res = await fetchFeed();
  const isBlockedOrNonRss = (r: typeof res) =>
    r.statusCode !== 200 ||
    !r.text ||
    !/<(?:rss|feed)\b/i.test(r.text) ||
    isUnusableHtmlPage(r.text, r.headers);

  if (isBlockedOrNonRss(res) && res.proxyTierUsed === 'direct') {
    res = await fetchFeed('datacenter');
  }

  if (res.statusCode !== 200 || !res.text) {
    throw new Error(`Google News RSS returned HTTP ${res.statusCode}`);
  }
  if (!/<(?:rss|feed)\b/i.test(res.text) || isUnusableHtmlPage(res.text, res.headers)) {
    throw new Error('Google News RSS returned non-RSS/consent HTML instead of XML feed');
  }

  const parsed = parseGoogleNewsRssXml(res.text, {
    query: params.query.trim(),
    country,
    language,
    timeWindow,
  });

  const filtered = params.excludeGuids
    ? parsed.filter((item) => !params.excludeGuids!.has(item.guid))
    : parsed;
  return filtered.slice(0, maxArticles);
}
