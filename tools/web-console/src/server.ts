import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gotScraping } from 'got-scraping';
import { BillingGuard, HttpEngine, startStandbyServer } from '@factory/actor-core';
import { chargeDeliveredDetails, googleAdsActorDefinition } from '../../../actors/google-ads-transparency-scraper/src/actor-definition.js';
import {
  normalizeDomain,
  scrapeGoogleAdsForTarget,
  type AdFormatFilter,
} from '../../../actors/google-ads-transparency-scraper/src/google-ads-client.js';
import { youtubeTranscriptActorDefinition } from '../../../actors/youtube-transcript-extractor/src/actor-definition.js';
import { extractYoutubeTranscriptForInput } from '../../../actors/youtube-transcript-extractor/src/youtube-client.js';
import { appleAppStoreActorDefinition } from '../../../actors/apple-app-store-scraper/src/actor-definition.js';
import { googleNewsActorDefinition } from '../../../actors/google-news-rss-scraper/src/actor-definition.js';
import { shopifyProductsActorDefinition } from '../../../actors/shopify-store-products-scraper/src/actor-definition.js';
import { websiteContactsActorDefinition } from '../../../actors/website-contact-email-scraper/src/actor-definition.js';
import { googlePlayActorDefinition } from '../../../actors/google-play-store-scraper/src/actor-definition.js';
import { youtubeSearchCommentsActorDefinition } from '../../../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { googleAutocompleteActorDefinition } from '../../../actors/google-autocomplete-scraper/src/actor-definition.js';
import { atsTechJobsActorDefinition } from '../../../actors/ats-tech-jobs-scraper/src/actor-definition.js';
import { emailVerifierActorDefinition } from '../../../actors/email-verifier-validator/src/actor-definition.js';
import { youtubeChannelVideosActorDefinition } from '../../../actors/youtube-channel-videos-scraper/src/actor-definition.js';
import { linkedinAdLibraryActorDefinition } from '../../../actors/linkedin-ad-library-scraper/src/actor-definition.js';
import { websiteMarkdownRagActorDefinition } from '../../../actors/website-markdown-rag-scraper/src/actor-definition.js';
import { scaffoldActor, validateActorSlug } from '../../create-actor/src/generator.js';
import {
  analyzeCreatorPortfolio,
  analyzeNicheDemand,
  filterBreakoutActors,
  parseRadarFilters,
  summarizeActorInChinese,
  type StoreActorItem,
  type StoreListResponse,
} from '../../market-radar/src/analyzer.js';
import {
  clearApifyAuthFile,
  deployActorToApifyCloud,
  getCloudBuildStatusAndLog,
  listMyCloudActors,
  loadSavedApifyToken,
  maskToken,
  saveApifyAuthFile,
  verifyApifyToken,
  type ApifyUserProfile,
} from './apify-cloud.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');
const repoRoot = path.resolve(__dirname, '../../..');
const cliRequire = createRequire(import.meta.url);
const tsupDir = path.dirname(cliRequire.resolve('tsup/package.json'));
const tsupEntry = path.join(tsupDir, cliRequire('tsup/package.json').bin.tsup);
const buildActor = (cwd: string) =>
  execFileAsync(process.execPath, [tsupEntry], {
    cwd,
    timeout: 120_000,
    maxBuffer: 10 * 1024 * 1024,
  });
const busyActors = new Set<string>();
const MAX_CONCURRENT_CLOUD_PUSHES = 2;
let activeCloudPushes = 0;

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new RequestError(400, '非法请求路径参数');
  }
}

function assertValidActorSlug(slug: string): void {
  try {
    validateActorSlug(slug);
  } catch (err) {
    throw new RequestError(400, err instanceof Error ? err.message : '无效的 Actor 标识');
  }
}

async function assertLocalActorExists(actorDir: string, slug: string): Promise<void> {
  const stat = await fs.stat(path.join(actorDir, '.actor', 'actor.json')).catch(() => null);
  if (!stat || !stat.isFile()) {
    throw new RequestError(404, `未找到本地项目 actors/${slug}`);
  }
}

function createRequestSignal(res: ServerResponse, timeoutMs = 45_000): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const disconnectController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) disconnectController.abort();
  };
  res.once('close', onClose);
  const signal = AbortSignal.any([disconnectController.signal, AbortSignal.timeout(timeoutMs)]);
  return {
    signal,
    cleanup: () => res.removeListener('close', onClose),
  };
}

async function withActorFiles<T>(slug: string, work: () => Promise<T>): Promise<T> {
  if (busyActors.has('*') || busyActors.has(slug) || (slug === '*' && busyActors.size)) {
    throw new RequestError(409, '项目文件正在使用，请稍后重试');
  }
  busyActors.add(slug);
  try { return await work(); }
  finally { busyActors.delete(slug); }
}

async function withCloudPushSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeCloudPushes >= MAX_CONCURRENT_CLOUD_PUSHES) {
    throw new RequestError(429, 'Apify FREE 套餐并发构建上限为 2，请等待当前上传任务触发完成后再试');
  }
  activeCloudPushes += 1;
  try { return await work(); }
  finally { activeCloudPushes -= 1; }
}
const APIFY_STORE_API = 'https://api.apify.com/v2/store';
const actorDefinitions = [
  googleAdsActorDefinition, youtubeTranscriptActorDefinition, appleAppStoreActorDefinition,
  googleNewsActorDefinition, shopifyProductsActorDefinition, websiteContactsActorDefinition,
  googlePlayActorDefinition, youtubeSearchCommentsActorDefinition, googleAutocompleteActorDefinition,
  atsTechJobsActorDefinition, emailVerifierActorDefinition, youtubeChannelVideosActorDefinition,
  linkedinAdLibraryActorDefinition, websiteMarkdownRagActorDefinition,
];
const actorsBySlug = new Map(actorDefinitions.map((definition) => [definition.name, definition]));

// Lightweight 90-second in-memory cache for Store Radar queries
const radarCache = new Map<string, { expiresAt: number; payload: unknown }>();
const CACHE_TTL_MS = 90_000;

function getCached<T>(key: string, skipCache: boolean): T | null {
  if (skipCache) return null;
  const hit = radarCache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.payload as T;
  }
  radarCache.delete(key);
  return null;
}

function setCached(key: string, payload: unknown): void {
  if (radarCache.size >= 128 && !radarCache.has(key)) radarCache.delete(radarCache.keys().next().value!);
  radarCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
}

let activeProxyUrl: string =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  '';

let activeApifyToken: string | null = null;
let activeApifyUser: ApifyUserProfile | null = null;
let cachedCloudActorIds = new Map<string, string>(); // slug -> cloud actorId

async function refreshCloudActorsMap(): Promise<void> {
  const token = activeApifyToken;
  if (!token) {
    cachedCloudActorIds = new Map();
    return;
  }
  const items = await listMyCloudActors(token, activeProxyUrl || undefined);
  if (token !== activeApifyToken) return;
  const next = new Map<string, string>();
  for (const item of items) {
    if (item.username.toLowerCase() === activeApifyUser?.username.toLowerCase()) next.set(item.name, item.id);
  }
  cachedCloudActorIds = next;
}

async function restoreApifySessionIfPresent(): Promise<void> {
  const saved = await loadSavedApifyToken();
  if (!saved) return;
  try {
    const profile = await verifyApifyToken(saved, activeProxyUrl || undefined);
    activeApifyToken = saved;
    activeApifyUser = profile;
    await refreshCloudActorsMap();
    console.log(`[WebConsole] Restored Apify account session: @${profile.username}`);
  } catch {
    // Ignore expired saved token on boot
  }
}

function applyProxyEnv(proxyUrl: string): void {
  activeProxyUrl = proxyUrl.trim();
  delete process.env.https_proxy;
  delete process.env.http_proxy;
  if (activeProxyUrl) {
    process.env.HTTPS_PROXY = activeProxyUrl;
    process.env.HTTP_PROXY = activeProxyUrl;
  } else {
    delete process.env.HTTPS_PROXY;
    delete process.env.HTTP_PROXY;
  }
}

async function probeLocalPort(host: string, port: number, timeoutMs = 350): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

const BLOCKED_PROXY_METADATA_IPS = new net.BlockList();
BLOCKED_PROXY_METADATA_IPS.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED_PROXY_METADATA_IPS.addSubnet('100.100.100.200', 32, 'ipv4');
BLOCKED_PROXY_METADATA_IPS.addSubnet('fe80::', 10, 'ipv6');

async function autoDetectLocalProxyIfUnset(): Promise<void> {
  if (activeProxyUrl) {
    applyProxyEnv(activeProxyUrl);
  } else {
    const has7890 = await probeLocalPort('127.0.0.1', 7890);
    if (has7890) {
      applyProxyEnv('http://127.0.0.1:7890');
      console.log('[WebConsole] Auto-detected local proxy on http://127.0.0.1:7890');
    }
  }
  if (!process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL) {
    try {
      const answers = await dns.lookup('apify.com', { all: true });
      const hasFakeIp = answers.some((a) => a.family === 4 && /^198\.1[89]\./.test(a.address));
      if (hasFakeIp) {
        process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL = 'https://dns.google/resolve';
        console.log('[WebConsole] Detected 198.18.0.0/15 Fake-IP DNS; auto-enabled DoH resolver https://dns.google/resolve');
      }
    } catch {
      // Ignore local DNS lookup error
    }
  }
}

async function fetchStorePage(params: Record<string, string | number>, proxyUrl = activeProxyUrl): Promise<StoreListResponse> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await gotScraping({
        url: APIFY_STORE_API,
        searchParams: params,
        ...(proxyUrl ? { proxyUrl } : {}),
        http2: attempt === 1,
        timeout: { request: 18_000 },
        retry: { limit: 0 },
      });
      if (res.statusCode !== 200) {
        throw new Error(`Apify Store API HTTP ${res.statusCode}`);
      }
      const parsed = JSON.parse(res.body) as StoreListResponse;
      if (!parsed || typeof parsed !== 'object' || !parsed.data || !Array.isArray(parsed.data.items)) {
        throw new Error('Apify Store API 返回了无效的数据结构');
      }
      return parsed;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch Apify Store API');
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

export const VALID_APIFY_CATEGORIES = new Set([
  'AI',
  'AGENTS',
  'AUTOMATION',
  'BUSINESS',
  'COVID_19',
  'DEVELOPER_TOOLS',
  'ECOMMERCE',
  'EDUCATION',
  'FINANCE',
  'GAMES',
  'INTEGRATIONS',
  'JOBS',
  'LEAD_GENERATION',
  'MARKETING',
  'MCP_SERVERS',
  'NEWS',
  'OPEN_SOURCE',
  'OTHER',
  'REAL_ESTATE',
  'SEO_TOOLS',
  'SOCIAL_MEDIA',
  'TRAVEL',
  'VIDEOS',
]);

export const SEO_PRESETS: Record<
  string,
  {
    seoTitle: string;
    seoDescription: string;
    pricingNote: string;
    categories: string[];
  }
> = {
  'google-ads-transparency-scraper': {
    seoTitle: 'Google Ads Transparency Scraper - Competitor Ads & MCP API',
    seoDescription:
      'Scrape active competitor Google Search, Display & YouTube Video ads from Google Ads Transparency Center by domain or advertiser ID. Pure HTTP + MCP Server.',
    pricingNote: 'ad-scraped: $2.00/1k (FREE) -> $1.40/1k (GOLD) | ad-detail-enriched: $3.00/1k (FREE)',
    categories: ['MARKETING', 'LEAD_GENERATION', 'AUTOMATION'],
  },
  'youtube-transcript-extractor': {
    seoTitle: 'YouTube Transcript & Shorts Subtitle Extractor (Fast + MCP)',
    seoDescription:
      'Extract clean LLM-ready full transcripts, millisecond timestamps & multilingual subtitles from YouTube videos and Shorts in <15KB. Free on captionless videos.',
    pricingNote: 'video-transcribed: $2.50/1k (FREE) -> $1.75/1k (GOLD) | 无字幕或私有视频免结果费',
    categories: ['VIDEOS', 'AI', 'SOCIAL_MEDIA'],
  },
  'apple-app-store-scraper': {
    seoTitle: 'Apple App Store & Customer Reviews Scraper (ASO + MCP API)',
    seoDescription:
      'Extract iOS app metadata, ASO search rankings & 1–5 star customer reviews across 175+ Apple storefronts via fast pure HTTP + Standby MCP Server.',
    pricingNote: 'review-scraped: $0.50/1k (Primary) | app-scraped: $2.50/1k',
    categories: ['ECOMMERCE', 'AI', 'DEVELOPER_TOOLS'],
  },
  'google-news-rss-scraper': {
    seoTitle: 'Google News Scraper & Real-Time RSS JSON ($0.40/1k MCP)',
    seoDescription:
      'Real-time Google News keyword, brand & stock ticker scraper (1h/24h/7d/30d, 50+ countries) to clean JSON for AI agents, n8n & MCP. Deduped at $0.40/1k.',
    pricingNote: 'article-scraped: $0.40/1k (FREE) -> $0.28/1k (GOLD) | 跨关键词自动去重',
    categories: ['NEWS', 'AI', 'AUTOMATION'],
  },
  'shopify-store-products-scraper': {
    seoTitle: 'Shopify Store Products, Prices & Stock ($0.50/1k + MCP)',
    seoDescription:
      'Extract full Shopify product catalogs, SKU variants, discounts & live stock status via fast pure HTTP for e-commerce tracking, n8n & MCP. Just $0.50/1k.',
    pricingNote: 'product-scraped: $0.50/1k (FREE) -> $0.35/1k (GOLD) | 冷启动破冰地板价',
    categories: ['ECOMMERCE', 'LEAD_GENERATION', 'AUTOMATION'],
  },
  'website-contact-email-scraper': {
    seoTitle: 'Website Contact, Email & Tech Stack Finder ($0.80/1k MCP)',
    seoDescription:
      'Bulk B2B domain lead enricher: extract verified emails (Cloudflare decoded), phones, LinkedIn/X links & 33+ tech stack signals for n8n & MCP at $0.80/1k.',
    pricingNote: 'domain-enriched: $0.80/1k (FREE) -> $0.56/1k (GOLD) | 死链/空站免结果费',
    categories: ['LEAD_GENERATION', 'BUSINESS', 'AUTOMATION'],
  },
  'google-play-store-scraper': {
    seoTitle: 'Google Play Store & Reviews Scraper (Android ASO + MCP)',
    seoDescription:
      'Scrape Android app metadata, ratings, install counts, ASO search rankings & paginated 1–5 star Google Play customer reviews via pure HTTP + MCP Server.',
    pricingNote: 'review-scraped: $0.50/1k (Primary) | app-scraped: $2.50/1k',
    categories: ['ECOMMERCE', 'AI', 'DEVELOPER_TOOLS'],
  },
  'youtube-search-comments-scraper': {
    seoTitle: 'YouTube Search & Comments Scraper (Fast Innertube + MCP)',
    seoDescription:
      'Search YouTube videos by keyword & extract paginated viewer comments, likes, channel URLs & view counts via pure HTTP Innertube API + Standby MCP.',
    pricingNote: 'video-scraped: $1.50/1k (Primary) | comment-scraped: $0.50/1k',
    categories: ['SOCIAL_MEDIA', 'VIDEOS', 'AI'],
  },
  'google-autocomplete-scraper': {
    seoTitle: 'Google & YouTube Autocomplete Keywords ($0.25/1k, MCP)',
    seoDescription:
      'Expand Google, YouTube, Shopping & News autocomplete long-tail SEO keywords (A-Z & buyer questions) via pure HTTP + n8n/MCP. $0.25/1k, deduped pre-charge.',
    pricingNote: 'keyword-expanded: $0.25/1k (FREE) -> $0.18/1k (GOLD) | 极速零代理破冰价',
    categories: ['SEO_TOOLS', 'MARKETING', 'AI'],
  },
  'ats-tech-jobs-scraper': {
    seoTitle: 'Greenhouse, Lever & Ashby Tech Jobs Scraper (API + MCP)',
    seoDescription:
      'Scrape live tech job openings, departments, remote status, salaries & apply URLs from Greenhouse, Lever & Ashby company boards via official JSON + MCP.',
    pricingNote: 'job-scraped: $1.80/1k (FREE) -> $1.26/1k (GOLD) | 官方 JSON 永不封禁',
    categories: ['JOBS', 'LEAD_GENERATION', 'AUTOMATION'],
  },
  'email-verifier-validator': {
    seoTitle: 'Bulk Email Verifier & Validator — Live MX/SPF/DMARC + MCP',
    seoDescription:
      'Verify bulk emails at $0.80/1k via live DNS MX, SPF & DMARC checks, disposable & role detection, mail provider fingerprinting & typo fixes + Standby MCP.',
    pricingNote: 'email-verified: $0.80/1k (FREE) -> $0.56/1k (GOLD) | 实时 DoH DNS 零封禁',
    categories: ['LEAD_GENERATION', 'AUTOMATION'],
  },
  'youtube-channel-videos-scraper': {
    seoTitle: 'YouTube Channel, Videos & Shorts Scraper — No API Key + MCP',
    seoDescription:
      'Fast pure-HTTP YouTube channel scraper for subscriber stats, bio emails, long-form videos & Shorts with pagination via InnerTube JSON + Standby MCP.',
    pricingNote: 'video-scraped: $1.20/1k (Primary) | channel-scraped: $2.50/1k',
    categories: ['SOCIAL_MEDIA', 'VIDEOS', 'AI'],
  },
  'linkedin-ad-library-scraper': {
    seoTitle: 'LinkedIn Ad Library Scraper — B2B Ads No Cookies + MCP',
    seoDescription:
      'Scrape B2B competitor ads, full copy, formats, preview images & disclosures from LinkedIn Ad Library without cookies or browsers + Standby MCP.',
    pricingNote: 'ad-scraped: $2.00/1k (FREE) -> $1.40/1k (GOLD) | 免登录抓 B2B 竞品广告',
    categories: ['SOCIAL_MEDIA', 'LEAD_GENERATION'],
  },
  'website-markdown-rag-scraper': {
    seoTitle: 'Website & Sitemap to LLM Markdown Extractor — RAG + MCP',
    seoDescription:
      'Ultra-fast pure-HTTP webpage & sitemap to clean Markdown converter with headings, metadata & token counts for RAG pipelines & AI agents + Standby MCP.',
    pricingNote: 'page-extracted: $1.50/1k (FREE) -> $1.05/1k (GOLD) | 专为 LLM/RAG 打造',
    categories: ['AI', 'DEVELOPER_TOOLS', 'AUTOMATION'],
  },
};

interface ActorZhGuide {
  zhName: string;
  category: string;
  summary: string;
  inputs: string;
  outputs: string;
  useCases: string;
  highlights: string;
  mcpTool?: string;
}

async function loadZhDocsCatalog(): Promise<Record<string, ActorZhGuide>> {
  try {
    const raw = await fs.readFile(path.join(publicDir, 'actor-docs.zh.json'), 'utf8');
    return JSON.parse(raw) as Record<string, ActorZhGuide>;
  } catch {
    return {};
  }
}

async function scanLocalActors() {
  const actorsRoot = path.join(repoRoot, 'actors');
  const entries = await fs.readdir(actorsRoot, { withFileTypes: true }).catch(() => []);
  const zhDocsCatalog = await loadZhDocsCatalog();
  const actors = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const dir = path.join(actorsRoot, slug);
    try {
      const actorJson = JSON.parse(
        await fs.readFile(path.join(dir, '.actor', 'actor.json'), 'utf8'),
      );
      const pkgJson = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
      const distPath = path.join(dir, 'dist', 'main.js');
      const distStat = await fs.stat(distPath).catch(() => null);

      const seo = SEO_PRESETS[slug] ?? {
        seoTitle: `${actorJson.title ?? slug} (Pay-Per-Event + MCP)`.slice(0, 60),
        seoDescription: String(actorJson.description ?? '').slice(0, 160),
        pricingNote: 'Pay-Per-Event (PPE) 阶梯计费',
        categories: Array.isArray(actorJson.categories) && actorJson.categories.length > 0
          ? actorJson.categories
          : ['AUTOMATION', 'AI', 'DEVELOPER_TOOLS'],
      };

      const fallbackSummary = summarizeActorInChinese(slug, actorJson.title ?? slug);
      const zhGuide: ActorZhGuide = zhDocsCatalog[slug] ?? {
        zhName: fallbackSummary.zhSummary,
        category: fallbackSummary.difficultyTag,
        summary:
          actorJson.description ||
          pkgJson.description ||
          '基于 @factory/actor-core 生成的标准 PPE 按结果计费 + Standby MCP 商业采集器。',
        inputs: '目标关键词、域名或 URL 列表（详见右侧「配置与SEO」中的输入表单结构）',
        outputs: '经 BillingGuard 校验后的结构化 JSON 数据集记录',
        useCases: 'Apify Store 公开按结果售卖、n8n/Make 自动化工作流与 AI Agent 实时调用',
        highlights: '纯 HTTP 免浏览器 · BillingGuard 空数据免结果费 · 内置 /mcp 服务',
      };

      const handle = activeApifyUser?.username || '<YOUR-APIFY-USERNAME>';
      const standbyHostUser = handle.replace(/_/g, '-');
      const cloudActorId = cachedCloudActorIds.get(slug) ?? null;

      actors.push({
        slug,
        isCoreFlagship: actorsBySlug.has(slug),
        title: actorJson.title ?? slug,
        description: actorJson.description ?? pkgJson.description ?? '',
        zhGuide,
        version: pkgJson.version ?? '1.0.0',
        actorVersion: actorJson.version ?? '1.0',
        usesStandbyMode: Boolean(actorJson.usesStandbyMode),
        mcpPath: actorJson.webServerMcpPath ?? '/mcp',
        bundleReady: Boolean(distStat && distStat.size > 0),
        bundleSizeKb: distStat ? Math.round((distStat.size / 1024) * 10) / 10 : 0,
        updatedAt: distStat ? distStat.mtime.toISOString() : null,
        runtimeDependencies: Object.keys(pkgJson.dependencies ?? {}),
        pushCommand: `cd actors/${slug} && npm run build && npx apify-cli push`,
        cloudActorId,
        cloudConsoleUrl: cloudActorId ? `https://console.apify.com/actors/${cloudActorId}` : null,
        mcpConfigSnippet: {
          mcpServers: {
            [slug]: {
              type: 'streamable-http',
              url: `https://${standbyHostUser}--${slug}.apify.actor/mcp`,
              headers: {
                Authorization: 'Bearer <YOUR_APIFY_API_TOKEN>',
              },
            },
          },
        },
        ...seo,
      });
    } catch {
      // Skip incomplete directories
    }
  }
  return actors;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const maxBytes = 1024 * 1024;
  if (Number(req.headers['content-length'] ?? 0) > maxBytes) {
    throw new RequestError(413, '请求正文超过 1 MiB');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += Buffer.byteLength(chunk);
    if (size > maxBytes) {
      req.resume();
      throw new RequestError(413, '请求正文超过 1 MiB');
    }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* handled below */ }
  throw new RequestError(400, '请求正文必须为 JSON 对象');
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function isSuccessfulDebugRpc(httpOk: boolean, request: { id: number; method: string }, response: unknown): boolean {
  if (!httpOk || !response || typeof response !== 'object' ||
      !('jsonrpc' in response) || response.jsonrpc !== '2.0' ||
      !('id' in response) || response.id !== request.id || 'error' in response ||
      !('result' in response)) return false;

  const result = response.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  if ('isError' in result && result.isError !== false) return false;
  if (request.method === 'tools/list') return 'tools' in result && Array.isArray(result.tools);
  return request.method === 'tools/call' && 'content' in result && Array.isArray(result.content);
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const route = url.pathname;

  // 1. Workspace & Matrix Status
  if (route === '/api/status' && req.method === 'GET') {
    const actors = await scanLocalActors();
    sendJson(res, 200, {
      ok: true,
      repoRoot,
      nodeVersion: process.version,
      proxyUrl: activeProxyUrl,
      apifyAuth: {
        loggedIn: Boolean(activeApifyToken && activeApifyUser),
        user: activeApifyUser,
        maskedToken: activeApifyToken ? maskToken(activeApifyToken) : null,
      },
      actors,
    });
    return;
  }

  // 1b. Apify Cloud Account Login / Logout / One-Click Push / Build Status
  if (route === '/api/apify/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const token = String(body.token ?? '').trim();
    try {
      const profile = await verifyApifyToken(token, activeProxyUrl || undefined);
      await saveApifyAuthFile(token, profile);
      activeApifyToken = token;
      activeApifyUser = profile;
      cachedCloudActorIds = new Map();
      await refreshCloudActorsMap().catch(() => undefined);
      const actors = await scanLocalActors();
      sendJson(res, 200, {
        ok: true,
        apifyAuth: {
          loggedIn: true,
          user: profile,
          maskedToken: maskToken(token),
        },
        actors,
      });
    } catch (err) {
      sendJson(res, 400, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (route === '/api/apify/logout' && req.method === 'POST') {
    if (activeApifyToken) await clearApifyAuthFile(activeApifyToken);
    activeApifyToken = null;
    activeApifyUser = null;
    cachedCloudActorIds = new Map();
    const actors = await scanLocalActors();
    sendJson(res, 200, {
      ok: true,
      apifyAuth: { loggedIn: false, user: null, maskedToken: null },
      actors,
    });
    return;
  }

  if (route === '/api/apify/push' && req.method === 'POST') {
    const token = activeApifyToken;
    const username = activeApifyUser?.username;
    if (!token || !username) {
      sendJson(res, 401, {
        ok: false,
        needLogin: true,
        error: '请先在右上角绑定 Apify API Token 登录账号后再执行一键上传',
      });
      return;
    }

    const body = await readJsonBody(req);
    const slug = String(body.slug ?? '').trim();
    assertValidActorSlug(slug);
    const actorDir = path.join(repoRoot, 'actors', slug);

    const localActors = await scanLocalActors();
    const targetMeta = localActors.find((a) => a.slug === slug);
    if (!targetMeta) {
      sendJson(res, 404, { ok: false, error: `未找到本地项目 actors/${slug}` });
      return;
    }

    const deployment = await withCloudPushSlot(() =>
      withActorFiles(slug, async () => {
        await buildActor(actorDir);
        const builtMain = await fs.stat(path.join(actorDir, 'dist', 'main.js')).catch(() => null);
        if (!builtMain || builtMain.size === 0) {
          throw new RequestError(500, `编译产物 dist/main.js 缺失，已中止上传`);
        }
        if (activeApifyToken !== token) throw new RequestError(409, '账号已变更，请重新上传');
        return deployActorToApifyCloud({
          token,
          username,
          slug,
          actorDir,
          title: targetMeta.title,
          description: targetMeta.description,
          seoTitle: targetMeta.seoTitle,
          seoDescription: targetMeta.seoDescription,
          categories: targetMeta.categories,
          syncMetadata: Boolean(body.syncMetadata),
          proxyUrl: activeProxyUrl || undefined,
        });
      }),
    );

    if (activeApifyToken === token) cachedCloudActorIds.set(slug, deployment.actorId);
    const updatedActors = await scanLocalActors();

    sendJson(res, 200, {
      ok: true,
      deployment,
      actors: updatedActors,
    });
    return;
  }

  if (route.startsWith('/api/apify/builds/') && req.method === 'GET') {
    if (!activeApifyToken) {
      sendJson(res, 401, { ok: false, error: '未登录 Apify 账号' });
      return;
    }
    const buildId = safeDecodeURIComponent(route.slice('/api/apify/builds/'.length)).trim();
    if (!/^[A-Za-z0-9]{10,32}$/.test(buildId)) {
      throw new RequestError(400, '无效的云端构建 ID');
    }
    const statusData = await getCloudBuildStatusAndLog({
      token: activeApifyToken,
      buildId,
      proxyUrl: activeProxyUrl || undefined,
    });
    sendJson(res, 200, { ok: true, ...statusData });
    return;
  }

  // 2. Single Actor Detail Inspection
  if (route.startsWith('/api/actors/') && req.method === 'GET') {
    const slug = safeDecodeURIComponent(route.slice('/api/actors/'.length));
    assertValidActorSlug(slug);
    const dir = path.join(repoRoot, 'actors', slug);
    await assertLocalActorExists(dir, slug);
    const [actorJson, inputSchema, outputSchema, datasetSchema, pkgJson, readme] = await Promise.all([
      fs.readFile(path.join(dir, '.actor', 'actor.json'), 'utf8'),
      fs.readFile(path.join(dir, '.actor', 'input_schema.json'), 'utf8'),
      fs.readFile(path.join(dir, '.actor', 'output_schema.json'), 'utf8').catch(() => '{}'),
      fs.readFile(path.join(dir, '.actor', 'dataset_schema.json'), 'utf8'),
      fs.readFile(path.join(dir, 'package.json'), 'utf8'),
      fs.readFile(path.join(dir, 'README.md'), 'utf8').catch(() => ''),
    ]);
    sendJson(res, 200, {
      ok: true,
      slug,
      actorJson: JSON.parse(actorJson),
      inputSchema: JSON.parse(inputSchema),
      outputSchema: JSON.parse(outputSchema),
      datasetSchema: JSON.parse(datasetSchema),
      packageJson: JSON.parse(pkgJson),
      readme,
    });
    return;
  }

  // 3. Proxy Settings & Connectivity Check
  if (route === '/api/settings/proxy' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const candidate = String(body.proxyUrl ?? '').trim();
    if (candidate) {
      if (!URL.canParse(candidate)) throw new RequestError(400, '代理地址无效');
      const parsedProxy = new URL(candidate);
      if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsedProxy.protocol)) {
        throw new RequestError(400, '代理协议仅支持 http / https / socks5 / socks5h');
      }
      if (!parsedProxy.hostname || parsedProxy.pathname !== '/' || parsedProxy.search || parsedProxy.hash) {
        throw new RequestError(400, '代理地址仅允许包含协议、主机与端口');
      }
      const lowerHost = parsedProxy.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      const ipFamily = net.isIP(lowerHost);
      const isMappedV4Metadata =
        lowerHost.startsWith('::ffff:') &&
        net.isIPv4(lowerHost.slice(7)) &&
        BLOCKED_PROXY_METADATA_IPS.check(lowerHost.slice(7), 'ipv4');
      if (
        lowerHost === 'metadata.google.internal' ||
        lowerHost === 'metadata' ||
        isMappedV4Metadata ||
        (ipFamily === 4 && BLOCKED_PROXY_METADATA_IPS.check(lowerHost, 'ipv4')) ||
        (ipFamily === 6 && BLOCKED_PROXY_METADATA_IPS.check(lowerHost, 'ipv6'))
      ) {
        throw new RequestError(400, '禁止将链路本地或云元数据地址配置为代理');
      }
    }
    const t0 = Date.now();
    try {
      await fetchStorePage({ limit: 1, offset: 0 }, candidate);
      applyProxyEnv(candidate);
      radarCache.clear();
      sendJson(res, 200, {
        ok: true,
        proxyUrl: activeProxyUrl,
        reachable: true,
        latencyMs: Date.now() - t0,
      });
    } catch (err) {
      sendJson(res, 200, {
        ok: false,
        proxyUrl: activeProxyUrl,
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  // 4. Radar: Breakouts (with 90s cache)
  if (route === '/api/radar/breakouts' && req.method === 'GET') {
    let filters: ReturnType<typeof parseRadarFilters>;
    try {
      filters = parseRadarFilters(url.searchParams.get('scan') ?? '600', url.searchParams.get('minUsers') ?? '300', url.searchParams.get('minFreshness') ?? '0.35');
    } catch (err) {
      throw new RequestError(400, (err as Error).message);
    }
    const { minUsers30Days, minFreshness } = filters;
    const scanTotal = Math.min(2000, filters.scanTotal);
    const skipCache = url.searchParams.get('refresh') === '1';
    const cacheKey = `breakouts:${scanTotal}:${minUsers30Days}:${minFreshness}`;

    const cached = getCached<Record<string, unknown>>(cacheKey, skipCache);
    if (cached) {
      sendJson(res, 200, { ...cached, fromCache: true });
      return;
    }

    const pageCount = Math.ceil(scanTotal / 100);
    const offsets = Array.from({ length: pageCount }, (_, i) => i * 100);

    const t0 = Date.now();
    const pages = await mapConcurrent(offsets, 6, async (offset) => {
      const p = await fetchStorePage({ limit: Math.min(100, scanTotal - offset), offset });
      return p.data.items ?? [];
    });
    const allItems = pages.flat();
    const breakouts = filterBreakoutActors(allItems, { minUsers30Days, minFreshness });

    const responsePayload = {
      ok: true,
      scanned: allItems.length,
      elapsedMs: Date.now() - t0,
      count: breakouts.length,
      breakouts: breakouts.slice(0, 60),
      fromCache: false,
    };
    setCached(cacheKey, responsePayload);
    sendJson(res, 200, responsePayload);
    return;
  }

  // 5. Radar: Niche Keyword Verification
  if (route === '/api/radar/niche' && req.method === 'GET') {
    const keyword = (url.searchParams.get('keyword') ?? '').trim();
    const skipCache = url.searchParams.get('refresh') === '1';
    if (!keyword) {
      sendJson(res, 400, { ok: false, error: '请输入要验证的关键词' });
      return;
    }
    const cacheKey = `niche:${keyword.toLowerCase()}`;
    const cached = getCached<Record<string, unknown>>(cacheKey, skipCache);
    if (cached) {
      sendJson(res, 200, { ...cached, fromCache: true });
      return;
    }

    const t0 = Date.now();
    const resp = await fetchStorePage({ search: keyword, limit: 100, offset: 0 });
    const analysis = analyzeNicheDemand(keyword, resp.data.items ?? [], resp.data.total ?? 0);
    const responsePayload = {
      ok: true,
      elapsedMs: Date.now() - t0,
      analysis,
      fromCache: false,
    };
    setCached(cacheKey, responsePayload);
    sendJson(res, 200, responsePayload);
    return;
  }

  // 6. Radar: Competitor Creator Portfolio Teardown
  if (route === '/api/radar/creator' && req.method === 'GET') {
    const username = (url.searchParams.get('username') ?? '').trim().replace(/^@+/, '').trim();
    const skipCache = url.searchParams.get('refresh') === '1';
    if (!username) {
      sendJson(res, 400, { ok: false, error: '请输入对标开发者用户名' });
      return;
    }
    const cacheKey = `creator:${username.toLowerCase()}`;
    const cached = getCached<Record<string, unknown>>(cacheKey, skipCache);
    if (cached) {
      sendJson(res, 200, { ...cached, fromCache: true });
      return;
    }

    const t0 = Date.now();
    const first = await fetchStorePage({ username, limit: 100, offset: 0 });
    const total = Math.min(first.data.total ?? 0, 2000);
    const allItems: StoreActorItem[] = [...(first.data.items ?? [])];

    if (total > 100) {
      const offsets: number[] = [];
      for (let off = 100; off < total; off += 100) offsets.push(off);
      const pages = await mapConcurrent(offsets, 6, async (offset) => {
        const p = await fetchStorePage({ username, limit: 100, offset });
        return p.data.items ?? [];
      });
      for (const p of pages) allItems.push(...p);
    }

    const exact = allItems.filter(
      (x) => x.username.toLowerCase() === username.toLowerCase(),
    );
    const analysis = analyzeCreatorPortfolio(username, exact);
    const responsePayload = {
      ok: true,
      elapsedMs: Date.now() - t0,
      analysis,
      fromCache: false,
    };
    setCached(cacheKey, responsePayload);
    sendJson(res, 200, responsePayload);
    return;
  }

  // 7. Live Debugger: Google Ads Transparency Scraper
  if (route === '/api/playground/google-ads' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const rawQuery = String(body.query ?? 'shopify.com').trim();
    if (!rawQuery) {
      sendJson(res, 400, { ok: false, error: '请输入域名、广告主名称或 AR 编号' });
      return;
    }
    const region = String(body.region ?? 'US').trim().toUpperCase() || 'US';
    if (!/^(?:ALL|[A-Z]{2})$/.test(region)) {
      throw new RequestError(400, '投放地区代码无效（示例：US、GB、ALL）');
    }
    const adFormatRaw = String(body.adFormat ?? 'ALL').trim().toUpperCase();
    if (!['ALL', 'TEXT', 'IMAGE', 'VIDEO'].includes(adFormatRaw)) {
      throw new RequestError(400, '广告格式仅支持 ALL / TEXT / IMAGE / VIDEO');
    }
    const adFormat = adFormatRaw as AdFormatFilter;
    const rawMaxAds = Number(body.maxAds ?? 6);
    if (!Number.isFinite(rawMaxAds)) {
      throw new RequestError(400, '条数上限必须为有效数字');
    }
    const maxAds = Math.min(50, Math.max(1, Math.trunc(rawMaxAds)));
    const enrichDetails = Boolean(body.enrichDetails);

    const searchType: 'domain' | 'advertiserId' | 'advertiserName' = /^AR\d+$/i.test(rawQuery)
      ? 'advertiserId'
      : rawQuery.includes('.') && !rawQuery.includes(' ')
        ? 'domain'
        : 'advertiserName';

    const reqSignal = createRequestSignal(res, 45_000);
    const httpEngine = new HttpEngine({
      maxConcurrency: 4,
      maxRetries: 2,
      timeoutMs: 15_000,
      signal: reqSignal.signal,
    });
    const items: unknown[] = [];
    const billing = new BillingGuard({
      actorName: 'google-ads-transparency-scraper',
      events: googleAdsActorDefinition.events,
      simulationMode: true,
      pushDataAdapter: async (item) => {
        items.push(item);
      },
      getBytesDownloaded: () => httpEngine.getBytesDownloaded(),
      getEstimatedProxyCostUsd: () => httpEngine.getEstimatedProxyCostUsd(),
    });

    let upstreamWarning: string | null = null;
    try {
      const creatives = await scrapeGoogleAdsForTarget(
        {
          query:
            searchType === 'domain'
              ? normalizeDomain(rawQuery)
              : searchType === 'advertiserId'
                ? rawQuery.toUpperCase()
                : rawQuery,
          type: searchType,
        },
        { http: httpEngine, billing, region, adFormat, maxAds, enrichDetails },
      );

      for (const c of creatives) {
        if (reqSignal.signal.aborted) break;
        const { pushed } = await billing.chargeAndPush(c, { eventName: 'ad-scraped' });
        if (pushed) await chargeDeliveredDetails(billing, c);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await billing.charge({
        eventName: 'ad-scraped',
        payload: { isError: true, errorMessage: msg },
      });
      upstreamWarning = msg;
    } finally {
      reqSignal.cleanup();
    }

    const telemetry = billing.getTelemetryReport();
    sendJson(res, 200, {
      ok: true,
      items,
      upstreamWarning,
      telemetry,
    });
    return;
  }

  // 8. Live Debugger: YouTube & Shorts Transcript Extractor
  if (route === '/api/playground/youtube-transcript' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const urlsRaw: string[] = Array.isArray(body.videoUrls)
      ? body.videoUrls.map(String).map((s) => s.trim()).filter(Boolean)
      : String(body.videoUrls ?? '')
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    const preferredLanguage = String(body.preferredLanguage ?? 'en').trim() || 'en';
    const translateToLanguage = body.translateToLanguage
      ? String(body.translateToLanguage).trim()
      : undefined;

    if (urlsRaw.length === 0) {
      sendJson(res, 400, { ok: false, error: '请至少输入一个 YouTube 或 Shorts 链接/ID' });
      return;
    }
    if (urlsRaw.length > 10) throw new RequestError(400, '工作台每次最多调试 10 个视频');

    const reqSignal = createRequestSignal(res, 60_000);
    const httpEngine = new HttpEngine({
      maxConcurrency: 4,
      timeoutMs: 18_000,
      signal: reqSignal.signal,
    });
    const items: unknown[] = [];
    const skipped: Array<{ input: string; code: string; reason: string }> = [];

    const billing = new BillingGuard({
      actorName: 'youtube-transcript-extractor',
      events: youtubeTranscriptActorDefinition.events,
      simulationMode: true,
      pushDataAdapter: async (item) => {
        items.push(item);
      },
      getBytesDownloaded: () => httpEngine.getBytesDownloaded(),
      getEstimatedProxyCostUsd: () => httpEngine.getEstimatedProxyCostUsd(),
    });

    try {
      for (const u of urlsRaw) {
        if (reqSignal.signal.aborted) break;
        const outcome = await extractYoutubeTranscriptForInput(u, {
          http: httpEngine,
          preferredLanguage,
          fallbackToAnyLanguage: true,
          translateToLanguage: translateToLanguage || undefined,
          includeSegments: true,
        });

        if (outcome.ok) {
          await billing.chargeAndPush(outcome.record, { eventName: 'video-transcribed' });
        } else {
          skipped.push({
            input: outcome.inputUrlOrId,
            code: outcome.code,
            reason: outcome.reason,
          });
        }
      }
    } finally {
      reqSignal.cleanup();
    }

    const telemetry = billing.getTelemetryReport();
    sendJson(res, 200, {
      ok: true,
      items,
      skipped,
      telemetry,
    });
    return;
  }

  // 9. Live Debugger: Real Standby MCP Streamable HTTP JSON-RPC Tester
  if (route === '/api/playground/mcp-call' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const actorSlug = String(body.actorSlug ?? 'google-ads-transparency-scraper');
    const definition = actorsBySlug.get(actorSlug);
    if (!definition) throw new RequestError(400, '未知的调试项目');
    if (!['tools/list', 'tools/call'].includes(body.method)) throw new RequestError(400, '未知的调试方法');
    if (
      body.arguments !== undefined &&
      (!body.arguments || typeof body.arguments !== 'object' || Array.isArray(body.arguments))
    ) {
      throw new RequestError(400, 'MCP 工具参数必须为 JSON 对象');
    }
    const requestedToolName =
      body.toolName !== undefined ? String(body.toolName).trim() : definition.mcpTools[0]!.name;
    if (!definition.mcpTools.some((t) => t.name === requestedToolName)) {
      throw new RequestError(400, `未知的 MCP 工具名: ${requestedToolName}`);
    }

    const reqSignal = createRequestSignal(res, 45_000);
    const handle = await startStandbyServer(definition as any, {
      port: 0,
      host: '127.0.0.1',
      simulationMode: true,
    });

    const t0 = Date.now();
    try {
      const probeRes = await fetch(`http://127.0.0.1:${handle.port}/`, {
        headers: {
          'x-apify-container-server-readiness-probe': '1',
          connection: 'close',
        },
        signal: reqSignal.signal,
      });
      const probeBody = await probeRes.json();

      const rpcRequest =
        body.method === 'tools/list'
          ? { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
          : {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: {
                name: requestedToolName,
                arguments: body.arguments ?? {},
              },
            };

      const mcpRes = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          connection: 'close',
        },
        body: JSON.stringify(rpcRequest),
        signal: reqSignal.signal,
      });
      const rpcResponse = await mcpRes.json();

      sendJson(res, 200, {
        ok: true,
        rpcSucceeded: isSuccessfulDebugRpc(mcpRes.ok, rpcRequest, rpcResponse),
        elapsedMs: Date.now() - t0,
        readinessProbe: { statusCode: probeRes.status, body: probeBody },
        rpcRequest,
        rpcResponse,
      });
    } finally {
      reqSignal.cleanup();
      handle.server.closeAllConnections?.();
      await handle.close().catch(() => undefined);
    }
    return;
  }

  // 10. Factory: Create & Auto-Build New Standalone Actor
  if (route === '/api/factory/create-actor' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const slug = String(body.slug ?? '').trim().toLowerCase();
    assertValidActorSlug(slug);
    const eventName = String(body.eventName ?? 'item-scraped').trim() || 'item-scraped';
    const pricePerThousandUsd = Number(body.pricePerThousandUsd ?? 2.5);

    const created = await withActorFiles(slug, async () => {
      let result: Awaited<ReturnType<typeof scaffoldActor>>;
      try {
        result = await scaffoldActor({ slug, rootDir: repoRoot, eventName, pricePerThousandUsd });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new RequestError(msg.includes('already exists') ? 409 : 400, msg);
      }
      try {
        await buildActor(result.actorDir);
      } catch (err) {
        await fs.rm(result.actorDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
      return result;
    });

    const actors = await scanLocalActors();
    sendJson(res, 200, {
      ok: true,
      created,
      actors,
    });
    return;
  }

  // 11. Factory: Rebuild Single Actor or All Actors
  if (route === '/api/factory/build-all' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (Object.hasOwn(body, 'slug')) {
      const targetSlug = String(body.slug ?? '').trim();
      assertValidActorSlug(targetSlug);
      const actorDir = path.join(repoRoot, 'actors', targetSlug);
      await assertLocalActorExists(actorDir, targetSlug);
      const { stdout, stderr } = await withActorFiles(targetSlug, () => buildActor(actorDir));
      const actors = await scanLocalActors();
      sendJson(res, 200, { ok: true, log: `${stdout}\n${stderr}`.trim(), actors });
      return;
    }

    const npmCli = process.env.npm_execpath || (process.platform === 'win32'
      ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined);
    const args = [...(npmCli ? [npmCli] : []), 'run', 'build'];
    const { stdout, stderr } = await withActorFiles('*', () =>
      execFileAsync(npmCli ? process.execPath : 'npm', args, {
        cwd: repoRoot,
        timeout: 180_000,
        maxBuffer: 10 * 1024 * 1024,
      }),
    );
    const actors = await scanLocalActors();
    sendJson(res, 200, {
      ok: true,
      log: `${stdout}\n${stderr}`.trim(),
      actors,
    });
    return;
  }

  // 12. Factory: Delete Scaffolded Test Actor (protects core flagship Actors)
  if (route.startsWith('/api/factory/actors/') && req.method === 'DELETE') {
    const slug = safeDecodeURIComponent(route.slice('/api/factory/actors/'.length));
    assertValidActorSlug(slug);
    if (actorsBySlug.has(slug)) {
      sendJson(res, 400, { ok: false, error: '核心首发主力项目已启用防误删保护' });
      return;
    }
    const dir = path.join(repoRoot, 'actors', slug);
    await assertLocalActorExists(dir, slug);
    await withActorFiles(slug, () => fs.rm(dir, { recursive: true, force: true }));
    const actors = await scanLocalActors();
    sendJson(res, 200, { ok: true, deleted: slug, actors });
    return;
  }

  sendJson(res, 404, { ok: false, error: `Unknown API endpoint: ${route}` });
}

export function createWebConsoleServer() {
  let changingAccount = false;
  return http.createServer({
    headersTimeout: 15_000,
    requestTimeout: 180_000,
    keepAliveTimeout: 5_000,
  }, async (req, res) => {
    try {
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('referrer-policy', 'no-referrer');

      const port = req.socket.localPort;
      const allowedHosts = ['127.0.0.1', 'localhost', '[::1]'].map((h) => port === 80 ? h : `${h}:${port}`);
      const host = req.headers.host?.toLowerCase();
      const secFetchSite = req.headers['sec-fetch-site'];
      if (!host || !allowedHosts.includes(host) ||
          (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) ||
          secFetchSite === 'cross-site' ||
          secFetchSite === 'same-site') {
        throw new RequestError(403, '工作台只接受本机同源请求');
      }
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const ct = (req.headers['content-type'] ?? '').toLowerCase();
          const secFetchMode = req.headers['sec-fetch-mode'];
          if (
            ct.startsWith('application/x-www-form-urlencoded') ||
            ct.startsWith('multipart/form-data') ||
            (secFetchSite !== undefined && ct.startsWith('text/plain')) ||
            secFetchMode === 'navigate' ||
            secFetchMode === 'no-cors'
          ) {
            throw new RequestError(415, '工作台接口不接受表单提交');
          }
        }
        const authChange = req.method === 'POST' && ['/api/apify/login', '/api/apify/logout'].includes(url.pathname);
        if (authChange && changingAccount) throw new RequestError(409, '正在更新登录状态，请稍后重试');
        if (authChange) changingAccount = true;
        try { await handleApi(req, res, url); }
        finally { if (authChange) changingAccount = false; }
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const decodedPathname = safeDecodeURIComponent(url.pathname);
      const relPath = decodedPathname === '/' ? 'index.html' : decodedPathname.replace(/^\/+/, '');
      const fullPath = path.resolve(publicDir, relPath);
      const publicPrefix = publicDir.endsWith(path.sep) ? publicDir : `${publicDir}${path.sep}`;
      if (!fullPath.startsWith(publicPrefix)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const fileStat = await fs.lstat(fullPath).catch(() => null);
      if (!fileStat || !fileStat.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const content = req.method === 'HEAD' ? null : await fs.readFile(fullPath).catch(() => null);
      if (req.method !== 'HEAD' && !content) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : content!);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[WebConsole Error]: ${message}`);
      if (!res.headersSent) {
        sendJson(res, err instanceof RequestError ? err.status : 500, { ok: false, error: message });
      }
    }
  });
}

async function startWebConsole(): Promise<void> {
  const host = process.env.WEB_HOST || '127.0.0.1';
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('含本机账号凭证的工作台仅支持 WEB_HOST=localhost、127.0.0.1 或 ::1');
  }
  const port = Number(process.env.WEB_PORT || 3300);
  await autoDetectLocalProxyIfUnset();
  await restoreApifySessionIfPresent();
  const server = createWebConsoleServer();
  const displayHost = host.includes(':') ? `[${host}]` : host;
  server.listen(port, host, () => {
    console.log(
      `\n[Apify Matrix Workbench] Listening on http://${displayHost}:${port} (Proxy: ${activeProxyUrl ? 'enabled' : 'DIRECT'})\n`,
    );
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void startWebConsole();
}
