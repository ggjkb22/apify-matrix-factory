import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { gotScraping } from 'got-scraping';
import { createWebConsoleServer, isSuccessfulDebugRpc } from '../tools/web-console/src/server.js';
import { parseCliArgs, runRadarCli } from '../tools/market-radar/src/cli.js';
import {
  collectActorSourceFiles, deployActorToApifyCloud, getCloudBuildStatusAndLog,
  saveApifyAuthFile, clearApifyAuthFile, listMyCloudActors, maskToken, verifyApifyToken,
} from '../tools/web-console/src/apify-cloud.js';
import {
  analyzeCreatorPortfolio, analyzeNicheDemand, formatPricingSummaryZh, parseRadarFilters, summarizeActorInChinese,
} from '../tools/market-radar/src/analyzer.js';

vi.mock('got-scraping', async (original) => ({
  ...await original<typeof import('got-scraping')>(), gotScraping: vi.fn(),
}));

const http = vi.mocked(gotScraping);
function reply(statusCode: number, data: unknown) {
  return { statusCode, rawBody: Buffer.from(JSON.stringify(data)), body: JSON.stringify(data) } as Awaited<ReturnType<typeof gotScraping>>;
}

describe('工作台的云端操作', () => {
  let dir: string;
  beforeEach(async () => {
    http.mockReset();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-test-'));
    await fs.mkdir(path.join(dir, '.actor'));
    await fs.writeFile(path.join(dir, '.actor/actor.json'), '{"version":"1.0"}');
  });
  afterEach(async () => fs.rm(dir, { recursive: true, force: true }));

  it('retains binary source bytes and omits local credentials', async () => {
    await fs.writeFile(path.join(dir, 'asset.bin'), Buffer.from([0xfa, 0xfe]));
    await fs.writeFile(path.join(dir, '.env.local'), 'fixture');
    await fs.writeFile(path.join(dir, '.envrc'), 'fixture');
    await fs.writeFile(path.join(dir, '.npmrc'), 'fixture');
    await fs.writeFile(path.join(dir, '.npmrc.prod'), 'fixture');
    await fs.writeFile(path.join(dir, 'auth.json'), '{"token":"secret"}');
    await fs.writeFile(path.join(dir, 'tls.crt'), 'fixture');
    await fs.writeFile(path.join(dir, '.DS_Store'), 'fixture');
    await fs.mkdir(path.join(dir, 'Storage'));
    await fs.writeFile(path.join(dir, 'Storage', 'INPUT.json'), 'fixture');
    await fs.writeFile(path.join(dir, 'bundle.js.MAP'), 'fixture');
    const files = await collectActorSourceFiles(dir);
    expect(files.map((f) => f.name)).toEqual(['.actor/actor.json', 'asset.bin']);
    expect(files[1]).toMatchObject({ format: 'BASE64', content: '+v4=' });
  });

  it('masks short tokens completely and blocks header-injection characters in verifyApifyToken', async () => {
    expect(maskToken('short_secret_13')).toBe('********');
    expect(maskToken('apify_api_1234567890abcdefghijklmnop9876')).toBe('apify_api_...9876');
    await expect(verifyApifyToken('apify_api_bad\r\nX-Injected: 1')).rejects.toThrow(/格式无效/);
    await expect(verifyApifyToken('apify_api_with space')).rejects.toThrow(/格式无效/);
    expect(http).not.toHaveBeenCalled();
  });

  it('skips destructive top-level PUT /acts/:id by default and preserves version envVars', async () => {
    http
      .mockResolvedValueOnce(reply(200, { data: { id: 'act_1' } }))
      .mockResolvedValueOnce(reply(200, { data: { envVars: [{ name: 'KEEP_ME', value: '1' }] } }))
      .mockResolvedValueOnce(reply(200, { data: {} }))
      .mockResolvedValueOnce(reply(201, { data: { id: 'bld_1', status: 'READY' } }));

    const res = await deployActorToApifyCloud({
      username: 'furry_mead', slug: 'demo', token: 'test', title: 'Demo', description: '', actorDir: dir,
    });
    expect(res.mcpUrl).toBe('https://furry-mead--demo.apify.actor/mcp');
    expect(http).toHaveBeenCalledTimes(4);
    expect(http.mock.calls.map(([c]) => `${(c as any).method} ${(c as any).url}`)).toEqual([
      'GET https://api.apify.com/v2/acts/furry_mead~demo',
      'GET https://api.apify.com/v2/acts/act_1/versions/1.0',
      'PUT https://api.apify.com/v2/acts/act_1/versions/1.0',
      'POST https://api.apify.com/v2/acts/act_1/builds',
    ]);
    const putCall = http.mock.calls[2]?.[0] as Record<string, any> | undefined;
    const putBody = JSON.parse(String(putCall?.body ?? '{}'));
    expect(putBody.envVars).toEqual([{ name: 'KEEP_ME', value: '1' }]);
  });

  it.each([
    { phase: 'explicit syncMetadata', syncMetadata: true, statuses: [200, 403] },
    { phase: 'version lookup', syncMetadata: false, statuses: [200, 503] },
  ])('stops after a failed $phase response', async ({ syncMetadata, statuses }) => {
    for (const status of statuses) http.mockResolvedValueOnce(reply(status, { data: { id: 'example' } }));
    await expect(deployActorToApifyCloud({
      username: 'test', slug: 'demo', token: 'test', title: 'Demo', description: '', syncMetadata, actorDir: dir,
    })).rejects.toThrow(/HTTP/);
    expect(http).toHaveBeenCalledTimes(statuses.length);
    expect(http).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'POST' }));
  });

  it('paginates cloud actors even when the server returns a smaller page', async () => {
    for (const id of ['1', '2']) {
      http.mockResolvedValueOnce(reply(200, { data: { total: 2, items: [{ id, username: 'test', name: 'a' + id }] } }));
    }
    expect(await listMyCloudActors('test')).toHaveLength(2);
    expect(http.mock.calls[1]?.[0]).toMatchObject({ searchParams: { offset: 1 } });
  });

  it('reports unavailable build status as an error', async () => {
    http.mockResolvedValueOnce(reply(403, {})).mockResolvedValueOnce(reply(200, {}));
    await expect(getCloudBuildStatusAndLog({ token: 'test', buildId: 'b' })).rejects.toThrow(/403/);
  });

  it('preserves other CLI profiles on login and logout and removes stale tokens', async () => {
    const auth = path.join(dir, 'auth.json');
    await fs.writeFile(
      auth,
      JSON.stringify({
        current: 'two',
        profiles: { one: { token: 'stale-shared' }, two: { token: 'second' } },
      }),
    );
    // Clearing a token stored in a non-current profile also scrubs it cleanly
    await clearApifyAuthFile('stale-shared', auth);
    expect(JSON.parse(await fs.readFile(auth, 'utf8')).profiles).toEqual({
      one: {},
      two: { token: 'second' },
    });

    await fs.writeFile(auth, JSON.stringify({ current: 'one', profiles: { one: {}, two: { token: 'second' } } }));
    await Promise.all([
      saveApifyAuthFile('first-a', { id: '1', username: 'one' }, auth),
      saveApifyAuthFile('first', { id: '1', username: 'one' }, auth),
    ]);
    await clearApifyAuthFile('different', auth);
    const saved = JSON.parse(await fs.readFile(auth, 'utf8'));
    expect(saved.profiles.one.token).toBe('first');
    await clearApifyAuthFile('first', auth);
    const after = JSON.parse(await fs.readFile(auth, 'utf8'));
    expect(after.token).toBeUndefined();
    expect(after.profiles).toEqual({ one: {}, two: { token: 'second' } });

    // Missing auth file on logout does not throw ENOENT
    await expect(clearApifyAuthFile('nonexistent', path.join(dir, 'missing-auth.json'))).resolves.toBeUndefined();
  });

  it('refuses linked auth paths without writing through the link', async () => {
    // Windows junctions exercise lstat().isSymbolicLink() without Developer Mode.
    const target = path.join(dir, 'target');
    const linkAuth = path.join(dir, 'symlink-auth.json');
    if (process.platform === 'win32') {
      await fs.mkdir(target);
      await fs.symlink(target, linkAuth, 'junction');
    } else {
      await fs.writeFile(target, '{}');
      await fs.symlink(target, linkAuth);
    }
    await expect(saveApifyAuthFile('tok', { id: '1', username: 'u' }, linkAuth)).rejects.toThrow(/符号链接/);
    expect((await fs.lstat(linkAuth)).isSymbolicLink()).toBe(true);
  });
});

describe('工作台本地 API', () => {
  const server = createWebConsoleServer();
  let origin: string;
  beforeEach(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  it('accepts same-origin and rejects other browser origins and cross-port sec-fetch-site', async () => {
    const status = await fetch(`${origin}/api/status`, { headers: { origin } });
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { actors: Array<{ categories: string[] }> };
    expect(statusBody.actors.length).toBeGreaterThanOrEqual(14);
    for (const actor of statusBody.actors) {
      expect(Array.isArray(actor.categories)).toBe(true);
      expect(actor.categories.length).toBeGreaterThan(0);
    }
    const foreign = await fetch(`${origin}/api/status`, { headers: { origin: 'https://example.org' } });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('x-content-type-options')).toBe('nosniff');
    const crossPort = await fetch(`${origin}/api/status`, { headers: { 'sec-fetch-site': 'same-site' } });
    expect(crossPort.status).toBe(403);
  });
  it('rejects malformed build instructions, invalid proxy schemes/metadata IPs, browser text/plain CSRF, and bad slugs', async () => {
    const invalid = await fetch(`${origin}/api/factory/build-all`, { method: 'POST', body: '[' });
    expect(invalid.status).toBe(400);
    const unknown = await fetch(`${origin}/api/playground/mcp-call`, {
      method: 'POST', body: JSON.stringify({ actorSlug: 'unknown', method: 'tools/list' }),
    });
    expect(unknown.status).toBe(400);
    const badMcpArgs = await fetch(`${origin}/api/playground/mcp-call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actorSlug: 'google-ads-transparency-scraper', method: 'tools/call', arguments: [] }),
    });
    expect(badMcpArgs.status).toBe(400);
    const badAdsParams = await fetch(`${origin}/api/playground/google-ads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'shopify.com', maxAds: 'not-a-number' }),
    });
    expect(badAdsParams.status).toBe(400);
    const badProxy = await fetch(`${origin}/api/settings/proxy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyUrl: 'ftp://127.0.0.1:21' }),
    });
    expect(badProxy.status).toBe(400);
    const metadataProxy = await fetch(`${origin}/api/settings/proxy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyUrl: 'http://169.254.169.254:80' }),
    });
    expect(metadataProxy.status).toBe(400);
    const pathProxy = await fetch(`${origin}/api/settings/proxy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyUrl: 'http://127.0.0.1:7890/evil?x=1' }),
    });
    expect(pathProxy.status).toBe(400);
    const formCsrf = await fetch(`${origin}/api/apify/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'a=1',
    });
    expect(formCsrf.status).toBe(415);
    const textPlainCsrf = await fetch(`${origin}/api/apify/logout`, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain;charset=UTF-8' },
      body: '{}',
    });
    expect(textPlainCsrf.status).toBe(415);
    const noCorsCsrf = await fetch(`${origin}/api/apify/logout`, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(noCorsCsrf.status).toBe(415);
    const badSlug = await fetch(`${origin}/api/actors/INVALID_UPPER`);
    expect(badSlug.status).toBe(400);
    const badEncoding = await fetch(`${origin}/api/actors/%E0%A4%A`);
    expect(badEncoding.status).toBe(400);
    const missingActor = await fetch(`${origin}/api/actors/non-existent-test-actor`);
    expect(missingActor.status).toBe(404);
    const headStatic = await fetch(`${origin}/index.html`, { method: 'HEAD' });
    expect(headStatic.status).toBe(200);
    const postStatic = await fetch(`${origin}/index.html`, { method: 'POST' });
    expect(postStatic.status).toBe(405);
  });
});

describe('MCP 调试响应', () => {
  const request = { method: 'tools/call', id: 2 };
  const valid = { jsonrpc: '2.0', id: 2, result: { content: [] } };
  it('recognizes matching successful replies for both debugger methods', () => {
    expect(isSuccessfulDebugRpc(true, request, valid)).toBe(true);
    expect(isSuccessfulDebugRpc(true, { method: 'tools/list', id: 1 }, {
      jsonrpc: '2.0', id: 1, result: { tools: [] },
    })).toBe(true);
  });
  it('rejects transport errors, mismatched replies, malformed results and tool errors', () => {
    expect(isSuccessfulDebugRpc(false, request, valid)).toBe(false);
    for (const invalid of [null, {}, { ...valid, id: 3 }, { ...valid, jsonrpc: '1.0' },
      { ...valid, result: {} }, { ...valid, result: null }, { ...valid, result: { tools: [] } },
      { ...valid, error: { code: -32603 } }, { ...valid, result: { content: [], isError: true } }]) {
      expect(isSuccessfulDebugRpc(true, request, invalid)).toBe(false);
    }
  });
});

describe('选品雷达的数据口径', () => {
  const actor = { id: '1', username: 'dev', name: 'email-parser', title: 'Email Parser', stats: { totalUsers30Days: 2000 } };
  it('queries the requested sample size and emits parseable JSON on stdout', async () => {
    http.mockReset().mockResolvedValue(reply(200, { data: { items: [], total: 0 } }));
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const progress = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runRadarCli(['breakouts', '--scan', '125', '--json']);
      expect(http.mock.calls.map(([options]) => options)).toEqual([
        expect.objectContaining({ searchParams: { limit: 100, offset: 0 } }),
        expect.objectContaining({ searchParams: { limit: 25, offset: 100 } }),
      ]);
      expect(JSON.parse(output.mock.calls.map(([line]) => line).join('\n'))).toMatchObject({ scanned: 0, count: 0 });
    } finally {
      output.mockRestore();
      progress.mockRestore();
    }
  });
  it('excludes duplicate page entries, TLD stopwords, and unrelated search and portfolio results', () => {
    const other = { ...actor, id: '2', name: 'calendar', title: 'Calendar', username: 'other', description: 'https://apollo.com scraper' };
    const booking = { id: '3', username: 'dev', name: 'booking-scraper', title: 'Booking Hotel Scraper', stats: { totalUsers30Days: 900 } };
    const xTweet = { id: '4', username: 'indie', name: 'x-tweet-scraper', title: 'X.com Tweet Scraper', stats: { totalUsers30Days: 600, totalUsers: 500 } };
    const sample = [actor, actor, other];
    const niche = analyzeNicheDemand('email', sample, 3);
    expect(niche.top5Users30dSum).toBe(2000);
    expect(niche.verdict).toContain('0/1');
    expect(analyzeNicheDemand('booking.com scraper', [other, booking], 2).topActors.map((a) => a.fullName)).toEqual(['dev/booking-scraper']);
    const xNiche = analyzeNicheDemand('x.com scraper', [other, booking, xTweet], 3);
    expect(xNiche.topActors.map((a) => a.fullName)).toEqual(['indie/x-tweet-scraper']);
    expect(xNiche.topActors[0]?.freshnessPct).toBe(100);
    expect(analyzeCreatorPortfolio('@dev', sample)).toMatchObject({ username: 'dev', totalActors: 1, totalUsers30d: 2000 });
  });
  it('keeps startup events out of per-result prices, classifies new niches, and validates CLI flags', () => {
    expect(formatPricingSummaryZh({ pricingModel: 'PAY_PER_EVENT', pricingPerEvent: { actorChargeEvents: {
      'apify-actor-start': { eventPriceUsd: 0.00005 }, result: { eventPriceUsd: 0.002 },
    } } })).toContain('$2.00');
    expect(summarizeActorInChinese('furry_mead/email-verifier-validator', 'Bulk Email Verifier').difficultyTag).toBe('免登录易做');
    expect(summarizeActorInChinese('furry_mead/website-markdown-rag-scraper', 'Website Markdown RAG').zhSummary).toContain('Markdown');
    expect(summarizeActorInChinese('vendor/trustpilot-reviews', 'Trustpilot Reviews').difficultyTag).toBe('社媒强风控');
    expect(() => parseRadarFilters('Infinity', '1', '0')).toThrow();
    expect(() => parseRadarFilters('10001', '1', '0')).toThrow();
    expect(() => parseRadarFilters('100', '10', '1.1')).toThrow();
    expect(parseRadarFilters('25', '30', '0.35').scanTotal).toBe(25);
    expect(() => parseCliArgs(['breakouts', '--minUsers', '500'])).toThrow(/Unknown radar option/);
    expect(() => parseCliArgs(['breakouts', '--scan'])).toThrow(/Missing value/);
    expect(parseCliArgs(['breakouts', '--scan', '-5']).flags.scan).toBe('-5');
  });
});
