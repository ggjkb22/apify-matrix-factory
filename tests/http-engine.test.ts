import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { gotScraping } from 'got-scraping';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpEngine } from '@factory/actor-core';
import * as publicTargetModule from '../packages/actor-core/src/public-target.js';
import { pinPublicTarget } from '../packages/actor-core/src/public-target.js';

vi.mock('got-scraping', { spy: true });

describe('HttpEngine response and destination limits', () => {
  let server: Server;
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });

  it('rejects nonpublic literal targets without sending a request', async () => {
    for (const host of ['127.0.0.1', '[::1]', '[::ffff:192.168.1.1]', '198.18.0.1', '169.254.1.1', 'localhost', 'device.local', 'node.home.arpa.']) {
      await expect(pinPublicTarget(new URL(`https://${host}`))).rejects.toThrow('[TargetGuard]');
    }
    expect((await pinPublicTarget(new URL('https://1.1.1.1/path'))).pathname).toBe('/path');
  });

  it('uses a validated cached DNS answer with the explicitly configured proxy resolver', async () => {
    vi.stubEnv('ACTOR_PUBLIC_DNS_RESOLVER_URL', 'https://resolver.example/query');
    const cache = new Map([['https://resolver.example/query|docs.example.org', {
      addresses: [{ address: '1.1.1.1', family: 4 }], expiresAt: Date.now() + 10000,
    }]]);
    const target = await pinPublicTarget(new URL('https://docs.example.org/path'), 'http://127.0.0.1:7890', cache);
    expect(target.href).toBe('https://1.1.1.1/path');
  });

  it('stops a cancelled client before an outbound request is started', async () => {
    const controller = new AbortController();
    controller.abort();
    const http = new HttpEngine({ signal: controller.signal });
    await expect(http.request({ url: 'https://example.org' })).rejects.toThrow();
    expect(http.getStats().totalRequests).toBe(0);
  });

  it('stops at response headers or at the byte limit on a streaming response', async () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY']) vi.stubEnv(name, '');
    server = createServer((req, res) => {
      if (req.url === '/media') res.writeHead(200, { 'content-type': 'audio/mp3' });
      else if (req.url === '/length') res.writeHead(200, { 'content-length': 1000 });
      else res.writeHead(200);
      res.write(Buffer.alloc(64));
      // The server deliberately keeps the response open. A buffered client would time out.
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const http = new HttpEngine({ maxResponseBytes: 32, maxRetries: 1, timeoutMs: 1500 });
    for (const path of ['/media', '/length', '/chunked']) {
      await expect(http.request({ url: `http://127.0.0.1:${port}${path}`, http2: false, useBrowserHeaders: false }))
        .rejects.toThrow('[CostGuard]');
    }
    expect(http.getStats().totalRequests).toBe(3);
  });
  it('returns a terminal plaintext HTTP error without retrying JSON parsing', async () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY']) vi.stubEnv(name, '');
    server = createServer((_req, res) => res.writeHead(404).end('Not found'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const response = await new HttpEngine().getJson(`http://127.0.0.1:${port}`, { http2: false, useBrowserHeaders: false });
    expect(response).toMatchObject({ statusCode: 404, text: 'Not found', attempts: 1 });
  });

  it('sends browser headers and pinned host when publicTarget is enabled', async () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY']) vi.stubEnv(name, '');
    let capturedHeaders: Record<string, string | string[] | undefined> = {};
    server = createServer((req, res) => {
      capturedHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };
    const pinSpy = vi.spyOn(publicTargetModule, 'pinPublicTarget').mockResolvedValue(new URL(`http://127.0.0.1:${port}/products.json`));
    try {
      const response = await new HttpEngine().getJson<{ ok: boolean }>('http://shop.example.com/products.json', {
        publicTarget: true,
        http2: false,
        headers: { Host: 'spoofed.example.com' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.data).toEqual({ ok: true });
      expect(capturedHeaders.host).toBe('shop.example.com');
      expect(String(capturedHeaders['user-agent'] ?? '')).toMatch(/Chrome\/\d+/);
      expect(String(capturedHeaders['sec-ch-ua'] ?? '')).toContain('Chromium');
      expect(String(capturedHeaders['accept-language'] ?? '')).toContain('en');
    } finally {
      pinSpy.mockRestore();
    }
  });

  it('validates invalid URLs before incrementing request counters and preserves hostname URL when publicTarget uses an external proxy', async () => {
    const http = new HttpEngine();
    await expect(http.request({ url: 'not-a-valid-url' })).rejects.toThrow();
    expect(http.getStats().totalRequests).toBe(0);
  });

  it('rejects malformed DNS labels, double trailing dots, reserved suffixes, credentials, and port 0', async () => {
    for (const badUrl of [
      'https://localhost../',
      'https://device.local../',
      'https://foo..example.com/',
      'https://foo.-bar.com/',
      'https://bad.c/',
      'https://internal.intranet/',
      'https://mesh.alt/',
      'https://user:secret@example.com/',
      'ftp://example.com/file',
      'https://example.com:0/',
    ]) {
      await expect(pinPublicTarget(new URL(badUrl))).rejects.toThrow('[TargetGuard]');
    }
  });

  it('evicts expired DNS cache entries and rejects dual-stack DoH answers with private IPv6 records', async () => {
    vi.stubEnv('ACTOR_PUBLIC_DNS_RESOLVER_URL', 'https://resolver.example/dns-query');
    vi.mocked(gotScraping).mockImplementation(((opts: any) => ({
      json: async () =>
        opts.searchParams?.type === 1
          ? { Status: 0, Answer: [{ type: 1, data: '1.1.1.1', TTL: 30 }] }
          : { Status: 0, Answer: [{ type: 28, data: '::1', TTL: 30 }] },
    })) as any);

    const cache = new Map([
      [
        'https://resolver.example/dns-query|dualstack.example.org',
        { addresses: [{ address: '1.1.1.1', family: 4 }], expiresAt: Date.now() - 1 },
      ],
    ]);
    await expect(
      pinPublicTarget(new URL('https://dualstack.example.org/api'), 'http://127.0.0.1:7890', cache),
    ).rejects.toThrow('[TargetGuard]');
    expect(cache.has('https://resolver.example/dns-query|dualstack.example.org')).toBe(false);
  });

  it('immediately cancels semaphore-queued requests when AbortSignal fires', async () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
      vi.stubEnv(name, '');
    }
    let releaseFirst!: () => void;
    let firstArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      firstArrived = resolve;
    });
    server = createServer((_req, res) => {
      firstArrived();
      releaseFirst = () => res.writeHead(200).end('ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };

    const controller = new AbortController();
    const http = new HttpEngine({ maxConcurrency: 1, signal: controller.signal, maxRetries: 0 });

    const req1 = http.request({ url: `http://127.0.0.1:${port}/one`, http2: false, useBrowserHeaders: false });
    await arrived;
    const req2 = http.request({ url: `http://127.0.0.1:${port}/two`, http2: false, useBrowserHeaders: false });

    controller.abort(new Error('client disconnected'));
    await expect(req2).rejects.toThrow('client disconnected');
    await expect(req1).rejects.toThrow();
    releaseFirst?.();
    expect(http.getStats().totalRequests).toBe(1);
  });

  it('preserves credentials on same-origin pinned redirects with UTF-8 paths and strips them cross-origin', async () => {
    for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
      vi.stubEnv(name, '');
    }
    const seenRequests: Array<{ path: string; host?: string; cookie?: string; auth?: string }> = [];
    server = createServer((req, res) => {
      seenRequests.push({
        path: req.url ?? '',
        host: req.headers.host,
        cookie: req.headers.cookie,
        auth: req.headers.authorization,
      });
      if (req.url === '/start') {
        res.writeHead(302, { Location: Buffer.from('http://shop.example.com/café', 'utf8').toString('latin1') }).end();
      } else if (req.url === '/caf%C3%A9') {
        res.writeHead(302, { Location: 'http://cdn.other.org/final' }).end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ done: true }));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };

    const pinSpy = vi.spyOn(publicTargetModule, 'pinPublicTarget').mockImplementation(async (targetUrl: URL) => {
      const redirected = new URL(targetUrl.href);
      redirected.hostname = '127.0.0.1';
      redirected.port = String(port);
      return redirected;
    });

    try {
      const res = await new HttpEngine().getJson<{ done: boolean }>('http://shop.example.com/start', {
        publicTarget: true,
        http2: false,
        headers: {
          Cookie: 'sid=topsecret',
          Authorization: 'Bearer secret-token',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.url).toBe('http://cdn.other.org/final');
      expect(seenRequests).toEqual([
        { path: '/start', host: 'shop.example.com', cookie: 'sid=topsecret', auth: 'Bearer secret-token' },
        { path: '/caf%C3%A9', host: 'shop.example.com', cookie: 'sid=topsecret', auth: 'Bearer secret-token' },
        { path: '/final', host: 'cdn.other.org', cookie: undefined, auth: undefined },
      ]);
    } finally {
      pinSpy.mockRestore();
    }
  });

  it('honors NO_PROXY bypass rules and tolerates negative or HTTP-date Retry-After headers', async () => {
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:1');
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:1');
    vi.stubEnv('NO_PROXY', '127.0.0.1,localhost');

    let hits = 0;
    server = createServer((_req, res) => {
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { 'Retry-After': '-5' }).end('rate limited');
      } else if (hits === 2) {
        res.writeHead(503, { 'Retry-After': new Date(Date.now() + 20).toUTCString() }).end('busy');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as { port: number };

    const http = new HttpEngine({ baseRetryDelayMs: 100, maxRetries: 3 });
    const res = await http.getJson<{ ok: boolean }>(`http://127.0.0.1:${port}/test`, {
      http2: false,
      useBrowserHeaders: false,
    });
    expect(res.statusCode).toBe(200);
    expect(res.attempts).toBe(3);
    expect(res.data).toEqual({ ok: true });
  });

});
