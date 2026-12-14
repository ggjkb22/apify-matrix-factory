import { describe, expect, it } from 'vitest';
import {
  normalizeDomain,
  parseCreativeDetailResponse,
  parsePreviewJsContent,
  parseSearchCreativesResponse,
  parseSearchSuggestionsResponse,
} from '../actors/google-ads-transparency-scraper/src/google-ads-client.js';
import {
  buildMergedFullText,
  extractYoutubeVideoId,
  parseTimedTextPayload,
  selectBestCaptionTrack,
} from '../actors/youtube-transcript-extractor/src/youtube-client.js';
import {
  analyzeNicheDemand,
  filterBreakoutActors,
  type StoreActorItem,
} from '../tools/market-radar/src/analyzer.js';
import {
  extractAppStoreId,
  parseAppStoreReviewsFeed,
  parseMzStoreReviewsResponse,
} from '../actors/apple-app-store-scraper/src/app-store-client.js';
import { parseGoogleNewsRssXml } from '../actors/google-news-rss-scraper/src/google-news-client.js';
import { normalizeShopifyProduct } from '../actors/shopify-store-products-scraper/src/shopify-client.js';
import {
  detectTechStack,
  extractEmailsFromHtml,
  extractSocialLinksFromHtml,
} from '../actors/website-contact-email-scraper/src/contact-client.js';
import {
  extractGooglePlayAppId,
  parseGooglePlayReviewsBatchResponse,
} from '../actors/google-play-store-scraper/src/google-play-client.js';
import {
  parseYoutubeCommentsResponse,
  parseYoutubeSearchResponse,
} from '../actors/youtube-search-comments-scraper/src/youtube-search-client.js';
import {
  buildExpandedQueries,
  parseGoogleSuggestPayload,
} from '../actors/google-autocomplete-scraper/src/autocomplete-client.js';
import {
  normalizeAshbyJobs,
  normalizeGreenhouseJobs,
  normalizeLeverJobs,
  parseAtsBoardTarget,
} from '../actors/ats-tech-jobs-scraper/src/ats-jobs-client.js';
import { analyzeReviewSentiment } from '../packages/actor-core/src/review-nlp.js';
import {
  extractCompanyNameFromHtml,
  parseBulkDomainsText,
} from '../actors/website-contact-email-scraper/src/contact-client.js';
import {
  detectMailProvider,
  parseBulkEmailsText,
} from '../actors/email-verifier-validator/src/email-verifier-client.js';
import {
  normalizeChannelInput,
  parseChannelItemsFromGrid,
  parseCompactViewCount,
} from '../actors/youtube-channel-videos-scraper/src/youtube-channel-client.js';
import {
  enrichAdFromDetailHtml,
  parseLinkedInAdSearchHtml,
} from '../actors/linkedin-ad-library-scraper/src/linkedin-ads-client.js';
import {
  extractLinksFromHtml,
  htmlToCleanMarkdown,
  parseSitemapXmlUrls,
} from '../actors/website-markdown-rag-scraper/src/markdown-client.js';

describe('Google Ads Transparency Parser Edge Cases', () => {
  it('normalizes URLs and bare domains accurately', () => {
    expect(normalizeDomain('https://www.Shopify.com/pricing?ref=123')).toBe('shopify.com');
    expect(normalizeDomain('  MONDAY.COM/lp  ')).toBe('monday.com');
    expect(normalizeDomain('')).toBe('');
  });

  it('parses SearchSuggestions, SearchCreatives (TEXT/IMAGE/VIDEO), and skips malformed IDs', () => {
    const suggestions = parseSearchSuggestionsResponse({
      '1': [
        {
          '1': {
            '1': 'monday.com LTD',
            '2': 'AR15972262369074085889',
            '3': 'IL',
            '4': { '2': { '1': '30000', '2': '40000' } },
            '5': true,
          },
        },
        { '2': { '1': 'monday.com' } },
      ],
    });
    expect(suggestions.advertisers).toHaveLength(1);
    expect(suggestions.advertisers[0]?.legalCountry).toBe('IL');
    expect(suggestions.advertisers[0]?.estimatedAdsMax).toBe(40000);
    expect(suggestions.domains).toContain('monday.com');

    const creatives = parseSearchCreativesResponse(
      {
        '1': [
          {
            '1': 'AR01625195283841286145',
            '2': 'CR13997432154355662849',
            '3': { '3': { '2': '<img src="https://tpc.googlesyndication.com/archive/simgad/123">' } },
            '4': 1,
            '6': { '1': '1775819103' },
            '7': { '1': '1796113930' },
            '12': 'Shopify Inc.',
            '13': 236,
            '14': 'shopify.com',
          },
          {
            '1': 'AR01625195283841286145',
            '2': 'CR99999999999999999999',
            '3': { '1': { '4': 'https://displayads-formats.googleusercontent.com/ads/preview/content.js?x=1' } },
            '4': 3,
            '12': 'Shopify Inc.',
          },
          {
            // Malformed creative missing CR prefix -> must be ignored!
            '1': 'INVALID',
            '2': 'BAD',
          },
        ],
        '2': 'NEXT_TOKEN_ABC',
      },
      {
        searchQuery: 'shopify.com',
        searchType: 'domain',
        targetRegion: 'US',
      },
    );

    expect(creatives.creatives).toHaveLength(2);
    expect(creatives.nextPageToken).toBe('NEXT_TOKEN_ABC');
    expect(creatives.creatives[0]?.format).toBe('TEXT');
    expect(creatives.creatives[0]?.previewImageUrl).toBe(
      'https://tpc.googlesyndication.com/archive/simgad/123',
    );
    expect(creatives.creatives[1]?.format).toBe('VIDEO');
  });

  it('decodes hex-escaped preview JS, strips bidi markers, and extracts YouTube video ID & regional impressions', () => {
    const fakePreviewJs =
      `var x="videoId\\x22:\\x22ehRB8Fh12l8"; preview.insert('\\x3c!doctype html\\x3e\\x3chtml\\x3e\\x3cbody\\x3e` +
      `\\x3cdiv\\x3eSingle Ad Rendering Service\\x3c/div\\x3e` +
      `\\x3cspan\\x3e\u2066www.monday.com/\u2069\\x3c/span\\x3e` +
      `\\x3ch3\\x3eEliminate Manual Tasks\\x3c/h3\\x3e` +
      `\\x3cp\\x3eUnlock your team&#39;s full potential today!\\x3c/p\\x3e` +
      `\\x3c/body\\x3e\\x3c/html\\x3e');`;

    const parsedJs = parsePreviewJsContent(fakePreviewJs);
    expect(parsedJs.youtubeVideoId).toBe('ehRB8Fh12l8');
    expect(parsedJs.displayUrl).toBe('www.monday.com/');
    expect(parsedJs.headline).toBe('Eliminate Manual Tasks');
    expect(parsedJs.adCopy).toContain("Unlock your team's full potential today!");

    const detail = parseCreativeDetailResponse(
      {
        '1': {
          '5': [{}, {}],
          '17': [{ '1': 2840, '3': '5000', '4': 20260901, '5': 20261201 }],
          '22': { '1': 'monday.com LTD' },
        },
      },
      fakePreviewJs,
    );
    expect(detail.legalEntityName).toBe('monday.com LTD');
    expect(detail.youtubeUrl).toBe('https://www.youtube.com/watch?v=ehRB8Fh12l8');
    expect(detail.regionalBreakdown[0]?.regionCode).toBe('US');
    expect(detail.regionalBreakdown[0]?.impressionsLowerBound).toBe(5000);
  });
});

describe('YouTube & Shorts Transcript Parser Edge Cases', () => {
  it('extracts 11-char video IDs across Watch, Shorts, youtu.be, Embed, Live, and rejects invalid inputs', () => {
    expect(extractYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=15s')).toEqual({
      videoId: 'dQw4w9WgXcQ',
      isShorts: false,
    });
    expect(extractYoutubeVideoId('https://youtube.com/shorts/5qap5aO4i9A?feature=share')).toEqual({
      videoId: '5qap5aO4i9A',
      isShorts: true,
    });
    expect(extractYoutubeVideoId('https://youtu.be/jNQXAC9IVRw?si=xyz')).toEqual({
      videoId: 'jNQXAC9IVRw',
      isShorts: false,
    });
    expect(extractYoutubeVideoId('dQw4w9WgXcQ')).toEqual({
      videoId: 'dQw4w9WgXcQ',
      isShorts: false,
    });
    expect(extractYoutubeVideoId('https://example.com/not-youtube')).toEqual({
      videoId: null,
      isShorts: false,
    });
  });

  it('prioritizes human-curated subtitles over auto-generated ASR tracks', () => {
    const tracks = [
      { baseUrl: 'https://yt/en-asr', languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto)' } },
      { baseUrl: 'https://yt/en-human', languageCode: 'en', name: { simpleText: 'English' } },
      { baseUrl: 'https://yt/es', languageCode: 'es', name: { simpleText: 'Spanish' } },
    ];
    const picked = selectBestCaptionTrack(tracks, 'en', true);
    expect(picked?.baseUrl).toBe('https://yt/en-human');

    const missingStrict = selectBestCaptionTrack(tracks, 'ja', false);
    expect(missingStrict).toBeNull();
  });

  it('parses srv3 XML, classic XML, and json3 timedtext payloads with entity decoding', () => {
    const srv3Xml = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>
      <p t="1360" d="1680">We&#39;re no <s>strangers</s> to love</p>
      <p t="3500" d="2000">   </p>
      <p t="62000" d="2500">You know the &amp; rules</p>
    </body></timedtext>`;

    const segs = parseTimedTextPayload(srv3Xml);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toEqual({
      startMs: 1360,
      durationMs: 1680,
      endMs: 3040,
      timestamp: '00:01',
      text: "We're no strangers to love",
    });
    expect(segs[1]?.timestamp).toBe('01:02');
    expect(segs[1]?.text).toBe('You know the & rules');

    const json3 = JSON.stringify({
      events: [
        { tStartMs: 500, dDurationMs: 1500, segs: [{ utf8: '人工智能' }, { utf8: ' AI Revolution' }] },
      ],
    });
    const jSegs = parseTimedTextPayload(json3);
    const merged = buildMergedFullText(jSegs);
    expect(merged.fullText).toBe('人工智能 AI Revolution');
    expect(merged.wordCount).toBe(6); // 4 CJK chars + 2 English words
  });
});

describe('Market Radar Quantitative Selection Rules', () => {
  it('filters Indie PPE breakouts (excludes official accounts, enforces 30d>=300 & Freshness>=0.35) and flags Fake Blue Oceans', () => {
    const mockActors: StoreActorItem[] = [
      {
        id: '1',
        username: 'apify', // Official monopoly -> MUST be excluded!
        name: 'instagram-scraper',
        title: 'Instagram Scraper',
        currentPricingInfo: { pricingModel: 'PAY_PER_EVENT' },
        stats: { totalUsers: 10000, totalUsers30Days: 6000, totalUsers7Days: 2000 },
      },
      {
        id: '2',
        username: 'indie_hacker', // Valid PPE breakout (500 / 1000 = 50% freshness >= 35%)
        name: 'hot-ppe-scraper',
        title: 'Hot PPE Scraper',
        currentPricingInfo: {
          pricingModel: 'PAY_PER_EVENT',
          pricingPerEvent: {
            actorChargeEvents: { result: { eventPriceUsd: 0.002, isPrimaryEvent: true } },
          },
        },
        stats: { totalUsers: 1000, totalUsers30Days: 500, totalUsers7Days: 180, totalRuns: 25000 },
      },
      {
        id: '3',
        username: 'old_vendor', // Stale actor (400 / 5000 = 8% freshness < 35%) -> excluded!
        name: 'legacy-scraper',
        title: 'Legacy Scraper',
        currentPricingInfo: { pricingModel: 'PAY_PER_EVENT' },
        stats: { totalUsers: 5000, totalUsers30Days: 400, totalUsers7Days: 90 },
      },
    ];

    const breakouts = filterBreakoutActors(mockActors);
    expect(breakouts).toHaveLength(1);
    expect(breakouts[0]?.fullName).toBe('indie_hacker/hot-ppe-scraper');
    expect(breakouts[0]?.freshness).toBe(0.5);

    const fakeOcean = analyzeNicheDemand(
      'obscure dead widget',
      [{ id: '9', username: 'u', name: 'a', title: 'A', stats: { totalUsers30Days: 18 } }],
      1,
    );
    expect(fakeOcean.isFakeBlueOcean).toBe(true);
    expect(fakeOcean.verdict).toContain('伪蓝海警告');
  });
});

describe('Matrix Expansion Parsers (App Store, Google News RSS, Shopify)', () => {
  it('parses Apple App Store IDs and RSS review feeds cleanly', () => {
    expect(extractAppStoreId('https://apps.apple.com/us/app/instagram/id389801252')).toBe('389801252');
    expect(extractAppStoreId('389801252')).toBe('389801252');
    expect(extractAppStoreId('not-an-id')).toBeNull();

    const reviews = parseAppStoreReviewsFeed(
      {
        feed: {
          entry: [
            { id: { label: 'meta-entry' } }, // no im:rating -> skipped!
            {
              id: { label: 'rev-101' },
              author: { name: { label: 'Alice' } },
              'im:rating': { label: '2' },
              'im:version': { label: '310.0' },
              title: { label: 'Needs dark mode' },
              content: { label: 'Crashes on iOS 18' },
              updated: { label: '2026-12-01T10:00:00Z' },
            },
          ],
        },
      },
      '389801252',
      'us',
    );
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.rating).toBe(2);
    expect(reviews[0]?.content).toBe('Crashes on iOS 18');

    const mzReviews = parseMzStoreReviewsResponse(
      {
        userReviewList: [
          {
            userReviewId: '14855650352',
            name: 'Bob',
            rating: 1,
            title: 'Battery drain',
            body: 'Drains battery fast since last update',
            voteCount: 3,
            voteSum: 2,
            date: '2026-11-30T23:50:05Z',
          },
        ],
      },
      '389801252',
      'us',
    );
    expect(mzReviews).toHaveLength(1);
    expect(mzReviews[0]?.reviewId).toBe('14855650352');
    expect(mzReviews[0]?.rating).toBe(1);
    expect(mzReviews[0]?.author).toBe('Bob');
  });

  it('parses Google News RSS XML headlines, publishers, and timestamps', () => {
    const xml = `<rss><channel><item>
      <title>Shopify Announces AI Commerce Tools - TechCrunch</title>
      <link>https://news.google.com/rss/articles/CBMi123</link>
      <guid>guid-1</guid>
      <pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate>
      <source url="https://techcrunch.com">TechCrunch</source>
      <description>&lt;a href="#"&gt;Shopify launches new AI suite&lt;/a&gt;</description>
    </item></channel></rss>`;
    const articles = parseGoogleNewsRssXml(xml, {
      query: 'Shopify',
      country: 'US',
      language: 'en-US',
      timeWindow: '7d',
    });
    expect(articles).toHaveLength(1);
    expect(articles[0]?.headline).toBe('Shopify Announces AI Commerce Tools');
    expect(articles[0]?.publisher).toBe('TechCrunch');
    expect(articles[0]?.publishedAt).toBe('2026-12-01T08:00:00.000Z');
  });

  it('normalizes Shopify /products.json variants, discounts, and stock status', () => {
    const prod = normalizeShopifyProduct(
      {
        id: 123456,
        handle: 'wool-runner',
        title: 'Wool Runner',
        vendor: 'Allbirds',
        product_type: 'Shoes',
        tags: ['eco', 'running'],
        body_html: '<p>Soft merino wool &amp; comfy sole.</p>',
        images: [{ src: 'https://cdn.shopify.com/wool.jpg' }],
        variants: [
          { id: 1, title: 'Size 9', sku: 'WR-9', price: '75.00', compare_at_price: '100.00', available: true },
          { id: 2, title: 'Size 10', sku: 'WR-10', price: '80.00', compare_at_price: '100.00', available: false },
        ],
      },
      'https://www.allbirds.com',
      'allbirds.com',
    );
    expect(prod?.priceMin).toBe(75);
    expect(prod?.priceMax).toBe(80);
    expect(prod?.discountPct).toBe(25);
    expect(prod?.inStock).toBe(true);
    expect(prod?.availableVariantCount).toBe(1);
    expect(prod?.descriptionText).toBe('Soft merino wool & comfy sole.');
  });
});

describe('Batch 2 Commercial Matrix Parsers (Contacts, Google Play, YouTube Search/Comments, Autocomplete, ATS Jobs)', () => {
  it('extracts business emails, filters asset/junk emails, finds socials, and detects tech stack', () => {
    const html = `
      <html><head><script src="https://cdn.shopify.com/s/app.js"></script><script src="https://js.stripe.com/v3/"></script></head>
      <body>
        <a href="mailto:sales@acme-store.com">Email Sales</a>
        <p>Reach us at hello [at] acme-store [dot] com or support@example.com or icon@2x.png</p>
        <a href="https://www.linkedin.com/company/acme-store">LI</a>
        <a href="https://x.com/acmestore">X</a>
      </body></html>`;
    const emails = extractEmailsFromHtml(html);
    expect(emails).toContain('sales@acme-store.com');
    expect(emails).toContain('hello@acme-store.com');
    expect(emails).not.toContain('support@example.com');
    expect(emails).not.toContain('icon@2x.png');

    const socials = extractSocialLinksFromHtml(html);
    expect(socials.linkedin).toBe('https://www.linkedin.com/company/acme-store');
    expect(socials.twitterX).toBe('https://x.com/acmestore');

    const tech = detectTechStack(html);
    expect(tech).toContain('Shopify');
    expect(tech).toContain('Stripe');
  });

  it('parses Google Play package IDs and batchexecute review payloads', () => {
    expect(extractGooglePlayAppId('https://play.google.com/store/apps/details?id=com.instagram.android&hl=en')).toBe(
      'com.instagram.android',
    );
    expect(extractGooglePlayAppId('com.spotify.music')).toBe('com.spotify.music');

    const inner = JSON.stringify([
      [['rev-gp-1', ['Jane Doe'], 2, null, 'Crashes after update', [1700000000, 0], 14, ['Dev', 'Fixed in v2', [1700003600, 0]], null, null, '1.2.3']],
      [null, 'NEXT_CURSOR_TOKEN'],
    ]);
    const raw = `)]}'\n\n[[${JSON.stringify(['wrb.fr', 'oCPfdb', inner]).slice(1, -1)}]]`;
    const parsed = parseGooglePlayReviewsBatchResponse(raw, 'com.spotify.music', 'US', 'en');
    expect(parsed.reviews).toHaveLength(1);
    expect(parsed.reviews[0]?.rating).toBe(2);
    expect(parsed.reviews[0]?.developerReplyText).toBe('Fixed in v2');
    expect(parsed.nextToken).toBe('NEXT_CURSOR_TOKEN');
  });

  it('parses YouTube Innertube search results and comment mutations', () => {
    const searchRes = parseYoutubeSearchResponse(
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
                          videoRenderer: {
                            videoId: 'dQw4w9WgXcQ',
                            title: { runs: [{ text: 'AI Agents Guide' }] },
                            ownerText: { runs: [{ text: 'TechLab' }] },
                            viewCountText: { simpleText: '50,000 views' },
                            lengthText: { simpleText: '10:05' },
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
      'AI agents',
    );
    expect(searchRes.videos).toHaveLength(1);
    expect(searchRes.videos[0]?.videoId).toBe('dQw4w9WgXcQ');

    const cmtRes = parseYoutubeCommentsResponse(
      {
        frameworkUpdates: {
          entityBatchUpdate: {
            mutations: [
              {
                payload: {
                  commentEntityPayload: {
                    properties: {
                      commentId: 'Ugx123',
                      content: { content: 'Super helpful video!' },
                      publishedTime: '2 days ago',
                    },
                    author: { displayName: '@alice', channelId: 'UC123' },
                    toolbar: { likeCountNotliked: '42', replyCount: '3' },
                  },
                },
              },
            ],
          },
        },
      },
      'dQw4w9WgXcQ',
    );
    expect(cmtRes.comments).toHaveLength(1);
    expect(cmtRes.comments[0]?.text).toBe('Super helpful video!');
    expect(cmtRes.comments[0]?.replyCount).toBe(3);
  });

  it('builds Google Autocomplete modifier queries and parses suggest payloads', () => {
    expect(buildExpandedQueries('ai agent', 'QUESTIONS').length).toBeGreaterThanOrEqual(6);
    expect(buildExpandedQueries('ai agent', 'ALPHABET_AZ').length).toBe(27);
    expect(parseGoogleSuggestPayload(['ai agent', ['ai agent framework', 'ai agent tools']])).toEqual([
      'ai agent framework',
      'ai agent tools',
    ]);
  });

  it('parses ATS board targets and normalizes Greenhouse, Lever, and Ashby job payloads', () => {
    expect(parseAtsBoardTarget('greenhouse:anthropic')).toEqual({ provider: 'greenhouse', slug: 'anthropic' });
    expect(parseAtsBoardTarget('https://jobs.ashbyhq.com/openai')).toEqual({ provider: 'ashby', slug: 'openai' });

    const gh = normalizeGreenhouseJobs(
      {
        jobs: [
          {
            id: 9001,
            title: 'Senior AI Engineer (Remote)',
            absolute_url: 'https://boards.greenhouse.io/anthropic/jobs/9001',
            location: { name: 'Remote - US' },
            departments: [{ name: 'Engineering' }],
          },
        ],
      },
      'anthropic',
    );
    expect(gh).toHaveLength(1);
    expect(gh[0]?.isRemote).toBe(true);

    const lv = normalizeLeverJobs(
      [
        {
          id: 'lv-1',
          text: 'Staff Backend Engineer',
          hostedUrl: 'https://jobs.lever.co/spotify/lv-1',
          categories: { location: 'New York', department: 'Tech', commitment: 'Full-time' },
          additionalPlain: 'Base range is $180,000-$220,000 plus equity.',
        },
      ],
      'spotify',
    );
    expect(lv[0]?.compensationSummary).toBe('$180,000-$220,000');

    const ash = normalizeAshbyJobs(
      {
        jobs: [
          {
            id: 'ash-1',
            title: 'Research Scientist',
            jobUrl: 'https://jobs.ashbyhq.com/openai/ash-1',
            department: 'Research',
            location: 'San Francisco',
            isRemote: false,
          },
        ],
      },
      'openai',
    );
    expect(ash[0]?.atsProvider).toBe('ashby');
  });
});

describe('v1.1.0 Flagship Upgrades & Batch 3 Commercial Matrix Parsers', () => {
  it('classifies review sentiment polarity and extracts actionable pain-point tags', () => {
    const neg = analyzeReviewSentiment(
      'App crashes constantly after update and drains battery. Also locked behind an expensive paywall subscription!',
      1,
    );
    expect(neg.sentiment).toBe('negative');
    expect(neg.sentimentScore).toBeLessThan(-0.5);
    expect(neg.painPointTags).toContain('crash_bug');
    expect(neg.painPointTags).toContain('performance_battery');
    expect(neg.painPointTags).toContain('pricing_paywall');

    const pos = analyzeReviewSentiment('Love this app, super fast, clean, and reliable!', 5);
    expect(pos.sentiment).toBe('positive');
    expect(pos.sentimentScore).toBeGreaterThan(0.5);
    expect(pos.painPointTags).toHaveLength(0);
  });

  it('parses bulk CSV domain pastes and JSON-LD company names cleanly', () => {
    const domains = parseBulkDomainsText('domain,notes\n"https://apify.com",ok\nstripe.com; shopify.com\nhello@ignored.com');
    expect(domains).toEqual(['https://apify.com', 'stripe.com', 'shopify.com']);

    const html = `<html><head><script type="application/ld+json">{"@type":"Organization","name":"Acme Robotics Inc."}</script></head></html>`;
    expect(extractCompanyNameFromHtml(html)).toBe('Acme Robotics Inc.');
  });

  it('parses bulk email text and fingerprints mail providers from MX records', () => {
    expect(parseBulkEmailsText('Lead 1: Alice <alice@stripe.com>, bob@apify.com; ALICE@stripe.com')).toEqual([
      'alice@stripe.com',
      'bob@apify.com',
    ]);
    expect(detectMailProvider(['aspmx.l.google.com'])).toBe('Google Workspace');
    expect(detectMailProvider(['acme-com.mail.protection.outlook.com'])).toBe('Microsoft 365 / Outlook');
  });

  it('normalizes YouTube channel inputs and parses lockupViewModel + shortsLockupViewModel grids', () => {
    expect(normalizeChannelInput('@Apify')).toEqual({ resolveUrl: 'https://www.youtube.com/@Apify' });
    expect(normalizeChannelInput('UCTgwcoeGGKmZ3zzCXN2qo_A')).toEqual({ browseId: 'UCTgwcoeGGKmZ3zzCXN2qo_A' });
    expect(parseCompactViewCount('45.5K views')).toBe(45500);

    const parsed = parseChannelItemsFromGrid(
      [
        {
          richItemRenderer: {
            content: {
              lockupViewModel: {
                contentId: 'abc123XYZ99',
                metadata: {
                  lockupMetadataViewModel: {
                    title: { content: 'AI Scraping Tutorial' },
                    metadata: {
                      contentMetadataViewModel: {
                        metadataRows: [
                          {
                            metadataParts: [
                              { text: { content: '1.2K views' } },
                              { text: { content: '3 days ago' } },
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
                contentImage: {
                  thumbnailViewModel: {
                    image: { sources: [{ url: 'https://i.ytimg.com/vi/abc123XYZ99/hq720.jpg' }] },
                    overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '8:15' } }] } }],
                  },
                },
              },
            },
          },
        },
        {
          richItemRenderer: {
            content: {
              shortsLockupViewModel: {
                entityId: 'shorts-shelf-item-shrt1234567',
                accessibilityText: 'Quick tip for AI agents, 9.4K views - play Short',
                onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'shrt1234567' } } },
              },
            },
          },
        },
      ],
      { channelId: 'UC123', channelTitle: 'Apify', handle: '@Apify', defaultShort: false },
    );
    expect(parsed.videos).toHaveLength(2);
    expect(parsed.videos[0]?.durationText).toBe('8:15');
    expect(parsed.videos[0]?.viewsCountApprox).toBe(1200);
    expect(parsed.videos[1]?.isShort).toBe(true);
    expect(parsed.videos[1]?.viewsCountApprox).toBe(9400);
  });

  it('parses LinkedIn Ad Library SSR search cards and enriches full detail pages', () => {
    const searchHtml = `
      <li class="search-result">
        <div class="font-bold" aria-label="View organization page for Acme Cloud">Acme Cloud</div>
        <p>Promoted by <strong>Acme Cloud</strong></p>
        <p class="commentary__content">Scale your B2B outbound pipeline automatically…</p>
        <a href="/ad-library/detail/987654321"><img class="ad-preview__img" data-delayed-url="https://media.licdn.com/dms/image/preview.jpg"></a>
      </li>`;
    const { ads } = parseLinkedInAdSearchHtml(searchHtml, { query: 'Acme Cloud', queryType: 'advertiser' });
    expect(ads).toHaveLength(1);
    expect(ads[0]?.adId).toBe('987654321');
    expect(ads[0]?.advertiserName).toBe('Acme Cloud');

    const enriched = enrichAdFromDetailHtml(
      ads[0]!,
      `<p class="commentary__content">Full untruncated B2B ad copy!</p><div>About the ad Video Ad Paid for by ACME INC About</div>`,
    );
    expect(enriched.adCopy).toBe('Full untruncated B2B ad copy!');
    expect(enriched.adFormat).toBe('Video Ad');
    expect(enriched.paidForBy).toBe('ACME INC');
  });

  it('converts semantic HTML to clean LLM Markdown, extracts unquoted HTML5 links, and parses sitemaps', () => {
    const html = `
      <html><body>
        <nav><a href=/home>Home</a></nav>
        <main>
          <h1>Actors Guide</h1>
          <p>Read the <a href=/docs/start>Quick Start</a> and run <code>npm test</code>.</p>
          <pre><code class="language-ts">const x = 1;</code></pre>
        </main>
        <footer>Copyright 2026</footer>
      </body></html>`;
    const { markdown, headings } = htmlToCleanMarkdown(html, 'https://docs.example.com/guide');
    expect(headings).toEqual(['Actors Guide']);
    expect(markdown).toContain('# Actors Guide');
    expect(markdown).toContain('[Quick Start](https://docs.example.com/docs/start)');
    expect(markdown).toContain('```ts');
    expect(markdown).not.toContain('Copyright 2026');

    const links = extractLinksFromHtml(html, 'https://docs.example.com/guide');
    expect(links).toContain('https://docs.example.com/docs/start');

    const sm = parseSitemapXmlUrls('<urlset><url><loc>https://docs.example.com/a</loc></url><url><loc>https://docs.example.com/img.png</loc></url></urlset>');
    expect(sm).toEqual(['https://docs.example.com/a']);
  });

  it('normalizes 0-review Market Radar ratings to null and ignores generic scraper noise tokens', () => {
    const items = [
      {
        id: 'a1',
        username: 'indie1',
        name: 'tiktok-trends',
        title: 'TikTok Trends Monitor',
        stats: { totalUsers30Days: 400, totalUsers: 500, actorReviewCount: 0, actorReviewRating: 0 },
        currentPricingInfo: { pricingModel: 'PAY_PER_EVENT' },
      },
      {
        id: 'a2',
        username: 'indie2',
        name: 'generic-api-scraper',
        title: 'Generic Web Scraper API',
        stats: { totalUsers30Days: 2000, totalUsers: 2500, actorReviewCount: 10, actorReviewRating: 4.6 },
        currentPricingInfo: { pricingModel: 'PAY_PER_EVENT' },
      },
    ];
    const niche = analyzeNicheDemand('tiktok scraper api', items, 2);
    expect(niche.topActors.map((a) => a.fullName)).toEqual(['indie1/tiktok-trends']);
    expect(niche.topActors[0]?.rating).toBeNull();
  });
});
