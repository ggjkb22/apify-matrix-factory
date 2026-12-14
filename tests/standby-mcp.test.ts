import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Actor } from 'apify';
import {
  runDualModeActor,
  startStandbyServer,
  type DualModeActorDefinition,
  type StandbyServerHandle,
} from '@factory/actor-core';
import { appleAppStoreActorDefinition } from '../actors/apple-app-store-scraper/src/actor-definition.js';
import { atsTechJobsActorDefinition } from '../actors/ats-tech-jobs-scraper/src/actor-definition.js';
import { emailVerifierActorDefinition } from '../actors/email-verifier-validator/src/actor-definition.js';
import { googleAdsActorDefinition } from '../actors/google-ads-transparency-scraper/src/actor-definition.js';
import { googleAutocompleteActorDefinition } from '../actors/google-autocomplete-scraper/src/actor-definition.js';
import { googleNewsActorDefinition } from '../actors/google-news-rss-scraper/src/actor-definition.js';
import { googlePlayActorDefinition } from '../actors/google-play-store-scraper/src/actor-definition.js';
import { linkedinAdLibraryActorDefinition } from '../actors/linkedin-ad-library-scraper/src/actor-definition.js';
import { shopifyProductsActorDefinition } from '../actors/shopify-store-products-scraper/src/actor-definition.js';
import { websiteContactsActorDefinition } from '../actors/website-contact-email-scraper/src/actor-definition.js';
import { websiteMarkdownRagActorDefinition } from '../actors/website-markdown-rag-scraper/src/actor-definition.js';
import { youtubeChannelVideosActorDefinition } from '../actors/youtube-channel-videos-scraper/src/actor-definition.js';
import { youtubeSearchCommentsActorDefinition } from '../actors/youtube-search-comments-scraper/src/actor-definition.js';
import { youtubeTranscriptActorDefinition } from '../actors/youtube-transcript-extractor/src/actor-definition.js';

describe('DualModeRunner Standby Server — Readiness Probe & Streamable HTTP /mcp', () => {
  let activeHandle: StandbyServerHandle | undefined;

  afterEach(async () => {
    if (activeHandle) {
      await activeHandle.close();
      activeHandle = undefined;
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('responds 200 OK to x-apify-container-server-readiness-probe and serves MCP tools/list + tools/call with BillingGuard protection', async () => {
    const chargeAdapter = vi.fn(async ({ count }) => ({ chargedCount: count }));

    const executed = vi.fn();
    const InputSchema = z.object({ query: z.string().default('test') });
    const mockActorDef: DualModeActorDefinition<typeof InputSchema> = {
      name: 'mock-mcp-actor',
      version: '1.0.0',
      description: 'Mock Standby MCP test actor',
      inputSchema: InputSchema,
      events: {
        'item-scraped': {
          priceUsd: 0.002,
          title: 'Item Scraped',
          requiredFields: ['id', 'text'],
        },
      },
      runBatch: async () => undefined,
      mcpTools: [
        {
          name: 'fetch_test_items',
          requiresBudget: true,
          description: 'Returns a mix of valid and empty items to verify MCP billing safety',
          inputShape: {
            topic: z.string().describe('Topic query'),
          },
          handler: async ({ args }) => {
            executed();
            return {
            items: [
              { id: '1', text: `Valid result for ${args.topic}` },
              { id: '2', text: '' }, // Empty text -> MUST be blocked by BillingGuard!
              { id: '3', text: `Second valid result for ${args.topic}` },
            ],
            chargeEventName: 'item-scraped',
            summaryText: `Queried topic: ${args.topic}`,
            };
          },
        },
      ],
    };

    activeHandle = await startStandbyServer(mockActorDef, {
      port: 0,
      simulationMode: false,
      chargeAdapter,
    });

    expect(activeHandle.server.address()).toMatchObject({ address: '127.0.0.1' });
    const baseUrl = `http://127.0.0.1:${activeHandle.port}`;
    expect((await fetch(`${baseUrl}/health`, { headers: { origin: baseUrl } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/health`, { headers: { origin: 'https://unconfigured.example' } })).status).toBe(403);

    // 1. Verify Apify Standby Readiness Probe header
    const probeRes = await fetch(`${baseUrl}/`, {
      headers: { 'x-apify-container-server-readiness-probe': 'true' },
    });
    expect(probeRes.status).toBe(200);
    const probeJson = (await probeRes.json()) as Record<string, unknown>;
    expect(probeJson.status).toBe('ready');
    expect(probeJson.mcpPath).toBe('/mcp');

    const invalid = await fetch(`${baseUrl}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json() as any).error.code).toBe(-32700);
    const large = await fetch(`${baseUrl}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: ' '.repeat(2 * 1024 ** 2 + 1),
    });
    expect(large.status).toBe(413);
    expect(chargeAdapter).not.toHaveBeenCalled();

    // 2. Verify MCP JSON-RPC `initialize`
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest-mcp-client', version: '1.0.0' },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as Record<string, any>;
    expect(initJson.result?.serverInfo?.name).toBe('mock-mcp-actor');

    // 3. Verify MCP JSON-RPC `tools/list`
    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as Record<string, any>;
    const toolNames = (listJson.result?.tools ?? []).map((t: any) => t.name);
    expect(toolNames).toContain('fetch_test_items');

    // 4. Verify MCP JSON-RPC `tools/call` + BillingGuard filtering out the empty item!
    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'x-actor-request-id': 'standby-caller',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'fetch_test_items',
          arguments: { topic: 'SaaS Ads' },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as Record<string, any>;
    const textBlocks = callJson.result?.content ?? [];
    const payload = JSON.parse(textBlocks[textBlocks.length - 1].text);

    // Only the 2 valid items should be billed and emitted; the empty item #2 was blocked!
    expect(payload.count).toBe(2);
    expect(payload.billing.eventsCharged['item-scraped']).toBe(2);
    expect(chargeAdapter).toHaveBeenCalledTimes(2);
    expect(chargeAdapter.mock.calls[0]?.[0]).toMatchObject({ requestId: 'standby-caller' });
    const zero = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-apify-max-total-charge-usd': '0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'fetch_test_items', arguments: { topic: 'test' } } }),
    });
    const zeroBody = await zero.json() as any;
    expect(JSON.parse(zeroBody.result.content[0].text)).toMatchObject({ count: 0, items: [] });
    expect(executed).toHaveBeenCalledTimes(1);
    expect(chargeAdapter).toHaveBeenCalledTimes(2);
  });
  it('delivers already-paid mixed result types if a subsequent charge fails', async () => {
    const inputSchema = z.object({});
    const events = { profile: { priceUsd: 0.002, title: 'Profile' }, note: { priceUsd: 0.001, title: 'Note' } };
    const chargeAdapter = vi.fn().mockResolvedValueOnce({ chargedCount: 1 })
      .mockResolvedValueOnce({ chargedCount: 1 }).mockRejectedValueOnce(new Error('charge failed'));
    const definition: DualModeActorDefinition<typeof inputSchema> = {
      inputSchema, name: 'mixed-items', version: '1.0', description: '', events,
      runBatch: async () => undefined,
      mcpTools: [{
        name: 'get_items', description: 'Get test records', inputShape: {},
        handler: async () => ({
          items: [{ kind: 'profile' }, { kind: 'note' }, { kind: 'note' }],
          getChargeEventName: (item) => item.kind,
        }),
      }],
    };
    activeHandle = await startStandbyServer(definition, { port: 0, host: '127.0.0.1', chargeAdapter });
    const response = await fetch(`http://127.0.0.1:${activeHandle.port}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_items', arguments: {} } }),
    });
    const body = await response.json() as any;
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({
      partial: true, count: 2, items: [{ kind: 'profile' }, { kind: 'note' }],
      billing: { eventsCharged: { profile: 1, note: 1 }, grossRevenueUsd: 0.003 },
    });
  });

  it('preserves the configured cloud origin and readiness while tool capacity is in use', async () => {
    vi.spyOn(Actor, 'isAtHome').mockReturnValue(true);
    vi.stubEnv('ACTOR_STANDBY_URL', 'https://actor.example');
    const inputSchema = z.object({});
    let signalStarted!: () => void;
    let allowFinish!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const finished = new Promise<void>(resolve => { allowFinish = resolve; });
    const definition: DualModeActorDefinition<typeof inputSchema> = {
      name: 'capacity', description: '', version: '1.0', inputSchema, events: {},
      runBatch: async () => undefined,
      mcpTools: [{ name: 'wait', description: 'Wait for the result', inputShape: {}, handler: async () => {
        signalStarted();
        await finished;
        return { items: ['done'] };
      } }],
    };
    activeHandle = await startStandbyServer(definition, { host: '127.0.0.1', port: 0, simulationMode: true, maxConcurrentRequests: 1 });
    const base = `http://127.0.0.1:${activeHandle.port}`;
    const call = () => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { origin: 'https://actor.example', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait', arguments: {} } }),
    });
    const first = call();
    try {
      await started;
      const busy = await call();
      expect(busy.status).toBe(503);
      expect(busy.headers.get('retry-after')).toBe('1');
      expect((await fetch(base, { headers: { 'x-apify-container-server-readiness-probe': '1' } })).status).toBe(200);
    } finally {
      allowFinish();
      await first;
    }
    expect((await call()).status).toBe(200);
  });

  it('ignores blank or negative x-apify-max-total-charge-usd headers instead of zeroing the budget', async () => {
    const inputSchema = z.object({});
    const definition: DualModeActorDefinition<typeof inputSchema> = {
      name: 'header-budget',
      description: '',
      version: '1.0',
      inputSchema,
      events: { item: { priceUsd: 0.002, title: 'Item' } },
      runBatch: async () => undefined,
      mcpTools: [{
        name: 'ping_paid',
        requiresBudget: true,
        description: 'Paid tool',
        inputShape: {},
        handler: async () => ({ items: [{ ok: true }], chargeEventName: 'item' }),
      }],
    };
    activeHandle = await startStandbyServer(definition, { host: '127.0.0.1', port: 0, simulationMode: true });
    const base = `http://127.0.0.1:${activeHandle.port}`;
    for (const rawHeader of ['', '   ', '-0.5']) {
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'x-apify-max-total-charge-usd': rawHeader,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ping_paid', arguments: {} } }),
      });
      const parsed = JSON.parse(((await res.json()) as any).result.content[0].text);
      expect(parsed.count).toBe(1);
    }
  });

  it('enforces the strictest cap on duplicate budget headers and supports standard JSON Accept, /mcp/, HEAD /health, and idempotent close', async () => {
    const chargeAdapter = vi.fn(async ({ count }) => ({ chargedCount: count }));
    const inputSchema = z.object({});
    const definition: DualModeActorDefinition<typeof inputSchema> = {
      name: 'header-hardening',
      description: 'Hardened Standby server test',
      version: '1.0.0',
      inputSchema,
      events: { item: { priceUsd: 0.002, title: 'Item' } },
      runBatch: async () => undefined,
      mcpTools: [
        {
          name: 'multi_items',
          requiresBudget: true,
          description: 'Returns three paid items',
          inputShape: {},
          handler: async () => ({
            items: [{ id: 1 }, { id: 2 }, { id: 3 }],
            chargeEventName: 'item',
          }),
        },
      ],
    };

    vi.stubEnv('ACTOR_STANDBY_URL', '   ');
    activeHandle = await startStandbyServer(definition, {
      host: '127.0.0.1',
      port: 0,
      simulationMode: false,
      chargeAdapter,
    });
    const base = `http://127.0.0.1:${activeHandle.port}`;

    // HEAD /health and Origin checks
    expect((await fetch(`${base}/health`, { method: 'HEAD' })).status).toBe(200);
    expect(
      (await fetch(`${base}/health`, { headers: { origin: `HTTP://127.0.0.1:${activeHandle.port}` } })).status,
    ).toBe(200);
    expect((await fetch(`${base}/health`, { headers: { origin: 'null' } })).status).toBe(403);

    // POST /mcp/ with curl-style Accept: */* and duplicate smuggled budget/request-id headers
    const res = await fetch(`${base}/mcp/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: '*/*',
        'x-apify-max-total-charge-usd': '999, 0.002',
        'x-actor-request-id': 'spoofed-id, gateway-req-99',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'multi_items', arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload.count).toBe(1);
    expect(chargeAdapter).toHaveBeenCalledTimes(1);
    expect(chargeAdapter.mock.calls[0]?.[0]).toMatchObject({ requestId: 'gateway-req-99', count: 1 });

    // Incompatible Accept: text/html still receives 406 Not Acceptable
    const htmlAccept = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/html' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} }),
    });
    expect(htmlAccept.status).toBe(406);

    // Idempotent double close()
    await activeHandle.close();
    await expect(activeHandle.close()).resolves.toBeUndefined();
    activeHandle = undefined;
  });

  it('exits cleanly without Actor.fail and detaches aborting listener when a Batch run is aborted', async () => {
    let capturedAbortHandler: (() => void) | undefined;
    vi.spyOn(Actor, 'init').mockResolvedValue(undefined);
    vi.spyOn(Actor, 'getInput').mockResolvedValue({});
    const onSpy = vi.spyOn(Actor, 'on').mockImplementation(((event: string, listener: () => void) => {
      if (event === 'aborting') capturedAbortHandler = listener;
    }) as any);
    const offSpy = vi.spyOn(Actor, 'off').mockImplementation((() => undefined) as any);
    const setValueSpy = vi.spyOn(Actor, 'setValue').mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(Actor, 'exit').mockResolvedValue(undefined as never);
    const failSpy = vi.spyOn(Actor, 'fail').mockResolvedValue(undefined as never);

    const inputSchema = z.object({});
    const definition: DualModeActorDefinition<typeof inputSchema> = {
      name: 'batch-abort-test',
      version: '1.0.0',
      description: 'Batch abort test',
      inputSchema,
      events: { item: { priceUsd: 0.001, title: 'Item' } },
      runBatch: async ({ isAborting }) => {
        expect(isAborting()).toBe(false);
        capturedAbortHandler?.();
        expect(isAborting()).toBe(true);
      },
      mcpTools: [],
    };

    await runDualModeActor(definition);

    expect(onSpy).toHaveBeenCalledWith('aborting', expect.any(Function));
    expect(offSpy).toHaveBeenCalledWith('aborting', capturedAbortHandler);
    expect(setValueSpy).toHaveBeenCalledWith('RUN_SUMMARY', expect.objectContaining({ aborted: true }));
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(failSpy).not.toHaveBeenCalled();
  });

  it('exposes valid JSON Schema via MCP tools/list across all 14 real Actors', async () => {
    const allDefinitions: DualModeActorDefinition<any>[] = [
      appleAppStoreActorDefinition,
      atsTechJobsActorDefinition,
      emailVerifierActorDefinition,
      googleAdsActorDefinition,
      googleAutocompleteActorDefinition,
      googleNewsActorDefinition,
      googlePlayActorDefinition,
      linkedinAdLibraryActorDefinition,
      shopifyProductsActorDefinition,
      websiteContactsActorDefinition,
      websiteMarkdownRagActorDefinition,
      youtubeChannelVideosActorDefinition,
      youtubeSearchCommentsActorDefinition,
      youtubeTranscriptActorDefinition,
    ];

    for (const def of allDefinitions) {
      const handle = await startStandbyServer(def, { host: '127.0.0.1', port: 0, simulationMode: true });
      try {
        const res = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as any;
        const tools = body?.result?.tools ?? [];
        expect(tools.length).toBeGreaterThanOrEqual(1);
        for (const tool of tools) {
          expect(typeof tool.name).toBe('string');
          expect(typeof tool.description).toBe('string');
          expect(tool.description.length).toBeGreaterThan(20);
          expect(tool.inputSchema?.type).toBe('object');
          expect(Object.keys(tool.inputSchema?.properties ?? {}).length).toBeGreaterThan(0);
          if (def.name === 'linkedin-ad-library-scraper') {
            expect(tool.inputSchema.properties.country?.default).toBe('ALL');
            expect(tool.inputSchema.properties.country?.pattern).toBeTruthy();
          }
        }
      } finally {
        await handle.close();
      }
    }
  });

});
