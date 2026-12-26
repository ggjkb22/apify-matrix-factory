import { BillingGuard, type HttpEngine } from '@factory/actor-core';
import { describe, expect, it, vi } from 'vitest';
import { ShopifyProductsInputSchema, shopifyProductsActorDefinition } from '../actors/shopify-store-products-scraper/src/actor-definition.js';
import canaryInput from '../scripts/shopify-canary.json' with { type: 'json' };

const product = (id: number, available = true) => ({
  id, handle: `item-${id}`, title: `Item ${id}`, variants: [{ id, available }],
});
const catalog = (products: unknown[]) => ({ statusCode: 200, data: { products } });

function harness(getJson: ReturnType<typeof vi.fn>, rawInput: Record<string, unknown>, cancel = () => false) {
  const input = ShopifyProductsInputSchema.parse(rawInput);
  const pushData = vi.fn(async () => {});
  const log = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const billing = new BillingGuard({
    actorName: shopifyProductsActorDefinition.name, events: shopifyProductsActorDefinition.events,
    simulationMode: true, maxTotalChargeUsd: input.maxTotalChargeUsd, pushDataAdapter: pushData,
  });
  return { pushData, log, run: () => shopifyProductsActorDefinition.runBatch({
    input, http: { getJson } as unknown as HttpEngine, billing, log, isAborting: cancel,
  }) };
}

describe('Shopify batch outcomes', () => {
  it('checks one demo catalog and keeps the cloud canary capped at three products', async () => {
    const http = vi.fn().mockResolvedValue(catalog([1, 2, 3, 4].map((id) => product(id))));
    const { run, pushData } = harness(http, { ...canaryInput, maxTotalChargeUsd: 0.01 });
    expect(await run()).toMatchObject({ storesAttempted: 1, storesSucceeded: 1, totalProductsEmitted: 3 });
    expect(http).toHaveBeenCalledExactlyOnceWith('https://theme-dawn-demo.myshopify.com/products.json',
      expect.objectContaining({ publicTarget: true, searchParams: { limit: 3, page: 1 } }));
    expect(pushData).toHaveBeenCalledTimes(3);
  });

  it('still fails a rate-limited Shopify canary without emitting any products', async () => {
    const http = vi.fn().mockResolvedValue({ statusCode: 429 });
    const { run, pushData } = harness(http, { ...canaryInput, maxTotalChargeUsd: 0.01 });
    await expect(run()).rejects.toThrow(/page 1 returned HTTP 429/);
    expect(pushData).not.toHaveBeenCalled();
  });

  it('fails when every endpoint is unavailable or malformed without emitting events', async () => {
    const http = vi.fn().mockResolvedValueOnce({ statusCode: 403 })
      .mockResolvedValueOnce({ statusCode: 200, data: {} }).mockRejectedValueOnce(new Error('timeout'));
    const { run, pushData, log } = harness(http, { storeUrls: ['a.example', 'b.example', 'c.example'] });
    await expect(run()).rejects.toThrow(/All 3.*HTTP 403/);
    expect(pushData).not.toHaveBeenCalled();
    const summary = log.error.mock.calls[0]?.[1];
    expect(summary).toMatchObject({ storesAttempted: 3, storesProcessed: 3, storesFailed: 3, storesSucceeded: 0, totalProductsEmitted: 0 });
    expect(summary.storeResults).toEqual([
      expect.objectContaining({ domain: 'a.example', reason: expect.stringContaining('HTTP 403') }),
      expect.objectContaining({ domain: 'b.example', reason: expect.stringContaining('products array') }),
      expect.objectContaining({ domain: 'c.example', reason: expect.stringContaining('timeout') }),
    ]);
  });

  it('counts valid empty and out-of-stock catalogs as successes alongside a failed store', async () => {
    const http = vi.fn().mockResolvedValueOnce({ statusCode: 404 }).mockResolvedValueOnce(catalog([]))
      .mockResolvedValueOnce(catalog([product(1, false)])).mockResolvedValueOnce(catalog([product(2)]));
    const { run, pushData } = harness(http, {
      storeUrls: ['bad.example', 'empty.example', 'sold-out.example', 'good.example'], onlyInStock: true,
    });
    expect(await run()).toMatchObject({
      storesAttempted: 4, storesSucceeded: 3, storesFailed: 1, totalProductsEmitted: 1,
      storeResults: [
        { domain: 'bad.example', status: 'failed' }, { domain: 'empty.example', status: 'succeeded', productsEmitted: 0 },
        { domain: 'sold-out.example', status: 'succeeded', productsEmitted: 0 }, { domain: 'good.example', productsEmitted: 1 },
      ],
    });
    expect(pushData).toHaveBeenCalledTimes(1);
  });

  it('keeps delivered products and reports a subsequent page failure even when other rows are filtered', async () => {
    const page = Array.from({ length: 25 }, (_, i) => product(i + 1, i === 0));
    const http = vi.fn().mockResolvedValueOnce(catalog(page)).mockResolvedValueOnce({ statusCode: 503 });
    const { run, pushData } = harness(http, { storeUrls: ['partial.example'], onlyInStock: true });
    expect(await run()).toMatchObject({
      storesPartial: 1, storesSucceeded: 0, totalProductsEmitted: 1,
      storeResults: [{ domain: 'partial.example', status: 'partial', reason: expect.stringContaining('page 2 returned HTTP 503') }],
    });
    expect(pushData).toHaveBeenCalledTimes(1);
  });

  it('reports cancellation before any request without treating skipped stores as failures', async () => {
    const http = vi.fn();
    const { run } = harness(http, { storeUrls: ['skipped.example'] }, () => true);
    expect(await run()).toMatchObject({ storesAttempted: 0, storesProcessed: 0, storesNotAttempted: 1, storesFailed: 0, stopReason: 'cancelled' });
    expect(http).not.toHaveBeenCalled();
  });

  it('stops mid-store at the budget and skips later stores and pages', async () => {
    const http = vi.fn().mockResolvedValue(catalog([product(1), product(2)]));
    const { run, pushData } = harness(http, {
      storeUrls: ['first.example', 'skipped.example'],
      maxTotalChargeUsd: shopifyProductsActorDefinition.events['product-scraped']!.priceUsd,
    });
    expect(await run()).toMatchObject({
      storesAttempted: 1, storesProcessed: 0, storesNotAttempted: 1, storesInterrupted: 1, storesFailed: 0, stopReason: 'budget',
      storeResults: [{ domain: 'first.example', status: 'interrupted', productsEmitted: 1, reason: 'budget' }],
    });
    expect(http).toHaveBeenCalledTimes(1);
    expect(pushData).toHaveBeenCalledTimes(1);
  });
});
