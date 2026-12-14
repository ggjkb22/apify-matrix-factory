import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { gotScraping } from 'got-scraping';

const APIFY_API_BASE = 'https://api.apify.com/v2';
const APIFY_AUTH_PATH = path.join(os.homedir(), '.apify', 'auth.json');

export interface ApifyUserProfile {
  id: string;
  username: string;
  email?: string;
  planId?: string;
}

export interface SourceFileEntry {
  name: string;
  format: 'TEXT' | 'BASE64';
  content: string;
}

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'storage',
  'apify_storage',
  'crawlee_storage',
  '.git',
  '.apify',
  '.ssh',
  'coverage',
]);

const EXCLUDED_FILES = new Set([
  '.env',
  '.envrc',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  'auth.json',
  '.ds_store',
  'thumbs.db',
  'tsconfig.tsbuildinfo',
]);

let authFileQueue: Promise<void> = Promise.resolve();

function withAuthFileLock<T>(work: () => Promise<T>): Promise<T> {
  const next = authFileQueue.then(work, work);
  authFileQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function apifyApiRequest<T = any>(options: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  endpoint: string;
  token: string;
  proxyUrl?: string;
  searchParams?: Record<string, string | number | boolean>;
  json?: unknown;
  expectText?: boolean;
}): Promise<{ statusCode: number; data?: T; text: string }> {
  const res = await gotScraping({
    url: `${APIFY_API_BASE}${options.endpoint}`,
    method: options.method,
    headers: {
      authorization: `Bearer ${options.token}`,
      accept: options.expectText ? 'text/plain, */*' : 'application/json',
      ...(options.json !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}),
    },
    ...(options.searchParams ? { searchParams: options.searchParams } : {}),
    ...(options.json !== undefined ? { body: JSON.stringify(options.json) } : {}),
    ...(options.proxyUrl ? { proxyUrl: options.proxyUrl } : {}),
    http2: false,
    useHeaderGenerator: false,
    throwHttpErrors: false,
    timeout: { request: 30_000 },
    retry: { limit: 1 },
  });

  const text = res.rawBody ? res.rawBody.toString('utf8') : String(res.body ?? '');
  if (options.expectText) {
    return { statusCode: res.statusCode, text };
  }

  let parsed: T | undefined;
  if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      parsed = undefined;
    }
  }
  return { statusCode: res.statusCode, data: parsed, text };
}

/**
 * Loads saved Apify token from `~/.apify/auth.json` (shared with `apify-cli`) or `APIFY_TOKEN` env var.
 */
async function readAuthFile(authPath: string): Promise<Record<string, any>> {
  try {
    const stat = await fs.lstat(authPath);
    if (stat.isSymbolicLink()) {
      throw new Error('拒绝读取符号链接形式的 Apify 凭证文件');
    }
    const data = JSON.parse(await fs.readFile(authPath, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的 Apify 凭证文件');
    return data;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}

export async function loadSavedApifyToken(): Promise<string | null> {
  if (process.env.APIFY_TOKEN?.trim()) {
    return process.env.APIFY_TOKEN.trim();
  }
  if (process.env.APIFY_API_TOKEN?.trim()) {
    return process.env.APIFY_API_TOKEN.trim();
  }
  try {
    const parsed = await readAuthFile(APIFY_AUTH_PATH);
    if (typeof parsed.token === 'string' && parsed.token.trim()) {
      return parsed.token.trim();
    }
    const currentProfile = parsed.current ?? 'default';
    const profileToken = parsed.profiles?.[currentProfile]?.token ?? parsed.default?.token;
    if (typeof profileToken === 'string' && profileToken.trim()) {
      return profileToken.trim();
    }
  } catch {
    // No saved auth file yet
  }
  return null;
}

/**
 * Writes `~/.apify/auth.json` with `0600` permissions so both Web Workbench and `npx apify-cli` share login state.
 */
async function writeAuthFile(authPath: string, payload: Record<string, unknown>): Promise<void> {
  const dirPath = path.dirname(authPath);
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (path.basename(dirPath) === '.apify') {
    await fs.chmod(dirPath, 0o700).catch(() => undefined);
  }
  const existingStat = await fs.lstat(authPath).catch(() => null);
  if (existingStat?.isSymbolicLink()) {
    throw new Error('拒绝覆盖符号链接形式的 Apify 凭证文件');
  }
  const tempPath = `${authPath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await fs.chmod(tempPath, 0o600).catch(() => undefined);
    await fs.rename(tempPath, authPath);
  } finally {
    await fs.rm(tempPath, { force: true });
  }
}

export async function saveApifyAuthFile(token: string, profile: ApifyUserProfile, authPath = APIFY_AUTH_PATH): Promise<void> {
  return withAuthFileLock(async () => {
    const existing = await readAuthFile(authPath);
    const account = { token, id: profile.id, username: profile.username, email: profile.email ?? '' };
    const current = existing.current ?? 'default';
    if (existing.profiles && typeof existing.profiles === 'object' && !Array.isArray(existing.profiles)) {
      existing.profiles[current] = { ...existing.profiles[current], ...account };
    }
    if (existing.default && typeof existing.default === 'object' && existing.default.token && current === 'default') {
      Object.assign(existing.default, account);
    }
    await writeAuthFile(authPath, { ...existing, ...account });
  });
}

export async function clearApifyAuthFile(token: string, authPath = APIFY_AUTH_PATH): Promise<void> {
  return withAuthFileLock(async () => {
    const existing = await readAuthFile(authPath);
    const profileValues =
      existing.profiles && typeof existing.profiles === 'object' && !Array.isArray(existing.profiles)
        ? Object.values(existing.profiles as Record<string, any>)
        : [];
    const accounts = [existing, existing.default, ...profileValues].filter(
      (item): item is Record<string, any> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    );
    const matches = accounts.filter((account) => account.token === token);
    if (!matches.length) return;
    for (const account of matches) {
      for (const key of ['token', 'id', 'username', 'email']) delete account[key];
    }
    if (Object.keys(existing).length) await writeAuthFile(authPath, existing);
    else await fs.rm(authPath, { force: true });
  });
}

export function maskToken(token: string): string {
  if (token.length < 24) return '********';
  return `${token.slice(0, 10)}...${token.slice(-4)}`;
}

export async function verifyApifyToken(
  token: string,
  proxyUrl?: string,
): Promise<ApifyUserProfile> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('请输入 Apify Personal API Token');
  }
  if (!/^[\x21-\x7e]+$/.test(trimmed)) {
    throw new Error('API Token 格式无效（包含空格或非法控制字符）');
  }

  const res = await apifyApiRequest<{ data?: Record<string, any>; error?: { message?: string } }>({
    method: 'GET',
    endpoint: '/users/me',
    token: trimmed,
    proxyUrl,
  });

  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new Error(
      'API Token 无效或已过期，请前往 Apify Console -> Settings -> Integrations 复制 Personal API token',
    );
  }

  if (res.statusCode !== 200 || !res.data?.data?.username) {
    throw new Error(
      res.data?.error?.message || `验证 Apify 账号失败 (HTTP ${res.statusCode})`,
    );
  }

  const u = res.data.data;
  return {
    id: String(u.id),
    username: String(u.username),
    email: typeof u.email === 'string' ? u.email : undefined,
    planId: typeof u.plan?.id === 'string' ? u.plan.id : 'FREE',
  };
}

export async function listMyCloudActors(
  token: string,
  proxyUrl?: string,
): Promise<Array<{ id: string; name: string; username: string }>> {
  type CloudActor = { id: string; name: string; username: string };
  const actors: CloudActor[] = [];
  const limit = 200;
  while (true) {
    const res = await apifyApiRequest<{ data?: { items?: CloudActor[]; total?: number } }>({
      method: 'GET', endpoint: '/acts', token, proxyUrl,
      searchParams: { my: true, limit, offset: actors.length },
    });
    const page = res.data?.data;
    if (res.statusCode !== 200 || !Array.isArray(page?.items)) {
      throw new Error(`无法获取云端 Actor 列表 (HTTP ${res.statusCode})`);
    }
    actors.push(...page.items);
    if (!page.items.length || (page.total !== undefined ? actors.length >= page.total : page.items.length < limit)) return actors;
  }
}

/**
 * Recursively collects all deployable files of an Actor subdirectory into Apify `SOURCE_FILES` format.
 */
export async function collectActorSourceFiles(actorDir: string): Promise<SourceFileEntry[]> {
  const results: SourceFileEntry[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        await walk(path.join(currentDir, entry.name));
        continue;
      }

      if (!entry.isFile()) continue;
      const name = entry.name.toLowerCase();
      if (
        EXCLUDED_FILES.has(name) ||
        name.startsWith('.env.') ||
        name.startsWith('.npmrc.') ||
        /\.(?:pem|key|crt|p12|pfx|jks|log)$/.test(name)
      ) {
        continue;
      }
      // Skip large .map sourcemaps and unit tests to keep cloud upload fast (<80 KB)
      if (entry.name.endsWith('.map') || entry.name.endsWith('.test.ts')) continue;

      const absPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(actorDir, absPath).split(path.sep).join('/');
      const buf = await fs.readFile(absPath);

      // Detect binary vs UTF-8 text
      const isBinary = buf.includes(0) || !Buffer.from(buf.toString('utf8')).equals(buf);
      results.push({
        name: relPosix,
        format: isBinary ? 'BASE64' : 'TEXT',
        content: isBinary ? buf.toString('base64') : buf.toString('utf8'),
      });
    }
  }

  await walk(actorDir);
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

export async function buildExampleRunInputFromSchema(actorDir: string): Promise<{
  contentType: string;
  body: string;
} | undefined> {
  try {
    const raw = await fs.readFile(path.join(actorDir, '.actor', 'input_schema.json'), 'utf8');
    const schema = JSON.parse(raw) as { properties?: Record<string, Record<string, unknown>> };
    const sample: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      if (key === 'proxyConfiguration' || key === 'maxTotalChargeUsd') continue;
      if (prop.prefill !== undefined) {
        sample[key] = prop.prefill;
      } else if (prop.default !== undefined) {
        sample[key] = prop.default;
      }
    }
    if (Object.keys(sample).length === 0) return undefined;
    return {
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(sample, null, 2),
    };
  } catch {
    return undefined;
  }
}

export interface DeployActorResult {
  actorId: string;
  username: string;
  slug: string;
  createdNew: boolean;
  versionNumber: string;
  filesUploadedCount: number;
  buildId: string;
  buildNumber?: string;
  buildStatus: string;
  consoleUrl: string;
  storePreviewUrl: string;
  mcpUrl: string;
}

/**
 * Deploys an Actor directly to Apify Cloud via REST API v2 (`SOURCE_FILES`) and triggers a Docker build.
 */
export async function deployActorToApifyCloud(params: {
  token: string;
  username: string;
  slug: string;
  actorDir: string;
  title: string;
  description: string;
  seoTitle?: string;
  seoDescription?: string;
  categories?: string[];
  syncMetadata?: boolean;
  proxyUrl?: string;
}): Promise<DeployActorResult> {
  const { token, username, slug, actorDir, title, description, proxyUrl } = params;
  const seoTitle = params.seoTitle ? params.seoTitle.trim().slice(0, 60) : undefined;
  const seoDescription = params.seoDescription
    ? params.seoDescription.trim().slice(0, 160)
    : undefined;

  const sourceFiles = await collectActorSourceFiles(actorDir);
  const exampleRunInput = await buildExampleRunInputFromSchema(actorDir);
  const actorJsonRaw = await fs.readFile(path.join(actorDir, '.actor', 'actor.json'), 'utf8');
  const actorJson = JSON.parse(actorJsonRaw) as { version?: string; buildTag?: string };
  const versionNumber = actorJson.version || '1.0';
  const buildTag = actorJson.buildTag || 'latest';

  const versionSpec = {
    versionNumber,
    sourceType: 'SOURCE_FILES',
    buildTag,
    sourceFiles,
  };

  // Check if Actor already exists under this account (`username~slug`)
  const lookup = await apifyApiRequest<{ data?: { id: string } }>({
    method: 'GET',
    endpoint: `/acts/${encodeURIComponent(`${username}~${slug}`)}`,
    token,
    proxyUrl,
  });

  let actorId: string;
  let createdNew = false;

  if (lookup.statusCode === 404) {
    createdNew = true;
    const createRes = await apifyApiRequest<{
      data?: { id: string };
      error?: { message?: string };
    }>({
      method: 'POST',
      endpoint: '/acts',
      token,
      proxyUrl,
      json: {
        name: slug,
        title,
        description,
        ...(seoTitle ? { seoTitle } : {}),
        ...(seoDescription ? { seoDescription } : {}),
        ...(params.categories?.length ? { categories: params.categories } : {}),
        ...(exampleRunInput ? { exampleRunInput } : {}),
        defaultRunOptions: {
          build: buildTag,
          timeoutSecs: 300,
          memoryMbytes: 256,
        },
        versions: [versionSpec],
      },
    });

    if ((createRes.statusCode !== 201 && createRes.statusCode !== 200) || !createRes.data?.data?.id) {
      throw new Error(
        createRes.data?.error?.message || `创建云端 Actor 失败 (HTTP ${createRes.statusCode}: ${createRes.text.slice(0, 200)})`,
      );
    }
    actorId = createRes.data.data.id;
  } else if (lookup.statusCode === 200 && lookup.data?.data?.id) {
    actorId = lookup.data.data.id;
    const encodedActorId = encodeURIComponent(actorId);

    // Preserve existing cloud Store metadata (pictureUrl, categories, pricingInfos, isPublic, custom SEO)
    // unless syncMetadata is explicitly requested.
    if (params.syncMetadata) {
      const update = await apifyApiRequest<{ error?: { message?: string } }>({
        method: 'PUT',
        endpoint: `/acts/${encodedActorId}`,
        token,
        proxyUrl,
        json: {
          title,
          description,
          ...(seoTitle ? { seoTitle } : {}),
          ...(seoDescription ? { seoDescription } : {}),
          ...(params.categories?.length ? { categories: params.categories } : {}),
          ...(exampleRunInput ? { exampleRunInput } : {}),
        },
      });

      if (update.statusCode < 200 || update.statusCode >= 300) {
        throw new Error(update.data?.error?.message || `更新云端 Actor 信息失败 (HTTP ${update.statusCode})`);
      }
    }

    const verCheck = await apifyApiRequest<{ data?: { envVars?: unknown[] } }>({
      method: 'GET',
      endpoint: `/acts/${encodedActorId}/versions/${encodeURIComponent(versionNumber)}`,
      token,
      proxyUrl,
    });

    if (verCheck.statusCode !== 200 && verCheck.statusCode !== 404) {
      throw new Error(`查询云端源码版本失败 (HTTP ${verCheck.statusCode})`);
    }
    const existingEnvVars = verCheck.data?.data?.envVars;
    const versionPayload = Array.isArray(existingEnvVars)
      ? { ...versionSpec, envVars: existingEnvVars }
      : versionSpec;

    const verRes =
      verCheck.statusCode === 200
        ? await apifyApiRequest<{ error?: { message?: string } }>({
            method: 'PUT',
            endpoint: `/acts/${encodedActorId}/versions/${encodeURIComponent(versionNumber)}`,
            token,
            proxyUrl,
            json: versionPayload,
          })
        : await apifyApiRequest<{ error?: { message?: string } }>({
            method: 'POST',
            endpoint: `/acts/${encodedActorId}/versions`,
            token,
            proxyUrl,
            json: versionPayload,
          });

    if (verRes.statusCode !== 200 && verRes.statusCode !== 201) {
      throw new Error(
        verRes.data?.error?.message || `更新云端源码版本失败 (HTTP ${verRes.statusCode})`,
      );
    }
  } else {
    throw new Error(`查询云端 Actor 状态失败 (HTTP ${lookup.statusCode})`);
  }

  // Trigger Cloud Docker Build
  const buildRes = await apifyApiRequest<{
    data?: { id: string; buildNumber?: string; status: string };
    error?: { message?: string };
  }>({
    method: 'POST',
    endpoint: `/acts/${encodeURIComponent(actorId)}/builds`,
    token,
    proxyUrl,
    searchParams: {
      version: versionNumber,
      tag: buildTag,
      useCache: true,
    },
  });

  if ((buildRes.statusCode !== 201 && buildRes.statusCode !== 200) || !buildRes.data?.data?.id) {
    throw new Error(
      buildRes.data?.error?.message || `触发云端 Docker 构建失败 (HTTP ${buildRes.statusCode})`,
    );
  }

  const buildData = buildRes.data.data;

  return {
    actorId,
    username,
    slug,
    createdNew,
    versionNumber,
    filesUploadedCount: sourceFiles.length,
    buildId: buildData.id,
    buildNumber: buildData.buildNumber,
    buildStatus: buildData.status,
    consoleUrl: `https://console.apify.com/actors/${actorId}`,
    storePreviewUrl: `https://apify.com/${username}/${slug}`,
    mcpUrl: `https://${username.replace(/_/g, '-')}--${slug}.apify.actor/mcp`,
  };
}

export async function getCloudBuildStatusAndLog(params: {
  token: string;
  buildId: string;
  proxyUrl?: string;
}): Promise<{
  buildId: string;
  status: string;
  buildNumber?: string;
  startedAt?: string;
  finishedAt?: string;
  logTail: string;
}> {
  const { token, buildId, proxyUrl } = params;
  const [buildRes, logRes] = await Promise.all([
    apifyApiRequest<{ data?: Record<string, any> }>({
      method: 'GET',
      endpoint: `/actor-builds/${encodeURIComponent(buildId)}`,
      token,
      proxyUrl,
    }),
    apifyApiRequest({
      method: 'GET',
      endpoint: `/logs/${encodeURIComponent(buildId)}`,
      token,
      proxyUrl,
      expectText: true,
    }).catch(() => ({ statusCode: 200, text: '' })),
  ]);

  const b = buildRes.data?.data;
  if (buildRes.statusCode !== 200 || !b?.status) {
    throw new Error(`读取云端构建状态失败 (HTTP ${buildRes.statusCode})`);
  }
  const fullLog = logRes.statusCode === 200 ? logRes.text : '';
  const logTail = fullLog.length > 6000 ? `...\n${fullLog.slice(-6000)}` : fullLog;

  return {
    buildId,
    status: String(b.status ?? 'UNKNOWN'),
    buildNumber: b.buildNumber ? String(b.buildNumber) : undefined,
    startedAt: b.startedAt ? String(b.startedAt) : undefined,
    finishedAt: b.finishedAt ? String(b.finishedAt) : undefined,
    logTail,
  };
}
