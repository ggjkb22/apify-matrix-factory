import type { HttpEngine } from '@factory/actor-core';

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
  CA: 'en-CA',
  AU: 'en-AU',
  IN: 'en-IN',
  SG: 'en-SG',
  DE: 'de',
  FR: 'fr',
  ES: 'es',
  IT: 'it',
  JP: 'ja',
  KR: 'ko',
  BR: 'pt-BR',
  MX: 'es-419',
  TW: 'zh-TW',
  HK: 'zh-HK',
  CN: 'zh-CN',
};

const COUNTRY_TO_CEID_LANG: Record<string, string> = {
  TW: 'zh-Hant',
  HK: 'zh-Hant',
  CN: 'zh-Hans',
};

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, decimal: string) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code) : '\uFFFD';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(re);
  return m?.[1] ? decodeEntities(m[1]) : '';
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
    const unescapedDescriptionHtml = rawDescriptionMatch?.[1] ? decodeEntities(rawDescriptionMatch[1]) : '';

    const sourceMatch = block.match(/<source\b([^>]*)>([\s\S]*?)<\/source>/i);
    const publisher = sourceMatch?.[2] ? decodeEntities(sourceMatch[2]) : '';
    const sourceUrlMatch = sourceMatch?.[1]?.match(/url="([^"]+)"/i);
    const publisherUrl = sourceUrlMatch?.[1] ? decodeEntities(sourceUrlMatch[1]) : null;

    if (!rawTitle || !googleNewsUrl || seenGuids.has(guid)) continue;
    seenGuids.add(guid);

    // Split Google News "Headline - Publisher" suffix cleanly
    let headline = rawTitle;
    if (publisher && rawTitle.endsWith(` - ${publisher}`)) {
      headline = rawTitle.slice(0, -(` - ${publisher}`.length)).trim();
    }

    let publishedAt: string | null = null;
    if (pubDateRaw) {
      const parsedMs = Date.parse(pubDateRaw);
      if (Number.isFinite(parsedMs)) {
        publishedAt = new Date(parsedMs).toISOString();
      }
    }

    const summary = decodeEntities(unescapedDescriptionHtml.replace(/<[^>]+>/g, ' '))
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
  const country = (params.country || 'US').trim().toUpperCase();
  const language = (params.language || COUNTRY_TO_DEFAULT_LANG[country] || 'en-US').trim();
  const langBase =
    COUNTRY_TO_CEID_LANG[country] ??
    (/^zh[-_](?:tw|hk|hant)/i.test(language)
      ? 'zh-Hant'
      : /^zh/i.test(language)
        ? 'zh-Hans'
        : language.split('-')[0]!);
  const timeWindow = params.timeWindow ?? '7d';
  const maxArticles = Math.min(100, Math.max(1, params.maxArticles ?? 20));

  const queryWithWhen =
    timeWindow !== 'ANY' && !/\bwhen:\d+[hdmy]\b/i.test(params.query)
      ? `${params.query.trim()} when:${timeWindow}`
      : params.query.trim();

  const res = await http.request({
    url: 'https://news.google.com/rss/search',
    method: 'GET',
    http2: false,
    useBrowserHeaders: false,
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

  if (res.statusCode !== 200 || !res.text) {
    throw new Error(`Google News RSS returned HTTP ${res.statusCode}`);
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
