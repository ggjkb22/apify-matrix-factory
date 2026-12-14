import { isAbortError, type HttpEngine } from '@factory/actor-core';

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
const secondaryLocationsByJob = new WeakMap<AtsJobRecord, string[]>();

function isSafeAtsSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !slug.includes('..');
}

export function parseAtsBoardTarget(
  raw: string,
): { provider: AtsProvider | 'auto'; slug: string; region?: 'eu' } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixMatch = trimmed.match(/^(greenhouse|lever|ashby):([a-zA-Z0-9._-]+)$/i);
  if (prefixMatch?.[1] && prefixMatch[2] && isSafeAtsSlug(prefixMatch[2])) {
    return {
      provider: prefixMatch[1].toLowerCase() as AtsProvider,
      slug: prefixMatch[2].toLowerCase(),
    };
  }

  const looksLikeAtsDomain = /^(?:https?:\/\/)?(?:[\w-]+\.)*(?:greenhouse\.io|lever\.co|ashbyhq\.com)(?:[/?#]|$)/i.test(
    trimmed,
  );
  if (looksLikeAtsDomain) {
    try {
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(normalized);
      const segs = u.pathname.split('/').filter(Boolean);
      const host = u.hostname.toLowerCase();
      const isEu = /(?:^|\.)eu\.(?:greenhouse\.io|lever\.co)$/.test(host);

      if (/(^|\.)greenhouse\.io$/.test(host)) {
        const forParam = u.searchParams.get('for')?.trim();
        let candidate: string | undefined;
        if (segs[0]?.toLowerCase() === 'embed') {
          candidate = forParam || undefined;
        } else if (segs[0]?.toLowerCase() === 'v1') {
          candidate = segs[1]?.toLowerCase() === 'boards' ? segs[2] : undefined;
        } else {
          candidate = segs[0] || forParam || undefined;
        }
        if (candidate && isSafeAtsSlug(candidate)) {
          return {
            provider: 'greenhouse',
            slug: candidate.toLowerCase(),
            ...(isEu ? { region: 'eu' as const } : {}),
          };
        }
        return null;
      }
      if (/(^|\.)lever\.co$/.test(host)) {
        const candidate =
          segs[0]?.toLowerCase() === 'v0'
            ? segs[1]?.toLowerCase() === 'postings'
              ? segs[2]
              : undefined
            : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return {
            provider: 'lever',
            slug: candidate.toLowerCase(),
            ...(isEu ? { region: 'eu' as const } : {}),
          };
        }
        return null;
      }
      if (/(^|\.)ashbyhq\.com$/.test(host)) {
        const candidate =
          segs[0]?.toLowerCase() === 'posting-api'
            ? segs[1]?.toLowerCase() === 'job-board'
              ? segs[2]
              : undefined
            : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: 'ashby', slug: candidate.toLowerCase() };
        }
        return null;
      }
    } catch {
      return null;
    }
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
    const jobId = j?.id != null ? String(j.id).trim() : '';
    const title = typeof j?.title === 'string' ? j.title.trim() : '';
    const applyUrl = typeof j?.absolute_url === 'string' ? j.absolute_url.trim() : '';
    if (!jobId || !title || !/^https?:\/\//i.test(applyUrl)) continue;

    const location = (typeof j?.location?.name === 'string' ? j.location.name.trim() : '') || 'Unspecified';
    const inlineDepts = Array.isArray(j?.departments)
      ? j.departments.map((d: any) => String(d?.name ?? '').trim()).filter(Boolean)
      : [];
    const departments = inlineDepts.length > 0 ? inlineDepts : (departmentsByJobId?.get(jobId) ?? []);
    const department = departments[0] ?? 'General';

    let employmentType = 'Unspecified';
    let metaWorkplace = '';
    if (Array.isArray(j?.metadata)) {
      for (const m of j.metadata) {
        const metaName = typeof m?.name === 'string' ? m.name.trim().toLowerCase() : '';
        const metaVal =
          typeof m?.value === 'string'
            ? m.value.trim()
            : Array.isArray(m?.value) && typeof m.value[0] === 'string'
              ? m.value[0].trim()
              : '';
        if (!metaVal) continue;
        if (employmentType === 'Unspecified' && /(?:employment|time)\s*type|commitment/i.test(metaName)) {
          employmentType = metaVal;
        }
        if (/workplace|remote|location\s*type/i.test(metaName)) {
          metaWorkplace = metaVal;
        }
      }
    }

    let compensationSummary: string | null = null;
    if (Array.isArray(j?.pay_input_ranges) && j.pay_input_ranges.length > 0) {
      const range = j.pay_input_ranges[0];
      const hasMin = range?.min_cents !== null && range?.min_cents !== undefined && range?.min_cents !== '';
      const hasMax = range?.max_cents !== null && range?.max_cents !== undefined && range?.max_cents !== '';
      const minCents = hasMin ? Number(range.min_cents) : NaN;
      const maxCents = hasMax ? Number(range.max_cents) : NaN;
      const validMin = Number.isFinite(minCents) && minCents > 0;
      const validMax = Number.isFinite(maxCents) && maxCents > 0;
      const cur =
        typeof range?.currency_type === 'string' && range.currency_type.trim()
          ? range.currency_type.trim()
          : 'USD';
      if (validMin && validMax) {
        const minAmt = Math.round(minCents / 100).toLocaleString('en-US');
        const maxAmt = Math.round(maxCents / 100).toLocaleString('en-US');
        compensationSummary = cur === 'USD' ? `$${minAmt} - $${maxAmt} USD` : `${cur} ${minAmt} - ${maxAmt}`;
      } else if (validMin) {
        const minAmt = Math.round(minCents / 100).toLocaleString('en-US');
        compensationSummary = cur === 'USD' ? `$${minAmt}+ USD` : `${cur} ${minAmt}+`;
      } else if (validMax) {
        const maxAmt = Math.round(maxCents / 100).toLocaleString('en-US');
        compensationSummary = cur === 'USD' ? `Up to $${maxAmt} USD` : `Up to ${cur} ${maxAmt}`;
      }
    }

    const isRemote =
      /\bremote\b/i.test(location) || /\bremote\b/i.test(title) || /\bremote\b/i.test(metaWorkplace);

    out.push({
      atsProvider: 'greenhouse',
      companySlug,
      jobId,
      title,
      department,
      team: departments[1] ?? null,
      location,
      isRemote,
      employmentType,
      compensationSummary,
      applyUrl,
      updatedAt: typeof j?.updated_at === 'string' && j.updated_at.trim() ? j.updated_at.trim() : null,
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
    const jobId = typeof j?.id === 'string' ? j.id.trim() : j?.id != null ? String(j.id).trim() : '';
    const title = typeof j?.text === 'string' ? j.text.trim() : '';
    const applyUrl =
      typeof j?.hostedUrl === 'string'
        ? j.hostedUrl.trim()
        : typeof j?.applyUrl === 'string'
          ? j.applyUrl.trim()
          : '';
    if (!jobId || !title || !/^https?:\/\//i.test(applyUrl)) continue;

    const location = String(j?.categories?.location ?? '').trim() || 'Unspecified';
    const department = String(j?.categories?.department ?? j?.categories?.team ?? '').trim() || 'General';
    const teamRaw = typeof j?.categories?.team === 'string' ? j.categories.team.trim() : '';
    const team = teamRaw || null;
    const workplaceType = String(j?.workplaceType ?? '');
    const isRemote =
      /remote/i.test(workplaceType) || /\bremote\b/i.test(location) || /\bremote\b/i.test(title);
    const employmentType = String(j?.categories?.commitment ?? '').trim() || 'Unspecified';

    let compensationSummary: string | null = null;
    if (j?.salaryRange?.min != null || j?.salaryRange?.max != null) {
      const cur = typeof j.salaryRange.currency === 'string' ? j.salaryRange.currency.trim() : '';
      const prefix = cur ? `${cur} ` : '';
      if (j.salaryRange.min != null && j.salaryRange.max != null) {
        compensationSummary = `${prefix}${j.salaryRange.min} - ${j.salaryRange.max}`.trim();
      } else {
        compensationSummary = `${prefix}${j.salaryRange.min ?? j.salaryRange.max}`.trim();
      }
    } else {
      const textSource =
        typeof j?.additionalPlain === 'string'
          ? j.additionalPlain
          : typeof j?.descriptionPlain === 'string'
            ? j.descriptionPlain
            : '';
      if (textSource) {
        const m = textSource.match(
          /\$[\d,]+(?:\.\d+)?(?:\s*[kK]\b)?\s*[-–]\s*\$[\d,]+(?:\.\d+)?(?:\s*[kK]\b)?/,
        );
        if (m) compensationSummary = m[0].trim();
      }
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
        ? j.jobUrl.trim()
        : typeof j?.applyUrl === 'string'
          ? j.applyUrl.trim()
          : '';
    const idFromUrl = applyUrl.match(/\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:[/?#]|$)/i)?.[1];
    const jobId = typeof j?.id === 'string' && j.id.trim() ? j.id.trim() : idFromUrl;
    if (!jobId || !title || !/^https?:\/\//i.test(applyUrl)) continue;

    const location = (typeof j?.location === 'string' ? j.location.trim() : '') || 'Unspecified';
    const secondaryLocs = Array.isArray(j?.secondaryLocations)
      ? j.secondaryLocations
          .map((s: any) => String(s?.location ?? '').trim())
          .filter(Boolean)
      : [];
    const secondaryRemote = secondaryLocs.some((locStr: string) => /\bremote\b/i.test(locStr));
    const department = (typeof j?.department === 'string' ? j.department.trim() : '') || 'General';
    const teamRaw = typeof j?.team === 'string' ? j.team.trim() : '';
    const team = teamRaw || null;
    const isRemote =
      Boolean(j?.isRemote) ||
      /remote/i.test(String(j?.workplaceType ?? '')) ||
      /\bremote\b/i.test(location) ||
      /\bremote\b/i.test(title) ||
      secondaryRemote;
    const employmentType = (typeof j?.employmentType === 'string' ? j.employmentType.trim() : '') || 'Unspecified';

    const compRaw =
      typeof j?.compensation?.compensationTierSummary === 'string'
        ? j.compensation.compensationTierSummary.trim()
        : typeof j?.compensationTierSummary === 'string'
          ? j.compensationTierSummary.trim()
          : '';
    const compText = compRaw || null;

    const record: AtsJobRecord = {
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
      updatedAt: typeof j?.publishedAt === 'string' && j.publishedAt.trim() ? j.publishedAt.trim() : null,
      scrapedAt: nowIso,
    };
    if (secondaryLocs.length > 0) {
      secondaryLocationsByJob.set(record, secondaryLocs);
    }
    out.push(record);
  }
  return out;
}

function indexGreenhouseDepartments(
  departments: unknown[],
  departmentsByJobId: Map<string, string[]>,
): void {
  for (const rawDept of departments) {
    const dept = rawDept as Record<string, any>;
    const deptName = typeof dept?.name === 'string' ? dept.name.trim() : '';
    if (deptName && !/^no department$/i.test(deptName) && Array.isArray(dept?.jobs)) {
      for (const dj of dept.jobs) {
        if (dj?.id == null) continue;
        const id = String(dj.id).trim();
        if (!id) continue;
        const list = departmentsByJobId.get(id) ?? [];
        if (!list.includes(deptName)) list.push(deptName);
        departmentsByJobId.set(id, list);
      }
    }
    if (Array.isArray(dept?.children)) {
      indexGreenhouseDepartments(dept.children, departmentsByJobId);
    }
  }
}

async function fetchSingleProviderBoard(
  http: HttpEngine,
  provider: AtsProvider,
  slug: string,
  region?: 'eu',
): Promise<{ ok: boolean; statusCode: number; jobs: AtsJobRecord[] }> {
  if (provider === 'greenhouse') {
    const apiHost = region === 'eu' ? 'boards-api.eu.greenhouse.io' : 'boards-api.greenhouse.io';
    const [res, deptRes] = await Promise.all([
      http.getJson<{ jobs?: unknown[] }>(`https://${apiHost}/v1/boards/${encodeURIComponent(slug)}/jobs`, {
        http2: false,
        useBrowserHeaders: false,
        maxRetries: 1,
      }),
      http
        .getJson<{ departments?: unknown[] }>(
          `https://${apiHost}/v1/boards/${encodeURIComponent(slug)}/departments`,
          {
            http2: false,
            useBrowserHeaders: false,
            maxRetries: 0,
          },
        )
        .catch(() => null),
    ]);
    if (res.statusCode !== 200 || !Array.isArray(res.data?.jobs)) {
      return { ok: false, statusCode: res.statusCode, jobs: [] };
    }
    const departmentsByJobId = new Map<string, string[]>();
    if (deptRes?.statusCode === 200 && Array.isArray(deptRes.data?.departments)) {
      indexGreenhouseDepartments(deptRes.data.departments, departmentsByJobId);
    }
    return { ok: true, statusCode: 200, jobs: normalizeGreenhouseJobs(res.data, slug, departmentsByJobId) };
  }
  if (provider === 'lever') {
    const apiHost = region === 'eu' ? 'api.eu.lever.co' : 'api.lever.co';
    const res = await http.getJson(`https://${apiHost}/v0/postings/${encodeURIComponent(slug)}?mode=json`, {
      http2: false,
      useBrowserHeaders: false,
      maxRetries: 1,
    });
    if (res.statusCode !== 200 || !Array.isArray(res.data)) {
      return { ok: false, statusCode: res.statusCode, jobs: [] };
    }
    return { ok: true, statusCode: 200, jobs: normalizeLeverJobs(res.data, slug) };
  }
  const res = await http.getJson<{ jobs?: unknown[] }>(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
    {
      http2: false,
      useBrowserHeaders: false,
      maxRetries: 1,
    },
  );
  if (res.statusCode !== 200 || !Array.isArray(res.data?.jobs)) {
    return { ok: false, statusCode: res.statusCode, jobs: [] };
  }
  return { ok: true, statusCode: 200, jobs: normalizeAshbyJobs(res.data, slug) };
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
  if (params.maxJobs <= 0) return [];
  const parsed = parseAtsBoardTarget(params.boardTarget);
  if (!parsed) {
    throw new Error(`Invalid ATS board target "${params.boardTarget}"`);
  }

  let jobs: AtsJobRecord[] = [];
  if (parsed.provider !== 'auto') {
    const res = await fetchSingleProviderBoard(http, parsed.provider, parsed.slug, parsed.region);
    if (!res.ok) {
      throw new Error(
        `ATS board "${parsed.provider}:${parsed.slug}" returned HTTP ${res.statusCode} or malformed JSON`,
      );
    }
    jobs = res.jobs;
  } else {
    let anyBoardFound = false;
    const probeErrors: string[] = [];
    for (const provider of ['greenhouse', 'ashby', 'lever'] as AtsProvider[]) {
      try {
        const res = await fetchSingleProviderBoard(http, provider, parsed.slug);
        if (res.ok) {
          anyBoardFound = true;
          jobs = res.jobs;
          if (jobs.length > 0) break;
        } else if (res.statusCode !== 404) {
          probeErrors.push(`${provider}: HTTP ${res.statusCode}`);
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        probeErrors.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!anyBoardFound) {
      const detail = probeErrors.length > 0 ? ` (upstream errors: ${probeErrors.join('; ')})` : '';
      throw new Error(`No public Greenhouse, Ashby, or Lever job board found for "${parsed.slug}"${detail}`);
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
    if (loc) {
      const secondary = secondaryLocationsByJob.get(j) ?? [];
      const allLocs = [j.location, ...secondary];
      if (!allLocs.some((l) => l.toLowerCase().includes(loc))) return false;
    }
    return true;
  });

  return filtered.slice(0, params.maxJobs);
}
