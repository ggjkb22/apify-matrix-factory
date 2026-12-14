import { describe, expect, it, vi } from 'vitest';
import { publishTarget, type CloudActor } from '../scripts/publish-batch.js';

const target = { slug: 'sample', id: 'id', events: ['result'] };
const actor: CloudActor = {
  id: 'id',
  name: 'sample',
  username: 'owner',
  isPublic: false,
  categories: ['AI', 'AUTOMATION'],
  pictureUrl: 'https://apify-image-uploads-prod.s3.amazonaws.com/icon.png',
  seoTitle: 'Sample Actor - Clean Data & MCP API',
  seoDescription: 'Extract clean structured data via pure HTTP and Standby MCP with Pay-Per-Event pricing.',
  exampleRunInput: { contentType: 'application/json; charset=utf-8', body: '{"queries":["apify.com"]}' },
  defaultRunOptions: { build: 'latest' },
  taggedBuilds: { latest: { buildId: 'b1', status: 'SUCCEEDED' } },
  pricingInfos: [{
    startedAt: '2020-01-01', pricingModel: 'PAY_PER_EVENT',
    pricingPerEvent: { actorChargeEvents: { result: { eventTieredPricingUsd: { FREE: { tieredEventPriceUsd: 0.002 } } } } },
  }],
};

describe('batch publication preflight', () => {
  it('checks active pricing and performs only a read in dry-run mode', async () => {
    const request = vi.fn(async () => actor);
    expect(await publishTarget(target, 'owner', true, request)).toBe('ready');
    expect(request.mock.calls).toEqual([['GET', 'id']]);
  });

  it('refuses unconfirmed identity, missing or invalid metadata, helloWorld exampleRunInput, failed builds, and unavailable or future pricing', async () => {
    for (const response of [
      { ...actor, id: 'different' },
      { ...actor, username: 'another-account' },
      { ...actor, pricingInfos: [] },
      { ...actor, pricingInfos: [{ ...actor.pricingInfos![0]!, startedAt: '2200-01-01' }] },
      { ...actor, pricingInfos: [{ ...actor.pricingInfos![0]!, pricingPerEvent: { actorChargeEvents: {} } }] },
      { ...actor, categories: undefined },
      { ...actor, categories: [] },
      { ...actor, pictureUrl: undefined },
      { ...actor, pictureUrl: null },
      { ...actor, seoTitle: undefined },
      { ...actor, seoTitle: '   ' },
      { ...actor, seoTitle: 'T'.repeat(61) },
      { ...actor, seoDescription: undefined },
      { ...actor, seoDescription: '' },
      { ...actor, seoDescription: 'D'.repeat(161) },
      { ...actor, exampleRunInput: undefined },
      { ...actor, exampleRunInput: { body: '{ "helloWorld": 123 }' } },
      { ...actor, taggedBuilds: undefined },
      { ...actor, taggedBuilds: {} },
      { ...actor, taggedBuilds: { latest: { buildId: 'b1', status: 'FAILED' } } },
    ]) {
      const request = vi.fn(async () => response);
      await expect(publishTarget(target, 'owner', false, request)).rejects.toThrow();
      expect(request.mock.calls).toEqual([['GET', 'id']]);
    }
    const emptyEventsRequest = vi.fn(async () => actor);
    await expect(publishTarget({ ...target, events: [] }, 'owner', true, emptyEventsRequest)).rejects.toThrow();
    const request = vi.fn(async () => { throw new Error('HTTP 403'); });
    await expect(publishTarget(target, 'owner', true, request)).rejects.toThrow('HTTP 403');
  });

  it('verifies build status via checkBuildStatus when Apify taggedBuilds omits status', async () => {
    const noInlineStatus: CloudActor = {
      ...actor,
      taggedBuilds: { latest: { buildId: 'build123' } },
    };
    const reqOk = vi.fn(async () => noInlineStatus);
    const checkOk = vi.fn(async () => 'SUCCEEDED');
    expect(await publishTarget(target, 'owner', true, reqOk, checkOk)).toBe('ready');
    expect(checkOk).toHaveBeenCalledWith('build123');

    const reqFail = vi.fn(async () => noInlineStatus);
    const checkFail = vi.fn(async () => 'FAILED');
    await expect(publishTarget(target, 'owner', true, reqFail, checkFail)).rejects.toThrow(/FAILED/);
  });

  it('accepts valid SEO limits and SUCCEEDED tagged build before confirming visibility', async () => {
    const fullReady: CloudActor = {
      ...actor,
      seoTitle: 'T'.repeat(60),
      seoDescription: 'D'.repeat(160),
    };
    const request = vi.fn().mockResolvedValueOnce(fullReady).mockResolvedValue({ ...fullReady, isPublic: true });
    expect(await publishTarget(target, 'owner', false, request)).toBe('published');
  });

  it('confirms the updated visibility and skips a repeated release', async () => {
    const released: CloudActor = { ...actor, isPublic: true };
    const request = vi.fn().mockResolvedValueOnce(actor).mockResolvedValue(released);
    expect(await publishTarget(target, 'owner', false, request)).toBe('published');
    expect(await publishTarget(target, 'owner', false, request)).toBe('alreadyPublic');
    expect(request.mock.calls).toEqual([['GET', 'id'], ['PUT', 'id'], ['GET', 'id']]);
  });
});
