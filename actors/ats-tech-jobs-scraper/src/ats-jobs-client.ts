import type { HttpEngine } from '@factory/actor-core';

export type AtsProvider = 'greenhouse' | 'lever' | 'ashby';

export interface AtsJobRecord {
  [key: string]: unknown;
  atsProvider: AtsProvider;
  companySlug: string;
  jobId: string;
  title: string;
  department: string;
  team: string | null;
  location: string;
  isRemote: boolean;
  employmentType: string;
  compensationSummary: string | null;
  applyUrl: string;
  updatedAt: string | null;
  scrapedAt: string;
}

export function parseAtsBoardTarget(raw: string): { provider: AtsProvider | 'auto'; slug: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixMatch = trimmed.match(/^(greenhouse|lever|ashby):([a-zA-Z0-9._-]+)$/i);
  if (prefixMatch?.[1] && prefixMatch[2]) {
    return {
      provider: prefixMatch[1].toLowerCase() as AtsProvider,
      slug: prefixMatch[2].toLowerCase(),
    };
  }

  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const segs = u.pathname.split('/').filter(Boolean);
      const host = u.hostname.toLowerCase();
      if (/(^|\.)greenhouse\.io$/.test(host) && segs[0]) {
        return { provider: 'greenhouse', slug: segs[0].toLowerCase() };
      }
      if (/(^|\.)lever\.co$/.test(host) && segs[0]) {
        return { provider: 'lever', slug: segs[0].toLowerCase() };
      }
      if (/(^|\.)ashbyhq\.com$/.test(host) && segs[0]) {
        return { provider: 'ashby', slug: segs[0].toLowerCase() };
      }
    }
  } catch {
    // Fall through
  }

  if (/^[a-zA-Z0-9._-]{2,64}$/.test(trimmed)) {
    return { provider: 'auto', slug: trimmed.toLowerCase() };
  }
  return null;
}

export function normalizeGreenhouseJobs(payload: unknown, companySlug: string): AtsJobRecord[] {
  const list = (payload as Record<string, any>)?.jobs;
  if (!Array.isArray(list)) return [];
  const nowIso = new Date().toISOString();
  const out: AtsJobRecord[] = [];

  for (const j of list) {
    const jobId = j?.id != null ? String(j.id) : '';
    const title = typeof j?.title === 'string' ? j.title.trim() : '';
    const applyUrl = typeof j?.absolute_url === 'string' ? j.absolute_url : '';
    if (!jobId || !title || !applyUrl) continue;

    const location = typeof j?.location?.name === 'string' ? j.location.name.trim() : 'Unspecified';
    const departments = Array.isArray(j?.departments)
      ? j.departments.map((d: any) => String(d?.name ?? '')).filter(Boolean)
      : [];
    const department = departments[0] ?? 'General';
    const isRemote = /\bremote\b/i.test(location) || /\bremote\b/i.test(title);

    out.push({
      atsProvider: 'greenhouse',
      companySlug,
      jobId,
      title,
      department,
      team: departments[1] ?? null,
      location,
      isRemote,
      employmentType: 'Unspecified',
      compensationSummary: null,
      applyUrl,
      updatedAt: typeof j?.updated_at === 'string' ? j.updated_at : null,
      scrapedAt: nowIso,
    });
  }
  return out;
}

export function normalizeLeverJobs(payload: unknown, companySlug: string): AtsJobRecord[] {
  if (!Array.isArray(payload)) return [];
  const nowIso = new Date().toISOString();
  const out: AtsJobRecord[] = [];

  for (const j of payload as Array<Record<string, any>>) {
    const jobId = typeof j?.id === 'string' ? j.id : '';
    const title = typeof j?.text === 'string' ? j.text.trim() : '';
    const applyUrl =
      typeof j?.hostedUrl === 'string'
        ? j.hostedUrl
        : typeof j?.applyUrl === 'string'
          ? j.applyUrl
          : '';
    if (!jobId || !title || !applyUrl) continue;

    const location = String(j?.categories?.location ?? 'Unspecified').trim();
    const department = String(j?.categories?.department ?? j?.categories?.team ?? 'General').trim();
    const team = typeof j?.categories?.team === 'string' ? j.categories.team.trim() : null;
    const workplaceType = String(j?.workplaceType ?? '');
    const isRemote =
      /remote/i.test(workplaceType) || /\bremote\b/i.test(location) || /\bremote\b/i.test(title);
    const employmentType = String(j?.categories?.commitment ?? 'Unspecified').trim();

    let compensationSummary: string | null = null;
    if (j?.salaryRange?.min || j?.salaryRange?.max) {
      const cur = j.salaryRange.currency ?? '';
      compensationSummary = `${cur} ${j.salaryRange.min ?? ''} - ${j.salaryRange.max ?? ''}`.trim();
    } else if (typeof j?.additionalPlain === 'string') {
      const m = j.additionalPlain.match(/\$[\d,]+\s*[-–]\s*\$[\d,]+/);
      if (m) compensationSummary = m[0];
    }

    const createdAtMs = Number(j?.createdAt);
    const updatedAt =
      Number.isFinite(new Date(createdAtMs).getTime()) && createdAtMs > 0 ? new Date(createdAtMs).toISOString() : null;

    out.push({
      atsProvider: 'lever',
      companySlug,
      jobId,
      title,
      department,
      team,
      location,
      isRemote,
      employmentType,
      compensationSummary,
      applyUrl,
      updatedAt,
      scrapedAt: nowIso,
    });
  }
  return out;
}

export function normalizeAshbyJobs(payload: unknown, companySlug: string): AtsJobRecord[] {
  const list = (payload as Record<string, any>)?.jobs;
  if (!Array.isArray(list)) return [];
  const nowIso = new Date().toISOString();
  const out: AtsJobRecord[] = [];

  for (const j of list) {
    if (j?.isListed === false) continue;
    const title = typeof j?.title === 'string' ? j.title.trim() : '';
    const applyUrl =
      typeof j?.jobUrl === 'string'
        ? j.jobUrl
        : typeof j?.applyUrl === 'string'
          ? j.applyUrl
          : '';
    const idFromUrl = applyUrl.match(/\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:[/?#]|$)/i)?.[1];
    const jobId = typeof j?.id === 'string' && j.id ? j.id : idFromUrl;
    if (!jobId || !title || !applyUrl) continue;

    const location = typeof j?.location === 'string' ? j.location.trim() : 'Unspecified';
    const department = typeof j?.department === 'string' ? j.department.trim() : 'General';
    const team = typeof j?.team === 'string' ? j.team.trim() : null;
    const isRemote =
      Boolean(j?.isRemote) ||
      /remote/i.test(String(j?.workplaceType ?? '')) ||
      /\bremote\b/i.test(location);
    const employmentType = typeof j?.employmentType === 'string' ? j.employmentType : 'Unspecified';

    const compText =
      typeof j?.compensation?.compensationTierSummary === 'string'
        ? j.compensation.compensationTierSummary
        : null;

    out.push({
      atsProvider: 'ashby',
      companySlug,
      jobId,
      title,
      department,
      team,
      location,
      isRemote,
      employmentType,
      compensationSummary: compText,
      applyUrl,
      updatedAt: typeof j?.publishedAt === 'string' ? j.publishedAt : null,
      scrapedAt: nowIso,
    });
  }
  return out;
}

async function fetchSingleProviderBoard(
  http: HttpEngine,
  provider: AtsProvider,
  slug: string,
): Promise<AtsJobRecord[]> {
  if (provider === 'greenhouse') {
    const res = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, {
      http2: false,
      useBrowserHeaders: false,
      maxRetries: 1,
    });
    return res.statusCode === 200 ? normalizeGreenhouseJobs(res.data, slug) : [];
  }
  if (provider === 'lever') {
    const res = await http.getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, {
      http2: false,
      useBrowserHeaders: false,
      maxRetries: 1,
    });
    return res.statusCode === 200 ? normalizeLeverJobs(res.data, slug) : [];
  }
  const res = await http.getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`, {
    http2: false,
    useBrowserHeaders: false,
    maxRetries: 1,
  });
  return res.statusCode === 200 ? normalizeAshbyJobs(res.data, slug) : [];
}

export async function scrapeAtsCompanyJobs(
  http: HttpEngine,
  params: {
    boardTarget: string;
    keywordFilter?: string;
    locationFilter?: string;
    remoteOnly?: boolean;
    maxJobs: number;
  },
): Promise<AtsJobRecord[]> {
  const parsed = parseAtsBoardTarget(params.boardTarget);
  if (!parsed) return [];

  let jobs: AtsJobRecord[] = [];
  if (parsed.provider !== 'auto') {
    jobs = await fetchSingleProviderBoard(http, parsed.provider, parsed.slug);
  } else {
    for (const provider of ['greenhouse', 'ashby', 'lever'] as AtsProvider[]) {
      jobs = await fetchSingleProviderBoard(http, provider, parsed.slug);
      if (jobs.length > 0) break;
    }
  }

  const kw = params.keywordFilter?.trim().toLowerCase();
  const loc = params.locationFilter?.trim().toLowerCase();

  const filtered = jobs.filter((j) => {
    if (params.remoteOnly && !j.isRemote) return false;
    if (kw) {
      const hay = `${j.title} ${j.department} ${j.team ?? ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    if (loc && !j.location.toLowerCase().includes(loc)) return false;
    return true;
  });

  return filtered.slice(0, params.maxJobs);
}
