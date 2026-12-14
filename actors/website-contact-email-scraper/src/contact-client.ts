import { isAbortError, isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

export interface WebsiteContactRecord {
  [key: string]: unknown;
  domain: string;
  startUrl: string;
  companyName: string | null;
  title: string;
  metaDescription: string | null;
  primaryEmail: string | null;
  emails: string[];
  phones: string[];
  contactFormUrl: string | null;
  hasContactForm: boolean;
  linkedin: string | null;
  twitterX: string | null;
  instagram: string | null;
  facebook: string | null;
  youtube: string | null;
  tiktok: string | null;
  github: string | null;
  discord: string | null;
  techStack: string[];
  pagesCrawled: number;
  crawledUrls: string[];
  scrapedAt: string;
}

const IGNORED_EMAIL_EXTENSIONS =
  /\.(?:png|jpe?g|gif|svg|webp|avif|heic|bmp|tiff?|ico|css|js|mjs|cjs|ts|tsx|jsx|json|xml|map|wasm|woff2?|ttf|eot|mp4|webm|mp3|wav|pdf|zip|min|esm|umd)$/i;
const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'domain.com',
  'email.com',
  'test.com',
  'sentry.io',
  'sentry.wixpress.com',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'googleapis.com',
]);

const PRIORITY_SUBPAGE_RE =
  /\/(?:contact|contact-us|contactus|about|about-us|aboutus|team|company|imprint|impressum|legal|support|help|press|media|reach-us)(?:\/|$|\?)/i;

const TECH_SIGNATURES: Array<{ name: string; htmlPattern?: RegExp; headerPattern?: RegExp }> = [
  { name: 'Shopify', htmlPattern: /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i, headerPattern: /x-shopid:/i },
  { name: 'WordPress', htmlPattern: /\/wp-content\/|\/wp-includes\/|name=["']generator["'][^>]*WordPress/i },
  { name: 'WooCommerce', htmlPattern: /\/plugins\/woocommerce\/|woocommerce-layout|wc-blocks/i },
  { name: 'Webflow', htmlPattern: /assets\.website-files\.com|cdn\.prod\.website-files\.com|data-wf-site/i },
  { name: 'Next.js', htmlPattern: /__NEXT_DATA__|\/_next\/static\//i, headerPattern: /x-powered-by:\s*next\.js/i },
  { name: 'Wix', htmlPattern: /static\.wixstatic\.com|wix-thunderbolt/i, headerPattern: /x-wix-/i },
  { name: 'Squarespace', htmlPattern: /static1\.squarespace\.com|images\.squarespace-cdn\.com|Static\.SQUARESPACE_CONTEXT/i },
  { name: 'Framer', htmlPattern: /framerusercontent\.com|data-framer-hydrate|data-framer-appear-id/i },
  { name: 'Ghost', htmlPattern: /name=["']generator["'][^>]*Ghost|\/ghost\/api\//i },
  { name: 'Magento', htmlPattern: /\/static\/version\d+\/frontend\/|Magento_/i },
  { name: 'BigCommerce', htmlPattern: /cdn\d+\.bigcommerce\.com|stencil-utils/i },
  { name: 'PrestaShop', htmlPattern: /var\s+prestashop\s*=|name=["']generator["'][^>]*PrestaShop/i },
  { name: 'HubSpot', htmlPattern: /js\.hs-scripts\.com|js\.hs-analytics\.net|hsforms\.net|hbspt\.forms/i },
  { name: 'Salesforce', htmlPattern: /pardot\.com|sfdcstatic\.com|salesforce\.com\/servlet/i },
  { name: 'Marketo', htmlPattern: /munchkin\.marketo\.net|mktoForms2/i },
  { name: 'Mailchimp', htmlPattern: /chimpstatic\.com|list-manage\.com\/subscribe/i },
  { name: 'ActiveCampaign', htmlPattern: /trackcmp\.net|activehosted\.com/i },
  { name: 'Stripe', htmlPattern: /js\.stripe\.com|checkout\.stripe\.com/i },
  { name: 'Intercom', htmlPattern: /widget\.intercom\.io|intercomcdn\.com|window\.intercomSettings/i },
  { name: 'Zendesk', htmlPattern: /static\.zdassets\.com|ekr\.zdassets\.com/i },
  { name: 'Crisp', htmlPattern: /client\.crisp\.chat|CRISP_WEBSITE_ID/i },
  { name: 'Drift', htmlPattern: /js\.driftt\.com|drift\.load/i },
  { name: 'Google Analytics / GTM', htmlPattern: /googletagmanager\.com|google-analytics\.com|gtag\(/i },
  { name: 'Meta Pixel', htmlPattern: /connect\.facebook\.net\/[^"'\s<>]{1,120}\/fbevents\.js|fbq\(/i },
  { name: 'Klaviyo', htmlPattern: /static\.klaviyo\.com|_learnq\.push/i },
  { name: 'PostHog', htmlPattern: /app\.posthog\.com|us\.i\.posthog\.com|posthog\.init/i },
  { name: 'Mixpanel', htmlPattern: /cdn\.mxpnl\.com|mixpanel\.init/i },
  { name: 'Amplitude', htmlPattern: /cdn\.amplitude\.com|amplitude\.getInstance/i },
  { name: 'Sentry', htmlPattern: /browser\.sentry-cdn\.com|sentry\.io\/api/i },
  { name: 'Cloudflare', htmlPattern: /challenges\.cloudflare\.com|cloudflareinsights\.com/i, headerPattern: /server:\s*cloudflare|cf-ray:/i },
  { name: 'Vercel', htmlPattern: /vercel-insights\.com|\/_vercel\/insights/i, headerPattern: /x-vercel-id:|x-vercel-cache:/i },
  { name: 'Netlify', headerPattern: /x-nf-request-id:|server:\s*netlify/i },
  { name: 'Segment', htmlPattern: /cdn\.segment\.com\/analytics/i },
];

/**
 * Parses raw CSV, spreadsheet paste, or multi-line/comma-separated text into clean domain/URL targets.
 */
export function parseBulkDomainsText(rawText?: string): string[] {
  if (!rawText || !rawText.trim()) return [];
  const extracted: string[] = [];
  const tokens = rawText.split(/[\r\n,;\t]+/);
  for (const token of tokens) {
    const cleaned = token.replace(/^["'\s]+|["'\s]+$/g, '');
    if (!cleaned || cleaned.includes('@')) continue;
    // Skip obvious CSV header cells
    if (/^(?:domain|domains|url|urls|website|websites|company_url|site|host|hostname)$/i.test(cleaned)) {
      continue;
    }
    if (/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#][^\s"']*)?$/i.test(cleaned)) {
      extracted.push(cleaned);
    }
  }
  return extracted;
}

function extractMetaContent(
  html: string,
  attrName: 'name' | 'property',
  attrValue: string,
): string | null {
  const targetLower = attrValue.toLowerCase();
  for (const tagMatch of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    let matchedKey = false;
    let contentVal: string | null = null;
    for (const attr of tag.matchAll(/\b([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      const key = (attr[1] ?? '').toLowerCase();
      const val = attr[2] ?? attr[3] ?? attr[4] ?? '';
      if (key === attrName && val.trim().toLowerCase() === targetLower) {
        matchedKey = true;
      } else if (key === 'content') {
        contentVal = val;
      }
    }
    if (matchedKey && contentVal && contentVal.trim()) {
      return decodeBasicEntities(contentVal);
    }
  }
  return null;
}

export function extractCompanyNameFromHtml(html: string): string | null {
  // 1. JSON-LD Organization / Corporation / LocalBusiness / WebSite name
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = (m[1] ?? '').trim();
    if (!raw || raw.length > 200_000) continue;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        const typeVal = String(node?.['@type'] ?? '');
        if (/(?:Organization|Corporation|LocalBusiness|Company|Brand|WebSite)/i.test(typeVal)) {
          const name = typeof node?.name === 'string' ? decodeBasicEntities(node.name).slice(0, 120) : '';
          if (name.length >= 2) return name;
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }

  // 2. OpenGraph og:site_name
  const ogSite = extractMetaContent(html, 'property', 'og:site_name');
  if (ogSite) {
    const clean = ogSite.slice(0, 120);
    if (clean.length >= 2) return clean;
  }

  return null;
}

export function normalizeTargetUrl(raw: string): { url: string; origin: string; domain: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    if (!['https:', 'http:'].includes(u.protocol)) return null;
    if (u.username || u.password || !u.hostname.includes('.')) return null;
    return {
      url: u.toString(),
      origin: `${u.protocol}//${u.host}`,
      domain: u.hostname.replace(/^www\./i, '').toLowerCase(),
    };
  } catch {
    return null;
  }
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string, dec: string) => {
      const cp = hex ? parseInt(hex, 16) : Number(dec);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeContactLink(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return ''; }
}

function decodeCloudflareEmail(hex: string): string {
  if (!/^[0-9a-fA-F]{6,256}$/.test(hex) || hex.length % 2 !== 0) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return (
    out
      .trim()
      .replace(/^mailto:/i, '')
      .split(/[?#]/)[0]
      ?.trim()
      .toLowerCase() ?? ''
  );
}

export function extractEmailsFromHtml(html: string): string[] {
  const found = new Set<string>();

  // 1. Explicit mailto: links (highest confidence)
  for (const m of html.matchAll(/mailto:([^"'?\s<>]+)/gi)) {
    const raw = decodeContactLink(m[1] ?? '').trim().toLowerCase();
    for (const part of raw.split(/[,;]/)) {
      const clean = part.trim().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
      if (isValidBusinessEmail(clean)) found.add(clean);
    }
  }

  // 1b. Cloudflare Email Protection obfuscated hex attributes/links (quoted or unquoted)
  for (const m of html.matchAll(/(?:data-cfemail=["']?|\/cdn-cgi\/l\/email-protection#)([0-9a-fA-F]{6,256})/gi)) {
    const decoded = decodeCloudflareEmail(m[1] ?? '');
    if (isValidBusinessEmail(decoded)) found.add(decoded);
  }

  // 2. Visible text & inline ld+json (strip comments, executable <script>, <style>, JSON escape sequences & tags first)
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/\\u0040|&#0*64;|&#x0*40;/gi, '@')
    .replace(/&#0*46;|&#x0*2e;/gi, '.')
    .replace(/\\u00[0-9a-f]{2}/gi, ' ')
    .replace(/\\[nrtbf"\\/]/g, ' ')
    .replace(/&nbsp;|&#0*160;|&#x0*a0;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s*(?:\[at\]|\(at\))\s*/gi, '@')
    .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, '.');

  for (const m of cleaned.matchAll(/\b([a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{2,190}\.[a-zA-Z]{2,12})\b/g)) {
    const candidate = (m[1] ?? '').toLowerCase();
    if (isValidBusinessEmail(candidate)) found.add(candidate);
  }

  return Array.from(found).sort((a, b) => rankEmail(b) - rankEmail(a));
}

function isValidBusinessEmail(email: string): boolean {
  if (!email || email.length > 120 || !email.includes('@')) return false;
  if (IGNORED_EMAIL_EXTENSIONS.test(email)) return false;
  const [local, domain] = email.split('@');
  if (!local || !domain || !domain.includes('.')) return false;
  if (
    IGNORED_EMAIL_DOMAINS.has(domain) ||
    /(?:^|\.)(?:sentry\.io|wixpress\.com|example\.(?:com|org|net)|invalid|localhost)$/i.test(domain)
  ) {
    return false;
  }
  if (/^\d+x\d*$/i.test(local) || /^\d+x\./i.test(domain)) return false;
  if (/^(?:u00|x00|webpack|bundle|chunk|icon|logo|sprite|retina)/i.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return /^[a-z0-9._%+-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,12}$/i.test(email);
}

function rankEmail(email: string, siteDomain?: string): number {
  const [local = '', domain = ''] = email.split('@');
  let score = 5;
  if (/^(?:hello|hi|contact|info|sales|business|partners?|partnerships|support|team|press|founders?)$/.test(local)) {
    score = 10;
  } else if (/no-?reply|donotreply|bounce|mailer-daemon/i.test(local)) {
    score = -5;
  }
  if (siteDomain && (domain === siteDomain || domain.endsWith(`.${siteDomain}`))) {
    score += 3;
  }
  return score;
}

export function extractPhonesFromHtml(html: string): string[] {
  const found = new Set<string>();
  const addPhone = (raw: string) => {
    const cleaned = decodeContactLink(raw).replace(/[^\d+().\-\s]/g, '').trim();
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) {
      found.add(cleaned);
    }
  };

  for (const m of html.matchAll(/href=(?:["']tel:([^"'<>]+)["']|tel:([^\s"'<>]+))/gi)) {
    addPhone(m[1] ?? m[2] ?? '');
  }

  // Also extract structured JSON-LD telephone fields (Organization / LocalBusiness / ContactPoint)
  const collectJsonLdPhones = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) collectJsonLdPhones(item, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    const tel = rec.telephone;
    if (typeof tel === 'string') {
      addPhone(tel);
    } else if (Array.isArray(tel)) {
      for (const t of tel) {
        if (typeof t === 'string') addPhone(t);
      }
    }
    if (rec.contactPoint) collectJsonLdPhones(rec.contactPoint, depth + 1);
    if (rec['@graph']) collectJsonLdPhones(rec['@graph'], depth + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = (m[1] ?? '').trim();
    if (!raw || raw.length > 200_000) continue;
    try {
      collectJsonLdPhones(JSON.parse(raw));
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }

  return Array.from(found).slice(0, 10);
}

export function extractSocialLinksFromHtml(html: string): {
  linkedin: string | null;
  twitterX: string | null;
  instagram: string | null;
  facebook: string | null;
  youtube: string | null;
  tiktok: string | null;
  github: string | null;
  discord: string | null;
} {
  const pick = (re: RegExp, reject?: RegExp): string | null => {
    for (const m of html.matchAll(re)) {
      const url = m[0].replace(/["'<>),;]+$/, '');
      if (reject && reject.test(url)) continue;
      return url;
    }
    return null;
  };

  return {
    linkedin: pick(
      /https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9._%-]+/gi,
      /\/shareArticle|\/sharing\//i,
    ),
    twitterX: pick(
      /https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/[a-zA-Z0-9_]{2,30}/gi,
      /\/(?:intent|share|home|search|hashtag|i|status)(?:\/|$)/i,
    ),
    instagram: pick(
      /https?:\/\/(?:www\.)?instagram\.com\/[a-zA-Z0-9._]{2,35}/gi,
      /\/(?:p|reel|explore|accounts|sharer)(?:\/|$)/i,
    ),
    facebook: pick(
      /https?:\/\/(?:www\.)?facebook\.com\/[a-zA-Z0-9._-]{2,50}/gi,
      /\/(?:sharer|share\.php|tr|plugins|dialog)(?:\/|$|\?)/i,
    ),
    youtube: pick(
      /https?:\/\/(?:www\.)?youtube\.com\/(?:@[a-zA-Z0-9._-]+|channel\/[a-zA-Z0-9_-]+|c\/[a-zA-Z0-9._-]+)/gi,
    ),
    tiktok: pick(/https?:\/\/(?:www\.)?tiktok\.com\/@[a-zA-Z0-9._-]+/gi),
    github: pick(
      /https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]{2,40}/gi,
      /\/(?:features|pricing|enterprise|login|signup|topics|about)(?:\/|$)/i,
    ),
    discord: pick(/https?:\/\/(?:www\.)?(?:discord\.gg|discord\.com\/invite)\/[a-zA-Z0-9_-]+/gi),
  };
}

export function detectTechStack(html: string, headers: Record<string, unknown> = {}): string[] {
  const detected = new Set<string>();
  const headerBlob = Object.entries(headers)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join('\n');

  for (const sig of TECH_SIGNATURES) {
    if (
      (sig.htmlPattern && sig.htmlPattern.test(html)) ||
      (sig.headerPattern && sig.headerPattern.test(headerBlob))
    ) {
      detected.add(sig.name);
    }
  }
  return Array.from(detected);
}

function normalizeUrlDedupKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const cleanHost = u.hostname.replace(/^www\./i, '').toLowerCase();
    const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
    return `${cleanHost}${cleanPath}`;
  } catch {
    return rawUrl;
  }
}

function discoverPrioritySubpages(html: string, baseUrl: string): string[] {
  const baseDomain = new URL(baseUrl).hostname.replace(/^www\./i, '').toLowerCase();
  const candidates = new Set<string>();
  for (const m of html.matchAll(/\bhref=["']([^"']+)["']/gi)) {
    const href = (m[1] ?? '').split('#')[0]?.trim() ?? '';
    if (
      !href ||
      /^(?:mailto|tel|javascript|data):/i.test(href)
    ) {
      continue;
    }
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      if (resolved.hostname.replace(/^www\./i, '').toLowerCase() !== baseDomain) continue;
      if (PRIORITY_SUBPAGE_RE.test(resolved.pathname)) {
        candidates.add(`${resolved.origin}${resolved.pathname}`);
      }
    } catch {
      // Ignore malformed relative href
    }
  }
  return Array.from(candidates);
}

export async function extractContactsForDomain(
  http: HttpEngine,
  params: { urlOrDomain: string; maxPagesPerDomain: number; shouldStop?: () => boolean },
): Promise<WebsiteContactRecord | null> {
  const target = normalizeTargetUrl(params.urlOrDomain);
  if (!target) return null;

  const maxPages = Math.min(8, Math.max(1, params.maxPagesPerDomain));
  const crawledUrls: string[] = [];
  const allEmails = new Set<string>();
  const allPhones = new Set<string>();
  const allTech = new Set<string>();
  const socials: {
    linkedin: string | null;
    twitterX: string | null;
    instagram: string | null;
    facebook: string | null;
    youtube: string | null;
    tiktok: string | null;
    github: string | null;
    discord: string | null;
  } = {
    linkedin: null,
    twitterX: null,
    instagram: null,
    facebook: null,
    youtube: null,
    tiktok: null,
    github: null,
    discord: null,
  };

  let title = '';
  let companyName: string | null = null;
  let metaDescription: string | null = null;
  let contactFormUrl: string | null = null;
  let hasContactForm = false;

  const homeRes = await http.request({
    publicTarget: true,
    url: target.url,
    http2: false,
    maxRetries: 1,
    timeoutMs: 12_000,
  });

  const homeCt = String(homeRes.headers['content-type'] ?? '').trim().toLowerCase();
  const homeIsHtml = !homeCt || /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/.test(homeCt);
  if (
    homeRes.statusCode < 200 ||
    homeRes.statusCode >= 300 ||
    !homeIsHtml ||
    homeRes.text.trim().length < 50 ||
    isUnusableHtmlPage(homeRes.text, homeRes.headers)
  ) {
    return null;
  }

  const processPage = (pageUrl: string, html: string, headers: Record<string, unknown>) => {
    crawledUrls.push(pageUrl);
    if (!title) {
      const t = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      if (t?.[1]) title = decodeBasicEntities(t[1]).slice(0, 180);
    }
    if (!companyName) {
      companyName = extractCompanyNameFromHtml(html);
    }
    if (!metaDescription) {
      const desc = extractMetaContent(html, 'name', 'description');
      if (desc) metaDescription = desc.slice(0, 320);
    }
    const pageLooksLikeContact = /\/(?:contact|support|demo|sales|reach-us|get-in-touch)/i.test(pageUrl);
    const formBlocks = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) ?? [];
    const containsEmailForm = formBlocks.some(
      (f) =>
        /<textarea\b/i.test(f) ||
        (pageLooksLikeContact && /(?:type=["']email["']|name=["'][^"']*email[^"']*["'])/i.test(f)),
    );
    if (containsEmailForm) {
      hasContactForm = true;
      if (!contactFormUrl || pageLooksLikeContact) {
        contactFormUrl = pageUrl;
      }
    }
    for (const e of extractEmailsFromHtml(html)) allEmails.add(e);
    for (const p of extractPhonesFromHtml(html)) allPhones.add(p);
    for (const tech of detectTechStack(html, headers)) allTech.add(tech);
    const s = extractSocialLinksFromHtml(html);
    for (const k of Object.keys(socials) as Array<keyof typeof socials>) {
      if (!socials[k] && s[k]) socials[k] = s[k];
    }
  };

  const homeUrl = homeRes.url || target.url;
  const homeOrigin = new URL(homeUrl).origin;
  processPage(homeUrl, homeRes.text, homeRes.headers);

  // Crawl discovered contact/about/imprint subpages up to maxPages
  if (maxPages > 1) {
    const discovered = discoverPrioritySubpages(homeRes.text, homeUrl);
    const fallbackPaths = [`${homeOrigin}/contact`, `${homeOrigin}/about`];
    const visitedKeys = new Set([
      normalizeUrlDedupKey(target.url),
      normalizeUrlDedupKey(homeUrl),
    ]);
    const queue: string[] = [];
    for (const candidate of [...discovered, ...fallbackPaths]) {
      const key = normalizeUrlDedupKey(candidate);
      if (visitedKeys.has(key)) continue;
      visitedKeys.add(key);
      queue.push(candidate);
    }

    for (const subUrl of queue.slice(0, maxPages - 1)) {
      if (params.shouldStop?.()) break;
      try {
        const subRes = await http.request({
          publicTarget: true,
          url: subUrl,
          http2: false,
          maxRetries: 0,
          timeoutMs: 9_000,
        });
        const ct = String(subRes.headers['content-type'] ?? '').toLowerCase();
        const isHtml = !ct || /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/.test(ct);
        if (
          subRes.statusCode === 200 &&
          isHtml &&
          subRes.text.trim().length >= 30 &&
          !isUnusableHtmlPage(subRes.text, subRes.headers)
        ) {
          processPage(subRes.url || subUrl, subRes.text, subRes.headers);
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        // Non-fatal subpage timeout
      }
    }
  }

  const emails = Array.from(allEmails).sort(
    (a, b) => rankEmail(b, target.domain) - rankEmail(a, target.domain),
  );
  if (!title && !companyName && !metaDescription && !emails.length && !allPhones.size
    && !allTech.size && !hasContactForm && !Object.values(socials).some(Boolean)) return null;
  return {
    domain: target.domain,
    startUrl: target.url,
    companyName,
    title: title || target.domain,
    metaDescription,
    primaryEmail: emails[0] ?? null,
    emails,
    phones: Array.from(allPhones),
    contactFormUrl,
    hasContactForm,
    ...socials,
    techStack: Array.from(allTech),
    pagesCrawled: crawledUrls.length,
    crawledUrls,
    scrapedAt: new Date().toISOString(),
  };
}
