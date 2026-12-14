import { isAbortError, isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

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
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, code: string) => {
      const n = hex ? parseInt(hex, 16) : Number(code);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/gi, '&');
}

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips real HTML tags while keeping decoded `<` and `>` re-escaped as `&lt;` / `&gt;`
 * so subsequent tag-stripping passes never swallow literal type generics or code examples.
 */
function stripInlineTagsKeepEscapedAngles(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseHtmlTagAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of tag.matchAll(/\b([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    const key = (m[1] ?? '').toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    if (key && !attrs.has(key)) {
      attrs.set(key, val);
    }
  }
  return attrs;
}

function extractMeta(html: string, nameOrProp: string): string | null {
  const target = nameOrProp.toLowerCase();
  for (const tagMatch of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseHtmlTagAttributes(tagMatch[0]);
    const key = (attrs.get('name') ?? attrs.get('property') ?? '').trim().toLowerCase();
    if (key === target) {
      const content = attrs.get('content');
      if (content !== undefined) {
        const clean = decodeHtmlEntities(content).trim();
        if (clean) return clean;
      }
    }
  }
  return null;
}

function extractCanonicalHref(html: string): string | null {
  for (const tagMatch of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseHtmlTagAttributes(tagMatch[0]);
    const rel = (attrs.get('rel') ?? '').trim().toLowerCase();
    if (rel.split(/\s+/).includes('canonical')) {
      const href = attrs.get('href');
      if (href && href.trim()) {
        return decodeHtmlEntities(href).trim();
      }
    }
  }
  return null;
}

function selectPrimaryContentHtml(html: string): string {
  // Prefer semantic <main> or a single <article> container when substantial; fallback to <body>
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch?.[1] && mainMatch[1].replace(/<[^>]+>/g, '').trim().length > 250) {
    return mainMatch[1];
  }
  const articleMatches = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)];
  if (
    articleMatches.length === 1 &&
    articleMatches[0]?.[1] &&
    articleMatches[0][1].replace(/<[^>]+>/g, '').trim().length > 250
  ) {
    return articleMatches[0][1];
  }
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch?.[1] ?? html;
}

function extractJsonLdArticleMeta(html: string): { author: string | null; publishedAt: string | null } {
  let author: string | null = null;
  let publishedAt: string | null = null;
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = (m[1] ?? '').trim();
    if (!raw || raw.length > 250_000) continue;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (!author && node.author) {
          const authObj = Array.isArray(node.author) ? node.author[0] : node.author;
          const authName =
            typeof authObj === 'string'
              ? authObj
              : typeof authObj?.name === 'string'
                ? authObj.name
                : '';
          if (authName.trim()) author = decodeHtmlEntities(authName).trim().slice(0, 120);
        }
        if (!publishedAt) {
          const dt =
            typeof node.datePublished === 'string'
              ? node.datePublished
              : typeof node.dateModified === 'string'
                ? node.dateModified
                : '';
          if (dt.trim()) publishedAt = dt.trim();
        }
        if (author && publishedAt) return { author, publishedAt };
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  }
  return { author, publishedAt };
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
  content = content.replace(/\u0000/g, '').replace(
    /<pre\b([^>]*)>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi,
    (_, preAttrs = '', codeAttrs = '', codeInner = '') => {
      const combinedAttrs = `${String(codeAttrs)} ${String(preAttrs)}`;
      const langMatch = combinedAttrs.match(
        /(?:language-|lang-|data-language=["']?|data-lang=["']?)([a-z0-9_+#-]+)/i,
      );
      const lang = langMatch?.[1] ?? '';
      const cleanCode = decodeHtmlEntities(
        String(codeInner).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      ).trimEnd();
      const idx = codeBlocks.length;
      codeBlocks.push(`\n\n\`\`\`${lang}\n${cleanCode}\n\`\`\`\n\n`);
      return `\n\u0000CODE_BLOCK_${idx}\u0000\n`;
    },
  );

  // Preserve inline <code> spans with placeholders BEFORE headings/links/lists/tag-stripping
  // so generics like `Promise<Record<string, any>>` are never mangled by `<[^>]+>` removal!
  const inlineCodes: string[] = [];
  content = content.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const t = stripInlineTags(String(inner));
    if (!t) return '';
    const idx = inlineCodes.length;
    inlineCodes.push(t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``);
    return `\u0000INLINE_CODE_${idx}\u0000`;
  });

  const restoreInlineCodes = (str: string) =>
    str.replace(/\u0000INLINE_CODE_(\d+)\u0000/g, (match, index) => inlineCodes[Number(index)] ?? match);

  // Extract headings and convert to Markdown ATX headings
  const headings: string[] = [];
  content = content.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, levelStr, inner) => {
    const level = Math.min(6, Math.max(1, Number(levelStr)));
    const textSafe = stripInlineTagsKeepEscapedAngles(String(inner));
    if (!textSafe) return '\n';
    const headingPlain = restoreInlineCodes(decodeHtmlEntities(textSafe)).replace(/`/g, '').trim();
    if (headingPlain && headings.length < 40) headings.push(headingPlain);
    return `\n\n${'#'.repeat(level)} ${textSafe}\n\n`;
  });

  // Bold, italic, links
  content = content
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => {
      const t = stripInlineTagsKeepEscapedAngles(String(inner));
      return t ? `**${t}**` : '';
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner) => {
      const t = stripInlineTagsKeepEscapedAngles(String(inner));
      return t ? `*${t}*` : '';
    })
    .replace(
      /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi,
      (_, dqHref, sqHref, uHref, inner) => {
        const href = decodeHtmlEntities(String(dqHref ?? sqHref ?? uHref ?? '')).trim();
        const label = stripInlineTagsKeepEscapedAngles(String(inner));
        if (!label) return '';
        if (!includeLinks || !href || href.startsWith('#') || /^(?:javascript|mailto|tel|data):/i.test(href)) {
          return label;
        }
        try {
          const u = new URL(href, baseUrl);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return label;
          return `[${label}](${u.toString()})`;
        } catch {
          return label;
        }
      },
    );

  // Blockquotes
  content = content.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const t = stripInlineTagsKeepEscapedAngles(String(inner));
    return t ? `\n\n> ${t}\n\n` : '\n';
  });

  // Iteratively convert innermost <li> elements outward so nested lists preserve hierarchy
  for (let depth = 0; depth < 6 && /<li\b/i.test(content); depth++) {
    const next = content.replace(/<li\b[^>]*>((?:(?!<li\b)[\s\S])*?)<\/li>/gi, (_, inner) => {
      const rawLines = String(inner).split('\n');
      const outLines: string[] = [];
      for (const rawLine of rawLines) {
        if (/^\s*- /.test(rawLine)) {
          outLines.push(`  ${rawLine}`);
        } else {
          const cleaned = stripInlineTagsKeepEscapedAngles(rawLine);
          if (cleaned) outLines.push(cleaned);
        }
      }
      if (outLines.length === 0) return '';
      const first = outLines[0]!;
      const rest = outLines.slice(1).map((l) => (/^\s*- /.test(l) ? l : `  ${l}`));
      return rest.length > 0 ? `\n- ${first}\n${rest.join('\n')}` : `\n- ${first}`;
    });
    if (next === content) break;
    content = next;
  }

  // GFM tables, paragraphs, line breaks
  content = content
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner) => {
      const rows = Array.from(String(tableInner).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi))
        .map((rm) =>
          Array.from(String(rm[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((cm) =>
            stripInlineTagsKeepEscapedAngles(cm[1] ?? '').replace(/\|/g, '\\|'),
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
        (m) => stripInlineTagsKeepEscapedAngles(m[1] ?? '').replace(/\|/g, '\\|'),
      );
      return cells.length > 0 ? `\n| ${cells.join(' | ')} |` : '\n';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|ul|ol|table|dl|dt|dd|figure)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  let md = decodeHtmlEntities(content)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+(?![ \t]*(?:[-*+] |\d+\. ))/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore protected inline code and fenced code blocks AFTER final tag-strip & entity decoding.
  md = restoreInlineCodes(md);
  md = md.replace(/\u0000CODE_BLOCK_(\d+)\u0000/g, (match, index) => codeBlocks[Number(index)] ?? match).trim();

  return { markdown: md, headings };
}

export function extractLinksFromHtml(html: string, baseUrl: string, limit = 100): string[] {
  const found = new Set<string>();
  const collectFrom = (fragment: string) => {
    for (const m of fragment.matchAll(/<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi)) {
      if (found.size >= limit) return;
      const raw = decodeHtmlEntities(String(m[1] ?? m[2] ?? m[3] ?? '')).trim();
      if (!raw || raw.startsWith('#') || /^(?:javascript|mailto|tel|data):/i.test(raw)) continue;
      try {
        const u = new URL(raw, baseUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          u.hash = '';
          found.add(u.toString());
        }
      } catch {
        // Skip invalid URL
      }
    }
  };
  const primary = selectPrimaryContentHtml(html).replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  collectFrom(primary);
  if (found.size < limit) {
    collectFrom(html);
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
      if (isAbortError(error)) throw error;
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
  if (!trimmed || (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed))) {
    return null;
  }
  const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(normalizedUrl);
    if (!['https:', 'http:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      return null;
    }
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
  let finalHostname = parsedUrl.hostname;
  try {
    finalHostname = new URL(finalUrl).hostname;
  } catch {
    // Keep parsedUrl.hostname fallback
  }
  const html = res.text;
  const contentType = String(res.headers['content-type'] ?? '').toLowerCase();

  if (contentType && !/^(?:text\/(?:html|plain|markdown)|application\/xhtml\+xml)(?:\s*;|$)/.test(contentType)) return null;
  if (isUnusableHtmlPage('', res.headers)) return null;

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
    title = finalHostname;
  } else {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (isUnusableHtmlPage(html, res.headers)) return null;
    title =
      (titleMatch?.[1] ? stripInlineTags(titleMatch[1]).slice(0, 200) : '') ||
      extractMeta(html, 'og:title') ||
      finalHostname;

    const canonicalHref = extractCanonicalHref(html);
    if (canonicalHref) {
      try {
        const canonical = new URL(canonicalHref, finalUrl);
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
    if (!author || !publishedAt) {
      const ldMeta = extractJsonLdArticleMeta(html);
      if (!author) author = ldMeta.author;
      if (!publishedAt) publishedAt = ldMeta.publishedAt;
    }
    ogImage = extractMeta(html, 'og:image');
    const langMatch = html.match(/<html\b[^>]*\blang=(?:"([a-zA-Z-]{2,12})"|'([a-zA-Z-]{2,12})'|([a-zA-Z-]{2,12}))/i);
    language = langMatch?.[1] ?? langMatch?.[2] ?? langMatch?.[3] ?? null;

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
    const cutLen = Math.max(0, params.maxChars - marker.length);
    let prefix = markdown.slice(0, cutLen);
    if (prefix.length > 0) {
      const lastCode = prefix.charCodeAt(prefix.length - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        prefix = prefix.slice(0, -1);
      }
    }
    markdown = prefix + marker;
  }

  let wordCount = 0;
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(markdown)) {
    if (part.isWordLike) wordCount++;
  }
  const cjkCount = (markdown.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/g) ?? []).length;
  const nonCjkLength = markdown.length - cjkCount;
  const estimatedTokens = Math.max(1, Math.ceil(nonCjkLength / 4 + cjkCount * 1.2));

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
