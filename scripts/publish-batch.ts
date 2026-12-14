import net from 'node:net';
import { parseArgs } from 'node:util';
import { gotScraping } from 'got-scraping';
import { loadSavedApifyToken, verifyApifyToken } from '../tools/web-console/src/apify-cloud.js';

export interface Target {
  slug: string;
  id: string;
  events: string[];
}

interface Price {
  eventPriceUsd?: number;
  eventTieredPricingUsd?: { FREE?: { tieredEventPriceUsd?: number } };
}

export interface CloudActor {
  id: string;
  name: string;
  username: string;
  isPublic: boolean;
  categories?: string[];
  pictureUrl?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  exampleRunInput?: { body?: string; contentType?: string } | null;
  defaultRunOptions?: { build?: string };
  taggedBuilds?: Record<string, { buildId?: string; status?: string } | null | undefined>;
  pricingInfos?: {
    pricingModel: string;
    startedAt: string;
    pricingPerEvent?: { actorChargeEvents?: Record<string, Price> };
  }[];
}

type Request = (method: 'GET' | 'PUT', id: string) => Promise<CloudActor>;
type CheckBuildStatus = (buildId: string) => Promise<string | undefined>;

async function findProxy(): Promise<string | undefined> {
  const configured = (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy)?.trim();
  if (configured) return configured;
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: 7890 });
    const finish = (url?: string) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(url);
    };
    socket.setTimeout(400);
    socket.once('connect', () => finish('http://127.0.0.1:7890'));
    socket.once('timeout', () => finish());
    socket.once('error', () => finish());
  });
}

function validateIdentity(actor: CloudActor, target: Target, username: string): void {
  if (actor.id !== target.id || actor.name !== target.slug || actor.username !== username || typeof actor.isPublic !== 'boolean') {
    throw new Error('Actor identity or visibility could not be confirmed');
  }
}

export async function publishTarget(
  target: Target,
  username: string,
  dryRun: boolean,
  request: Request,
  checkBuildStatus?: CheckBuildStatus,
) {
  const actor = await request('GET', target.id);
  validateIdentity(actor, target, username);
  if (actor.isPublic) return 'alreadyPublic';
  const now = Date.now();
  const current = actor.pricingInfos?.filter((p) => Date.parse(p.startedAt) <= now)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const events = current?.pricingPerEvent?.actorChargeEvents ?? {};
  const isPaid = (name: string) =>
    (events[name]?.eventTieredPricingUsd?.FREE?.tieredEventPriceUsd ?? events[name]?.eventPriceUsd ?? 0) > 0;
  if (
    current?.pricingModel !== 'PAY_PER_EVENT' ||
    target.events.length === 0 ||
    !target.events.every(isPaid) ||
    'apify-default-dataset-item' in events
  ) {
    throw new Error('Active pay-per-event configuration does not match the release');
  }
  if (!Array.isArray(actor.categories) || actor.categories.length === 0) {
    throw new Error('Store readiness check failed: categories is empty');
  }
  if (!actor.pictureUrl) {
    throw new Error('Store readiness check failed: pictureUrl icon is missing');
  }
  if (!actor.seoTitle?.trim() || actor.seoTitle.trim().length > 60) {
    throw new Error('Store readiness check failed: seoTitle is missing or exceeds 60 chars');
  }
  if (!actor.seoDescription?.trim() || actor.seoDescription.trim().length > 160) {
    throw new Error('Store readiness check failed: seoDescription is missing or exceeds 160 chars');
  }
  const exampleBody = actor.exampleRunInput?.body?.trim() ?? '';
  if (!exampleBody || exampleBody.length <= 2 || exampleBody.includes('helloWorld')) {
    throw new Error('Store readiness check failed: exampleRunInput is missing or still uses default helloWorld placeholder');
  }
  const buildTag = actor.defaultRunOptions?.build || 'latest';
  const tagged = actor.taggedBuilds?.[buildTag];
  if (!tagged?.buildId) {
    throw new Error(`Store readiness check failed: default build "${buildTag}" is missing`);
  }
  const resolvedBuildStatus =
    tagged.status ?? (checkBuildStatus ? await checkBuildStatus(tagged.buildId) : undefined);
  if (resolvedBuildStatus && resolvedBuildStatus !== 'SUCCEEDED') {
    throw new Error(`Store readiness check failed: default build "${buildTag}" status is "${resolvedBuildStatus}"`);
  }
  if (!tagged.status && checkBuildStatus && !resolvedBuildStatus) {
    throw new Error(`Store readiness check failed: could not verify build "${tagged.buildId}" status`);
  }
  if (dryRun) return 'ready';
  const updated = await request('PUT', target.id);
  validateIdentity(updated, target, username);
  if (!updated.isPublic) throw new Error('Visibility update was not confirmed');
  return 'published';
}

export async function publishBatch(targets: Target[]): Promise<void> {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });
  const dryRun = values['dry-run'] ?? false;
  const token = await loadSavedApifyToken();
  if (!token) throw new Error('Sign in to Apify or set APIFY_TOKEN first.');
  const proxyUrl = await findProxy();
  const { username } = await verifyApifyToken(token, proxyUrl);
  const request: Request = async (method, id) => {
    const res = await gotScraping({
      url: `https://api.apify.com/v2/acts/${encodeURIComponent(id)}`,
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(method === 'PUT' ? { json: { isPublic: true } } : {}),
      proxyUrl,
      http2: false,
      useHeaderGenerator: false,
      followRedirect: false,
      throwHttpErrors: false,
      timeout: { request: 20_000 },
      retry: { limit: method === 'GET' ? 1 : 0 },
    });
    if (res.statusCode !== 200) {
      let apiDetail = '';
      try {
        const errJson = JSON.parse(res.body) as { error?: { type?: string; message?: string } };
        if (errJson?.error?.type || errJson?.error?.message) {
          apiDetail = `: [${errJson.error.type ?? 'error'}] ${errJson.error.message ?? ''}`.trim();
        }
      } catch {
        // ignore non-JSON error body
      }
      throw new Error(`Apify ${method} returned HTTP ${res.statusCode}${apiDetail}`);
    }
    const data = JSON.parse(res.body).data;
    if (!data) throw new Error('Apify response is missing Actor data');
    return data;
  };
  const checkBuildStatus: CheckBuildStatus = async (buildId) => {
    const res = await gotScraping({
      url: `https://api.apify.com/v2/actor-builds/${encodeURIComponent(buildId)}`,
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      proxyUrl,
      http2: false,
      useHeaderGenerator: false,
      followRedirect: false,
      throwHttpErrors: false,
      timeout: { request: 20_000 },
      retry: { limit: 1 },
    });
    if (res.statusCode !== 200) {
      throw new Error(`Apify build status GET returned HTTP ${res.statusCode} for ${buildId}`);
    }
    const parsed = JSON.parse(res.body) as { data?: { status?: string } };
    return parsed?.data?.status;
  };
  const totals = { ready: 0, published: 0, alreadyPublic: 0, failed: 0 };
  for (const target of targets) {
    try {
      const result = await publishTarget(target, username, dryRun, request, checkBuildStatus);
      totals[result]++;
      if (result === 'published') {
        console.log(`[OK] Published ${target.slug} -> https://apify.com/${username}/${target.slug}`);
        await new Promise((r) => setTimeout(r, 350));
      } else {
        console.log(`[${result}] ${target.slug}`);
      }
    } catch (error) {
      totals.failed++;
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[ERROR] ${target.slug}: ${msg}`);
      if (msg.includes('more-public-actors-require-verified-owner')) {
        console.error('[STOP] Apify requires owner verification before publishing more Actors.');
        break;
      }
      if (msg.includes('HTTP 429') || /24\s*hours|daily.*limit/i.test(msg)) {
        console.error('[STOP] Account hit Apify 24-hour public Actor publication limit (5/24h). Retry after cooldown.');
        break;
      }
    }
  }
  console.log(`Summary: published=${totals.published}, ready=${totals.ready}, alreadyPublic=${totals.alreadyPublic}, failed=${totals.failed}`);
  if (totals.failed) process.exitCode = 1;
}
