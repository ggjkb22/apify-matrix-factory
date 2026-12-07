import { Actor, log as crawleeLog } from 'apify';
import { gotScraping, type BeforeRedirectHook } from 'got-scraping';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { pinPublicTarget, type CachedDnsAnswer } from './public-target.js';
import type {
  HttpEngineOptions,
  HttpRequestOptions,
  HttpResponseResult,
  ProxyConfigurationInput,
  ProxyTier,
} from './types.js';

const BROWSER_PROFILES: Array<{
  os: 'windows' | 'macos';
  browser: 'chrome' | 'edge';
  acceptLanguage: string;
  userAgent: string;
  secChUa: string;
  secChUaPlatform: string;
}> = [
  {
    os: 'windows',
    browser: 'chrome',
    acceptLanguage: 'en-US,en;q=0.9',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Windows"',
  },
  {
    os: 'macos',
    browser: 'chrome',
    acceptLanguage: 'en-US,en;q=0.9',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"macOS"',
  },
  {
    os: 'windows',
    browser: 'edge',
    acceptLanguage: 'en-US,en;q=0.9,en-GB;q=0.8',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    secChUa: '"Microsoft Edge";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Windows"',
  },
  {
    os: 'macos',
    browser: 'chrome',
    acceptLanguage: 'en-GB,en-US;q=0.9,en;q=0.8',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="130", "Chromium";v="130", "Not_A Brand";v="24"',
    secChUaPlatform: '"macOS"',
  },
];

const RETRIABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const BLOCK_ESCALATION_CODES = new Set([403, 429]);

class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  public async acquire(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  public release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function getEnvProxyUrl(): string | undefined {
  const raw =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY;
  return raw && raw.trim().length > 0 ? raw.trim() : undefined;
}

/**
 * HttpEngine: Pure-HTTP anti-bot client engineered to protect >=70% net profit margins.
 *
 * Anti-Residential-Proxy-Assassin architecture:
 * - Defaults to Tier 0 (`direct`) HTTP/2 + `got-scraping` TLS & modern browser header rotation ($0/GB).
 * - Supports Tier 1 (`datacenter`) escalation ONLY on explicit config or 403/429 block codes.
 * - Rejects accidental video/audio streams and enforces `maxResponseBytes` safety caps.
 * - Tracks exact downstream bytes for `BillingGuard` Margin Telemetry.
 */
export class HttpEngine {
  private readonly signal?: AbortSignal;
  private readonly maxConcurrency: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly rejectMediaStreams: boolean;
  private readonly defaultProxyTier: ProxyTier;
  private readonly escalateToDatacenterOnBlock: boolean;
  private readonly proxyConfigInput?: ProxyConfigurationInput;
  private readonly customDatacenterResolver?: () => Promise<string | undefined>;
  private readonly semaphore: AsyncSemaphore;

  private readonly publicDnsCache = new Map<string, CachedDnsAnswer>();
  private profileCursor = 0;
  private totalBytesDownloaded = 0;
  private estimatedProxyCostUsd = 0;
  private totalRequests = 0;
  private retriedRequests = 0;
  private readonly proxyTierCounts: Record<ProxyTier, number> = {
    direct: 0,
    datacenter: 0,
    custom: 0,
  };
  private cachedApifyProxy?: { newUrl: (sessionId?: string) => Promise<string | undefined> } | null;

  constructor(options: HttpEngineOptions = {}) {
    this.signal = options.signal;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 8);
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.baseRetryDelayMs = Math.max(100, options.baseRetryDelayMs ?? 600);
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? 20_000);
    this.maxResponseBytes = options.maxResponseBytes ?? 5 * 1024 * 1024; // 5 MB safety ceiling
    this.rejectMediaStreams = options.rejectMediaStreams ?? true;
    this.escalateToDatacenterOnBlock = options.escalateToDatacenterOnBlock ?? true;
    this.proxyConfigInput = options.proxyConfiguration;
    this.customDatacenterResolver = options.datacenterProxyUrlResolver;
    this.semaphore = new AsyncSemaphore(this.maxConcurrency);

    if (options.defaultProxyTier) {
      this.defaultProxyTier = options.defaultProxyTier;
    } else if (
      options.proxyConfiguration?.proxyUrls?.length ||
      options.proxyConfiguration?.apifyProxyGroups?.some((g) => /residential/i.test(g))
    ) {
      crawleeLog.warning(
        '[HttpEngine][CostGuard] Residential/custom proxy detected in input ($8+/GB risk). Media streams & oversize responses remain strictly blocked.',
      );
      this.defaultProxyTier = 'custom';
    } else if (options.proxyConfiguration?.useApifyProxy) {
      this.defaultProxyTier = 'datacenter';
    } else {
      this.defaultProxyTier = 'direct';
    }
  }

  public getBytesDownloaded(): number {
    return this.totalBytesDownloaded;
  }

  public getEstimatedProxyCostUsd(): number {
    return this.estimatedProxyCostUsd;
  }

  public getEstimatedProxyCostPerGbUsd(): number {
    if (this.proxyTierCounts.custom > 0) {
      const usesResidential = this.proxyConfigInput?.apifyProxyGroups?.some((g) =>
        /residential/i.test(g),
      );
      return usesResidential ? 8.0 : 0.5;
    }
    if (this.proxyTierCounts.datacenter > 0) {
      return 0.1;
    }
    return 0;
  }

  public getStats(): {
    totalRequests: number;
    retriedRequests: number;
    totalBytesDownloaded: number;
    proxyTierCounts: Record<ProxyTier, number>;
  } {
    return {
      totalRequests: this.totalRequests,
      retriedRequests: this.retriedRequests,
      totalBytesDownloaded: this.totalBytesDownloaded,
      proxyTierCounts: { ...this.proxyTierCounts },
    };
  }

  private nextBrowserProfile() {
    const profile = BROWSER_PROFILES[this.profileCursor % BROWSER_PROFILES.length]!;
    this.profileCursor += 1;
    return profile;
  }

  private async resolveProxyUrl(tier: ProxyTier): Promise<string | undefined> {
    if (tier === 'direct') {
      return getEnvProxyUrl();
    }

    if (tier === 'custom' && this.proxyConfigInput?.proxyUrls?.length) {
      const idx = this.totalRequests % this.proxyConfigInput.proxyUrls.length;
      return this.proxyConfigInput.proxyUrls[idx];
    }

    if (this.customDatacenterResolver) {
      const resolved = await this.customDatacenterResolver();
      if (resolved) return resolved;
    }

    // Resolve Apify Proxy only when running on Apify or APIFY_PROXY_PASSWORD is present
    if (Actor.isAtHome() || Boolean(process.env.APIFY_PROXY_PASSWORD)) {
      if (this.cachedApifyProxy === undefined) {
        try {
          const customGroups =
            tier === 'custom' && this.proxyConfigInput?.apifyProxyGroups?.length
              ? this.proxyConfigInput.apifyProxyGroups
              : undefined;
          // Default to Apify's universal AUTO datacenter pool (available on all plans including Free)
          const cfg = customGroups
            ? await Actor.createProxyConfiguration({ groups: customGroups })
            : await Actor.createProxyConfiguration();
          this.cachedApifyProxy = cfg ?? null;
        } catch (err) {
          crawleeLog.warning(
            `[HttpEngine] Could not initialize Apify Proxy (${err instanceof Error ? err.message : String(err)}); continuing without Apify Proxy.`,
          );
          this.cachedApifyProxy = null;
        }
      }
      if (this.cachedApifyProxy) {
        return await this.cachedApifyProxy.newUrl(`sess_${this.totalRequests % 32}`);
      }
    }

    return getEnvProxyUrl();
  }

  public async request<T = unknown>(
    options: HttpRequestOptions & { parseJson?: boolean },
  ): Promise<HttpResponseResult<T>> {
    this.signal?.throwIfAborted();
    await this.semaphore.acquire();
    try {
      return await this.executeWithRetry<T>(options);
    } finally {
      this.semaphore.release();
    }
  }

  public async getJson<T = unknown>(
    url: string,
    options: Omit<HttpRequestOptions, 'url' | 'method'> = {},
  ): Promise<HttpResponseResult<T>> {
    return await this.request<T>({ ...options, url, method: 'GET', parseJson: true });
  }

  public async postJson<T = unknown>(
    url: string,
    jsonBody: unknown,
    options: Omit<HttpRequestOptions, 'url' | 'method' | 'json'> = {},
  ): Promise<HttpResponseResult<T>> {
    return await this.request<T>({
      ...options,
      url,
      method: 'POST',
      json: jsonBody,
      parseJson: true,
    });
  }

  public async postFormJson<T = unknown>(
    url: string,
    formFields: Record<string, string>,
    options: Omit<HttpRequestOptions, 'url' | 'method' | 'form'> = {},
  ): Promise<HttpResponseResult<T>> {
    return await this.request<T>({
      ...options,
      url,
      method: 'POST',
      form: formFields,
      parseJson: true,
    });
  }

  private async executeWithRetry<T>(
    options: HttpRequestOptions & { parseJson?: boolean },
  ): Promise<HttpResponseResult<T>> {
    const initialUrl = new URL(options.url);
    const maxRetries = options.maxRetries ?? this.maxRetries;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    let currentTier: ProxyTier = options.proxyTier ?? this.defaultProxyTier;
    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      this.signal?.throwIfAborted();
      this.totalRequests += 1;
      if (attempt > 1) {
        this.retriedRequests += 1;
      }

      const profile = this.nextBrowserProfile();
      const proxyUrl = await this.resolveProxyUrl(currentTier);
      this.proxyTierCounts[currentTier] += 1;

      const customHeaderKeys = new Set(
        Object.keys(options.headers ?? {}).map((h) => h.toLowerCase()),
      );
      const hasCustomUa = customHeaderKeys.has('user-agent');
      const wantBrowserHeaders = options.useBrowserHeaders ?? !hasCustomUa;
      const useHeaderGenerator = !options.publicTarget && wantBrowserHeaders;

      const defaultHeaders: Record<string, string> = {
        'accept-encoding': 'gzip, deflate, br',
        ...(options.parseJson ? { accept: 'application/json, text/plain, */*' } : {}),
        ...(useHeaderGenerator ? { 'accept-language': profile.acceptLanguage } : {}),
        ...(options.publicTarget && wantBrowserHeaders
          ? {
              'user-agent': profile.userAgent,
              'accept-language': profile.acceptLanguage,
              'sec-ch-ua': profile.secChUa,
              'sec-ch-ua-mobile': '?0',
              'sec-ch-ua-platform': profile.secChUaPlatform,
              'sec-fetch-dest': options.parseJson ? 'empty' : 'document',
              'sec-fetch-mode': options.parseJson ? 'cors' : 'navigate',
              'sec-fetch-site': options.parseJson ? 'same-origin' : 'none',
              ...(options.parseJson
                ? {}
                : {
                    accept:
                      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                    'upgrade-insecure-requests': '1',
                  }),
            }
          : {}),
      };
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(defaultHeaders)) {
        if (!customHeaderKeys.has(k.toLowerCase())) {
          headers[k] = v;
        }
      }
      if (options.headers) {
        Object.assign(headers, options.headers);
      }

      let bodyPayload: string | Buffer | undefined = options.body;
      if (options.form) {
        bodyPayload = new URLSearchParams(options.form).toString();
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
        }
      } else if (options.json !== undefined) {
        bodyPayload = JSON.stringify(options.json);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json';
        }
      }

      // Filter undefined searchParams cleanly
      const cleanSearchParams: Record<string, string | number | boolean> = {};
      if (options.searchParams) {
        for (const [k, v] of Object.entries(options.searchParams)) {
          if (v !== undefined) {
            cleanSearchParams[k] = v;
          }
        }
      }

      const isGoogleFrontEnd = /(?:^|\.)(?:google\.com|youtube\.com|googleusercontent\.com|googlesyndication\.com)$/i.test(
        initialUrl.hostname,
      );
      // Avoid Node http2-wrapper SETTINGS frame fingerprinting on Google Front End (GFE), or downgrade on retry
      const enableHttp2 = !options.publicTarget && (options.http2 ?? (!isGoogleFrontEnd && attempt === 1));

      try {
        let origin = new URL(initialUrl.href);
        for (const [key, value] of Object.entries(cleanSearchParams)) origin.searchParams.set(key, String(value));
        const localProxyUrl = getEnvProxyUrl();
        const useExternalProxy = currentTier !== 'direct' && Boolean(proxyUrl);
        const pinned = options.publicTarget
          ? await pinPublicTarget(origin, localProxyUrl, this.publicDnsCache)
          : origin;
        const target = options.publicTarget && useExternalProxy ? origin : pinned;
        if (options.publicTarget) {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === 'host') delete headers[k];
          }
          headers.host = origin.host;
        }
        const tlsName = (url: URL) => isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname;
        const stream = gotScraping.stream({
          url: target,
          signal: this.signal,
          method: options.method ?? 'GET',
          headers,
          ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
          ...(proxyUrl ? { proxyUrl } : {}),
          http2: enableHttp2,
          https: {
            rejectUnauthorized: true,
            ...(options.publicTarget && !useExternalProxy ? { serverName: tlsName(origin) } : {}),
          },
          ...(options.publicTarget ? { hooks: {
            beforeRedirect: [(async (redirect, response) => {
              const next = new URL(response.headers.location!, origin);
              if (next.origin !== origin.origin) {
                delete redirect.headers.authorization;
                delete redirect.headers.cookie;
              }
              const nextPinned = await pinPublicTarget(next, localProxyUrl, this.publicDnsCache);
              redirect.url = useExternalProxy ? next : nextPinned;
              redirect.headers.host = next.host;
              if (!useExternalProxy) {
                redirect.https.serverName = tlsName(next);
              }
              origin = next;
            }) satisfies BeforeRedirectHook],
          } } : {}),
          useHeaderGenerator,
          ...(useHeaderGenerator
            ? {
                headerGeneratorOptions: {
                  browsers: [{ name: profile.browser, minVersion: 128 }],
                  devices: ['desktop'],
                  operatingSystems: [profile.os],
                  locales: ['en-US'],
                },
              }
            : {}),
          throwHttpErrors: false,
          timeout: { request: timeoutMs },
          retry: { limit: 0 }, // Managed explicitly by HttpEngine for jitter & tier escalation
        });

        let rawBytes = 0;
        const chunks: Buffer[] = [];
        stream.once('response', (res) => {
          const type = String(res.headers['content-type'] ?? '').trim().toLowerCase();
          if (this.rejectMediaStreams && /^(video|audio)\//.test(type)) {
            stream.destroy(new Error(`[CostGuard] Blocked media content type ${type}`));
          } else if (Number(res.headers['content-length']) > this.maxResponseBytes) {
            stream.destroy(new Error(`[CostGuard] Response exceeds ${this.maxResponseBytes} bytes`));
          }
        });
        const residential = this.proxyConfigInput?.apifyProxyGroups?.some((group) => /residential/i.test(group));
        const proxyRate = !proxyUrl || currentTier === 'direct' ? 0 : currentTier === 'custom' ? (residential ? 8 : 0.5) : 0.1;
        for await (const data of stream) {
          const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
          rawBytes += chunk.length;
          this.totalBytesDownloaded += chunk.length;
          this.estimatedProxyCostUsd += (chunk.length / 1024 ** 3) * proxyRate;
          if (rawBytes > this.maxResponseBytes) {
            const limitErr = new Error(`[CostGuard] Response exceeds ${this.maxResponseBytes} bytes`);
            stream.destroy(limitErr);
            throw limitErr;
          }
          chunks.push(chunk);
        }
        const res = stream.response;
        if (!res) throw new Error('Missing HTTP response');

        // An access denial is final when the configured transport cannot change.
        const canEscalate = !options.publicTarget && BLOCK_ESCALATION_CODES.has(res.statusCode)
          && currentTier === 'direct' && this.escalateToDatacenterOnBlock
          && (Boolean(this.customDatacenterResolver) || Actor.isAtHome() || Boolean(process.env.APIFY_PROXY_PASSWORD));
        if (attempt <= maxRetries && (RETRIABLE_STATUS_CODES.has(res.statusCode) || canEscalate)) {
          if (canEscalate) {
            currentTier = 'datacenter';
            crawleeLog.info(`[HttpEngine] Escalating proxy tier direct -> datacenter after HTTP ${res.statusCode} on ${options.url}`);
          }

          const retryAfterHeader = res.headers['retry-after'];
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const backoffMs = canEscalate
            ? 300
            : Number.isFinite(retryAfterSec)
              ? Math.min(15_000, retryAfterSec * 1000)
              : this.computeBackoffMs(attempt);

          await delay(backoffMs, undefined, { signal: this.signal });
          continue;
        }

        const text = Buffer.concat(chunks, rawBytes).toString('utf8');
        let parsedData: T | undefined;
        if (options.parseJson && text.trim().length > 0) {
          const normalized = text.replace(/^\)\]\}'\s*/, '').trim();
          try {
            parsedData = JSON.parse(normalized) as T;
          } catch (err) {
            // Preserve HTTP errors even if their bodies are plaintext or HTML.
            if (res.statusCode < 400) throw err;
          }
        }

        return {
          statusCode: res.statusCode,
          headers: res.headers,
          text,
          data: parsedData,
          bytes: rawBytes,
          durationMs: Date.now() - startedAt,
          attempts: attempt,
          proxyTierUsed: currentTier,
          url: options.publicTarget ? origin.href : res.url || options.url,
        };
      } catch (err) {
        this.signal?.throwIfAborted();
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        // Never retry intentional CostGuard blocks
        if (msg.includes('[CostGuard]') || msg.includes('[TargetGuard]') || attempt > maxRetries) {
          throw err;
        }
        const backoffMs = this.computeBackoffMs(attempt);
        crawleeLog.debug(
          `[HttpEngine] Attempt ${attempt}/${maxRetries + 1} failed (${msg}); retrying in ${backoffMs}ms`,
        );
        await delay(backoffMs, undefined, { signal: this.signal });
      }
    }

    throw lastError instanceof Error ? lastError : new Error('HTTP request failed after retries');
  }

  private computeBackoffMs(attempt: number): number {
    const exp = this.baseRetryDelayMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * this.baseRetryDelayMs);
    return Math.min(15_000, exp + jitter);
  }
}
