import { isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

export interface MarkdownPageRecord {
  [key: string]: unknown;
  url: string;
  canonicalUrl: string | null;
  domain: string;
  title: string;
  metaDescription: string | null;
  author: string | null;
  publishedAt: string | null;
  ogImage: string | null;
  language: string | null;
  headings: string[];
  wordCount: number;
  estimatedTokens: number;
  markdown: string;
  links: string[];
  httpStatus: number;
  scrapedAt: string;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '…')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, code: string) => {
      const n = hex ? parseInt(hex, 16) : Number(code);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/g, '&');
}

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeta(html: string, nameOrProp: string): string | null {
  const escaped = nameOrProp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(
    `<meta[^>]+(?:name|property)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i',
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${escaped}["']`,
    'i',
  );
  const m = html.match(re1) ?? html.match(re2);
  return m?.[1] ? decodeHtmlEntities(m[1]).trim() : null;
}

function selectPrimaryContentHtml(html: string): string {
  // Prefer semantic <main> or <article> container when substantial; fallback to <body>
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch?.[1] && mainMatch[1].replace(/<[^>]+>/g, '').trim().length > 250) {
    return mainMatch[1];
  }
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch?.[1] && articleMatch[1].replace(/<[^>]+>/g, '').trim().length > 250) {
    return articleMatch[1];
  }
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch?.[1] ?? html;
}

/**
 * Zero-dependency semantic HTML -> LLM-ready clean Markdown converter.
 * Strips nav/footer/aside/script/style boilerplate and preserves headings, code fences, lists, quotes, and links.
 */
export function htmlToCleanMarkdown(
  rawHtml: string,
  baseUrl: string,
  includeLinks = true,
): {
  markdown: string;
  headings: string[];
} {
  let content = selectPrimaryContentHtml(rawHtml);

  // Strip embedded media/code noise first, then layout containers using \1 backreference
  // so an inline <svg> inside <nav> or <footer> never terminates the <nav>/<footer> match prematurely!
  content = content
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|iframe|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<(nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, (block) => {
      // Keep <header> if it holds the article's primary <h1>, otherwise drop site navbar header
      return /<h1\b/i.test(block) ? block : '\n';
    });

  // Preserve <pre><code> blocks with placeholders so inline cleanup doesn't mangle indentation
  const codeBlocks: string[] = [];
  content = content.replace(
    /<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi,
    (_, codeAttrs = '', codeInner = '') => {
      const langMatch = String(codeAttrs).match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch?.[1] ?? '';
      const cleanCode = decodeHtmlEntities(
        String(codeInner).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      ).trimEnd();
      const idx = codeBlocks.length;
      codeBlocks.push(`\n\n\`\`\`${lang}\n${cleanCode}\n\`\`\`\n\n`);
      return `\n__CODE_BLOCK_${idx}__\n`;
    },
  );

  // Extract headings and convert to Markdown ATX headings
  const headings: string[] = [];
  content = content.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, levelStr, inner) => {
    const level = Math.min(6, Math.max(1, Number(levelStr)));
    const text = stripInlineTags(inner);
    if (!text) return '\n';
    if (headings.length < 40) headings.push(text);
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  });

  // Inline code, bold, italic, links
  content = content
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
      const t = stripInlineTags(inner);
      return t ? `\`${t}\`` : '';
    })
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => {
      const t = stripInlineTags(inner);
      return t ? `**${t}**` : '';
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner) => {
      const t = stripInlineTags(inner);
      return t ? `*${t}*` : '';
    })
    .replace(/<a\b[^>]*href=(?:["']([^"'#]+)["']|([^\s>"'#]+))[^>]*>([\s\S]*?)<\/a>/gi, (_, qHref, uHref, inner) => {
      const href = (qHref || uHref || '').trim();
      const label = stripInlineTags(inner);
      if (!label) return '';
      if (!includeLinks || !href || /^(?:javascript|mailto|tel):/i.test(href)) return label;
      try {
        const abs = new URL(href, baseUrl).toString();
        return `[${label}](${abs})`;
      } catch {
        return label;
      }
    });

  // Blockquotes, list items, GFM tables, paragraphs, line breaks
  content = content
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
      const t = stripInlineTags(inner);
      return t ? `\n\n> ${t}\n\n` : '\n';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
      const t = stripInlineTags(inner);
      return t ? `\n- ${t}` : '';
    })
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner) => {
      const rows = Array.from(String(tableInner).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi))
        .map((rm) =>
          Array.from(String(rm[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((cm) =>
            stripInlineTags(cm[1] ?? '').replace(/\|/g, '\\|'),
          ),
        )
        .filter((cells) => cells.length > 0);
      if (rows.length === 0) return '\n';
      const colCount = Math.max(...rows.map((r) => r.length));
      const padRow = (r: string[]) =>
        `| ${Array.from({ length: colCount }, (__, idx) => r[idx] ?? '').join(' | ')} |`;
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const lines = [padRow(rows[0]!), sep, ...rows.slice(1).map(padRow)];
      return `\n\n${lines.join('\n')}\n\n`;
    })
    .replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, inner) => {
      const cells = Array.from(String(inner).matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)).map(
        (m) => stripInlineTags(m[1] ?? '').replace(/\|/g, '\\|'),
      );
      return cells.length > 0 ? `\n| ${cells.join(' | ')} |` : '\n';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|ul|ol|table|dl|dt|dd|figure)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  let md = decodeHtmlEntities(content)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // A callback preserves literal dollar signs and blank lines in source code.
  md = md.replace(/__CODE_BLOCK_(\d+)__/g, (match, index) => codeBlocks[Number(index)] ?? match).trim();

  return { markdown: md, headings };
}

export function extractLinksFromHtml(html: string, baseUrl: string, limit = 100): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href=(?:["']([^"'#]+)["']|([^\s>"'#]+))/gi)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    if (!raw || /^(?:javascript|mailto|tel|data):/i.test(raw)) continue;
    try {
      const u = new URL(raw, baseUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        u.hash = '';
        found.add(u.toString());
        if (found.size >= limit) break;
      }
    } catch {
      // Skip invalid URL
    }
  }
  return Array.from(found);
}

const SITEMAP_LOC_RE = /<loc>\s*(?:<!\[CDATA\[\s*)?(https?:\/\/[^\s<\]]+)(?:\s*\]\]>)?\s*<\/loc>/gi;

export function parseSitemapXmlUrls(xml: string, limit = 200): string[] {
  const urls = new Set<string>();
  for (const m of xml.matchAll(SITEMAP_LOC_RE)) {
    const url = decodeHtmlEntities(m[1] ?? '').trim();
    if (url && !/\.(?:xml|gz|jpg|jpeg|png|webp|gif|svg|avif|pdf|zip)(?:[?#]|$)/i.test(url)) {
      urls.add(url);
      if (urls.size >= limit) break;
    }
  }
  return Array.from(urls);
}

export async function discoverSitemapPages(
  http: HttpEngine, seed: string, limit: number, isAborting: () => boolean,
): Promise<string[]> {
  const seedBaseDomain = new URL(seed).hostname.replace(/^www\./i, '').toLowerCase();
  const pending = new Set([seed]);
  const pages = new Set<string>();
  // Bound index traversal independently of the output limit, including cyclic and empty indexes.
  let requests = 0;
  for (const sitemap of pending) {
    if (isAborting() || requests++ >= 32 || pages.size >= limit) break;
    let res;
    try {
      res = await http.request({ url: sitemap, publicTarget: true, http2: false, maxRetries: 0, timeoutMs: 12_000 });
    } catch (error) {
      if (sitemap === seed) throw error;
      continue;
    }
    if (res.statusCode !== 200) continue;
    if (/<sitemapindex\b/i.test(res.text)) {
      for (const m of res.text.matchAll(SITEMAP_LOC_RE)) {
        if (pending.size >= 32) break;
        const childUrl = decodeHtmlEntities(m[1]!).trim();
        if (/\.gz(?:[?#]|$)/i.test(childUrl)) continue;
        try {
          if (new URL(childUrl).hostname.replace(/^www\./i, '').toLowerCase() === seedBaseDomain) {
            pending.add(childUrl);
          }
        } catch {
          // Ignore malformed child sitemap URL
        }
      }
    } else {
      for (const page of parseSitemapXmlUrls(res.text, limit)) {
        try {
          if (new URL(page).hostname.replace(/^www\./i, '').toLowerCase() !== seedBaseDomain) continue;
        } catch {
          continue;
        }
        pages.add(page);
        if (pages.size === limit) break;
      }
    }
  }
  return [...pages];
}

export async function extractMarkdownPage(
  http: HttpEngine,
  params: {
    url: string;
    maxChars: number;
    includeLinks: boolean;
  },
): Promise<MarkdownPageRecord | null> {
  const trimmed = params.url.trim();
  const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(normalizedUrl);
  } catch {
    return null;
  }

  const res = await http.request({
    publicTarget: true,
    url: parsedUrl.toString(),
    http2: false,
    maxRetries: 1,
    timeoutMs: 15_000,
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.text || res.text.trim().length < 40) {
    return null;
  }

  const finalUrl = res.url || parsedUrl.toString();
  const html = res.text;
  const contentType = String(res.headers['content-type'] ?? '').toLowerCase();

  if (contentType && !/^(?:text\/(?:html|plain|markdown)|application\/xhtml\+xml)(?:\s*;|$)/.test(contentType)) return null;

  let title = '';
  let markdown = '';
  let headings: string[] = [];
  let canonicalUrl: string | null = null;
  let metaDescription: string | null = null;
  let author: string | null = null;
  let publishedAt: string | null = null;
  let ogImage: string | null = null;
  let language: string | null = null;
  let links: string[] = [];

  if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
    markdown = html.trim();
    title = parsedUrl.hostname;
  } else {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (isUnusableHtmlPage(html, res.headers)) return null;
    title =
      (titleMatch?.[1] ? stripInlineTags(titleMatch[1]).slice(0, 200) : '') ||
      extractMeta(html, 'og:title') ||
      parsedUrl.hostname;

    const canonicalMatch = html.match(
      /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i,
    );
    if (canonicalMatch?.[1]) {
      try {
        const canonical = new URL(decodeHtmlEntities(canonicalMatch[1]), finalUrl);
        if (canonical.protocol === 'http:' || canonical.protocol === 'https:') canonicalUrl = canonical.href;
      } catch { /* An invalid optional canonical link does not invalidate the page. */ }
    }
    metaDescription =
      extractMeta(html, 'description') ?? extractMeta(html, 'og:description');
    author = extractMeta(html, 'author') ?? extractMeta(html, 'article:author');
    publishedAt =
      extractMeta(html, 'article:published_time') ??
      extractMeta(html, 'og:updated_time') ??
      extractMeta(html, 'pubdate');
    ogImage = extractMeta(html, 'og:image');
    const langMatch = html.match(/<html[^>]+lang=["']([a-zA-Z-]{2,12})["']/i);
    language = langMatch?.[1] ?? null;

    const converted = htmlToCleanMarkdown(html, finalUrl, params.includeLinks);
    markdown = converted.markdown;
    headings = converted.headings;
    if (params.includeLinks) {
      links = extractLinksFromHtml(html, finalUrl, 80);
    }
  }

  if (markdown.length < 30) {
    return null;
  }
  if (markdown.length > params.maxChars) {
    const marker = '\n\n...[truncated]';
    markdown = markdown.slice(0, params.maxChars - marker.length) + marker;
  }

  let wordCount = 0;
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(markdown)) {
    if (part.isWordLike) wordCount++;
  }
  const estimatedTokens = Math.ceil(markdown.length / 4);

  return {
    url: finalUrl,
    canonicalUrl,
    domain: new URL(finalUrl).hostname.replace(/^www\./i, '').toLowerCase(),
    title,
    metaDescription,
    author,
    publishedAt,
    ogImage,
    language,
    headings,
    wordCount,
    estimatedTokens,
    markdown,
    links,
    httpStatus: res.statusCode,
    scrapedAt: new Date().toISOString(),
  };
}
