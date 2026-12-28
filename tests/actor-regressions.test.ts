import { describe, expect, it, vi } from 'vitest';
import { BillingGuard, type ActorLogger, type HttpEngine } from '@factory/actor-core';
import { AppStoreInputSchema } from '../actors/apple-app-store-scraper/src/actor-definition.js';
import { GooglePlayInputSchema, googlePlayActorDefinition } from '../actors/google-play-store-scraper/src/actor-definition.js';
import { extractGooglePlayAppId, parseGooglePlayDetailHtml } from '../actors/google-play-store-scraper/src/google-play-client.js';
import { GoogleAdsInputSchema, googleAdsActorDefinition } from '../actors/google-ads-transparency-scraper/src/actor-definition.js';
import { LinkedInAdsInputSchema } from '../actors/linkedin-ad-library-scraper/src/actor-definition.js';
import { YoutubeSearchCommentsInputSchema } from '../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { WebsiteContactsInputSchema } from '../actors/website-contact-email-scraper/src/actor-definition.js';
import { EmailVerifierInputSchema } from '../actors/email-verifier-validator/src/actor-definition.js';
import { DnsLookupError, parseBulkEmailsText, verifySingleEmail } from '../actors/email-verifier-validator/src/email-verifier-client.js';
import { normalizeShopifyProduct, normalizeStoreOrigin, scrapeShopifyStoreProducts } from '../actors/shopify-store-products-scraper/src/shopify-client.js';
import { WebsiteMarkdownInputSchema, websiteMarkdownRagActorDefinition } from '../actors/website-markdown-rag-scraper/src/actor-definition.js';
import { discoverSitemapPages, extractMarkdownPage, htmlToCleanMarkdown } from '../actors/website-markdown-rag-scraper/src/markdown-client.js';
import { youtubeChannelVideosActorDefinition } from '../actors/youtube-channel-videos-scraper/src/actor-definition.js';
import { normalizeAshbyJobs, normalizeGreenhouseJobs } from '../actors/ats-tech-jobs-scraper/src/ats-jobs-client.js';
import {
  decodeXmlEntities,
  extractYoutubeTranscriptForInput,
  extractYoutubeVideoId,
  parseTimedTextPayload,
  selectBestCaptionTrack,
} from '../actors/youtube-transcript-extractor/src/youtube-client.js';
import { YoutubeTranscriptInputSchema, youtubeTranscriptActorDefinition } from '../actors/youtube-transcript-extractor/src/actor-definition.js';
import { extractAppStoreId, fetchAppStoreReviews, parseMzStoreReviewsResponse } from '../actors/apple-app-store-scraper/src/app-store-client.js';
import { extractContactsForDomain, extractEmailsFromHtml, extractPhonesFromHtml } from '../actors/website-contact-email-scraper/src/contact-client.js';
import { enrichAdFromDetailHtml, LinkedInAdLibraryBlockedError, parseLinkedInAdSearchHtml, scrapeLinkedInAdLibraryQuery } from '../actors/linkedin-ad-library-scraper/src/linkedin-ads-client.js';
import { extractCommentPanelToken, extractVideoId, extractVideoIdFromUrl, parseYoutubeSearchResponse } from '../actors/youtube-search-comments-scraper/src/youtube-search-client.js';
import { youtubeSearchCommentsActorDefinition } from '../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { normalizeDomain, parseCreativeDetailResponse, parsePreviewJsContent } from '../actors/google-ads-transparency-scraper/src/google-ads-client.js';
import { parseAtsBoardTarget, scrapeAtsCompanyJobs } from '../actors/ats-tech-jobs-scraper/src/ats-jobs-client.js';
import { parseGoogleNewsRssXml } from '../actors/google-news-rss-scraper/src/google-news-client.js';
import { GoogleAutocompleteInputSchema, googleAutocompleteActorDefinition } from '../actors/google-autocomplete-scraper/src/actor-definition.js';
import { parseGoogleSuggestPayload } from '../actors/google-autocomplete-scraper/src/autocomplete-client.js';
import { normalizeChannelInput, parseCompactViewCount, scrapeYouTubeChannel } from '../actors/youtube-channel-videos-scraper/src/youtube-channel-client.js';

const log: ActorLogger = { info() {}, warning() {}, error() {}, debug() {} };
const httpMock = (methods: Partial<Record<keyof HttpEngine, unknown>>) => methods as HttpEngine;

describe('YouTube player failures', () => {
  const extract = (postJson: ReturnType<typeof vi.fn>) =>
    extractYoutubeTranscriptForInput('jNQXAC9IVRw', {
      http: httpMock({ postJson, getDefaultProxyTier: () => 'custom' }),
    });

  it('reports player transport failures as upstream errors without exposing request details', async () => {
    const postJson = vi.fn().mockRejectedValue(new Error('private request details'));
    expect(await extract(postJson)).toMatchObject({
      ok: false, code: 'UPSTREAM_ERROR', reason: 'Could not retrieve YouTube player status', bytesFetchedForVideo: 0,
    });
  });

  it('does not infer video availability from HTTP errors or malformed player responses', async () => {
    const postJson = vi.fn()
      .mockResolvedValueOnce({ statusCode: 503, bytes: 15 })
      .mockResolvedValue({ statusCode: 200, bytes: 5, data: { playabilityStatus: {} } });
    expect(await extract(postJson)).toMatchObject({
      ok: false, code: 'UPSTREAM_ERROR', bytesFetchedForVideo: 20,
    });
  });

  it('keeps explicit availability and block signals even if a later player request fails', async () => {
    const unavailable = vi.fn().mockResolvedValueOnce({
      statusCode: 200, bytes: 15, data: { playabilityStatus: { status: 'UNPLAYABLE', reason: 'Video removed' } },
    }).mockRejectedValue(new Error('timeout'));
    expect(await extract(unavailable)).toMatchObject({ code: 'PRIVATE_OR_UNAVAILABLE', reason: 'Video removed' });
    const blocked = vi.fn().mockResolvedValueOnce({ statusCode: 429, bytes: 10 }).mockRejectedValue(new Error('timeout'));
    expect(await extract(blocked)).toMatchObject({ code: 'BOT_CHECK_IP_BLOCKED' });
  });
});

describe('paid input selection', () => {
  it('limits alternative-only inputs to the supplied targets and preserves empty arrays', () => {
    for (const schema of [AppStoreInputSchema, GooglePlayInputSchema]) {
      expect(schema.parse({ searchTerms: ['notes'] }).appIdsOrUrls).toEqual([]);
      expect(schema.parse({ appIdsOrUrls: [] }).appIdsOrUrls).toEqual([]);
      expect(schema.parse({}).appIdsOrUrls.length).toBeGreaterThan(0);
    }
    expect(EmailVerifierInputSchema.parse({ bulkEmailsText: 'a@example.com' }).emails).toEqual([]);
    expect(WebsiteContactsInputSchema.parse({ bulkDomainsText: '' }).urls).toEqual([]);
    expect(GoogleAdsInputSchema.parse({ advertiserIds: ['AR123'] }).domains).toEqual([]);
    expect(LinkedInAdsInputSchema.parse({ keywords: ['data'] }).advertisers).toEqual([]);
    expect(YoutubeSearchCommentsInputSchema.parse({ videoUrls: [] }).searchQueries).toEqual([]);
    expect(YoutubeSearchCommentsInputSchema.parse({ searchQueries: ['a'] }).videoUrls).toEqual([]);
  });
});

describe('verified DNS results', () => {
  it('preserves apostrophes in pasted mailbox names and one-letter domain labels', () => {
    expect(parseBulkEmailsText("O'Neil <o'neil@x.co>, b@q.ai")).toEqual(["o'neil@x.co", 'b@q.ai']);
  });
  const options = () => ({ checkSpfDmarc: true, dnsCache: new Map() });
  it('retries resolver errors and never caches an outage as an invalid recipient', async () => {
    const getJson = vi.fn().mockResolvedValue({ statusCode: 200, data: { Status: 2 } });
    const opts = options();
    await expect(verifySingleEmail(httpMock({ getJson }), 'user@example.com', opts)).rejects.toBeInstanceOf(DnsLookupError);
    expect(getJson).toHaveBeenCalledTimes(2);
    expect(opts.dnsCache.size).toBe(0);
  });
  it('keeps TXT lookup failures unknown, preserves priority zero and rejects invalid dot atoms locally', async () => {
    const getJson = vi.fn(async (_url, { searchParams }) => ({
      statusCode: 200,
      data: searchParams.type === 'MX'
        ? { Status: 0, Answer: [{ type: 15, data: '5 later.example.com.' }, { type: 15, data: '0 first.example.com.' }] }
        : { Status: 2 },
    }));
    const opts = options();
    const record = await verifySingleEmail(httpMock({ getJson }), 'user@example.com', opts);
    expect(record).toMatchObject({ status: 'valid', mxHosts: ['first.example.com', 'later.example.com'], hasSpf: null, hasDmarc: null });
    getJson.mockClear();
    expect((await verifySingleEmail(httpMock({ getJson }), 'a..b@example.com', opts)).status).toBe('invalid');
    expect(getJson).not.toHaveBeenCalled();
  });
  it('distinguishes implicit MX fallback from an explicit null MX', async () => {
    const getJson = vi.fn(async (_url, { searchParams }) => ({
      statusCode: 200, data: { Status: 0, Answer: searchParams.type === 'A' ? [{ type: 1, data: '192.0.2.5' }] : [] },
    }));
    expect((await verifySingleEmail(httpMock({ getJson }), 'user@example.com', options())).status).toBe('risky');
    const nullMx = vi.fn().mockResolvedValue({ statusCode: 200, data: { Status: 0, Answer: [{ type: 15, data: '0 .' }] } });
    expect((await verifySingleEmail(httpMock({ getJson: nullMx }), 'user@example.com', options())).status).toBe('invalid');
    expect(nullMx).toHaveBeenCalledTimes(1);
  });
});

describe('Shopify product accuracy', () => {
  const base = { id: 1, title: 'Coat', handle: 'coat' };
  const normalize = (variants: unknown[]) => normalizeShopifyProduct({ ...base, variants }, 'https://example.com', 'example.com');

  it('compares prices within each variant and represents missing inventory and prices as unknown', () => {
    expect(normalize([{ price: '25' }, { price: '90', compare_at_price: '100' }])).toMatchObject({ discountPct: 10, inStock: null });
    expect(normalize([{}])).toMatchObject({ discountPct: null, priceMin: null, priceMax: null, inStock: null });
  });

  it('keeps malformed amounts out of variant prices, product ranges and discounts', () => {
    expect(normalize([
      { price: false, compare_at_price: '20.00' },
      { price: ['50'], compare_at_price: true },
      { price: ' 12.50 ', compare_at_price: ['100'] },
    ])).toMatchObject({
      variants: [
        { price: null, compareAtPrice: 20 },
        { price: null, compareAtPrice: null },
        { price: 12.5, compareAtPrice: null },
      ],
      priceMin: 12.5, priceMax: 12.5, compareAtPriceMax: 20, discountPct: null,
    });
  });

  it('rounds half-tenths up and preserves genuine zero prices', () => {
    const discount = (price: string | number) => normalize([{ price, compare_at_price: '20.00' }])?.discountPct;
    expect(discount('15.99')).toBe(20.1);
    expect(discount(15.991)).toBe(20);
    expect(discount(0)).toBe(100);
    expect(discount('0.00')).toBe(100);
  });

  it('accepts decimal amounts but excludes blank, non-decimal and invalid prices', () => {
    const prices = ['.50', '2.', '1e-2', ' ', '0x10', '3 USD', -1, '1e999'];
    const record = normalize(prices.map((price) => ({ price, compare_at_price: '0.00' })));
    expect(record?.variants.map((v) => v.price)).toEqual([0.5, 2, 0.01, null, null, null, null, null]);
    expect(record).toMatchObject({ compareAtPriceMax: null, discountPct: null });
  });

  it('preserves page size across pages and filters without skipping offsets', async () => {
    const products = Array.from({ length: 295 }, (_, i) => ({
      id: i + 1, title: 'Coat', handle: 'coat', variants: [{ price: '2', available: true }],
    }));
    const getJson = vi.fn(async (_url, { searchParams: { limit, page } }) => ({
      statusCode: 200, data: { products: products.slice((page - 1) * limit, page * limit) },
    }));
    const result = await scrapeShopifyStoreProducts(httpMock({ getJson }), { storeUrl: 'example.com', maxProducts: 290 });
    expect(result).toHaveLength(290);
    expect(getJson).toHaveBeenCalledTimes(2);
    expect(result.at(-1)?.productId).toBe('290');
  });
});

describe('delivered records and event selection', () => {
  it('charges Google Ads enrichment after base delivery; empty targets cause no requests', async () => {
    const postFormJson = vi.fn(async (url: string) => ({
      statusCode: 200,
      data: url.includes('GetCreativeById') ? { '1': { '22': { '1': 'Acme Ltd' } } }
        : { '1': [{ '1': 'AR123', '2': 'CR123', '12': 'Acme Ltd' }], '2': 'repeat' },
    }));
    const deliveryOrder: string[] = [];
    const billing = new BillingGuard({
      actorName: 'google-ads-transparency-scraper', events: googleAdsActorDefinition.events,
      simulationMode: false, chargeAdapter: async ({ eventName }) => {
        deliveryOrder.push(eventName);
        return { chargedCount: 1 };
      },
      pushDataAdapter: async () => { deliveryOrder.push('push'); },
    });
    const ctx = { http: httpMock({ postFormJson }), billing, isAborting: () => false, log };
    await googleAdsActorDefinition.runBatch({ ...ctx, input: GoogleAdsInputSchema.parse({ domains: [] }) });
    expect(postFormJson).not.toHaveBeenCalled();
    await googleAdsActorDefinition.runBatch({ ...ctx, input: GoogleAdsInputSchema.parse({ domains: ['example.com'], enrichDetails: true }) });
    expect(deliveryOrder).toEqual(['ad-scraped', 'push', 'ad-detail-enriched']);
    expect(postFormJson).toHaveBeenCalledTimes(3);
  });
  it('exposes a channel profile even when there are no videos, using its own PPE event', async () => {
    const id = 'UCTgwcoeGGKmZ3zzCXN2qo_A';
    const postJson = vi.fn().mockResolvedValue({ statusCode: 200, data: { metadata: { channelMetadataRenderer: { externalId: id, title: 'Example' } } } });
    const tool = youtubeChannelVideosActorDefinition.mcpTools[0]!;
    const result = await tool.handler({
      http: httpMock({ postJson }), args: { channel: id, maxVideos: 1, includeShorts: false, maxShorts: 0 },
      log, requestHeaders: {}, billing: new BillingGuard({ actorName: 'yt', events: youtubeChannelVideosActorDefinition.events, simulationMode: true }),
    });
    expect(result.items.map((item) => item.recordType)).toEqual(['channel']);
    expect(result.getChargeEventName?.(result.items[0])).toBe('channel-scraped');
  });
});

describe('page conversion and identity', () => {
  it('bounds sitemap index traversal, ignores cycles and excludes asset URLs with queries', async () => {
    const base = 'https://example.com';
    const docs: Record<string, string> = {
      [base + '/sitemap.xml']: '<sitemapindex><sitemap><loc>https://example.com/child.xml</loc></sitemap><sitemap><loc>https://example.com/sitemap.xml</loc></sitemap></sitemapindex>',
      [base + '/child.xml']: '<urlset><url><loc>https://example.com/post.png?x=1</loc></url><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/b</loc></url></urlset>',
    };
    const request = vi.fn(async ({ url }) => ({ statusCode: 200, text: docs[url] }));
    expect(await discoverSitemapPages(httpMock({ request }), base + '/sitemap.xml', 1, () => false)).toEqual([base + '/a']);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([options]) => options.publicTarget)).toBe(true);
  });
  it('keeps Chinese text, the final domain and the advertised output length, rejects binary responses', async () => {
    const html = '<html><head><link rel="canonical" href="http://["></head><body><p>' + '这篇文章讲解如何阅读书籍。'.repeat(100) + '</p></body></html>';
    const request = vi.fn().mockResolvedValue({ statusCode: 200, url: 'https://docs.example.org/final', headers: { 'content-type': 'text/html' }, text: html });
    const args = { url: 'https://example.com/start', maxChars: 500, includeLinks: false };
    const result = await extractMarkdownPage(httpMock({ request }), args);
    expect(result?.wordCount).toBeGreaterThan(5);
    expect(result?.markdown.length).toBe(500);
    expect(result).toMatchObject({ domain: 'docs.example.org', canonicalUrl: null });
    request.mockResolvedValue({ statusCode: 200, headers: { 'content-type': 'application/pdf' }, text: 'lots of data '.repeat(30) });
    expect(await extractMarkdownPage(httpMock({ request }), args)).toBeNull();
  });
  it('accepts Ashby public posting URLs without a separate id and skips unlisted jobs', () => {
    const id = '9621f948-e6e3-4e56-a424-a80378dcbc42';
    const job = { title: 'Engineer', jobUrl: 'https://jobs.ashbyhq.com/example/' + id };
    expect(normalizeAshbyJobs({ jobs: [job, { ...job, isListed: false }] }, 'example').map((j) => j.jobId)).toEqual([id]);
  });
  it('skips contact pages without evidence and tolerates malformed mailto links and ad paging tokens', async () => {
    const html = '<body><a href="mailto:%">Invalid</a><p>We have nothing to display here today.</p></body>';
    const request = vi.fn().mockResolvedValue({ statusCode: 200, headers: {}, url: 'https://example.com', text: html });
    expect(await extractContactsForDomain(httpMock({ request }), { urlOrDomain: 'https://example.com', maxPagesPerDomain: 1 })).toBeNull();
    expect(extractEmailsFromHtml('<a href="mailto:%">broken</a> support@acmetest.org')).toEqual(['support@acmetest.org']);
    const card = '<li class="search-result"><a href="/ad-library/detail/123456">See ad</a></li>';
    expect(parseLinkedInAdSearchHtml('<div data-pagination-token="%"></div>' + card, { query: 'consumer', queryType: 'keyword' })).toEqual({ ads: [], paginationToken: null });
  });
  it('discards HTTP 200 verification pages in the contact and Markdown Actors', async () => {
    const url = 'https://example.com';
    const request = vi.fn(async () => ({
      url, statusCode: 200, headers: { 'content-type': 'text/html' },
      text: '<html><title>Just a moment...</title><body>Please wait while we verify your browser.</body></html>',
    }));
    const http = httpMock({ request });
    expect(await extractContactsForDomain(http, { urlOrDomain: url, maxPagesPerDomain: 1 })).toBeNull();
    expect(await extractMarkdownPage(http, { url, maxChars: 1000, includeLinks: false })).toBeNull();
  });
  it('preserves literal replacement sequences and blank lines in Markdown code blocks', () => {
    const html = '<body><pre><code>const x = "$&amp;";\n\n\nrun();</code></pre></body>';
    expect(htmlToCleanMarkdown(html, 'https://example.com').markdown).toContain('const x = "$&";\n\n\nrun();');
  });
  it('does not treat unrelated URLs as YouTube videos', () => {
    const unrelated = 'https://example.com/watch?v=dQw4w9WgXcQ';
    expect(extractVideoId(unrelated)).toBeNull();
    expect(extractYoutubeVideoId(unrelated).videoId).toBeNull();
  });

  it('preserves full LinkedIn Carousel Ad cards containing nested <li> slides', () => {
    const carouselHtml = `
      <ul>
        <li class="search-result-item">
          <div><a class="font-bold" aria-label="View organization page for Acme Corp" href="https://www.linkedin.com/company/acme">Acme Corp</a><span>Promoted</span></div>
          <p class="commentary__content">Full B2B carousel copy before slides.</p>
          <ul class="carousel-slides">
            <li class="slide-1">Slide One</li>
            <li class="slide-2">Slide Two</li>
          </ul>
          <a data-tracking-control-name="ad_library_ad_preview_cta" href="https://acme.com/demo">Book Demo</a>
          <a href="/ad-library/detail/987654321">View details</a>
        </li>
      </ul>
    `;
    const parsed = parseLinkedInAdSearchHtml(carouselHtml, { query: 'Acme', queryType: 'advertiser' });
    expect(parsed.ads).toHaveLength(1);
    expect(parsed.ads[0]).toMatchObject({
      adId: '987654321',
      advertiserName: 'Acme Corp',
      adCopy: 'Full B2B carousel copy before slides.',
      ctaText: 'Book Demo',
      landingUrl: 'https://acme.com/demo',
    });
  });

  it('decodes Cloudflare data-cfemail, strips script bundles, and preserves GFM tables & nav SVGs', () => {
    // 0x2a XOR key -> "hi@acme.io": 'h'(0x68)^0x2a=0x42, 'i'(0x69)^0x2a=0x43, '@'(0x40)^0x2a=0x6a, 'a'(0x61)^0x2a=0x4b, 'c'(0x63)^0x2a=0x49, 'm'(0x6d)^0x2a=0x47, 'e'(0x65)^0x2a=0x4f, '.'(0x2e)^0x2a=0x04, 'i'(0x69)^0x2a=0x43, 'o'(0x6f)^0x2a=0x45
    const cfHtml = `
      <script>const bundle = "fake@bundler.internal"; const img = "hero@2x.avif";</script>
      <a class="__cf_email__" data-cfemail="2a42436a4b49474f044345">[email&#160;protected]</a>
    `;
    expect(extractEmailsFromHtml(cfHtml)).toEqual(['hi@acme.io']);

    const docHtml = `
      <html><body>
        <nav><svg><path d="M0 0"/></svg><a href="/login">Hidden Nav Link</a></nav>
        <main>
          <h1>Pricing</h1>
          <table>
            <tr><th>Plan</th><th>Cost</th></tr>
            <tr><td>Pro | Team</td><td>$29</td></tr>
          </table>
        </main>
      </body></html>
    `;
    const md = htmlToCleanMarkdown(docHtml, 'https://example.com').markdown;
    expect(md).not.toContain('Hidden Nav Link');
    expect(md).toContain('| Plan | Cost |\n| --- | --- |\n| Pro \\| Team | $29 |');
  });

  it('keeps Google Ads landing URLs with utm_source=google and prevents XML double-unescaping in Google News', () => {
    const detail = parseCreativeDetailResponse(
      { '1': { '22': { '1': 'Shopify Inc.' } } },
      'adurl=https%3A%2F%2Fwww.shopify.com%2Fplus%3Futm_source%3Dgoogle%26utm_medium%3Dcpc"',
    );
    expect(detail?.landingPageUrl).toBe('https://www.shopify.com/plus?utm_source=google&utm_medium=cpc');

    const rss = `<rss><channel><item><title>AI &amp;lt;tag&amp;gt; News - TechPub</title><link>https://news.google.com/rss/articles/1</link><guid>g1</guid><source url="https://techpub.com">TechPub</source></item></channel></rss>`;
    const articles = parseGoogleNewsRssXml(rss, { query: 'AI', country: 'TW', language: 'zh-TW', timeWindow: '7d' });
    expect(articles[0]?.headline).toBe('AI &lt;tag&gt; News');
  });

  it('resolves Greenhouse /departments map & embed URLs, prevents Shorts-less tab mislabeling, and deduplicates YouTube/Autocomplete queries', async () => {
    expect(parseAtsBoardTarget('https://boards.greenhouse.io/embed/job_board?for=anthropic')).toEqual({
      provider: 'greenhouse',
      slug: 'anthropic',
    });
    const ghGetJson = vi.fn(async (url: string) => ({
      statusCode: 200,
      data: url.endsWith('/departments')
        ? { departments: [{ name: 'AI Research', jobs: [{ id: 101 }] }] }
        : { jobs: [{ id: 101, title: 'Research Scientist', location: { name: 'Remote' }, absolute_url: 'https://boards.greenhouse.io/anthropic/jobs/101' }] },
    }));
    const ghJobs = await scrapeAtsCompanyJobs(httpMock({ getJson: ghGetJson }), { boardTarget: 'greenhouse:anthropic', maxJobs: 5 });
    expect(ghJobs[0]?.department).toBe('AI Research');

    // Channel without a Shorts tab returning Videos tab selected must NOT emit fake Shorts
    const ytBrowse = vi.fn(async () => ({
      statusCode: 200,
      data: {
        metadata: { channelMetadataRenderer: { externalId: 'UC1234567890123456789012', title: 'NoShortsChan' } },
        contents: {
          twoColumnBrowseResultsRenderer: {
            tabs: [{
              tabRenderer: {
                title: 'Videos',
                selected: true,
                content: { richGridRenderer: { contents: [{ richItemRenderer: { content: { videoRenderer: { videoId: 'v1234567890', title: { simpleText: 'Long Video' } } } } }] } },
              },
            }],
          },
        },
      },
    }));
    const chanRes = await scrapeYouTubeChannel(httpMock({ postJson: ytBrowse }), {
      channelInput: 'UC1234567890123456789012',
      includeChannelProfile: false,
      includeVideos: false,
      maxVideos: 0,
      includeShorts: true,
      maxShorts: 5,
    });
    expect(chanRes.shorts).toEqual([]);

    // 11-char keyword like "claude-code" routes to YouTube search (not comments) in MCP
    const ytSearchPost = vi.fn(async (url: string) => ({
      statusCode: 200,
      data: url.includes('/youtubei/v1/search')
        ? { contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [{ videoRenderer: { videoId: 'abc123XYZ89', title: { runs: [{ text: 'Claude Code Guide' }] }, ownerText: { runs: [{ text: 'Dev' }] } } }] } }] } } } } }
        : {},
    }));
    const ytMcp = youtubeSearchCommentsActorDefinition.mcpTools[0]!;
    const mcpOut = await ytMcp.handler({
      args: { queryOrVideoUrl: 'claude-code', mode: 'auto', maxResults: 5 },
      http: httpMock({ postJson: ytSearchPost }),
      billing: new BillingGuard({ actorName: 'yt-search', events: youtubeSearchCommentsActorDefinition.events, simulationMode: true }),
      log,
      requestHeaders: {},
    });
    expect(mcpOut.chargeEventName).toBe('video-scraped');
    expect(mcpOut.items).toHaveLength(1);

    // Autocomplete aliases ("AZ", "FULL") & cross-seed deduplication
    expect(GoogleAutocompleteInputSchema.parse({ seedKeywords: ['seo'], expansionMode: 'AZ' }).expansionMode).toBe('ALPHABET_AZ');
    expect(GoogleAutocompleteInputSchema.parse({ seedKeywords: ['seo'], expansionMode: 'FULL' }).expansionMode).toBe('BOTH');
    const pushedSuggestions: string[] = [];
    const acBilling = new BillingGuard({
      actorName: 'ac',
      events: googleAutocompleteActorDefinition.events,
      simulationMode: true,
      pushDataAdapter: async (item: any) => { pushedSuggestions.push(item.suggestion); },
    });
    await googleAutocompleteActorDefinition.runBatch({
      input: GoogleAutocompleteInputSchema.parse({ seedKeywords: ['ai agent', 'best ai agent'], expansionMode: 'NONE', maxSuggestionsPerSeed: 5 }),
      http: httpMock({ getJson: vi.fn(async () => ({ statusCode: 200, data: ['q', ['best ai agent framework']] })) }),
      billing: acBilling,
      log,
      isAborting: () => false,
    });
    expect(pushedSuggestions).toEqual(['best ai agent framework']);
  });

  it('hardens Google Ads, Autocomplete, News, Play Store, and YouTube parsers & budget caps', async () => {
    // 1. Google Ads domain normalization, advertiser URL extraction, and UTF-8 / escaped-slash preview JS decoding
    expect(normalizeDomain('www.localhost')).toBe('');
    expect(normalizeDomain('//www.Shopify.com./pricing')).toBe('shopify.com');
    expect(
      GoogleAdsInputSchema.parse({
        advertiserIds: ['https://adstransparency.google.com/advertiser/ar01625195283841286145?region=US'],
      }).advertiserIds,
    ).toEqual(['AR01625195283841286145']);
    const preview = parsePreviewJsContent(
      'var x = "<html><body><h1>World\\xe2\\x80\\x99s&nbsp;Best</h1><p>Try now</p><a href=\\"https:\\/\\/www.googleadservices.com\\/pagead\\/aclk?adurl=https:\\/\\/acme.io\\/start\\">Go</a><iframe src=\\"https:\\/\\/www.youtube-nocookie.com\\/embed\\/dQw4w9WgXcQ\\"></iframe></body></html>";',
    );
    expect(preview).toMatchObject({
      headline: 'World’s Best',
      landingPageUrl: 'https://acme.io/start',
      youtubeVideoId: 'dQw4w9WgXcQ',
    });

    // 2. Google Autocomplete Omnibox NAVIGATION filtering & case-insensitive source
    expect(GoogleAutocompleteInputSchema.parse({ source: 'YouTube' }).source).toBe('youtube');
    expect(
      parseGoogleSuggestPayload([
        'shopify',
        ['<b>shopify</b> login', 'https://www.shopify.com', 'shopify &amp; stripe'],
        ['', '', ''],
        [],
        { 'google:suggesttype': ['QUERY', 'NAVIGATION', 'QUERY'] },
      ]),
    ).toEqual(['shopify login', 'shopify & stripe']);

    // 3. Google News CDATA literal preservation without double-unescaping &#38;lt;
    const cdataRss = `<rss><channel><item><title>Canvas Update - WebDaily</title><link>https://news.google.com/rss/articles/2</link><guid>g2</guid><description><![CDATA[<a href="#">Why &lt;canvas&gt; &amp; &#38;lt; wins</a>]]></description><source url='https://webdaily.example'>WebDaily</source></item></channel></rss>`;
    const newsItems = parseGoogleNewsRssXml(cdataRss, {
      query: 'Canvas',
      country: 'UK',
      language: 'en-GB',
      timeWindow: '1d',
    });
    expect(newsItems[0]).toMatchObject({
      summary: 'Why <canvas> & &lt; wins',
      publisherUrl: 'https://webdaily.example',
    });

    // 4. Google Play package ID extraction & MCP rating range guard
    expect(extractGooglePlayAppId('play.google.com')).toBeNull();
    expect(extractGooglePlayAppId('market://details?id=com.spotify.music')).toBe('com.spotify.music');
    await expect(
      googlePlayActorDefinition.mcpTools[0]!.handler({
        args: {
          queryOrAppId: 'com.spotify.music',
          country: 'US',
          language: 'en',
          maxResults: 5,
          minRating: 4,
          maxRating: 2,
          onlyWithPainPoints: false,
          reviewSortBy: 'newest',
          includeAppMetadata: false,
        },
        http: httpMock({}),
        billing: new BillingGuard({ actorName: 'gp', events: googlePlayActorDefinition.events, simulationMode: true }),
        log,
        requestHeaders: {},
      }),
    ).rejects.toThrow(/maxRating/);

    // 5. YouTube Channel non-channel URL rejection, Unicode @handle, and word-prefix compact count safety
    expect(normalizeChannelInput('https://www.youtube.com/shorts/5qap5aO4i9A')).toBeNull();
    expect(normalizeChannelInput('@李子柒')).toEqual({ resolveUrl: 'https://www.youtube.com/@李子柒' });
    expect(parseCompactViewCount('12 members')).toBe(12);

    // 6. YouTube Search playlist filtering, attribution_link extraction, and MCP comments-mode strictness
    expect(extractVideoIdFromUrl('https://gaming.youtube.com/attribution_link?u=%2Fwatch%3Fv%3DdQw4w9WgXcQ%26feature%3Dshare')).toBe(
      'dQw4w9WgXcQ',
    );
    const ytSearchParsed = parseYoutubeSearchResponse(
      {
        contents: {
          twoColumnSearchResultsRenderer: {
            primaryContents: {
              sectionListRenderer: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        {
                          lockupViewModel: {
                            contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
                            contentId: 'PL123456789',
                            metadata: { lockupMetadataViewModel: { title: { content: 'Playlist' } } },
                          },
                        },
                        {
                          lockupViewModel: {
                            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                            contentId: 'dQw4w9WgXcQ',
                            metadata: { lockupMetadataViewModel: { title: { content: 'Real Video' } } },
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      'test',
    );
    expect(ytSearchParsed.videos.map((v) => v.videoId)).toEqual(['dQw4w9WgXcQ']);
    await expect(
      youtubeSearchCommentsActorDefinition.mcpTools[0]!.handler({
        args: { queryOrVideoUrl: 'not a valid video url', mode: 'comments', maxResults: 5, country: 'US', language: 'en' },
        http: httpMock({}),
        billing: new BillingGuard({ actorName: 'yts', events: youtubeSearchCommentsActorDefinition.events, simulationMode: true }),
        log,
        requestHeaders: {},
      }),
    ).rejects.toThrow(/mode="comments"/);

    // 7. YouTube Transcript zh-CN -> zh-Hans matching, <br/> spacing, single-pass entities, and budget wave sizing
    const chosenTrack = selectBestCaptionTrack(
      [
        { baseUrl: 'https://example.com/hant', languageCode: 'zh-Hant' },
        { baseUrl: 'https://example.com/hans', languageCode: 'zh-Hans' },
      ],
      'zh-CN',
      true,
    );
    expect(chosenTrack?.languageCode).toBe('zh-Hans');
    expect(decodeXmlEntities('Tom &amp;#39;n&nbsp;Jerry &#38;amp; Co')).toBe("Tom 'n Jerry &amp; Co");
    expect(parseTimedTextPayload('<timedtext><body><p t="0" d="1000">Hello<br/>world</p></body></timedtext>')[0]?.text).toBe(
      'Hello world',
    );

    const transcriptPlayerCalls = vi.fn(async () => ({
      statusCode: 200,
      rawBytes: 500,
      data: {
        playabilityStatus: { status: 'OK' },
        videoDetails: { videoId: 'dQw4w9WgXcQ', title: 'Test Video', author: 'Author', lengthSeconds: '60' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ', languageCode: 'en' }],
          },
        },
      },
    }));
    const transcriptRequestCalls = vi.fn(async () => ({
      statusCode: 200,
      rawBytes: 200,
      text: '<timedtext><body><p t="0" d="1000">Subtitles</p></body></timedtext>',
    }));
    await youtubeTranscriptActorDefinition.runBatch({
      input: YoutubeTranscriptInputSchema.parse({
        videoUrls: ['dQw4w9WgXcQ', 'jNQXAC9IVRw', '3JZ_D3ELwOQ'],
        maxTotalChargeUsd: 0.0025,
      }),
      http: httpMock({ postJson: transcriptPlayerCalls, request: transcriptRequestCalls }),
      billing: new BillingGuard({
        actorName: 'youtube-transcript-extractor',
        events: youtubeTranscriptActorDefinition.events,
        simulationMode: true,
        maxTotalChargeUsd: 0.0025,
        pushDataAdapter: async () => {},
      }),
      log,
      isAborting: () => false,
    });
    expect(transcriptPlayerCalls).toHaveBeenCalledTimes(1);
  });

  it('hardens App Store, ATS, Email Verifier, LinkedIn Ads, Shopify, Website Contacts, and Markdown RAG edge cases', async () => {
    // 1. Apple App Store ID isolation & MZStore soft-error RSS fallback
    expect(extractAppStoreId('id389801252')).toBe('389801252');
    expect(extractAppStoreId('https://example.com/item?id=389801252')).toBeNull();
    expect(extractAppStoreId('https://apps.apple.com/us/developer/meta-platforms-inc/id284882218')).toBeNull();
    const appStoreGetJson = vi.fn(async (url: string) => {
      if (url.includes('MZStore.woa')) return { statusCode: 200, data: {} };
      return {
        statusCode: 200,
        data: {
          feed: {
            entry: [
              {
                id: { label: 'rev-1' },
                'im:rating': { label: '5' },
                title: { label: 'Smooth app' },
                content: { label: 'Zero crashes and no bugs at all!' },
                author: { name: { label: 'Alice' } },
              },
            ],
          },
        },
      };
    });
    const appReviews = await fetchAppStoreReviews(httpMock({ getJson: appStoreGetJson }), {
      appId: '389801252',
      country: 'us',
      maxReviews: 5,
    });
    expect(appReviews).toHaveLength(1);
    expect(appReviews[0]?.painPointTags).toEqual([]);

    // 2. ATS EU board routing, recursive Greenhouse departments, and explicit HTTP 404 error vs empty 200 board
    expect(parseAtsBoardTarget('jobs.eu.lever.co/spotify')).toEqual({
      provider: 'lever',
      slug: 'spotify',
      region: 'eu',
    });
    await expect(
      scrapeAtsCompanyJobs(
        httpMock({ getJson: vi.fn(async () => ({ statusCode: 404, data: {} })) }),
        { boardTarget: 'lever:missing-co', maxJobs: 5 },
      ),
    ).rejects.toThrow(/HTTP 404/);
    await expect(
      scrapeAtsCompanyJobs(
        httpMock({ getJson: vi.fn(async () => ({ statusCode: 200, data: [] })) }),
        { boardTarget: 'lever:empty-co', maxJobs: 5 },
      ),
    ).resolves.toEqual([]);

    // 3. Email Verifier npm package rejection, mailto wrapper normalization, sinkhole MX & multi-chunk SPF TXT
    expect(parseBulkEmailsText('deps: react@18.2.0, Contact <mailto:jan@apify.com>')).toEqual(['jan@apify.com']);
    const sinkholeMx = vi.fn(async () => ({
      statusCode: 200,
      data: { Status: 0, Answer: [{ type: 15, data: '0 localhost.' }] },
    }));
    expect((await verifySingleEmail(httpMock({ getJson: sinkholeMx }), 'user@sinkhole.example', { checkSpfDmarc: false, dnsCache: new Map() })).status).toBe(
      'invalid',
    );
    const chunkedTxtDoh = vi.fn(async (_url: string, { searchParams }: any) => ({
      statusCode: 200,
      data:
        searchParams.type === 'MX'
          ? { Status: 0, Answer: [{ type: 15, data: '10 aspmx.l.google.com.' }] }
          : { Status: 0, Answer: [{ type: 16, data: '"v=spf1 " "include:_spf.google.com ~all"' }, { type: 16, data: '"v=DMARC1; " "p=reject"' }] },
    }));
    expect(
      await verifySingleEmail(httpMock({ getJson: chunkedTxtDoh }), 'Contact <mailto:cto@acme.io?subject=Hi>', {
        checkSpfDmarc: true,
        dnsCache: new Map(),
      }),
    ).toMatchObject({ email: 'cto@acme.io', status: 'valid', hasSpf: true, hasDmarc: true });

    // 4. LinkedIn redirector unwrapping & impressionsRange boundary regex
    const liHtml = `
      <ul><li class="search-result-item">
        <a class="font-bold" aria-label="View organization page for Acme" href="https://www.linkedin.com/company/acme">Acme</a>
        <a data-tracking-control-name="ad_library_ad_preview_cta" href="https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Facme.com%2Fdemo&amp;trk=1">Learn More</a>
        <a href="/ad-library/detail/555666">Details</a>
      </li></ul>
    `;
    const liSearch = parseLinkedInAdSearchHtml(liHtml, { query: 'Acme', queryType: 'advertiser' });
    expect(liSearch.ads[0]?.landingUrl).toBe('https://acme.com/demo');
    const liEnriched = enrichAdFromDetailHtml(
      liSearch.ads[0]!,
      '<div>Paid for by Acme Inc. About the ad Single Image Ad Total impressions &lt; 1,000 More details</div>',
    );
    expect(liEnriched.impressionsRange).toBe('< 1,000');

    // 5. Shopify multi-locale collection extraction, protocol-relative image normalization & scheme guard
    expect(normalizeStoreOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeStoreOrigin('https://www.gymshark.com/en-us/collections/mens-shorts')).toMatchObject({
      domain: 'gymshark.com',
      collectionHandle: 'mens-shorts',
    });
    expect(
      normalizeShopifyProduct(
        { id: 9, title: 'Tee', handle: 'café-tee', image: { src: '//cdn.shopify.com/s/files/1/tee.jpg' }, variants: [] },
        'https://shop.example',
        'shop.example',
      ),
    ).toMatchObject({
      primaryImageUrl: 'https://cdn.shopify.com/s/files/1/tee.jpg',
      imageCount: 1,
      productUrl: 'https://shop.example/products/caf%C3%A9-tee',
    });

    // 6. Website Contacts comment/Sentry email filtering, /contact#form discovery, apostrophe meta & on-domain primaryEmail ranking
    expect(extractEmailsFromHtml('<!-- legacy@acme.io --> key@o123.ingest.sentry.io partner@other.org hello@acme.io')).toEqual([
      'partner@other.org',
      'hello@acme.io',
    ]);
    const contactPages: Record<string, string> = {
      'https://acme.io/': '<html><head><title>Acme</title><meta name="description" content="World\'s best tools"></head><body><p>Reach partner@other.org</p><a href="/contact#form">Contact</a></body></html>',
      'https://acme.io/contact': '<html><body><p>Email team@acme.io</p></body></html>',
    };
    const contactReq = vi.fn(async ({ url }: { url: string }) => ({
      statusCode: 200,
      url,
      headers: { 'content-type': 'text/html' },
      text: contactPages[url] ?? '',
    }));
    const enrichedDomain = await extractContactsForDomain(httpMock({ request: contactReq }), {
      urlOrDomain: 'https://acme.io',
      maxPagesPerDomain: 2,
    });
    expect(enrichedDomain).toMatchObject({
      metaDescription: "World's best tools",
      primaryEmail: 'team@acme.io',
      pagesCrawled: 2,
    });

    // 7. Website Markdown RAG fragment links, self-anchors & post-redirect deduplication
    const mdFrag = htmlToCleanMarkdown(
      '<main><p>Read <a href="/docs/api#auth">Auth</a> or jump <a href="#top">Top</a>.</p></main>',
      'https://example.com',
      true,
    ).markdown;
    expect(mdFrag).toContain('[Auth](https://example.com/docs/api#auth)');
    expect(mdFrag).toContain('or jump Top.');

    const pushedMarkdownUrls: string[] = [];
    const mdRedirectReq = vi.fn(async () => ({
      statusCode: 200,
      url: 'https://docs.example.com/canonical-guide',
      headers: { 'content-type': 'text/html' },
      text: '<html><head><link href="/canonical-guide" rel="canonical"><title>Guide</title></head><body><main><p>' + 'Clean documentation content for RAG pipelines. '.repeat(5) + '</p></main></body></html>',
    }));
    await websiteMarkdownRagActorDefinition.runBatch({
      input: WebsiteMarkdownInputSchema.parse({
        urls: ['https://docs.example.com/old-guide', 'https://docs.example.com/canonical-guide'],
      }),
      http: httpMock({ request: mdRedirectReq }),
      billing: new BillingGuard({
        actorName: 'website-markdown-rag-scraper',
        events: websiteMarkdownRagActorDefinition.events,
        simulationMode: true,
        pushDataAdapter: async (item: any) => { pushedMarkdownUrls.push(item.url); },
      }),
      log,
      isAborting: () => false,
    });
    expect(pushedMarkdownUrls).toEqual(['https://docs.example.com/canonical-guide']);
  });

  it('guards Milestone 1-2 deep regressions across all major Actor parsers and billing flows', async () => {
    // 1. Website Contacts: JSON-LD \n escape before email, Cloudflare mailto:?subject= & unquoted data-cfemail, JSON-LD telephone
    const encodeCf = (plain: string, key = 0x2a) =>
      key.toString(16).padStart(2, '0') +
      Array.from(plain, (ch) => (ch.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
    const contactHtml = `
      <script type="application/ld+json">{"@type":"Organization","description":"Contact\\nsales@acme.io","telephone":"+1 (415) 555-0199"}</script>
      <a data-cfemail=${encodeCf('mailto:founder@acme.io?subject=Hi')}>mail</a>
      <a href=tel:+442079460958>Call</a>
    `;
    const emails = extractEmailsFromHtml(contactHtml);
    expect(emails).toContain('sales@acme.io');
    expect(emails).toContain('founder@acme.io');
    expect(emails).not.toContain('nsales@acme.io');
    expect(extractPhonesFromHtml(contactHtml)).toEqual(['+442079460958', '+1 (415) 555-0199']);

    // 2. YouTube Search lockupViewModel channel name containing "View" + twoColumnWatchNextResults comment token
    const ytLockup = parseYoutubeSearchResponse(
      {
        contents: {
          twoColumnSearchResultsRenderer: {
            primaryContents: {
              sectionListRenderer: {
                contents: [{
                  itemSectionRenderer: {
                    contents: [{
                      lockupViewModel: {
                        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                        contentId: 'abcDEF12345',
                        metadata: {
                          lockupMetadataViewModel: {
                            title: { content: 'Market Recap' },
                            metadata: {
                              contentMetadataViewModel: {
                                metadataRows: [
                                  { metadataParts: [{ text: { content: 'TradingView' } }] },
                                  { metadataParts: [{ text: { content: '42K views' } }, { text: { content: '3 days ago' } }] },
                                ],
                              },
                            },
                          },
                        },
                      },
                    }],
                  },
                }],
              },
            },
          },
        },
      },
      'stocks',
    );
    expect(ytLockup.videos[0]).toMatchObject({
      channelName: 'TradingView',
      viewCountText: '42K views',
      publishedTimeText: '3 days ago',
    });
    expect(
      extractCommentPanelToken({
        contents: {
          twoColumnWatchNextResults: {
            results: {
              results: {
                contents: [{
                  itemSectionRenderer: {
                    sectionIdentifier: 'comment-item-section',
                    contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'TOK_WATCH_NEXT_123' } } } }],
                  },
                }],
              },
            },
          },
        },
      }),
    ).toBe('TOK_WATCH_NEXT_123');

    // 3. Google Ads: $0.004 budget cannot afford $0.005 enriched bundle -> strips unpaid enrichment and preserves clean base ads
    const adsPushed: any[] = [];
    const adsPost = vi.fn().mockResolvedValue({
      statusCode: 200,
      data: {
        '1': [
          { '1': 'AR100', '2': 'CR100', '4': 1, '12': 'Acme', '14': 'acme.com' },
        ],
      },
    });
    await googleAdsActorDefinition.runBatch({
      input: GoogleAdsInputSchema.parse({ domains: ['acme.com'], enrichDetails: true, maxAdsPerTarget: 5, maxTotalChargeUsd: 0.004 }),
      http: httpMock({ postFormJson: adsPost }),
      billing: new BillingGuard({
        actorName: 'google-ads-transparency-scraper',
        events: googleAdsActorDefinition.events,
        maxTotalChargeUsd: 0.004,
        simulationMode: true,
        pushDataAdapter: async (item) => { adsPushed.push(item); },
      }),
      log,
      isAborting: () => false,
    });
    expect(adsPushed).toHaveLength(1);
    expect(adsPushed[0]?.enrichedDetails).toBeNull();
    expect(adsPost).toHaveBeenCalledTimes(1);

    // 4. Google Ads preview JS: escaped quotes & direct <a href> fallback
    const previewDirect = parsePreviewJsContent(
      'var h = "<html><body><a href=\\"https://acme.io/start\\">Start Free Trial</a><p>Build faster today</p></body></html>";',
    );
    expect(previewDirect.landingPageUrl).toBe('https://acme.io/start');
    expect(previewDirect.headline).toBe('Start Free Trial');

    // 5. Apple App Store: decodes HTML entities & <br> before NLP pain-point detection + uk -> gb
    const mzDecoded = parseMzStoreReviewsResponse(
      {
        userReviewList: [
          { userReviewId: 'r1', rating: 1, title: 'Broken', body: 'Can&#39;t log in after update<br/>keeps crashing', name: 'Alice', date: '2026-12-01T10:00:00Z' },
        ],
      },
      '389801252',
      'uk',
    );
    expect(mzDecoded[0]?.country).toBe('GB');
    expect(mzDecoded[0]?.content).toContain("Can't log in");
    expect(mzDecoded[0]?.painPointTags).toContain('login_account');

    // 6. Website Markdown RAG: inline code generics preserved, nested <li> preserved, multi-<article> not truncated
    const mdComplex = htmlToCleanMarkdown(
      `<html lang=en><body>
        <article><p>First card uses <code>Promise&lt;Record&lt;string, any&gt;&gt;</code> in TypeScript with plenty of detail ${'alpha '.repeat(50)}</p></article>
        <article><p>Second card includes nested list:</p><ul><li>Parent<ul><li>Child A</li><li>Child B</li></ul></li></ul></article>
      </body></html>`,
      'https://example.com',
    );
    expect(mdComplex.markdown).toContain('`Promise<Record<string, any>>`');
    expect(mdComplex.markdown).toContain('Second card');
    expect(mdComplex.markdown).toContain('- Parent\n  - Child A\n  - Child B');

    // 7. Email Verifier: never slices accented local parts; normalizes Unicode IDN domains
    expect(parseBulkEmailsText('Lead: françois.dupont@stripe.com, user@münchen.de')).toEqual(['user@xn--mnchen-3ya.de']);

    // 8. YouTube Channel: lowercase handle starting with "uc" is NOT misclassified as raw browseId
    expect(normalizeChannelInput('ucla-athletics-official')).toEqual({
      resolveUrl: 'https://www.youtube.com/@ucla-athletics-official',
    });

    // 9. LinkedIn Ad Library: adFormat ignores "followers" in ad copy; HTTP 999 throws LinkedInAdLibraryBlockedError
    const liCopy = parseLinkedInAdSearchHtml(
      `<li class="search-result"><a href="https://www.linkedin.com/company/acme#about" aria-label="View organization page for Acme"></a><a href="/ad-library/detail/999888777">Detail</a><p class="commentary__content">Grow your followers and download our document today!</p><img src="https://media.licdn.com/pic.jpg"/></li>`,
      { query: 'Acme', queryType: 'advertiser' },
    );
    expect(liCopy.ads[0]?.adFormat).toBe('Single Image Ad');
    expect(liCopy.ads[0]?.advertiserUrl).toBe('https://www.linkedin.com/company/acme');
    const liBlockedReq = vi.fn().mockResolvedValue({
      statusCode: 999,
      url: 'https://www.linkedin.com/ad-library/search',
      headers: {},
      text: '',
      proxyTierUsed: 'datacenter',
    });
    await expect(
      scrapeLinkedInAdLibraryQuery(httpMock({ request: liBlockedReq }), {
        query: 'Shopify',
        queryType: 'advertiser',
        country: 'ALL',
        dateOption: 'last-30-days',
        maxAds: 5,
        enrichDetails: false,
      }),
    ).rejects.toBeInstanceOf(LinkedInAdLibraryBlockedError);

    // 10. ATS Tech Jobs: Greenhouse null max_cents + Ashby secondaryLocations matching
    const ghNullMax = normalizeGreenhouseJobs(
      {
        jobs: [{
          id: 42,
          title: 'Staff Engineer',
          absolute_url: 'https://boards.greenhouse.io/acme/jobs/42',
          location: { name: 'San Francisco' },
          pay_input_ranges: [{ min_cents: 20000000, max_cents: null, currency_type: 'USD' }],
        }],
      },
      'acme',
    );
    expect(ghNullMax[0]?.compensationSummary).toBe('$200,000+ USD');
    const ashbyReq = vi.fn().mockResolvedValue({
      statusCode: 200,
      data: {
        jobs: [{
          id: '11111111-2222-3333-4444-555555555555',
          title: 'ML Engineer',
          jobUrl: 'https://jobs.ashbyhq.com/acme/11111111-2222-3333-4444-555555555555',
          location: 'San Francisco',
          secondaryLocations: [{ location: 'New York, NY' }],
        }],
      },
    });
    const ashbyNy = await scrapeAtsCompanyJobs(httpMock({ getJson: ashbyReq }), {
      boardTarget: 'ashby:acme',
      locationFilter: 'New York',
      maxJobs: 5,
    });
    expect(ashbyNy).toHaveLength(1);

    // 11. Google Play: JSON-LD SoftwareApplication fallback when Wiz ds:5 changes
    const playLd = parseGooglePlayDetailHtml(
      `<html><head><script type="application/ld+json">{"@type":"SoftwareApplication","name":"Demo App","author":{"name":"Demo Corp"},"applicationCategory":"Productivity","aggregateRating":{"ratingValue":4.8,"ratingCount":1200},"offers":{"price":0}}</script></head></html>`,
      'com.demo.app',
      'uk',
      'en',
    );
    expect(playLd).toMatchObject({ title: 'Demo App', country: 'GB', rating: 4.8, priceText: 'Free' });

    // 12. YouTube Transcript: never downgrades custom proxy to datacenter, escalates direct -> datacenter -> residential on Apify Cloud, and pins proxySessionId across player + timedtext
    const customCalls: Array<Record<string, unknown>> = [];
    const customPostJson = vi.fn().mockImplementation(async (_url, _body, opts) => {
      customCalls.push(opts ?? {});
      return {
        statusCode: 200,
        bytes: 98,
        proxyTierUsed: 'custom',
        data: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } },
      };
    });
    const customOutcome = await extractYoutubeTranscriptForInput('jNQXAC9IVRw', {
      http: httpMock({
        getDefaultProxyTier: () => 'custom',
        postJson: customPostJson,
      }),
    });
    expect(customOutcome.ok).toBe(false);
    expect(customCalls.every((c) => c.proxyTier !== 'datacenter')).toBe(true);

    const prevAtHome = process.env.APIFY_IS_AT_HOME;
    process.env.APIFY_IS_AT_HOME = '1';
    try {
      let residentialSessionId = '';
      const cloudPostJson = vi.fn().mockImplementation(async (_url, _body, opts) => {
        const tier = opts?.proxyTier ?? 'direct';
        if (tier !== 'residential') {
          return {
            statusCode: 200,
            bytes: 98,
            proxyTierUsed: tier,
            data: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } },
          };
        }
        residentialSessionId = String(opts?.proxySessionId ?? '');
        return {
          statusCode: 200,
          bytes: 1024,
          proxyTierUsed: 'residential',
          data: {
            playabilityStatus: { status: 'OK' },
            videoDetails: { videoId: 'jNQXAC9IVRw', title: 'Me at the zoo', author: 'jawed', lengthSeconds: '19' },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl: 'https://www.youtube.com/api/timedtext?v=jNQXAC9IVRw&lang=en&ip=1.2.3.4',
                    languageCode: 'en',
                    name: { simpleText: 'English' },
                  },
                ],
              },
            },
          },
        };
      });
      const cloudRequest = vi.fn().mockResolvedValue({
        statusCode: 200,
        bytes: 256,
        text: '<transcript><text start="0" dur="3.5">Alright, so here we are in front of the elephants</text></transcript>',
      });
      const cloudOutcome = await extractYoutubeTranscriptForInput('jNQXAC9IVRw', {
        http: httpMock({
          getDefaultProxyTier: () => 'direct',
          postJson: cloudPostJson,
          request: cloudRequest,
        }),
      });
      expect(cloudOutcome.ok).toBe(true);
      expect(residentialSessionId).toMatch(/^yt_jNQXAC9IVRw_2_/);
      expect(cloudRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          proxyTier: 'residential',
          proxySessionId: residentialSessionId,
        }),
      );
    } finally {
      if (prevAtHome === undefined) delete process.env.APIFY_IS_AT_HOME;
      else process.env.APIFY_IS_AT_HOME = prevAtHome;
    }
  });
});
