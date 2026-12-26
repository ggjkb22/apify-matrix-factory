import dns from 'node:dns/promises';
import net from 'node:net';
import { BillingGuard, HttpEngine, startStandbyServer } from '@factory/actor-core';
import { googleAdsActorDefinition } from '../actors/google-ads-transparency-scraper/src/actor-definition.js';
import { scrapeGoogleAdsForTarget } from '../actors/google-ads-transparency-scraper/src/google-ads-client.js';
import { youtubeTranscriptActorDefinition } from '../actors/youtube-transcript-extractor/src/actor-definition.js';
import { extractYoutubeTranscriptForInput } from '../actors/youtube-transcript-extractor/src/youtube-client.js';
import { appleAppStoreActorDefinition } from '../actors/apple-app-store-scraper/src/actor-definition.js';
import { fetchAppStoreReviews } from '../actors/apple-app-store-scraper/src/app-store-client.js';
import { googleNewsActorDefinition } from '../actors/google-news-rss-scraper/src/actor-definition.js';
import { searchGoogleNewsArticles } from '../actors/google-news-rss-scraper/src/google-news-client.js';
import { shopifyProductsActorDefinition } from '../actors/shopify-store-products-scraper/src/actor-definition.js';
import { scrapeShopifyStoreProducts } from '../actors/shopify-store-products-scraper/src/shopify-client.js';
import shopifyCanary from './shopify-canary.json' with { type: 'json' };
import { websiteContactsActorDefinition } from '../actors/website-contact-email-scraper/src/actor-definition.js';
import { extractContactsForDomain } from '../actors/website-contact-email-scraper/src/contact-client.js';
import { googlePlayActorDefinition } from '../actors/google-play-store-scraper/src/actor-definition.js';
import { fetchGooglePlayReviews } from '../actors/google-play-store-scraper/src/google-play-client.js';
import { youtubeSearchCommentsActorDefinition } from '../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { searchYoutubeVideos } from '../actors/youtube-search-comments-scraper/src/youtube-search-client.js';
import { googleAutocompleteActorDefinition } from '../actors/google-autocomplete-scraper/src/actor-definition.js';
import { expandGoogleAutocomplete } from '../actors/google-autocomplete-scraper/src/autocomplete-client.js';
import { atsTechJobsActorDefinition } from '../actors/ats-tech-jobs-scraper/src/actor-definition.js';
import { scrapeAtsCompanyJobs } from '../actors/ats-tech-jobs-scraper/src/ats-jobs-client.js';
import { emailVerifierActorDefinition } from '../actors/email-verifier-validator/src/actor-definition.js';
import { verifySingleEmail } from '../actors/email-verifier-validator/src/email-verifier-client.js';
import { youtubeChannelVideosActorDefinition } from '../actors/youtube-channel-videos-scraper/src/actor-definition.js';
import { scrapeYouTubeChannel } from '../actors/youtube-channel-videos-scraper/src/youtube-channel-client.js';
import { linkedinAdLibraryActorDefinition } from '../actors/linkedin-ad-library-scraper/src/actor-definition.js';
import { scrapeLinkedInAdLibraryQuery } from '../actors/linkedin-ad-library-scraper/src/linkedin-ads-client.js';
import { websiteMarkdownRagActorDefinition } from '../actors/website-markdown-rag-scraper/src/actor-definition.js';
import { extractMarkdownPage } from '../actors/website-markdown-rag-scraper/src/markdown-client.js';

interface CanaryMetric {
  actor: string;
  scenario: string;
  itemsVerified: number;
  durationMs: number;
  bytesDownloaded: number;
  kbPerItem: number;
  grossRevenueUsd: number;
  netProfitUsd: number;
  netMarginPct: number;
}

async function callMcpToolJsonRpc(port: number, toolName: string, args: Record<string, unknown>) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      connection: 'close',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) {
    throw new Error(`MCP HTTP status ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as Record<string, any>;
}

function makeHarness(actorName: string, events: Record<string, any>) {
  const http = new HttpEngine({ maxConcurrency: 6, timeoutMs: 20_000 });
  const pushed: unknown[] = [];
  const billing = new BillingGuard({
    actorName,
    events,
    simulationMode: true,
    pushDataAdapter: async (item) => {
      pushed.push(item);
    },
    getBytesDownloaded: () => http.getBytesDownloaded(),
    getEstimatedProxyCostUsd: () => http.getEstimatedProxyCostUsd(),
  });
  return { http, pushed, billing };
}

async function ensureLiveNetworkProxyIfNeeded(): Promise<void> {
  const hasExplicitProxy = Boolean(
    process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy,
  );

  // Detect Clash Fake-IP (198.18.0.0/15) so publicTarget Actors verify DNS via DoH instead of failing on fake IPs
  let isFakeIpDns = false;
  try {
    const answers = await dns.lookup('apify.com', { all: true });
    isFakeIpDns = answers.some((a) => a.family === 4 && /^198\.1[89]\./.test(a.address));
  } catch {
    // Ignore local lookup error
  }

  if (!hasExplicitProxy) {
    const hasLocal7890 = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: 7890 });
      const done = (ok: boolean) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(250);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });
    if (hasLocal7890) {
      let directReachable = false;
      if (!isFakeIpDns) {
        try {
          const probe = await fetch('https://dns.google/resolve?name=apify.com&type=A', {
            signal: AbortSignal.timeout(2500),
          });
          directReachable = probe.ok;
        } catch {
          directReachable = false;
        }
      }
      if (!directReachable) {
        process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
        process.env.HTTP_PROXY = 'http://127.0.0.1:7890';
        console.log('[Live Canary] Auto-enabled local proxy http://127.0.0.1:7890');
      }
    }
  }

  if (isFakeIpDns && !process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL) {
    process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL = 'https://dns.google/resolve';
    console.log('[Live Canary] Detected 198.18.0.0/15 Fake-IP DNS; auto-enabled DoH resolver https://dns.google/resolve');
  }
}

function parseSmokeArgs(argv: string[]): { actorFilter: string | null } {
  let actorFilter: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') continue;
    if (arg.startsWith('--actor=')) {
      const val = arg.slice('--actor='.length).trim();
      if (!val) throw new Error('Missing Actor slug in --actor=<slug>');
      actorFilter = val;
      continue;
    }
    if (arg === '--actor') {
      const next = argv[i + 1]?.trim();
      if (!next || next.startsWith('-')) throw new Error('Missing Actor slug after --actor <slug>');
      actorFilter = next;
      i += 1;
      continue;
    }
    throw new Error(`Unknown smoke-live argument "${arg}". Supported: --actor=<slug> or --actor <slug>`);
  }
  return { actorFilter };
}

async function main(): Promise<void> {
  const { actorFilter } = parseSmokeArgs(process.argv.slice(2));
  await ensureLiveNetworkProxyIfNeeded();

  console.log(
    `\n🚀 [Apify Matrix Factory] Starting Full 14-Actor Real-Network Live Canary Verification${actorFilter ? ` (filter: ${actorFilter})` : ''}...\n`,
  );
  const metrics: CanaryMetric[] = [];

  const cases: Array<{
    slug: string;
    scenario: string;
    run: () => Promise<{ pushedCount: number; report: ReturnType<BillingGuard['getTelemetryReport']>; elapsed: number }>;
  }> = [
    {
      slug: 'google-ads-transparency-scraper',
      scenario: 'shopify.com active ads (5 creatives)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('google-ads-transparency-scraper', googleAdsActorDefinition.events);
        const t0 = Date.now();
        const ads = await scrapeGoogleAdsForTarget(
          { query: 'shopify.com', type: 'domain' },
          { http, billing, region: 'US', adFormat: 'ALL', maxAds: 5, enrichDetails: false },
        );
        for (const ad of ads) await billing.chargeAndPush(ad, { eventName: 'ad-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 Google Ads, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'youtube-transcript-extractor',
      scenario: 'Watch EN transcript (<50KB/video) + unbilled invalid skip',
      run: async () => {
        const { http, pushed, billing } = makeHarness('youtube-transcript-extractor', youtubeTranscriptActorDefinition.events);
        const t0 = Date.now();
        const okRes = await extractYoutubeTranscriptForInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ', {
          http,
          preferredLanguage: 'en',
          fallbackToAnyLanguage: true,
          includeSegments: true,
        });
        if (!okRes.ok) throw new Error(`YouTube transcript failed: ${okRes.reason}`);
        if (okRes.record.bytesFetchedForVideo > 50 * 1024) {
          throw new Error(`YouTube bandwidth exceeded 50KB: ${okRes.record.bytesFetchedForVideo}`);
        }
        await billing.chargeAndPush(okRes.record, { eventName: 'video-transcribed' });
        const invalid = await extractYoutubeTranscriptForInput('invalid', {
          http, preferredLanguage: 'en', fallbackToAnyLanguage: true, includeSegments: true,
        });
        if (invalid.ok || pushed.length !== 1) throw new Error('Unexpected transcript or charge count');
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'apple-app-store-scraper',
      scenario: 'Instagram iOS reviews + sentiment/pain-point NLP (5 reviews)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('apple-app-store-scraper', appleAppStoreActorDefinition.events);
        const t0 = Date.now();
        const reviews = await fetchAppStoreReviews(http, { appId: '389801252', country: 'us', maxReviews: 5 });
        for (const r of reviews) await billing.chargeAndPush(r, { eventName: 'review-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 App Store reviews, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'google-news-rss-scraper',
      scenario: 'OpenAI US 7d real-time headlines (20 articles)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('google-news-rss-scraper', googleNewsActorDefinition.events);
        const t0 = Date.now();
        const articles = await searchGoogleNewsArticles(http, {
          query: 'OpenAI',
          country: 'US',
          language: 'en-US',
          timeWindow: '7d',
          maxArticles: 20,
        });
        for (const a of articles) await billing.chargeAndPush(a, { eventName: 'article-scraped' });
        if (pushed.length < 5) throw new Error(`Expected >=5 Google News articles, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'shopify-store-products-scraper',
      scenario: 'Shopify Dawn demo catalog & variant prices (20 products)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('shopify-store-products-scraper', shopifyProductsActorDefinition.events);
        const t0 = Date.now();
        const prods = await scrapeShopifyStoreProducts(http, {
          storeUrl: shopifyCanary.storeUrls[0]!,
          maxProducts: 20,
          onlyInStock: false,
        });
        for (const p of prods) await billing.chargeAndPush(p, { eventName: 'product-scraped' });
        if (pushed.length < 5) throw new Error(`Expected >=5 Shopify products, got ${pushed.length}`);
        if (!prods.some((p) => p.variants.some((v) => v.variantId && typeof v.price === 'number' && v.price >= 0))) {
          throw new Error('Expected a Shopify variant with an ID and price');
        }
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'website-contact-email-scraper',
      scenario: 'apify.com + shopify.com + cloudflare.com emails, socials & tech stack (3 domains)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('website-contact-email-scraper', websiteContactsActorDefinition.events);
        const t0 = Date.now();
        const records = await Promise.all(
          ['https://apify.com', 'https://www.shopify.com', 'https://www.cloudflare.com'].map((urlOrDomain) =>
            extractContactsForDomain(http, { urlOrDomain, maxPagesPerDomain: 1 }),
          ),
        );
        for (const rec of records) {
          if (rec) await billing.chargeAndPush(rec, { eventName: 'domain-enriched' });
        }
        if (pushed.length < 2) throw new Error(`Expected >=2 enriched domains, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'google-play-store-scraper',
      scenario: 'Instagram Android reviews + sentiment NLP (5 reviews)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('google-play-store-scraper', googlePlayActorDefinition.events);
        const t0 = Date.now();
        const reviews = await fetchGooglePlayReviews(http, {
          appId: 'com.instagram.android',
          country: 'US',
          language: 'en',
          maxReviews: 5,
        });
        for (const r of reviews) await billing.chargeAndPush(r, { eventName: 'review-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 Google Play reviews, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'youtube-search-comments-scraper',
      scenario: 'YouTube InnerTube search "AI agents" (5 videos)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('youtube-search-comments-scraper', youtubeSearchCommentsActorDefinition.events);
        const t0 = Date.now();
        const videos = await searchYoutubeVideos(http, { query: 'AI agents', maxVideos: 5, country: 'US', language: 'en' });
        for (const v of videos) await billing.chargeAndPush(v, { eventName: 'video-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 YouTube search videos, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'google-autocomplete-scraper',
      scenario: 'Google Web autocomplete "ai agent" (QUESTIONS expansion)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('google-autocomplete-scraper', googleAutocompleteActorDefinition.events);
        const t0 = Date.now();
        const kws = await expandGoogleAutocomplete(http, {
          seedKeyword: 'ai agent',
          source: 'web',
          expansionMode: 'QUESTIONS',
          country: 'us',
          language: 'en',
          maxSuggestions: 30,
        });
        for (const k of kws) await billing.chargeAndPush(k, { eventName: 'keyword-expanded' });
        if (pushed.length < 5) throw new Error(`Expected >=5 autocomplete keywords, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'ats-tech-jobs-scraper',
      scenario: 'greenhouse:anthropic live tech job openings (5 jobs)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('ats-tech-jobs-scraper', atsTechJobsActorDefinition.events);
        const t0 = Date.now();
        const jobs = await scrapeAtsCompanyJobs(http, { boardTarget: 'greenhouse:anthropic', maxJobs: 5, remoteOnly: false });
        for (const j of jobs) await billing.chargeAndPush(j, { eventName: 'job-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 ATS jobs, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'email-verifier-validator',
      scenario: 'Live DoH MX/SPF/DMARC verification (4 emails)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('email-verifier-validator', emailVerifierActorDefinition.events);
        const t0 = Date.now();
        const cache = new Map();
        for (const em of ['jan@apify.com', 'hello@apify.com', 'demo@mailinator.com', 'user@gmial.com']) {
          const rec = await verifySingleEmail(http, em, { checkSpfDmarc: true, dnsCache: cache });
          if (rec.domain === 'apify.com' && !rec.hasMxRecords) throw new Error('Live MX lookup failed for apify.com');
          await billing.chargeAndPush(rec, { eventName: 'email-verified' });
        }
        if (pushed.length !== 4) throw new Error(`Expected 4 email checks, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'youtube-channel-videos-scraper',
      scenario: '@Apify channel profile + videos + Shorts',
      run: async () => {
        const { http, pushed, billing } = makeHarness('youtube-channel-videos-scraper', youtubeChannelVideosActorDefinition.events);
        const t0 = Date.now();
        const res = await scrapeYouTubeChannel(http, {
          channelInput: '@Apify',
          includeChannelProfile: true,
          includeVideos: true,
          maxVideos: 3,
          includeShorts: true,
          maxShorts: 3,
        });
        if (res.profile) await billing.chargeAndPush(res.profile, { eventName: 'channel-scraped' });
        for (const v of [...res.videos, ...res.shorts]) await billing.chargeAndPush(v, { eventName: 'video-scraped' });
        if (pushed.length < 4) throw new Error(`Expected >=4 channel+video records, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'linkedin-ad-library-scraper',
      scenario: 'LinkedIn Ad Library "Shopify" B2B ads (5 ads)',
      run: async () => {
        const { http, pushed, billing } = makeHarness('linkedin-ad-library-scraper', linkedinAdLibraryActorDefinition.events);
        const t0 = Date.now();
        const ads = await scrapeLinkedInAdLibraryQuery(http, {
          query: 'Shopify',
          queryType: 'advertiser',
          country: 'ALL',
          dateOption: 'last-30-days',
          maxAds: 5,
          enrichDetails: false,
        });
        for (const a of ads) await billing.chargeAndPush(a, { eventName: 'ad-scraped' });
        if (pushed.length < 2) throw new Error(`Expected >=2 LinkedIn ads, got ${pushed.length}`);
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
    {
      slug: 'website-markdown-rag-scraper',
      scenario: 'docs.apify.com/platform/actors -> clean LLM Markdown',
      run: async () => {
        const { http, pushed, billing } = makeHarness('website-markdown-rag-scraper', websiteMarkdownRagActorDefinition.events);
        const t0 = Date.now();
        const page = await extractMarkdownPage(http, {
          url: 'https://docs.apify.com/platform/actors',
          maxChars: 20_000,
          includeLinks: true,
        });
        if (!page) throw new Error('Failed to extract Markdown from docs.apify.com');
        await billing.chargeAndPush(page, { eventName: 'page-extracted' });
        return { pushedCount: pushed.length, report: billing.getTelemetryReport(), elapsed: Date.now() - t0 };
      },
    },
  ];

  const selectedCases = actorFilter ? cases.filter((c) => c.slug === actorFilter) : cases;
  if (selectedCases.length === 0) {
    throw new Error(`No canary test matched --actor=${actorFilter}`);
  }

  const failures: string[] = [];
  for (const c of selectedCases) {
    try {
      const { pushedCount, report, elapsed } = await c.run();
      if (!pushedCount || !report.bytesDownloaded || report.totalChargedEvents < pushedCount) {
        throw new Error(`Output mismatch: ${pushedCount} rows, ${report.totalChargedEvents} events, ${report.bytesDownloaded} bytes`);
      }
      metrics.push({
        actor: c.slug,
        scenario: c.scenario,
        itemsVerified: pushedCount,
        durationMs: elapsed,
        bytesDownloaded: report.bytesDownloaded,
        kbPerItem: report.kilobytesPerChargedEvent,
        grossRevenueUsd: report.grossRevenueUsd,
        netProfitUsd: report.estimatedNetProfitUsd,
        netMarginPct: report.estimatedNetMarginPct,
      });
      if (!Number.isFinite(report.estimatedNetMarginPct) || report.estimatedNetMarginPct < 70) {
        throw new Error(`Estimated net margin ${report.estimatedNetMarginPct}% fell below the 70% gate`);
      }
      console.log(`[OK] ${c.slug}: ${pushedCount} items in ${elapsed}ms`);
    } catch (error) {
      const detail = `${c.slug}: ${error instanceof Error ? error.message : String(error)}`;
      failures.push(detail);
      console.error(`[FAIL] ${detail}`);
    }
  }

  // Exercise the email Actor through its real MCP transport as well.
  if (!actorFilter || actorFilter === emailVerifierActorDefinition.name) {
    const emailHandle = await startStandbyServer(emailVerifierActorDefinition, {
      port: 0,
      host: '127.0.0.1',
      simulationMode: true,
    });
    try {
      const probe = await fetch(`http://127.0.0.1:${emailHandle.port}/`, {
        headers: {
          'x-apify-container-server-readiness-probe': '1',
          connection: 'close',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (probe.status !== 200) throw new Error(`MCP readiness probe failed: ${probe.status}`);
      const res = await callMcpToolJsonRpc(emailHandle.port, 'verify_emails', {
        emails: ['jan@apify.com'],
        checkSpfDmarc: true,
      });
      const content = res?.result?.content ?? [];
      const payload = JSON.parse(content[content.length - 1]?.text ?? '{}');
      if (payload.count !== 1 || !payload.items?.[0]?.hasMxRecords) throw new Error(`MCP verify_emails failed: ${JSON.stringify(res).slice(0, 200)}`);
      console.log(`✅ [Standby MCP Live] verify_emails("jan@apify.com") -> HTTP 200 & valid JSON-RPC response`);
    } catch (error) {
      failures.push(`Standby MCP: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      emailHandle.server.closeAllConnections?.();
      await emailHandle.close().catch(() => undefined);
    }
  }

  console.log('\n📊 ================ FULL MATRIX LIVE CANARY SUMMARY ================');
  for (const m of metrics) {
    console.log(
      `• ${m.actor.padEnd(34)} | ${String(m.itemsVerified).padStart(2)} items | ${String(m.durationMs).padStart(5)}ms | ${(m.bytesDownloaded / 1024).toFixed(1).padStart(6)} KB | Estimated margin: ${m.netMarginPct.toFixed(2)}%`,
    );
  }
  console.log('====================================================================\n');
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`🎉 ALL ${metrics.length} LIVE CANARY & >=70% NET MARGIN CHECKS PASSED!\n`);
}

main().catch((err) => {
  console.error(`\n❌ [Live Canary Failed]: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
