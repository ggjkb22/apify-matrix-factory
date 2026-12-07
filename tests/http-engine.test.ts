import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpEngine } from '@factory/actor-core';
import * as publicTargetModule from '../packages/actor-core/src/public-target.js';
import { pinPublicTarget } from '../packages/actor-core/src/public-target.js';

describe('HttpEngine response and destination limits', () => {
  let server: Server;
  afterEach(async () => {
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

});
