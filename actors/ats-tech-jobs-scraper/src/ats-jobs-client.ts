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

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function isSafeAtsSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !slug.includes('..');
}

export function parseAtsBoardTarget(raw: string): { provider: AtsProvider | 'auto'; slug: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixMatch = trimmed.match(/^(greenhouse|lever|ashby):([a-zA-Z0-9._-]+)$/i);
  if (prefixMatch?.[1] && prefixMatch[2] && isSafeAtsSlug(prefixMatch[2])) {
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
      if (/(^|\.)greenhouse\.io$/.test(host)) {
        const forParam = u.searchParams.get('for')?.trim();
        const candidate =
          segs[0]?.toLowerCase() === 'embed' && forParam
            ? forParam
            : segs[0]?.toLowerCase() === 'v1' && segs[1]?.toLowerCase() === 'boards'
              ? segs[2]
              : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: 'greenhouse', slug: candidate.toLowerCase() };
        }
      }
      if (/(^|\.)lever\.co$/.test(host)) {
        const candidate =
          segs[0]?.toLowerCase() === 'v0' && segs[1]?.toLowerCase() === 'postings' ? segs[2] : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: 'lever', slug: candidate.toLowerCase() };
        }
      }
      if (/(^|\.)ashbyhq\.com$/.test(host)) {
        const candidate =
          segs[0]?.toLowerCase() === 'posting-api' && segs[1]?.toLowerCase() === 'job-board'
            ? segs[2]
            : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: 'ashby', slug: candidate.toLowerCase() };
        }
      }
    }
  } catch {
    // Fall through
  }

  if (trimmed.length >= 2 && isSafeAtsSlug(trimmed)) {
    return { provider: 'auto', slug: trimmed.toLowerCase() };
  }
  return null;
}

export function normalizeGreenhouseJobs(
  payload: unknown,
  companySlug: string,
  departmentsByJobId?: Map<string, string[]>,
): AtsJobRecord[] {
  const list = (payload as Record<string, any>)?.jobs;
  if (!Array.isArray(list)) return [];
  const nowIso = new Date().toISOString();
  const out: AtsJobRecord[] = [];

  for (const j of list) {
    const jobId = j?.id != null ? String(j.id) : '';
    const title = typeof j?.title === 'string' ? j.title.trim() : '';
    const applyUrl = typeof j?.absolute_url === 'string' ? j.absolute_url : '';
    if (!jobId || !title || !applyUrl) continue;

    const location = (typeof j?.location?.name === 'string' ? j.location.name.trim() : '') || 'Unspecified';
    const inlineDepts = Array.isArray(j?.departments)
      ? j.departments.map((d: any) => String(d?.name ?? '').trim()).filter(Boolean)
      : [];
    const departments = inlineDepts.length > 0 ? inlineDepts : (departmentsByJobId?.get(jobId) ?? []);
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

    const location = String(j?.categories?.location ?? '').trim() || 'Unspecified';
    const department = String(j?.categories?.department ?? j?.categories?.team ?? '').trim() || 'General';
    const teamRaw = typeof j?.categories?.team === 'string' ? j.categories.team.trim() : '';
    const team = teamRaw || null;
    const workplaceType = String(j?.workplaceType ?? '');
    const isRemote =
      /remote/i.test(workplaceType) || /\bremote\b/i.test(location) || /\bremote\b/i.test(title);
    const employmentType = String(j?.categories?.commitment ?? '').trim() || 'Unspecified';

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

    const location = (typeof j?.location === 'string' ? j.location.trim() : '') || 'Unspecified';
    const department = (typeof j?.department === 'string' ? j.department.trim() : '') || 'General';
    const teamRaw = typeof j?.team === 'string' ? j.team.trim() : '';
    const team = teamRaw || null;
    const isRemote =
      Boolean(j?.isRemote) ||
      /remote/i.test(String(j?.workplaceType ?? '')) ||
      /\bremote\b/i.test(location);
    const employmentType = (typeof j?.employmentType === 'string' ? j.employmentType.trim() : '') || 'Unspecified';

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
    const [res, deptRes] = await Promise.all([
      http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, {
        http2: false,
        useBrowserHeaders: false,
        maxRetries: 1,
      }),
      http
        .getJson<{ departments?: Array<{ name?: string; jobs?: Array<{ id?: number | string }> }> }>(
          `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/departments`,
          {
            http2: false,
            useBrowserHeaders: false,
            maxRetries: 0,
          },
        )
        .catch(() => null),
    ]);
    if (res.statusCode !== 200) return [];
    const departmentsByJobId = new Map<string, string[]>();
    if (deptRes?.statusCode === 200 && Array.isArray(deptRes.data?.departments)) {
      for (const dept of deptRes.data.departments) {
        const deptName = typeof dept?.name === 'string' ? dept.name.trim() : '';
        if (!deptName || /^no department$/i.test(deptName)) continue;
        for (const dj of dept.jobs ?? []) {
          if (dj?.id == null) continue;
          const id = String(dj.id);
          const list = departmentsByJobId.get(id) ?? [];
          if (!list.includes(deptName)) list.push(deptName);
          departmentsByJobId.set(id, list);
        }
      }
    }
    return normalizeGreenhouseJobs(res.data, slug, departmentsByJobId);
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

  const seenIds = new Set<string>();
  const filtered = jobs.filter((j) => {
    const key = `${j.atsProvider}/${j.companySlug}/${j.jobId}`;
    if (seenIds.has(key)) return false;
    seenIds.add(key);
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
