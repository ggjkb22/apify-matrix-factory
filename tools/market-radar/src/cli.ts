import { gotScraping } from 'got-scraping';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeCreatorPortfolio,
  analyzeNicheDemand,
  filterBreakoutActors,
  parseRadarFilters,
  type StoreActorItem,
  type StoreListResponse,
} from './analyzer.js';

const APIFY_STORE_API = 'https://api.apify.com/v2/store';

let detectedProxyPromise: Promise<string | undefined> | null = null;

async function resolveRadarProxyUrl(): Promise<string | undefined> {
  const raw =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (raw && raw.trim().length > 0) return raw.trim();
  if (!detectedProxyPromise) {
    detectedProxyPromise = new Promise<string | undefined>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port: 7890 });
      const done = (val?: string) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(val);
      };
      socket.setTimeout(300);
      socket.once('connect', () => done('http://127.0.0.1:7890'));
      socket.once('timeout', () => done(undefined));
      socket.once('error', () => done(undefined));
    });
  }
  return detectedProxyPromise;
}

async function fetchStorePage(params: Record<string, string | number>): Promise<StoreListResponse> {
  const proxyUrl = await resolveRadarProxyUrl();
  let lastError: unknown;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await gotScraping({
        url: APIFY_STORE_API,
        searchParams: params,
        ...(proxyUrl ? { proxyUrl } : {}),
        http2: attempt === 1,
        timeout: { request: 20_000 },
        retry: { limit: 0 },
      });
      if (res.statusCode !== 200) {
        throw new Error(`HTTP ${res.statusCode}: ${res.body.slice(0, 200)}`);
      }
      const parsed = JSON.parse(res.body) as StoreListResponse;
      if (!parsed || typeof parsed !== 'object' || !parsed.data || !Array.isArray(parsed.data.items)) {
        throw new Error('Malformed Apify Store v2 API response');
      }
      return parsed;
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Failed to fetch Apify Store v2 API');
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]!, index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

function pad(str: string, width: number, align: 'left' | 'right' = 'left'): string {
  const truncated = str.length > width ? `${str.slice(0, Math.max(0, width - 1))}…` : str;
  return align === 'right' ? truncated.padStart(width) : truncated.padEnd(width);
}

function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}

async function runBreakoutsCommand(flags: Record<string, string>): Promise<void> {
  const { scanTotal, minUsers30Days, minFreshness } = parseRadarFilters(
    flags['scan'] ?? '2000', flags['min-users'] ?? '300', flags['min-freshness'] ?? '0.35',
  );
  const pageSize = 100;
  const pageCount = Math.ceil(scanTotal / pageSize);
  const offsets = Array.from({ length: pageCount }, (_, i) => i * pageSize);

  console.error(
    `\n📡 [Apify Market Radar] Scanning Top ${formatInt(scanTotal)} Store Actors (${pageCount} pages, concurrency=6)...`,
  );
  console.error(
    `   Filter: Non-Official Indie | pricingModel=PAY_PER_EVENT | 30d Users >= ${minUsers30Days} | Freshness >= ${(minFreshness * 100).toFixed(0)}%\n`,
  );

  const startedAt = Date.now();
  const pages = await mapConcurrent(offsets, 6, async (offset) => {
    const resp = await fetchStorePage({ limit: Math.min(pageSize, scanTotal - offset), offset });
    return resp.data.items ?? [];
  });

  const allItems = pages.flat();
  const breakouts = filterBreakoutActors(allItems, { minUsers30Days, minFreshness });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);

  if (flags['json'] === 'true') {
    console.log(JSON.stringify({ scanned: allItems.length, count: breakouts.length, breakouts }, null, 2));
    return;
  }

  console.log(
    `✅ Scanned ${formatInt(allItems.length)} Actors in ${elapsedSec}s -> Found ${breakouts.length} Indie PPE Breakout Stars:\n`,
  );

  const header = [
    pad('#', 3, 'right'),
    pad('Actor (username/name)', 38),
    pad('30d Usr', 8, 'right'),
    pad('7d Usr', 7, 'right'),
    pad('7d Rate', 7, 'right'),
    pad('30d/All', 7, 'right'),
    pad('Total Runs', 11, 'right'),
    pad('Rating', 9, 'right'),
    pad('PPE Event Pricing', 42),
  ].join(' | ');

  console.log(header);
  console.log('-'.repeat(header.length));

  breakouts.slice(0, 40).forEach((b, idx) => {
    const ratingStr = b.rating !== null ? `${b.rating.toFixed(2)}(${b.reviewCount})` : 'N/A';
    const row = [
      pad(String(idx + 1), 3, 'right'),
      pad(b.fullName, 38),
      pad(formatInt(b.users30d), 8, 'right'),
      pad(formatInt(b.users7d), 7, 'right'),
      pad(`${b.weeklyVelocityRatio.toFixed(2)}x`, 7, 'right'),
      pad(`${(b.freshness * 100).toFixed(1)}%`, 7, 'right'),
      pad(formatInt(b.totalRuns), 11, 'right'),
      pad(ratingStr, 9, 'right'),
      pad(b.pricingSummary, 42),
    ].join(' | ');
    console.log(row);
  });

  if (breakouts.length > 40) {
    console.log(`\n... and ${breakouts.length - 40} more breakout Actors (pass --json=true for full export).`);
  }
  console.log('');
}

async function runNicheCommand(keyword: string, flags: Record<string, string>): Promise<void> {
  if (!keyword.trim()) {
    throw new Error('Usage: npm run radar -- niche "<keyword>"');
  }

  console.error(`\n🔍 [Apify Market Radar] Validating Niche Demand for keyword: "${keyword}"...`);
  const resp = await fetchStorePage({ search: keyword, limit: 100, offset: 0 });
  const report = analyzeNicheDemand(keyword, resp.data.items ?? [], resp.data.total ?? 0);

  if (flags['json'] === 'true') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\n${report.verdict}`);
  console.log(
    `   Store Matches: ${formatInt(report.totalMatchingActors)} | Top-5 30d Users: ${formatInt(report.top5Users30dSum)} | Top-10 30d Users: ${formatInt(report.top10Users30dSum)} | PPE Actors in Sample: ${report.ppeAdoptionCount} of ${report.topActors.length}\n`,
  );

  const header = [
    pad('#', 2, 'right'),
    pad('Actor (username/name)', 40),
    pad('30d Usr', 8, 'right'),
    pad('7d Usr', 7, 'right'),
    pad('30d/All', 7, 'right'),
    pad('Rating', 6, 'right'),
    pad('Pricing Structure', 48),
  ].join(' | ');

  console.log(header);
  console.log('-'.repeat(header.length));

  for (const a of report.topActors) {
    console.log(
      [
        pad(String(a.rank), 2, 'right'),
        pad(a.fullName, 40),
        pad(formatInt(a.users30d), 8, 'right'),
        pad(formatInt(a.users7d), 7, 'right'),
        pad(`${a.freshnessPct.toFixed(1)}%`, 7, 'right'),
        pad(a.rating !== null ? a.rating.toFixed(2) : 'N/A', 6, 'right'),
        pad(a.pricingSummary, 48),
      ].join(' | '),
    );
  }
  console.log('');
}

async function runCreatorCommand(rawUsername: string, flags: Record<string, string>): Promise<void> {
  const username = rawUsername.trim().replace(/^@+/, '').trim();
  if (!username) {
    throw new Error('Usage: npm run radar -- creator <username>');
  }

  console.error(`\n🧬 [Apify Market Radar] Dissecting Creator Matrix Portfolio: @${username}...`);
  const firstPage = await fetchStorePage({ username, limit: 100, offset: 0 });
  const total = Math.min(firstPage.data.total ?? 0, 2000);
  const allItems: StoreActorItem[] = [...(firstPage.data.items ?? [])];

  if (total > 100) {
    const remainingOffsets: number[] = [];
    for (let offset = 100; offset < total; offset += 100) {
      remainingOffsets.push(offset);
    }
    const extraPages = await mapConcurrent(remainingOffsets, 6, async (offset) => {
      const p = await fetchStorePage({ username, limit: 100, offset });
      return p.data.items ?? [];
    });
    for (const pageItems of extraPages) {
      allItems.push(...pageItems);
    }
  }

  // Strict client-side filter in case Store search fuzzy-matches username substring
  const exactOwnerItems = allItems.filter(
    (x) => x.username.toLowerCase() === username.toLowerCase(),
  );

  const analysis = analyzeCreatorPortfolio(username, exactOwnerItems);

  if (flags['json'] === 'true') {
    console.log(JSON.stringify(analysis, null, 2));
    return;
  }

  console.log(`\n📊 Portfolio Summary for @${analysis.username}:`);
  console.log(`   - Published Actors       : ${formatInt(analysis.totalActors)}`);
  console.log(`   - Sum of 30-Day Users    : ${formatInt(analysis.totalUsers30d)} (7-Day: ${formatInt(analysis.totalUsers7d)})`);
  console.log(`   - Cumulative Runs        : ${formatInt(analysis.totalRuns)}`);
  console.log(
    `   - Hit Rate (30d >= 100)  : ${analysis.hitCount100Plus} / ${analysis.totalActors} (${analysis.hitRate100PlusPct.toFixed(2)}%)`,
  );
  console.log(
    `   - Share with >=20 users  : ${analysis.hitCount20Plus} / ${analysis.totalActors} (${analysis.hitRate20PlusPct.toFixed(2)}%)`,
  );
  console.log(`   - Pricing Mix            : ${JSON.stringify(analysis.pricingBreakdown)}\n`);

  console.log(`🏆 Top 15 Actors by 30-Day Users of @${analysis.username}:`);
  const header = [
    pad('#', 2, 'right'),
    pad('Actor', 42),
    pad('30d Usr', 8, 'right'),
    pad('7d Usr', 7, 'right'),
    pad('30d/All', 7, 'right'),
    pad('Total Runs', 11, 'right'),
    pad('Rating', 6, 'right'),
    pad('Pricing Structure', 42),
  ].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const cow of analysis.cashCows) {
    console.log(
      [
        pad(String(cow.rank), 2, 'right'),
        pad(cow.fullName, 42),
        pad(formatInt(cow.users30d), 8, 'right'),
        pad(formatInt(cow.users7d), 7, 'right'),
        pad(`${cow.freshnessPct.toFixed(1)}%`, 7, 'right'),
        pad(formatInt(cow.totalRuns), 11, 'right'),
        pad(cow.rating !== null ? cow.rating.toFixed(2) : 'N/A', 6, 'right'),
        pad(cow.pricingSummary, 42),
      ].join(' | '),
    );
  }
  console.log('');
}

export function parseCliArgs(argv: string[]): {
  command: string;
  positional: string[];
  flags: Record<string, string>;
} {
  const BOOLEAN_FLAGS = new Set(['json', 'help']);
  const VALUE_FLAGS = new Set(['scan', 'min-users', 'min-freshness']);
  const positional: string[] = [];
  const flags: Record<string, string> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h') {
      flags['help'] = 'true';
      continue;
    }
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const name = eqIdx > 0 ? arg.slice(2, eqIdx) : arg.slice(2);
      if (!BOOLEAN_FLAGS.has(name) && !VALUE_FLAGS.has(name)) {
        throw new Error(`Unknown radar option "--${name}". Run with --help for supported flags.`);
      }
      if (eqIdx > 0) {
        flags[name] = arg.slice(eqIdx + 1);
      } else if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = 'true';
      } else {
        const next = argv[i + 1];
        if (next === undefined || (next.startsWith('--') && !/^-\d/.test(next))) {
          throw new Error(`Missing value for option "--${name}".`);
        }
        flags[name] = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      throw new Error(`Unknown radar flag "${arg}". Run with --help for supported flags.`);
    }
    positional.push(arg);
  }

  return {
    command: flags['help'] === 'true' ? 'help' : (positional[0] ?? 'help'),
    positional: positional.slice(1),
    flags,
  };
}

function printHelp(): void {
  console.log(`
Apify Matrix Factory — Quantitative Store v2 Market Radar
=========================================================
Commands:
  npm run radar -- breakouts [--scan 2000] [--min-users 300] [--min-freshness 0.35]
      Concurrently scan top 2,000 Store Actors for high-velocity indie Pay-Per-Event breakouts.

  npm run radar -- niche "<keyword>"
      Verify niche market size (Top 10 30-day active users) & flag Fake Blue Oceans (Top 5 < 150 MAU).

  npm run radar -- creator <username>
      Dissect a competitor's entire Actor portfolio, hit rates (>=100 / >=20 MAU), and cash-cow pricing.
`);
}

export async function runRadarCli(argv: string[]): Promise<void> {
  const { command, positional, flags } = parseCliArgs(argv);

  switch (command) {
    case 'breakouts':
      await runBreakoutsCommand(flags);
      break;
    case 'niche':
      await runNicheCommand(positional.join(' '), flags);
      break;
    case 'creator':
      await runCreatorCommand(positional[0] ?? '', flags);
      break;
    default:
      printHelp();
      if (command !== 'help' && command !== '--help') {
        process.exitCode = 1;
      }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0);
  });

  runRadarCli(process.argv.slice(2)).catch((err) => {
    console.error(`\n❌ [Market Radar Error]: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
