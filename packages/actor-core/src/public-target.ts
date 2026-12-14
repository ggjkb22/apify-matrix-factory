import { gotScraping } from 'got-scraping';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const reserved = new BlockList();
const reservedV4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
for (const [address, prefix] of reservedV4) reserved.addSubnet(address, prefix);
reserved.addSubnet('2001::', 23, 'ipv6');
reserved.addSubnet('2001:db8::', 32, 'ipv6');
reserved.addSubnet('2002::', 16, 'ipv6');
reserved.addSubnet('3fff::', 20, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

const RESERVED_DNS_SUFFIX =
  /(?:^|\.)(localhost|local|localdomain|internal|intranet|private|lan|home|corp|arpa|invalid|test|example|onion|alt)$/;

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !reserved.check(address, 'ipv4');
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6');
}

function isValidPublicDnsName(name: string): boolean {
  if (!name || name.length > 253 || RESERVED_DNS_SUFFIX.test(name)) return false;
  const labels = name.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1]!;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(tld)) return false;
  return labels.every(
    (label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/i.test(label),
  );
}

export type CachedDnsAnswer = { addresses: { address: string; family: number }[]; expiresAt: number };

async function resolvePublicDns(host: string, proxyUrl: string, resolver: URL, cache?: Map<string, CachedDnsAnswer>) {
  const key = resolver.href + '|' + host;
  const cached = cache?.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.addresses;
    cache?.delete(key);
  }
  const responses = await Promise.all(
    ([1, 28] as const).map(async (type) => {
      const data = await gotScraping({
        url: resolver, searchParams: { name: host, type }, headers: { accept: 'application/dns-json' },
        proxyUrl, http2: false, useHeaderGenerator: false, followRedirect: false,
        https: { rejectUnauthorized: true }, retry: { limit: 0 }, timeout: { request: 5000 },
      }).json<{ Status: number; Answer?: { type: number; data: string; TTL?: number }[] }>();
      return { type, data };
    }),
  );

  if (responses.every(({ data }) => data.Status !== 0 && data.Status !== 3)) {
    throw new Error(`Public DNS resolver returned transient status ${responses[0]!.data.Status}`);
  }

  const addresses: { address: string; family: number }[] = [];
  const ttls: number[] = [];
  for (const { type, data } of responses) {
    if (data.Status !== 0) continue;
    const matched = (data.Answer ?? []).filter((record) => record.type === type);
    if (matched.length > 0) {
      for (const record of data.Answer ?? []) {
        if (typeof record.TTL === 'number' && Number.isFinite(record.TTL)) {
          ttls.push(Math.max(0, record.TTL));
        }
      }
      for (const record of matched) {
        addresses.push({ address: record.data, family: isIP(record.data) });
      }
    }
  }

  if (addresses.length > 0) {
    const ttl = ttls.length > 0 ? Math.min(60, ...ttls) : 0;
    if (cache && ttl > 0 && addresses.every(({ address }) => publicAddress(address))) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      cache.set(key, { addresses, expiresAt: Date.now() + ttl * 1000 });
    }
  }
  return addresses;
}

/** Pin the actual connection target while keeping the origin hostname for Host and TLS. */
export async function pinPublicTarget(origin: URL, localProxyUrl?: string, cache?: Map<string, CachedDnsAnswer>): Promise<URL> {
  if (!['https:', 'http:'].includes(origin.protocol) || origin.username || origin.password) {
    throw new Error('[TargetGuard] Expected a public HTTP(S) URL without credentials');
  }
  if (origin.port !== '') {
    const portNum = Number(origin.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('[TargetGuard] Invalid destination port');
    }
  }
  const host = origin.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const resolverUrl = process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL;
  const name = host.toLowerCase().replace(/\.$/, '');
  if (!family && !isValidPublicDnsName(name)) {
    throw new Error('[TargetGuard] A public DNS name is required');
  }
  let addresses: { address: string; family: number }[];
  if (family) {
    addresses = [{ address: host, family }];
  } else if (resolverUrl && localProxyUrl) {
    let resolver: URL;
    try {
      resolver = new URL(resolverUrl);
    } catch {
      throw new Error('[TargetGuard] Invalid ACTOR_PUBLIC_DNS_RESOLVER_URL');
    }
    if (resolver.protocol !== 'https:') throw new Error('[TargetGuard] Public DNS resolver must use HTTPS');
    addresses = await resolvePublicDns(name, localProxyUrl, resolver, cache);
  } else {
    addresses = await lookup(name, { all: true });
  }
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
    throw new Error('[TargetGuard] Destination did not resolve exclusively to public IP addresses');
  }
  const { address, family: version } = addresses.find((entry) => entry.family === 4) ?? addresses[0]!;
  const pinned = new URL(origin);
  pinned.hostname = version === 6 ? `[${address}]` : address;
  return pinned;
}
