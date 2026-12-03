import { isUnusableHtmlPage, type HttpEngine } from '@factory/actor-core';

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

const IGNORED_EMAIL_EXTENSIONS = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|mp4|pdf|zip)$/i;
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

const TECH_SIGNATURES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'Shopify', pattern: /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i },
  { name: 'WordPress', pattern: /\/wp-content\/|\/wp-includes\/|name="generator"[^>]*WordPress/i },
  { name: 'WooCommerce', pattern: /woocommerce|wc-blocks/i },
  { name: 'Webflow', pattern: /assets\.website-files\.com|data-wf-site|webflow\.com/i },
  { name: 'Next.js', pattern: /__NEXT_DATA__|\/_next\/static\//i },
  { name: 'Wix', pattern: /static\.wixstatic\.com|X-Wix-/i },
  { name: 'Squarespace', pattern: /static1\.squarespace\.com|squarespace\.com/i },
  { name: 'Framer', pattern: /framerusercontent\.com|data-framer-hydrate|framer\.com/i },
  { name: 'Ghost', pattern: /name="generator"[^>]*Ghost|\/ghost\/api\//i },
  { name: 'Magento', pattern: /\/static\/version\d+\/frontend\/|Magento_/i },
  { name: 'BigCommerce', pattern: /cdn\d+\.bigcommerce\.com|bigcommerce\.com/i },
  { name: 'PrestaShop', pattern: /prestashop|\/themes\/[^/]+\/assets\/js\/theme\.js/i },
  { name: 'HubSpot', pattern: /js\.hs-scripts\.com|hs-analytics|hubspot\.com/i },
  { name: 'Salesforce', pattern: /force\.com|pardot\.com|sfdcstatic\.com|salesforce\.com\/servlet/i },
  { name: 'Marketo', pattern: /munchkin\.marketo\.net|mktoForms2/i },
  { name: 'Mailchimp', pattern: /chimpstatic\.com|list-manage\.com|mailchimp\.com/i },
  { name: 'ActiveCampaign', pattern: /trackcmp\.net|activehosted\.com/i },
  { name: 'Stripe', pattern: /js\.stripe\.com|checkout\.stripe\.com/i },
  { name: 'Intercom', pattern: /widget\.intercom\.io|intercomcdn\.com/i },
  { name: 'Zendesk', pattern: /static\.zdassets\.com|zendesk\.com/i },
  { name: 'Crisp', pattern: /client\.crisp\.chat|CRISP_WEBSITE_ID/i },
  { name: 'Drift', pattern: /js\.driftt\.com|drift\.load/i },
  { name: 'Google Analytics / GTM', pattern: /googletagmanager\.com|google-analytics\.com|gtag\(/i },
  { name: 'Meta Pixel', pattern: /connect\.facebook\.net\/.*\/fbevents\.js|fbq\(/i },
  { name: 'Klaviyo', pattern: /static\.klaviyo\.com|klaviyo/i },
  { name: 'PostHog', pattern: /app\.posthog\.com|us\.i\.posthog\.com|posthog\.init/i },
  { name: 'Mixpanel', pattern: /cdn\.mxpnl\.com|mixpanel\.init/i },
  { name: 'Amplitude', pattern: /cdn\.amplitude\.com|amplitude\.getInstance/i },
  { name: 'Sentry', pattern: /browser\.sentry-cdn\.com|sentry\.io\/api/i },
  { name: 'Cloudflare', pattern: /challenges\.cloudflare\.com|cloudflareinsights\.com|server:\s*cloudflare/i },
  { name: 'Vercel', pattern: /x-vercel-id:|x-vercel-cache:|vercel-insights\.com/i },
  { name: 'Netlify', pattern: /x-nf-request-id:|server:\s*netlify/i },
  { name: 'Segment', pattern: /cdn\.segment\.com\/analytics/i },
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
    if (/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s"']*)?$/i.test(cleaned)) {
      extracted.push(cleaned);
    }
  }
  return extracted;
}

export function extractCompanyNameFromHtml(html: string): string | null {
  // 1. JSON-LD Organization / Corporation / LocalBusiness / WebSite name
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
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
  const ogSite =
    html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name["']/i);
  if (ogSite?.[1]) {
    const clean = decodeBasicEntities(ogSite[1]).slice(0, 120);
    if (clean.length >= 2) return clean;
  }

  return null;
}

export function normalizeTargetUrl(raw: string): { url: string; origin: string; domain: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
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
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeContactLink(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return ''; }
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

  // 2. Visible text & inline JSON (strip <script>/<style> noise except ld+json)
  const cleaned = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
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
  if (IGNORED_EMAIL_DOMAINS.has(domain)) return false;
  if (/^\d+x\d+$/i.test(local)) return false;
  if (/^(?:u00|x00|webpack|bundle|chunk|icon|logo)/i.test(local)) return false;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/i.test(email);
}

function rankEmail(email: string): number {
  const local = email.split('@')[0] ?? '';
  if (/^(?:hello|hi|contact|info|sales|business|partners|partnerships|support|team|press|founders?)$/.test(local)) {
    return 10;
  }
  if (/no-?reply|donotreply|bounce|mailer-daemon/i.test(local)) return -5;
  return 5;
}

export function extractPhonesFromHtml(html: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/href=["']tel:([^"'<>]+)["']/gi)) {
    const cleaned = decodeContactLink(m[1] ?? '').replace(/[^\d+().\-\s]/g, '').trim();
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) {
      found.add(cleaned);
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
    if (sig.pattern.test(html) || sig.pattern.test(headerBlob)) {
      detected.add(sig.name);
    }
  }
  return Array.from(detected);
}

function discoverPrioritySubpages(html: string, baseUrl: string): string[] {
  const origin = new URL(baseUrl).origin;
  const candidates = new Set<string>();
  for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const href = (m[1] ?? '').trim();
    if (!href || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      continue;
    }
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.origin !== origin) continue;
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
  params: { urlOrDomain: string; maxPagesPerDomain: number },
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

  if (homeRes.statusCode < 200 || homeRes.statusCode >= 300 || homeRes.text.trim().length < 50 ||
      isUnusableHtmlPage(homeRes.text, homeRes.headers)) {
    return null;
  }

  const processPage = (pageUrl: string, html: string, headers: Record<string, unknown>) => {
    crawledUrls.push(pageUrl);
    if (!title) {
      const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (t?.[1]) title = decodeBasicEntities(t[1]).slice(0, 180);
    }
    if (!companyName) {
      companyName = extractCompanyNameFromHtml(html);
    }
    if (!metaDescription) {
      const d =
        html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ??
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
      if (d?.[1]) metaDescription = decodeBasicEntities(d[1]).slice(0, 320);
    }
    const pageLooksLikeContact = /\/(?:contact|support|demo|sales|reach-us|get-in-touch)/i.test(pageUrl);
    const containsEmailForm =
      /<form\b[\s\S]{0,6000}(?:type=["']email["']|name=["'][^"']*email[^"']*["']|<textarea)/i.test(html);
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
    const queue = Array.from(new Set([...discovered, ...fallbackPaths])).filter(
      (u) => u !== target.url && u !== homeRes.url,
    );

    for (const subUrl of queue.slice(0, maxPages - 1)) {
      try {
        const subRes = await http.request({
          publicTarget: true,
          url: subUrl,
          http2: false,
          maxRetries: 0,
          timeoutMs: 9_000,
        });
        if (subRes.statusCode === 200 && subRes.text.length > 100 && !isUnusableHtmlPage(subRes.text, subRes.headers)) {
          processPage(subRes.url || subUrl, subRes.text, subRes.headers);
        }
      } catch {
        // Non-fatal subpage timeout
      }
    }
  }

  const emails = Array.from(allEmails).sort((a, b) => rankEmail(b) - rankEmail(a));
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
