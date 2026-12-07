import { afterEach, describe, expect, it, vi } from 'vitest';
import { Actor } from 'apify';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
import { BillingGuard } from '@factory/actor-core';

describe('BillingGuard — Anti-Empty Sanity Check, Budget Caps & Margin Telemetry', () => {
  it('NEVER calls Actor.charge() when payload is empty, missing required fields, 404/403/429, or anti-bot WAF page', async () => {
    const chargeAdapter = vi.fn(async ({ count }) => ({ chargedCount: count }));
    const pushDataAdapter = vi.fn(async () => undefined);

    const guard = new BillingGuard({
      actorName: 'test-actor',
      simulationMode: false,
      chargeAdapter,
      pushDataAdapter,
      events: {
        'ad-scraped': {
          priceUsd: 0.002,
          title: 'Ad Scraped',
          requiredFields: ['advertiserId', 'creativeId'],
          validator: (item: any) =>
            item.advertiserId?.startsWith('AR')
              ? { valid: true }
              : { valid: false, reason: 'Bad AR prefix' },
        },
      },
    });

    // 1. Null / empty object
    const r1 = await guard.chargeAndPush({} as any, { eventName: 'ad-scraped' });
    expect(r1.pushed).toBe(false);
    expect(r1.chargeResult.reason).toBe('SANITY_CHECK_FAILED');

    // 2. Missing required field `creativeId`
    const r2 = await guard.chargeAndPush({ advertiserId: 'AR123', creativeId: '   ' }, { eventName: 'ad-scraped' });
    expect(r2.pushed).toBe(false);
    expect(r2.chargeResult.reason).toBe('SANITY_CHECK_FAILED');

    // 3. Upstream HTTP 404 / 429 status leaked into record
    const r3 = await guard.chargeAndPush(
      { advertiserId: 'AR123', creativeId: 'CR456', statusCode: 404 },
      { eventName: 'ad-scraped' },
    );
    expect(r3.pushed).toBe(false);
    expect(r3.chargeResult.reason).toBe('SANITY_CHECK_FAILED');

    // 4. Cloudflare anti-bot page signature
    const r4 = await guard.chargeAndPush(
      {
        advertiserId: 'AR123',
        creativeId: 'CR456',
        pageTitle: 'Attention Required! | Cloudflare',
      },
      { eventName: 'ad-scraped' },
    );
    expect(r4.pushed).toBe(false);
    expect(r4.chargeResult.reason).toBe('SANITY_CHECK_FAILED');

    // 5. Custom validator rejection
    const r5 = await guard.chargeAndPush(
      { advertiserId: 'INVALID_ID', creativeId: 'CR456' },
      { eventName: 'ad-scraped' },
    );
    expect(r5.pushed).toBe(false);
    expect(r5.chargeResult.reason).toBe('SANITY_CHECK_FAILED');

    // Crucial guarantee: customer was charged ZERO times and dataset received ZERO junk rows!
    expect(chargeAdapter).toHaveBeenCalledTimes(0);
    expect(pushDataAdapter).toHaveBeenCalledTimes(0);

    // 6. Valid payload charges & pushes cleanly
    const r6 = await guard.chargeAndPush(
      { advertiserId: 'AR999888', creativeId: 'CR111222' },
      { eventName: 'ad-scraped' },
    );
    expect(r6.pushed).toBe(true);
    expect(r6.chargeResult.charged).toBe(true);
    expect(chargeAdapter).toHaveBeenCalledTimes(1);
    expect(pushDataAdapter).toHaveBeenCalledTimes(1);

    const telemetry = guard.getTelemetryReport();
    expect(telemetry.skippedSanityFailures).toBe(5);
    expect(telemetry.totalChargedEvents).toBe(1);
    expect(telemetry.grossRevenueUsd).toBeCloseTo(0.002, 6);
  });

  it('strictly enforces maxTotalChargeUsd and ACTOR_MAX_PAID_DATASET_ITEMS ceilings', async () => {
    const chargeAdapter = vi.fn(async ({ count }) => ({ chargedCount: count }));

    const guard = new BillingGuard({
      actorName: 'budget-test-actor',
      simulationMode: false,
      chargeAdapter,
      maxTotalChargeUsd: 0.005, // Can afford at most 2 items at $0.002/each ($0.004 <= $0.005)
      events: {
        'video-transcribed': {
          priceUsd: 0.002,
          title: 'Video Transcribed',
          requiredFields: ['videoId', 'fullText'],
        },
      },
    });

    const sample = { videoId: 'jNQXAC9IVRw', fullText: 'Hello world' };

    const c1 = await guard.charge({ eventName: 'video-transcribed', payload: sample, countsAsDatasetItem: true });
    expect(c1.charged).toBe(true);
    expect(c1.budgetExhausted).toBe(false);

    const c2 = await guard.charge({ eventName: 'video-transcribed', payload: sample, countsAsDatasetItem: true });
    expect(c2.charged).toBe(true);
    // Remaining budget is $0.001 < $0.002 price -> immediately flags budgetExhausted!
    expect(c2.budgetExhausted).toBe(true);
    expect(guard.isBudgetExhausted()).toBe(true);

    const c3 = await guard.charge({ eventName: 'video-transcribed', payload: sample, countsAsDatasetItem: true });
    expect(c3.charged).toBe(false);
    expect(c3.reason).toBe('BUDGET_LIMIT_REACHED');
    expect(chargeAdapter).toHaveBeenCalledTimes(2);
  });

  it('keeps uncertain cloud receipts out of revenue and never simulates a failed PPE charge', async () => {
    const chargeAdapter = vi.fn()
      .mockRejectedValueOnce(new Error('Temporary service error'))
      .mockResolvedValueOnce({ chargedCount: 0, eventChargeLimitReached: false })
      .mockResolvedValueOnce({ chargedCount: 1 });
    const guard = new BillingGuard({
      actorName: 'paid', chargeAdapter,
      events: { item: { priceUsd: 0.01, title: 'Item' } },
    });
    await expect(guard.charge({ eventName: 'item' })).rejects.toThrow('service error');
    await expect(guard.charge({ eventName: 'item' })).rejects.toThrow('not acknowledged');
    expect(guard.getTelemetryReport()).toMatchObject({ grossRevenueUsd: 0, mode: 'cloud-ppe' });
    expect((await guard.charge({ eventName: 'item' })).charged).toBe(true);
  });

  it('keeps local dataset output available in simulation and stops on confirmed platform caps', async () => {
    const pushDataAdapter = vi.fn(async () => {});
    const events = { item: { priceUsd: 0.01, title: 'Item' } };
    const free = new BillingGuard({ actorName: 'free', simulationMode: true, events, pushDataAdapter });
    expect((await free.chargeAndPush({ id: 1 }, { eventName: 'item' })).pushed).toBe(true);
    const capped = new BillingGuard({ actorName: 'paid', events, pushDataAdapter,
      chargeAdapter: async () => ({ chargedCount: 0, eventChargeLimitReached: true }),
    });
    expect((await capped.chargeAndPush({ id: 2 }, { eventName: 'item' })).pushed).toBe(false);
    expect(pushDataAdapter).toHaveBeenCalledTimes(1);
  });

  it('uses the SDK write-and-charge path and counts only the explicit item event', async () => {
    const events = { item: { priceUsd: 0.02, title: 'Item' } };
    vi.spyOn(Actor, 'isAtHome').mockReturnValue(true);
    vi.spyOn(Actor, 'getChargingManager').mockReturnValue({
      getPricingInfo: () => ({ isPayPerEvent: true, perEventPrices: { item: 0.01 } }),
      calculateMaxEventChargeCountWithinLimit: () => 3,
      isMultiTenant: false,
    } as unknown as ReturnType<typeof Actor.getChargingManager>);
    const push = vi.spyOn(Actor, 'pushData').mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValue({ chargedCount: 2, chargeableWithinLimit: { item: 2 }, eventChargeLimitReached: false });
    const separateCharge = vi.spyOn(Actor, 'charge');
    const guard = new BillingGuard({ actorName: 'cloud', events });
    const row = { id: 'row' };
    await expect(guard.chargeAndPush(row, { eventName: 'item' })).rejects.toThrow('storage unavailable');
    expect(guard.getGrossRevenueUsd()).toBe(0);
    expect((await guard.chargeAndPush(row, { eventName: 'item' })).chargeResult.chargedCount).toBe(1);
    expect(push).toHaveBeenCalledWith(row, 'item');
    expect(separateCharge).not.toHaveBeenCalled();
    expect(guard.getGrossRevenueUsd()).toBe(0.01);
  });

  it.each([undefined, 0.014])('values multi-tenant charges at the configured list price when SDK price is %s', async (snapshotPrice) => {
    vi.spyOn(Actor, 'isAtHome').mockReturnValue(true);
    vi.spyOn(Actor, 'getChargingManager').mockReturnValue({
      isMultiTenant: true,
      getPricingInfo: () => ({ isPayPerEvent: true, perEventPrices: { item: snapshotPrice } }),
    } as unknown as ReturnType<typeof Actor.getChargingManager>);
    const charge = vi.spyOn(Actor, 'charge').mockResolvedValue({
      chargedCount: 1, chargeableWithinLimit: {}, eventChargeLimitReached: false,
    });
    const guard = new BillingGuard({ actorName: 'standby', requestId: 'caller', maxTotalChargeUsd: 0.02,
      events: { item: { priceUsd: 0.02, title: 'Item' } },
    });
    await guard.charge({ eventName: 'item' });
    expect(charge).toHaveBeenCalledWith({ eventName: 'item', count: 1, requestId: 'caller' });
    expect(guard.getTelemetryReport()).toMatchObject({
      grossRevenueEstimated: true, grossRevenueUsd: 0.02, budgetExhausted: true, totalChargedEvents: 1,
    });
  });

  it('serializes concurrent charges and keeps cheaper events available after an expensive event stops fitting', async () => {
    const chargeAdapter = vi.fn(async ({ count }) => { await Promise.resolve(); return { chargedCount: count }; });
    const events = { profile: { priceUsd: 0.004, title: 'Profile' }, review: { priceUsd: 0.001, title: 'Review' } };
    const guard = new BillingGuard({ actorName: 'mixed', events, maxTotalChargeUsd: 0.005, chargeAdapter });
    const results = await Promise.all(['profile', 'profile', 'review', 'review'].map(eventName => guard.charge({ eventName })));
    expect(results.map(result => result.charged)).toEqual([true, false, true, false]);
    expect(guard.isBudgetExhausted()).toBe(true);
    expect(guard.getGrossRevenueUsd()).toBe(0.005);
    expect(chargeAdapter).toHaveBeenCalledTimes(2);
  });

  it('charges eligible enrichment on the last permitted dataset row', async () => {
    const events = { row: { priceUsd: 0.001, title: 'Row' }, detail: { priceUsd: 0.001, title: 'Detail' } };
    const guard = new BillingGuard({ actorName: 'enriched', simulationMode: true,
      events, maxPaidDatasetItems: 1, maxTotalChargeUsd: 0.002, pushDataAdapter: async () => {},
    });
    expect((await guard.chargeAndPush({ id: 1 }, { eventName: 'row' })).pushed).toBe(true);
    expect(guard.isBudgetExhausted()).toBe(true);
    expect((await guard.charge({ eventName: 'detail', payload: { id: 1 } })).charged).toBe(true);
    expect((await guard.chargeAndPush({ id: 2 }, { eventName: 'row' })).pushed).toBe(false);
  });

  it('honors zero environment caps and rejects invalid counts', async () => {
    const events = { item: { priceUsd: 0.1, title: 'Item' } };
    vi.stubEnv('ACTOR_MAX_TOTAL_CHARGE_USD', '0');
    const guard = new BillingGuard({ actorName: 'zero', simulationMode: true, events, maxTotalChargeUsd: 1 });
    expect(guard.isBudgetExhausted()).toBe(true);
    for (const count of [1.1, Infinity, NaN]) {
      expect((await guard.charge({ eventName: 'item', count })).reason).toBe('ZERO_COUNT');
    }
    expect((await guard.charge({ eventName: 'item' })).charged).toBe(false);
  });

  it('allows legitimate article titles mentioning 403 Forbidden mid-sentence while blocking WAF challenge titles', async () => {
    const events = {
      'page-extracted': {
        priceUsd: 0.0015,
        title: 'Page Extracted',
        requiredFields: ['url', 'pageTitle'],
      },
    };
    const guard = new BillingGuard({
      actorName: 'markdown-test',
      simulationMode: true,
      events,
      pushDataAdapter: async () => {},
    });

    const wafBlocked = await guard.chargeAndPush(
      { url: 'https://example.com', pageTitle: '403 Forbidden' },
      { eventName: 'page-extracted' },
    );
    expect(wafBlocked.pushed).toBe(false);

    const legitArticle = await guard.chargeAndPush(
      { url: 'https://docs.example.com/nginx', pageTitle: 'How to troubleshoot 403 Forbidden and Rate Limit Exceeded in Nginx' },
      { eventName: 'page-extracted' },
    );
    expect(legitArticle.pushed).toBe(true);
  });

  it('computes estimateMaxAffordableItems accurately from remaining USD and dataset caps', async () => {
    const guard = new BillingGuard({
      actorName: 'budget-estimator',
      simulationMode: true,
      maxTotalChargeUsd: 0.005,
      maxPaidDatasetItems: 2,
      events: {
        ad: { priceUsd: 0.002, title: 'Ad' },
        detail: { priceUsd: 0.003, title: 'Detail' },
      },
      pushDataAdapter: async () => {},
    });

    expect(guard.estimateMaxAffordableItems('ad')).toBe(2);
    await guard.chargeAndPush({ id: 1 }, { eventName: 'ad' });
    expect(guard.estimateMaxAffordableItems('ad')).toBe(1);
    expect(guard.estimateMaxAffordableItems('detail', false)).toBe(1);
  });
});
