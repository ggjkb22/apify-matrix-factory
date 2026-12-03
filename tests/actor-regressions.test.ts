import { describe, expect, it, vi } from 'vitest';
import { BillingGuard, type ActorLogger, type HttpEngine } from '@factory/actor-core';
import { AppStoreInputSchema } from '../actors/apple-app-store-scraper/src/actor-definition.js';
import { GooglePlayInputSchema } from '../actors/google-play-store-scraper/src/actor-definition.js';
import { GoogleAdsInputSchema, googleAdsActorDefinition } from '../actors/google-ads-transparency-scraper/src/actor-definition.js';
import { LinkedInAdsInputSchema } from '../actors/linkedin-ad-library-scraper/src/actor-definition.js';
import { YoutubeSearchCommentsInputSchema } from '../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { WebsiteContactsInputSchema } from '../actors/website-contact-email-scraper/src/actor-definition.js';
import { EmailVerifierInputSchema } from '../actors/email-verifier-validator/src/actor-definition.js';
import { DnsLookupError, parseBulkEmailsText, verifySingleEmail } from '../actors/email-verifier-validator/src/email-verifier-client.js';
import { normalizeShopifyProduct, scrapeShopifyStoreProducts } from '../actors/shopify-store-products-scraper/src/shopify-client.js';
import { discoverSitemapPages, extractMarkdownPage, htmlToCleanMarkdown } from '../actors/website-markdown-rag-scraper/src/markdown-client.js';
import { youtubeChannelVideosActorDefinition } from '../actors/youtube-channel-videos-scraper/src/actor-definition.js';
import { normalizeAshbyJobs } from '../actors/ats-tech-jobs-scraper/src/ats-jobs-client.js';
import { extractYoutubeVideoId } from '../actors/youtube-transcript-extractor/src/youtube-client.js';
import { extractContactsForDomain, extractEmailsFromHtml } from '../actors/website-contact-email-scraper/src/contact-client.js';
import { parseLinkedInAdSearchHtml } from '../actors/linkedin-ad-library-scraper/src/linkedin-ads-client.js';
import { extractVideoId } from '../actors/youtube-search-comments-scraper/src/youtube-search-client.js';

const log: ActorLogger = { info() {}, warning() {}, error() {}, debug() {} };
const httpMock = (methods: Partial<Record<keyof HttpEngine, unknown>>) => methods as HttpEngine;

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
  it('compares prices within each variant and represents missing inventory and prices as unknown', () => {
    const base = { id: 1, title: 'Coat', handle: 'coat' };
    const normalize = (variants: unknown[]) => normalizeShopifyProduct({ ...base, variants }, 'https://example.com', 'example.com');
    expect(normalize([{ price: '25' }, { price: '90', compare_at_price: '100' }])).toMatchObject({ discountPct: 10, inStock: null });
    expect(normalize([{}])).toMatchObject({ discountPct: null, priceMin: null, priceMax: null, inStock: null });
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
});
