import net from 'node:net';
import { parseArgs } from 'node:util';
import { gotScraping } from 'got-scraping';
import { loadSavedApifyToken, verifyApifyToken } from '../tools/web-console/src/apify-cloud.js';

interface Target {
  slug: string;
  id: string;
  events: string[];
}

interface Price {
  eventPriceUsd?: number;
  eventTieredPricingUsd?: { FREE?: { tieredEventPriceUsd?: number } };
}

interface CloudActor {
  id: string;
  name: string;
  username: string;
  isPublic: boolean;
  pricingInfos?: {
    pricingModel: string;
    startedAt: string;
    pricingPerEvent?: { actorChargeEvents?: Record<string, Price> };
  }[];
}

type Request = (method: 'GET' | 'PUT', id: string) => Promise<CloudActor>;

async function findProxy(): Promise<string | undefined> {
  const configured = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (configured) return configured;
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: 7890 });
    const finish = (url?: string) => { socket.destroy(); resolve(url); };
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

export async function publishTarget(target: Target, username: string, dryRun: boolean, request: Request) {
  const actor = await request('GET', target.id);
  validateIdentity(actor, target, username);
  if (actor.isPublic) return 'alreadyPublic';
  const now = Date.now();
  const current = actor.pricingInfos?.filter((p) => Date.parse(p.startedAt) <= now)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const events = current?.pricingPerEvent?.actorChargeEvents ?? {};
  const isPaid = (name: string) =>
    (events[name]?.eventTieredPricingUsd?.FREE?.tieredEventPriceUsd ?? events[name]?.eventPriceUsd ?? 0) > 0;
  if (current?.pricingModel !== 'PAY_PER_EVENT' || !target.events.every(isPaid) || 'apify-default-dataset-item' in events) {
    throw new Error('Active pay-per-event configuration does not match the release');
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
      url: `https://api.apify.com/v2/acts/${id}`,
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(method === 'PUT' ? { json: { isPublic: true } } : {}),
      proxyUrl,
      http2: false,
      useHeaderGenerator: false,
      followRedirect: false,
      throwHttpErrors: false,
      timeout: { request: 20_000 },
    });
    if (res.statusCode !== 200) throw new Error(`Apify ${method} returned HTTP ${res.statusCode}`);
    const data = JSON.parse(res.body).data;
    if (!data) throw new Error('Apify response is missing Actor data');
    return data;
  };
  const totals = { ready: 0, published: 0, alreadyPublic: 0, failed: 0 };
  for (const target of targets) {
    try {
      const result = await publishTarget(target, username, dryRun, request);
      totals[result]++;
      if (result === 'published') console.log(`[OK] Published ${target.slug} -> https://apify.com/${username}/${target.slug}`);
      else console.log(`[${result}] ${target.slug}`);
    } catch (error) {
      totals.failed++;
      console.error(`[ERROR] ${target.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`Summary: published=${totals.published}, ready=${totals.ready}, alreadyPublic=${totals.alreadyPublic}, failed=${totals.failed}`);
  if (totals.failed) process.exitCode = 1;
}
