import { domainToASCII } from 'node:url';
import { isAbortError, type HttpEngine } from '@factory/actor-core';

export type EmailVerificationStatus = 'valid' | 'risky' | 'disposable' | 'invalid';

export interface EmailVerificationRecord {
  [key: string]: unknown;
  email: string;
  localPart: string | null;
  domain: string | null;
  status: EmailVerificationStatus;
  deliverabilityScore: number;
  isValidSyntax: boolean;
  hasMxRecords: boolean;
  mxHosts: string[];
  mailProvider: string | null;
  isDisposable: boolean;
  isRoleAccount: boolean;
  isFreeProvider: boolean;
  hasSpf: boolean | null;
  hasDmarc: boolean | null;
  suggestedFix: string | null;
  reason: string;
  verifiedAt: string;
}

const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  '33mail.com',
  'anonaddy.me',
  'burnermail.io',
  'discard.email',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'fakeinbox.com',
  'fakemailgenerator.com',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'harakirimail.com',
  'inboxbear.com',
  'jetable.org',
  'mailcatch.com',
  'maildrop.cc',
  'mailexpire.com',
  'mailinator.com',
  'mailinator.net',
  'mailinator2.com',
  'mailnesia.com',
  'mailnull.com',
  'mailsac.com',
  'mailtemp.info',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mytrashmail.com',
  'nada.email',
  'nowmymail.com',
  'sharklasers.com',
  'spam4.me',
  'spambox.us',
  'spamgourmet.com',
  'spamhereplease.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'temporary-mail.net',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.de',
  'trashmail.me',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

const FREE_PROVIDERS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.co.jp',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'zoho.com',
  'gmx.com',
  'gmx.de',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'qq.com',
  '163.com',
  '126.com',
  'sina.com',
  'naver.com',
  'fastmail.com',
]);

const ROLE_LOCALS = new Set([
  'abuse',
  'admin',
  'administrator',
  'billing',
  'careers',
  'compliance',
  'contact',
  'customerservice',
  'dev',
  'do-not-reply',
  'donotreply',
  'enquiries',
  'feedback',
  'finance',
  'hello',
  'help',
  'helpdesk',
  'hr',
  'info',
  'inquiries',
  'jobs',
  'legal',
  'mail',
  'marketing',
  'media',
  'news',
  'no-reply',
  'noreply',
  'office',
  'ops',
  'orders',
  'partners',
  'postmaster',
  'press',
  'privacy',
  'recruiting',
  'sales',
  'security',
  'service',
  'support',
  'team',
  'webmaster',
]);

const DOMAIN_TYPO_MAP: Record<string, string> = {
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'hotmial.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotnail.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'yahoo.con': 'yahoo.com',
  'iclod.com': 'icloud.com',
  'icoud.com': 'icloud.com',
  'protonmial.com': 'protonmail.com',
};

const EMAIL_SYNTAX_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.(?:[a-zA-Z]{2,63}|xn--[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,57}[a-zA-Z0-9])?)$/;

const SINKHOLE_MX_HOSTS = new Set(['localhost', '0.0.0.0', '~']);

function isValidMxTargetHost(host: string): boolean {
  if (!host || host === '.' || SINKHOLE_MX_HOSTS.has(host)) return false;
  if (host.endsWith('.localhost') || host.endsWith('.invalid') || host.endsWith('.local')) return false;
  if (/^127\./.test(host) || /^0\./.test(host)) return false;
  return true;
}

export function normalizeCandidateEmail(raw: string): string {
  let cleaned = raw.trim();
  if (!cleaned) return '';
  const angleMatch = cleaned.match(/<([^<>\s]+)>/);
  if (angleMatch?.[1]) {
    cleaned = angleMatch[1].trim();
  }
  if (/^mailto:/i.test(cleaned)) {
    cleaned = cleaned.replace(/^mailto:/i, '').split('?')[0]?.trim() ?? '';
  }
  const atIdx = cleaned.lastIndexOf('@');
  if (atIdx > 0 && atIdx < cleaned.length - 1) {
    const localPart = cleaned.slice(0, atIdx);
    const rawDomain = cleaned.slice(atIdx + 1).replace(/\.$/, '');
    if (/[^\x20-\x7e]/.test(rawDomain)) {
      const asciiDomain = domainToASCII(rawDomain);
      if (asciiDomain) {
        return `${localPart}@${asciiDomain}`.toLowerCase();
      }
    }
    return `${localPart}@${rawDomain}`.toLowerCase();
  }
  return cleaned.toLowerCase();
}

export function parseBulkEmailsText(rawText?: string): string[] {
  if (!rawText || !rawText.trim()) return [];
  const found = new Set<string>();
  const pattern =
    /(?<![\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-])([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/giu;
  for (const m of rawText.matchAll(pattern)) {
    const rawCandidate = (m[1] ?? '').replace(/^['*._]+/, '').replace(/['*._]+$/, '');
    const email = normalizeCandidateEmail(rawCandidate);
    const local = email.split('@', 1)[0] ?? '';
    const domain = email.includes('@') ? email.slice(local.length + 1) : '';
    const labelsOk = domain.length > 0 && domain.split('.').every((lbl) => lbl.length >= 1 && lbl.length <= 63);
    if (
      email.length <= 254 &&
      labelsOk &&
      EMAIL_SYNTAX_RE.test(email) &&
      !local.startsWith('.') &&
      !local.endsWith('.') &&
      !local.includes('..')
    ) {
      found.add(email);
    }
  }
  return Array.from(found);
}

export function detectMailProvider(mxHosts: string[]): string | null {
  const joined = mxHosts.join(' ').toLowerCase();
  if (!joined) return null;
  if (/aspmx\.l\.google\.com|googlemail\.com|smtp\.google\.com/.test(joined)) return 'Google Workspace';
  if (/protection\.outlook\.com|mail\.eo\.outlook\.com|olc\.protection\.outlook\.com/.test(joined))
    return 'Microsoft 365 / Outlook';
  if (/protonmail\.ch/.test(joined)) return 'Proton Mail';
  if (/zoho\.(?:com|eu|in)/.test(joined)) return 'Zoho Mail';
  if (/messagingengine\.com|fastmail/.test(joined)) return 'Fastmail';
  if (/amazonses\.com|awsapps\.com/.test(joined)) return 'Amazon SES / WorkMail';
  if (/mimecast\.com/.test(joined)) return 'Mimecast';
  if (/pphosted\.com|proofpoint\.com/.test(joined)) return 'Proofpoint';
  if (/mx\.cloudflare\.net/.test(joined)) return 'Cloudflare Email Routing';
  if (/yahoodns\.net/.test(joined)) return 'Yahoo Mail';
  if (/mail\.icloud\.com/.test(joined)) return 'Apple iCloud Mail';
  if (/qq\.com/.test(joined)) return 'Tencent QQ / Exmail';
  if (/netease\.com|163\.com|qiye\.163\.com/.test(joined)) return 'NetEase Mail';
  if (/mx\.yandex\.(?:net|ru)/.test(joined)) return 'Yandex Mail';
  if (/improvmx\.com/.test(joined)) return 'ImprovMX';
  if (/sendgrid\.net/.test(joined)) return 'SendGrid';
  if (/mailgun\.org/.test(joined)) return 'Mailgun';
  if (/secureserver\.net/.test(joined)) return 'GoDaddy';
  if (/registrar-servers\.com|privateemail\.com/.test(joined)) return 'Namecheap';
  return mxHosts[0] ?? null;
}

interface DohAnswer {
  name?: string;
  type?: number;
  data?: string;
}

interface DohResponse {
  Status?: number;
  Answer?: DohAnswer[];
}

export interface DomainDnsProfile {
  hasMx: boolean;
  hasImplicitMx: boolean;
  mxHosts: string[];
  mailProvider: string | null;
  hasSpf: boolean | null;
  hasDmarc: boolean | null;
}

export class DnsLookupError extends Error {}

async function queryDoh(
  http: HttpEngine,
  name: string,
  type: 'MX' | 'TXT' | 'A' | 'AAAA',
): Promise<DohResponse | null> {
  // Primary: Google Public DNS-over-HTTPS (pure HTTPS JSON, works over HTTP proxies & Apify Cloud)
  try {
    const res = await http.getJson<DohResponse>('https://dns.google/resolve', {
      http2: false,
      useBrowserHeaders: false,
      searchParams: { name, type },
      timeoutMs: 8_000,
      maxRetries: 1,
    });
    if (res.statusCode === 200 && (res.data?.Status === 0 || res.data?.Status === 3)) {
      return res.data;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    // Fall through to Cloudflare DoH
  }

  try {
    const cf = await http.getJson<DohResponse>('https://cloudflare-dns.com/dns-query', {
      http2: false,
      useBrowserHeaders: false,
      headers: { accept: 'application/dns-json' },
      searchParams: { name, type },
      timeoutMs: 8_000,
      maxRetries: 0,
    });
    if (cf.statusCode === 200 && (cf.data?.Status === 0 || cf.data?.Status === 3)) {
      return cf.data;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    // Both DoH resolvers unreachable
  }

  return null;
}

function isDisposableDomain(domain: string): boolean {
  if (DISPOSABLE_DOMAINS.has(domain)) return true;
  const parts = domain.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    if (DISPOSABLE_DOMAINS.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

function normalizeDnsTxtData(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^"|"$/g, '')
    .replace(/"\s*"/g, '')
    .trim();
}

export async function resolveDomainDnsProfile(
  http: HttpEngine,
  domain: string,
  checkSpfDmarc: boolean,
  cache: Map<string, DomainDnsProfile>,
  inflight?: Map<string, Promise<DomainDnsProfile>>,
): Promise<DomainDnsProfile> {
  const key = `${domain}|${checkSpfDmarc ? '1' : '0'}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight?.get(key);
  if (existing) return await existing;

  const task = (async (): Promise<DomainDnsProfile> => {
    const mxRes = await queryDoh(http, domain, 'MX');
    if (!mxRes) throw new DnsLookupError(`MX lookup unavailable for ${domain}`);
    const mxAnswers = mxRes.Answer ?? [];
    const mxRecords = mxAnswers
      .filter((a) => a.type === 15 && typeof a.data === 'string')
      .map((a) => {
        const parts = String(a.data).trim().split(/\s+/);
        const priority = Number(parts[0]);
        const host = parts.length >= 2 ? (parts[1] ?? '').replace(/\.$/, '').toLowerCase() : '';
        return { priority, host };
      })
      .filter((x) => Number.isFinite(x.priority) && x.priority >= 0 && isValidMxTargetHost(x.host))
      .sort((a, b) => a.priority - b.priority);

    const mxHosts = Array.from(new Set(mxRecords.map((m) => m.host)));
    const hasMx = mxHosts.length > 0;
    let hasImplicitMx = false;
    if (!hasMx && mxRes.Status === 0 && !mxAnswers.some((a) => a.type === 15)) {
      // An absent MX RRset permits delivery to the domain itself. An explicit null MX opts out.
      const addresses = await Promise.all([queryDoh(http, domain, 'A'), queryDoh(http, domain, 'AAAA')]);
      hasImplicitMx = addresses.some((r) => r?.Answer?.some((a) => a.type === 1 || a.type === 28));
      if (!hasImplicitMx && addresses.includes(null)) {
        throw new DnsLookupError(`Address lookup unavailable for ${domain}`);
      }
    }

    let hasSpf: boolean | null = null;
    let hasDmarc: boolean | null = null;

    if (checkSpfDmarc && hasMx) {
      const [txtRes, dmarcRes] = await Promise.all([
        queryDoh(http, domain, 'TXT'),
        queryDoh(http, `_dmarc.${domain}`, 'TXT'),
      ]);
      hasSpf = txtRes
        ? (txtRes.Answer ?? []).some((a) => a.type === 16 && /^v=spf1(?:\s|$)/i.test(normalizeDnsTxtData(a.data)))
        : null;
      hasDmarc = dmarcRes
        ? (dmarcRes.Answer ?? []).some((a) => a.type === 16 && /^v=DMARC1(?:\s*;|$)/i.test(normalizeDnsTxtData(a.data)))
        : null;
    }

    const profile: DomainDnsProfile = {
      hasMx,
      hasImplicitMx,
      mxHosts,
      mailProvider: detectMailProvider(mxHosts),
      hasSpf,
      hasDmarc,
    };
    const isTransientSpfDmarcFailure = checkSpfDmarc && hasMx && (hasSpf === null || hasDmarc === null);
    if (!isTransientSpfDmarcFailure) {
      if (cache.size >= 10_000) cache.delete(cache.keys().next().value!);
      cache.set(key, profile);
    }
    return profile;
  })();

  inflight?.set(key, task);
  try {
    return await task;
  } finally {
    inflight?.delete(key);
  }
}

export async function verifySingleEmail(
  http: HttpEngine,
  rawEmail: string,
  options: {
    checkSpfDmarc: boolean;
    dnsCache: Map<string, DomainDnsProfile>;
    inflightDns?: Map<string, Promise<DomainDnsProfile>>;
  },
): Promise<EmailVerificationRecord> {
  const email = normalizeCandidateEmail(rawEmail);
  const nowIso = new Date().toISOString();
  const local = email.split('@', 1)[0] ?? '';
  const domainCandidate = email.includes('@') ? email.slice(local.length + 1) : '';
  const domainLabelsOk =
    domainCandidate.length > 0 &&
    domainCandidate.length <= 253 &&
    domainCandidate.split('.').every((lbl) => lbl.length >= 1 && lbl.length <= 63);
  const isValidSyntax =
    email.length <= 254 &&
    domainLabelsOk &&
    EMAIL_SYNTAX_RE.test(email) &&
    !local.startsWith('.') &&
    !local.endsWith('.') &&
    !local.includes('..');

  if (!isValidSyntax) {
    return {
      email,
      localPart: null,
      domain: null,
      status: 'invalid',
      deliverabilityScore: 0,
      isValidSyntax: false,
      hasMxRecords: false,
      mxHosts: [],
      mailProvider: null,
      isDisposable: false,
      isRoleAccount: false,
      isFreeProvider: false,
      hasSpf: null,
      hasDmarc: null,
      suggestedFix: null,
      reason: 'Invalid RFC email syntax',
      verifiedAt: nowIso,
    };
  }

  const atIdx = email.lastIndexOf('@');
  const localPart = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);

  const typoDomain = DOMAIN_TYPO_MAP[domain] ?? null;
  const suggestedFix = typoDomain ? `${localPart}@${typoDomain}` : null;
  const isDisposable = isDisposableDomain(domain);
  const isFreeProvider = FREE_PROVIDERS.has(domain);
  const baseLocal = localPart.split('+')[0] ?? localPart;
  const isRoleAccount = ROLE_LOCALS.has(baseLocal);

  const dns = await resolveDomainDnsProfile(
    http,
    domain,
    options.checkSpfDmarc,
    options.dnsCache,
    options.inflightDns,
  );
  const isDisposableMx = dns.mxHosts.some((h) => isDisposableDomain(h));
  const effectiveDisposable = isDisposable || isDisposableMx;

  let status: EmailVerificationStatus;
  let score = 0;
  let reason = 'Valid business email with active MX records';

  if (effectiveDisposable) {
    status = 'disposable';
    score = 10;
    reason = 'Disposable / temporary throwaway email domain detected';
  } else if (dns.hasImplicitMx) {
    status = 'risky';
    score = 40;
    reason = 'No explicit MX. The domain has an address record for implicit SMTP delivery.';
  } else if (!dns.hasMx) {
    status = 'invalid';
    score = typoDomain ? 15 : 5;
    reason = typoDomain
      ? `No MX records found for "${domain}" (likely typo for "${typoDomain}")`
      : `Domain "${domain}" has no active MX mail servers`;
  } else {
    // Domain has live MX records!
    score = 75;
    if (dns.hasSpf) score += 10;
    if (dns.hasDmarc) score += 10;
    if (!isFreeProvider) score += 5;
    if (isRoleAccount) score -= 18;
    if (typoDomain) score -= 30;
    score = Math.max(0, Math.min(100, score));

    if (typoDomain) {
      status = 'risky';
      reason = `Likely domain typo — did you mean "${suggestedFix}"?`;
    } else if (isRoleAccount) {
      status = 'risky';
      reason = 'Active MX verified, but address is a shared role-based inbox';
    } else {
      status = 'valid';
      reason = isFreeProvider
        ? 'Free webmail domain with verified MX records'
        : 'Business domain with verified MX records';
    }
  }

  return {
    email,
    localPart,
    domain,
    status,
    deliverabilityScore: score,
    isValidSyntax: true,
    hasMxRecords: dns.hasMx,
    mxHosts: dns.mxHosts,
    mailProvider: dns.mailProvider,
    isDisposable: effectiveDisposable,
    isRoleAccount,
    isFreeProvider,
    hasSpf: dns.hasSpf,
    hasDmarc: dns.hasDmarc,
    suggestedFix,
    reason,
    verifiedAt: nowIso,
  };
}
