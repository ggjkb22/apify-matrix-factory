import type { HttpEngine } from '@factory/actor-core';

export interface YouTubeChannelProfileRecord {
  [key: string]: unknown;
  recordType: 'channel';
  channelId: string;
  channelTitle: string;
  title: string;
  handle: string | null;
  description: string;
  subscriberCountText: string | null;
  videoCountText: string | null;
  avatarUrl: string | null;
  rssUrl: string | null;
  url: string;
  businessEmails: string[];
  externalLinks: string[];
  keywords: string | null;
  scrapedAt: string;
}

export interface YouTubeChannelVideoRecord {
  [key: string]: unknown;
  recordType: 'video';
  channelId: string;
  channelTitle: string;
  handle: string | null;
  videoId: string;
  title: string;
  isShort: boolean;
  viewsText: string | null;
  viewsCountApprox: number | null;
  durationText: string | null;
  publishedTimeText: string | null;
  thumbnailUrl: string | null;
  url: string;
  scrapedAt: string;
}

const YT_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250201.00.00',
    hl: 'en',
    gl: 'US',
  },
};

const VIDEOS_TAB_PARAMS = 'EgZ2aWRlb3PyBgQKAjoA';
const SHORTS_TAB_PARAMS = 'EgZzaG9ydHPyBgUKA5oBAA==';

const NON_CHANNEL_YT_SEGMENTS = new Set([
  'watch',
  'shorts',
  'playlist',
  'feed',
  'results',
  'embed',
  'live',
  'clip',
  'hashtag',
]);

export function normalizeChannelInput(raw: string): { browseId?: string; resolveUrl?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^UC[a-zA-Z0-9_-]{20,26}$/.test(trimmed)) {
    return { browseId: trimmed };
  }

  const ucFromUrl = trimmed.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,26})(?:[/?#]|$)/);
  if (ucFromUrl?.[1]) {
    return { browseId: ucFromUrl[1] };
  }

  if (trimmed.startsWith('@')) {
    const handleOnly = trimmed.split(/[/?#]/)[0] ?? trimmed;
    if (/^@[\p{L}\p{N}\p{M}._-]{2,60}$/u.test(handleOnly)) {
      return { resolveUrl: `https://www.youtube.com/${handleOnly}` };
    }
    return null;
  }

  if (/^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\//i.test(trimmed)) {
    try {
      const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
      u.hostname = 'www.youtube.com';
      const rawSegments = u.pathname.split('/').filter(Boolean);
      if (rawSegments.length === 0) return null;
      const firstSeg = rawSegments[0]!.toLowerCase();
      if (NON_CHANNEL_YT_SEGMENTS.has(firstSeg)) return null;

      u.search = '';
      u.hash = '';
      // Strip trailing /videos, /shorts, /about, /streams only when appearing as a channel sub-tab
      let cleanPath = u.pathname.replace(/\/+$/, '');
      if (rawSegments.length >= 2) {
        cleanPath = cleanPath.replace(
          /\/(?:videos|shorts|streams|playlists|community|about|featured|releases|podcasts)(?:\/.*)?$/i,
          '',
        );
      }
      if (!cleanPath || cleanPath === '/') return null;
      u.pathname = cleanPath;
      return { resolveUrl: u.toString() };
    } catch {
      return null;
    }
  }

  if (/^[\p{L}\p{N}\p{M}._-]{2,60}$/u.test(trimmed)) {
    return { resolveUrl: `https://www.youtube.com/@${trimmed}` };
  }

  return null;
}

export function parseCompactViewCount(text?: string | null): number | null {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([KMB])?(?![a-zA-Z])/i);
  if (!m?.[1]) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = (m[2] ?? '').toUpperCase();
  const mult = suffix === 'B' ? 1_000_000_000 : suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1;
  return Math.round(base * mult);
}

function extractEmailsFromText(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\b[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{2,190}\.[a-zA-Z]{2,12}\b/g)) {
    if (m[0]) found.add(m[0].toLowerCase());
  }
  return Array.from(found);
}

function extractUrlsFromText(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
    if (m[0]) found.add(m[0].replace(/[.,;!?]+$/, ''));
  }
  return Array.from(found).slice(0, 20);
}

function textFromRuns(obj: any): string {
  if (!obj) return '';
  if (typeof obj === 'string') return obj.trim();
  if (typeof obj.content === 'string') return obj.content.trim();
  if (typeof obj.simpleText === 'string') return obj.simpleText.trim();
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((r: any) => String(r?.text ?? '')).join('').trim();
  }
  return '';
}

export function parseChannelProfileFromBrowse(
  payload: any,
  fallbackChannelId: string,
): YouTubeChannelProfileRecord | null {
  const meta = payload?.metadata?.channelMetadataRenderer;
  const headerVm = payload?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel;
  const legacyHeader = payload?.header?.c4TabbedHeaderRenderer;

  const channelId = String(meta?.externalId ?? legacyHeader?.channelId ?? fallbackChannelId).trim();
  const channelTitle = String(
    meta?.title ?? headerVm?.title?.dynamicTextViewModel?.text?.content ?? legacyHeader?.title ?? '',
  ).trim();
  if (!channelId || !channelTitle) return null;

  const description = String(meta?.description ?? '').trim();
  let handle: string | null = null;
  let subscriberCountText: string | null = null;
  let videoCountText: string | null = null;

  const rows = headerVm?.metadata?.contentMetadataViewModel?.metadataRows ?? [];
  for (const row of rows) {
    for (const part of row?.metadataParts ?? []) {
      const txt = textFromRuns(part?.text);
      if (!txt) continue;
      if (txt.startsWith('@') && !handle) handle = txt;
      else if (/subscriber/i.test(txt) && !subscriberCountText) subscriberCountText = txt;
      else if (/video/i.test(txt) && !videoCountText) videoCountText = txt;
    }
  }

  if (!handle && typeof meta?.vanityChannelUrl === 'string') {
    const hm = meta.vanityChannelUrl.match(/\/(@[^/?#]+)/);
    if (hm?.[1]) handle = hm[1];
  }
  if (!subscriberCountText && legacyHeader?.subscriberCountText) {
    subscriberCountText = textFromRuns(legacyHeader.subscriberCountText) || null;
  }
  if (!videoCountText && legacyHeader?.videosCountText) {
    videoCountText = textFromRuns(legacyHeader.videosCountText) || null;
  }

  const avatarUrl =
    meta?.avatar?.thumbnails?.slice(-1)?.[0]?.url ??
    headerVm?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources?.slice(-1)?.[0]?.url ??
    null;

  const channelUrl =
    typeof meta?.vanityChannelUrl === 'string' && meta.vanityChannelUrl.startsWith('http')
      ? meta.vanityChannelUrl
      : typeof meta?.channelUrl === 'string'
        ? meta.channelUrl
        : `https://www.youtube.com/channel/${channelId}`;

  return {
    recordType: 'channel',
    channelId,
    channelTitle,
    title: channelTitle,
    handle,
    description,
    subscriberCountText,
    videoCountText,
    avatarUrl,
    rssUrl: typeof meta?.rssUrl === 'string' ? meta.rssUrl : `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    url: channelUrl,
    businessEmails: extractEmailsFromText(description),
    externalLinks: extractUrlsFromText(description),
    keywords: typeof meta?.keywords === 'string' ? meta.keywords : null,
    scrapedAt: new Date().toISOString(),
  };
}

export function parseChannelItemsFromGrid(
  items: any[],
  context: { channelId: string; channelTitle: string; handle: string | null; defaultShort: boolean },
): { videos: YouTubeChannelVideoRecord[]; continuationToken: string | null } {
  const videos: YouTubeChannelVideoRecord[] = [];
  let continuationToken: string | null = null;
  const nowIso = new Date().toISOString();

  for (const entry of items) {
    const cont =
      entry?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (typeof cont === 'string' && cont.length > 0) {
      continuationToken = cont;
      continue;
    }

    const content = entry?.richItemRenderer?.content ?? entry;

    // 1. Modern YouTube lockupViewModel (2025/2026 long-form videos)
    if (content?.lockupViewModel) {
      const lv = content.lockupViewModel;
      const videoId = String(lv.contentId ?? '').trim();
      const title = textFromRuns(lv.metadata?.lockupMetadataViewModel?.title);
      if (!videoId || !title) continue;

      let viewsText: string | null = null;
      let publishedTimeText: string | null = null;
      const rows = lv.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows ?? [];
      for (const row of rows) {
        for (const part of row?.metadataParts ?? []) {
          const txt = textFromRuns(part?.text);
          if (!txt) continue;
          if (/views?|watching/i.test(txt) && !viewsText) viewsText = txt;
          else if (/ago|streamed|premiered/i.test(txt) && !publishedTimeText) publishedTimeText = txt;
        }
      }

      let durationText: string | null = null;
      for (const overlay of lv.contentImage?.thumbnailViewModel?.overlays ?? []) {
        const badgeTxt = overlay?.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text;
        if (typeof badgeTxt === 'string' && badgeTxt.trim()) {
          durationText = badgeTxt.trim();
          break;
        }
      }

      const sources = lv.contentImage?.thumbnailViewModel?.image?.sources ?? [];
      const thumbnailUrl = sources.slice(-1)?.[0]?.url ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      videos.push({
        recordType: 'video',
        channelId: context.channelId,
        channelTitle: context.channelTitle,
        handle: context.handle,
        videoId,
        title,
        isShort: context.defaultShort,
        viewsText,
        viewsCountApprox: parseCompactViewCount(viewsText),
        durationText,
        publishedTimeText,
        thumbnailUrl,
        url: context.defaultShort
          ? `https://www.youtube.com/shorts/${videoId}`
          : `https://www.youtube.com/watch?v=${videoId}`,
        scrapedAt: nowIso,
      });
      continue;
    }

    // 2. Modern YouTube shortsLockupViewModel (Shorts tab)
    if (content?.shortsLockupViewModel) {
      const sv = content.shortsLockupViewModel;
      const videoId = String(
        sv?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ??
          String(sv?.entityId ?? '').replace(/^shorts-shelf-item-/, ''),
      ).trim();
      let title = textFromRuns(sv?.overlayMetadata?.primaryText);
      let viewsText = textFromRuns(sv?.overlayMetadata?.secondaryText) || null;
      if (!title && typeof sv?.accessibilityText === 'string') {
        const parts = sv.accessibilityText
          .replace(/\s*-\s*play Short$/i, '')
          .split(/,\s*(?=(?:[\d.,]+\s*[KMB]?\s+|No\s+)views?\b)/i);
        title = (parts[0] ?? '').trim();
        if (!viewsText && parts[1]) viewsText = parts[1].trim();
      }
      if (!videoId || !title) continue;

      const thumbs =
        sv?.onTap?.innertubeCommand?.reelWatchEndpoint?.thumbnail?.thumbnails ??
        sv?.thumbnail?.sources ??
        sv?.thumbnailViewModel?.thumbnailViewModel?.image?.sources ??
        [];
      const thumbnailUrl = thumbs.slice(-1)?.[0]?.url ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      videos.push({
        recordType: 'video',
        channelId: context.channelId,
        channelTitle: context.channelTitle,
        handle: context.handle,
        videoId,
        title,
        isShort: true,
        viewsText,
        viewsCountApprox: parseCompactViewCount(viewsText),
        durationText: 'SHORT',
        publishedTimeText: null,
        thumbnailUrl,
        url: `https://www.youtube.com/shorts/${videoId}`,
        scrapedAt: nowIso,
      });
      continue;
    }

    // 3. Legacy videoRenderer fallback
    if (content?.videoRenderer) {
      const vr = content.videoRenderer;
      const videoId = String(vr.videoId ?? '').trim();
      const title = textFromRuns(vr.title);
      if (!videoId || !title) continue;
      const viewsText = textFromRuns(vr.viewCountText) || textFromRuns(vr.shortViewCountText) || null;
      videos.push({
        recordType: 'video',
        channelId: context.channelId,
        channelTitle: context.channelTitle,
        handle: context.handle,
        videoId,
        title,
        isShort: context.defaultShort,
        viewsText,
        viewsCountApprox: parseCompactViewCount(viewsText),
        durationText: textFromRuns(vr.lengthText) || null,
        publishedTimeText: textFromRuns(vr.publishedTimeText) || null,
        thumbnailUrl: vr.thumbnail?.thumbnails?.slice(-1)?.[0]?.url ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        url: context.defaultShort
          ? `https://www.youtube.com/shorts/${videoId}`
          : `https://www.youtube.com/watch?v=${videoId}`,
        scrapedAt: nowIso,
      });
    }
  }

  return { videos, continuationToken };
}

async function innertubePost(http: HttpEngine, path: string, body: Record<string, unknown>) {
  const res = await http.postJson<any>(`https://www.youtube.com/youtubei/v1/${path}?prettyPrint=false`, body, {
    http2: false,
    useBrowserHeaders: false,
    headers: {
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/',
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    timeoutMs: 15_000,
    maxRetries: 2,
  });
  if (res.statusCode === 200) return res.data;
  if (res.statusCode === 403 || res.statusCode === 429 || res.statusCode >= 500) {
    throw new Error(`YouTube InnerTube ${path} returned HTTP ${res.statusCode}`);
  }
  return null;
}

export async function resolveChannelBrowseId(http: HttpEngine, rawInput: string): Promise<string | null> {
  const norm = normalizeChannelInput(rawInput);
  if (!norm) return null;
  if (norm.browseId) return norm.browseId;

  const data = await innertubePost(http, 'navigation/resolve_url', {
    context: YT_CONTEXT,
    url: norm.resolveUrl,
  });
  const browseId = data?.endpoint?.browseEndpoint?.browseId;
  return typeof browseId === 'string' && browseId.startsWith('UC') ? browseId : null;
}

export function extractSelectedTabGridItems(payload: any, expectedTab: 'videos' | 'shorts' = 'videos'): any[] {
  const tabs = payload?.contents?.twoColumnBrowseResultsRenderer?.tabs ?? [];
  if (!Array.isArray(tabs) || tabs.length === 0) return [];
  const selected = tabs.find((t: any) => t?.tabRenderer?.selected) ?? (expectedTab === 'videos' ? tabs[0] : undefined);
  const tr = selected?.tabRenderer;
  if (!tr) return [];

  const tabUrl = String(tr?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? '').trim();
  const tabTitle = String(tr?.title ?? '').trim();
  if (tabUrl || tabTitle) {
    const matchesExpected =
      expectedTab === 'shorts'
        ? /\/shorts(?:\b|\/|$)/i.test(tabUrl) || /^shorts$/i.test(tabTitle)
        : /\/videos(?:\b|\/|$)/i.test(tabUrl) || /^videos$/i.test(tabTitle);
    if (!matchesExpected) return [];
  }

  return tr?.content?.richGridRenderer?.contents ?? [];
}

function extractContinuationItems(payload: any): any[] {
  const actions = [
    ...(payload?.onResponseReceivedActions ?? []),
    ...(payload?.onResponseReceivedEndpoints ?? []),
  ];
  const collected: any[] = [];
  for (const act of actions) {
    const items =
      act?.appendContinuationItemsAction?.continuationItems ??
      act?.reloadContinuationItemsCommand?.continuationItems ??
      [];
    collected.push(...items);
  }
  return collected;
}

export async function scrapeYouTubeChannel(
  http: HttpEngine,
  params: {
    channelInput: string;
    includeChannelProfile: boolean;
    includeVideos: boolean;
    maxVideos: number;
    includeShorts: boolean;
    maxShorts: number;
    maxCombinedMedia?: number;
    shouldStop?: () => boolean;
  },
): Promise<{
  profile: YouTubeChannelProfileRecord | null;
  videos: YouTubeChannelVideoRecord[];
  shorts: YouTubeChannelVideoRecord[];
}> {
  if (params.shouldStop?.()) return { profile: null, videos: [], shorts: [] };
  const browseId = await resolveChannelBrowseId(http, params.channelInput);
  if (!browseId) {
    return { profile: null, videos: [], shorts: [] };
  }

  const firstPayload = await innertubePost(http, 'browse', {
    context: YT_CONTEXT,
    browseId,
    params: VIDEOS_TAB_PARAMS,
  });
  if (!firstPayload) {
    return { profile: null, videos: [], shorts: [] };
  }

  const profile = parseChannelProfileFromBrowse(firstPayload, browseId);
  const channelTitle = profile?.channelTitle ?? browseId;
  const handle = profile?.handle ?? null;

  const combinedCap = params.maxCombinedMedia ?? Infinity;
  const videosLimit = Math.min(params.maxVideos, combinedCap);

  const videos: YouTubeChannelVideoRecord[] = [];
  const seenVideoIds = new Set<string>();

  if (params.includeVideos && videosLimit > 0 && !params.shouldStop?.()) {
    let parsed = parseChannelItemsFromGrid(extractSelectedTabGridItems(firstPayload, 'videos'), {
      channelId: browseId,
      channelTitle,
      handle,
      defaultShort: false,
    });
    for (const v of parsed.videos) {
      if (videos.length >= videosLimit) break;
      if (seenVideoIds.has(v.videoId)) continue;
      seenVideoIds.add(v.videoId);
      videos.push(v);
    }

    let token = parsed.continuationToken;
    const seenVideoTokens = new Set<string>();
    const maxVideoPages = Math.min(30, Math.ceil(videosLimit / 20) + 2);
    for (let page = 0; page < maxVideoPages && token && videos.length < videosLimit; page++) {
      if (params.shouldStop?.() || seenVideoTokens.has(token)) break;
      seenVideoTokens.add(token);
      const nextData = await innertubePost(http, 'browse', {
        context: YT_CONTEXT,
        continuation: token,
      });
      if (!nextData) break;
      parsed = parseChannelItemsFromGrid(extractContinuationItems(nextData), {
        channelId: browseId,
        channelTitle,
        handle,
        defaultShort: false,
      });
      if (parsed.videos.length === 0) break;
      let addedOnPage = 0;
      for (const v of parsed.videos) {
        if (videos.length >= videosLimit) break;
        if (seenVideoIds.has(v.videoId)) continue;
        seenVideoIds.add(v.videoId);
        addedOnPage += 1;
        videos.push(v);
      }
      if (addedOnPage === 0) break;
      token = parsed.continuationToken;
    }
  }

  const shortsLimit = Math.min(params.maxShorts, Math.max(0, combinedCap - videos.length));
  const shorts: YouTubeChannelVideoRecord[] = [];
  if (params.includeShorts && shortsLimit > 0 && !params.shouldStop?.()) {
    const shortsPayload = await innertubePost(http, 'browse', {
      context: YT_CONTEXT,
      browseId,
      params: SHORTS_TAB_PARAMS,
    });
    if (shortsPayload) {
      let parsed = parseChannelItemsFromGrid(extractSelectedTabGridItems(shortsPayload, 'shorts'), {
        channelId: browseId,
        channelTitle,
        handle,
        defaultShort: true,
      });
      for (const s of parsed.videos) {
        if (shorts.length >= shortsLimit) break;
        if (seenVideoIds.has(s.videoId)) continue;
        seenVideoIds.add(s.videoId);
        shorts.push(s);
      }
      let token = parsed.continuationToken;
      const seenShortsTokens = new Set<string>();
      const maxShortsPages = Math.min(20, Math.ceil(shortsLimit / 20) + 2);
      for (let page = 0; page < maxShortsPages && token && shorts.length < shortsLimit; page++) {
        if (params.shouldStop?.() || seenShortsTokens.has(token)) break;
        seenShortsTokens.add(token);
        const nextData = await innertubePost(http, 'browse', {
          context: YT_CONTEXT,
          continuation: token,
        });
        if (!nextData) break;
        parsed = parseChannelItemsFromGrid(extractContinuationItems(nextData), {
          channelId: browseId,
          channelTitle,
          handle,
          defaultShort: true,
        });
        if (parsed.videos.length === 0) break;
        let addedOnPage = 0;
        for (const s of parsed.videos) {
          if (shorts.length >= shortsLimit) break;
          if (seenVideoIds.has(s.videoId)) continue;
          seenVideoIds.add(s.videoId);
          addedOnPage += 1;
          shorts.push(s);
        }
        if (addedOnPage === 0) break;
        token = parsed.continuationToken;
      }
    }
  }

  return {
    profile: params.includeChannelProfile ? profile : null,
    videos,
    shorts,
  };
}
