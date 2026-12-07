import type { HttpEngine } from '@factory/actor-core';

export interface YoutubeSearchVideoRecord {
  [key: string]: unknown;
  recordType: 'video';
  query: string;
  videoId: string;
  title: string;
  channelName: string;
  channelId: string | null;
  channelUrl: string | null;
  viewCountText: string | null;
  publishedTimeText: string | null;
  durationText: string | null;
  descriptionSnippet: string | null;
  thumbnailUrl: string | null;
  videoUrl: string;
  scrapedAt: string;
}

export interface YoutubeCommentRecord {
  [key: string]: unknown;
  recordType: 'comment';
  videoId: string;
  commentId: string;
  channelName: string;
  authorChannelId: string | null;
  text: string;
  publishedTimeText: string | null;
  likeCountText: string | null;
  replyCount: number;
  videoUrl: string;
  scrapedAt: string;
}

const INNERTUBE_CLIENT = (hl = 'en', gl = 'US') => ({
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250201.00.00',
    hl: hl || 'en',
    gl: (gl || 'US').toUpperCase(),
  },
});

const YT_WEB_HEADERS = {
  origin: 'https://www.youtube.com',
  referer: 'https://www.youtube.com/',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export function extractVideoIdFromUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /^[A-Za-z0-9_-]{11}$/.test(trimmed)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^(?:www\.|m\.)/i, '').toLowerCase();
    const [kind, id] = url.pathname.split('/').filter(Boolean);
    let candidate: string | undefined | null;
    if (host === 'youtu.be') candidate = kind;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
      candidate = kind === 'watch' ? url.searchParams.get('v') : /^(?:shorts|embed|live|v)$/i.test(kind ?? '') ? id : null;
    }
    return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export function extractVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  return extractVideoIdFromUrl(trimmed);
}

function parseCompactCount(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const m = raw.replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i);
  if (!m?.[1]) return 0;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return 0;
  const suffix = (m[2] ?? '').toUpperCase();
  const mult = suffix === 'B' ? 1_000_000_000 : suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1;
  return Math.round(base * mult);
}

function readRunsText(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node.trim();
  if (typeof node.content === 'string') return node.content.trim();
  if (typeof node.simpleText === 'string') return node.simpleText.trim();
  if (Array.isArray(node.runs)) {
    return node.runs.map((r: any) => String(r?.text ?? '')).join('').trim();
  }
  return '';
}

export function parseYoutubeSearchResponse(
  payload: unknown,
  query: string,
): { videos: YoutubeSearchVideoRecord[]; continuationToken: string | null } {
  const data = payload as Record<string, any>;
  const videos: YoutubeSearchVideoRecord[] = [];
  let continuationToken: string | null = null;
  const nowIso = new Date().toISOString();

  const collectContainers = (): any[] => {
    const firstPage =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (Array.isArray(firstPage)) return firstPage;

    const appended = data?.onResponseReceivedCommands?.[0]?.appendContinuationItemsAction?.continuationItems;
    if (Array.isArray(appended)) return appended;
    return [];
  };

  for (const section of collectContainers()) {
    if (section?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token) {
      continuationToken = String(
        section.continuationItemRenderer.continuationEndpoint.continuationCommand.token,
      );
      continue;
    }

    const items = Array.isArray(section?.itemSectionRenderer?.contents)
      ? section.itemSectionRenderer.contents
      : [];
    for (const entry of items) {
      if (entry?.lockupViewModel && !entry?.videoRenderer) {
        const lv = entry.lockupViewModel;
        const videoId = typeof lv.contentId === 'string' ? lv.contentId.trim() : '';
        const title = readRunsText(lv.metadata?.lockupMetadataViewModel?.title);
        if (!videoId || !title) continue;
        let channelName = 'Unknown';
        let viewCountText: string | null = null;
        let publishedTimeText: string | null = null;
        for (const row of lv.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows ?? []) {
          for (const part of row?.metadataParts ?? []) {
            const txt = readRunsText(part?.text);
            if (!txt) continue;
            if (/views?|watching/i.test(txt) && !viewCountText) viewCountText = txt;
            else if (/ago|streamed|premiered/i.test(txt) && !publishedTimeText) publishedTimeText = txt;
            else if (channelName === 'Unknown') channelName = txt;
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
          query,
          videoId,
          title,
          channelName,
          channelId: null,
          channelUrl: null,
          viewCountText,
          publishedTimeText,
          durationText,
          descriptionSnippet: null,
          thumbnailUrl,
          videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
          scrapedAt: nowIso,
        });
        continue;
      }

      const vr = entry?.videoRenderer;
      if (!vr || typeof vr.videoId !== 'string') continue;

      const videoId = vr.videoId.trim();
      const title = readRunsText(vr.title);
      if (!videoId || !title) continue;

      const ownerRun = vr.ownerText?.runs?.[0] ?? vr.longBylineText?.runs?.[0];
      const channelName = readRunsText(vr.ownerText) || readRunsText(vr.longBylineText) || 'Unknown';
      const browseId = ownerRun?.navigationEndpoint?.browseEndpoint?.browseId ?? null;
      const canonicalPath = ownerRun?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ?? null;
      const channelUrl = canonicalPath
        ? `https://www.youtube.com${canonicalPath}`
        : browseId
          ? `https://www.youtube.com/channel/${browseId}`
          : null;

      const thumbs = Array.isArray(vr.thumbnail?.thumbnails) ? vr.thumbnail.thumbnails : [];
      const thumbnailUrl =
        thumbs.length > 0 && typeof thumbs[thumbs.length - 1]?.url === 'string'
          ? thumbs[thumbs.length - 1].url
          : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      const snippetRuns = vr.detailedMetadataSnippets?.[0]?.snippetText ?? vr.descriptionSnippet;
      const descriptionSnippet = readRunsText(snippetRuns) || null;

      videos.push({
        recordType: 'video',
        query,
        videoId,
        title,
        channelName,
        channelId: typeof browseId === 'string' ? browseId : null,
        channelUrl,
        viewCountText: readRunsText(vr.viewCountText) || null,
        publishedTimeText: readRunsText(vr.publishedTimeText) || null,
        durationText: readRunsText(vr.lengthText) || null,
        descriptionSnippet,
        thumbnailUrl,
        videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
        scrapedAt: nowIso,
      });
    }
  }

  return { videos, continuationToken };
}

export function extractCommentPanelToken(nextPayload: unknown): string | null {
  const panels = (nextPayload as Record<string, any>)?.engagementPanels;
  if (!Array.isArray(panels)) return null;
  for (const p of panels) {
    const str = JSON.stringify(p);
    if (
      str.includes('comment-item-section') ||
      str.includes('engagement-panel-comments-section')
    ) {
      const m = str.match(/"continuationCommand":\{"token":"([^"]+)"/);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

export function parseYoutubeCommentsResponse(
  payload: unknown,
  videoId: string,
): { comments: YoutubeCommentRecord[]; nextToken: string | null } {
  const data = payload as Record<string, any>;
  const mutations = Array.isArray(data?.frameworkUpdates?.entityBatchUpdate?.mutations)
    ? data.frameworkUpdates.entityBatchUpdate.mutations
    : [];
  const nowIso = new Date().toISOString();
  const comments: YoutubeCommentRecord[] = [];

  for (const m of mutations) {
    const cep = m?.payload?.commentEntityPayload;
    if (!cep) continue;
    const commentId = typeof cep?.properties?.commentId === 'string' ? cep.properties.commentId : '';
    const text = typeof cep?.properties?.content?.content === 'string'
      ? cep.properties.content.content.trim()
      : '';
    if (!commentId || !text) continue;

    const replyCount = parseCompactCount(cep?.toolbar?.replyCount);

    comments.push({
      recordType: 'comment',
      videoId,
      commentId,
      channelName: String(cep?.author?.displayName ?? 'YouTube User'),
      authorChannelId: typeof cep?.author?.channelId === 'string' ? cep.author.channelId : null,
      text,
      publishedTimeText:
        typeof cep?.properties?.publishedTime === 'string' ? cep.properties.publishedTime : null,
      likeCountText:
        typeof cep?.toolbar?.likeCountNotliked === 'string'
          ? cep.toolbar.likeCountNotliked.trim() || '0'
          : '0',
      replyCount,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
      scrapedAt: nowIso,
    });
  }

  // Extract next pagination token from onResponseReceivedEndpoints
  let nextToken: string | null = null;
  const endpoints = Array.isArray(data?.onResponseReceivedEndpoints)
    ? data.onResponseReceivedEndpoints
    : [];
  for (const ep of endpoints) {
    const items =
      ep?.reloadContinuationItemsCommand?.continuationItems ??
      ep?.appendContinuationItemsAction?.continuationItems ??
      [];
    for (const item of items) {
      const tok = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      if (typeof tok === 'string' && tok.length > 10) {
        nextToken = tok;
      }
    }
  }

  return { comments, nextToken };
}

export async function searchYoutubeVideos(
  http: HttpEngine,
  params: {
    query: string;
    maxVideos: number;
    country: string;
    language: string;
    shouldStop?: () => boolean;
  },
): Promise<YoutubeSearchVideoRecord[]> {
  const collected: YoutubeSearchVideoRecord[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  let continuation: string | null = null;

  for (let page = 0; page < 12; page++) {
    if (collected.length >= params.maxVideos || params.shouldStop?.()) break;
    const body = continuation
      ? { context: INNERTUBE_CLIENT(params.language, params.country), continuation }
      : { context: INNERTUBE_CLIENT(params.language, params.country), query: params.query };

    const res = await http.postJson('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', body, {
      http2: false,
      useBrowserHeaders: false,
      headers: YT_WEB_HEADERS,
      maxRetries: 2,
    });
    if (res.statusCode !== 200 || !res.data) break;

    const parsed = parseYoutubeSearchResponse(res.data, params.query);
    if (parsed.videos.length === 0) break;

    let addedOnPage = 0;
    for (const v of parsed.videos) {
      if (collected.length >= params.maxVideos) break;
      if (seenIds.has(v.videoId)) continue;
      seenIds.add(v.videoId);
      addedOnPage += 1;
      collected.push(v);
    }

    if (addedOnPage === 0 || !parsed.continuationToken || seenTokens.has(parsed.continuationToken)) break;
    seenTokens.add(parsed.continuationToken);
    continuation = parsed.continuationToken;
  }

  return collected;
}

export async function fetchYoutubeVideoComments(
  http: HttpEngine,
  params: {
    videoId: string;
    maxComments: number;
    country: string;
    language: string;
    shouldStop?: () => boolean;
  },
): Promise<YoutubeCommentRecord[]> {
  if (params.shouldStop?.()) return [];
  const initialRes = await http.postJson<Record<string, any>>(
    'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
    {
      context: INNERTUBE_CLIENT(params.language, params.country),
      videoId: params.videoId,
    },
    {
      http2: false,
      useBrowserHeaders: false,
      headers: YT_WEB_HEADERS,
      maxRetries: 2,
    },
  );
  if (initialRes.statusCode !== 200 || !initialRes.data) return [];

  let token = extractCommentPanelToken(initialRes.data);
  if (!token) return [];

  const collected: YoutubeCommentRecord[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();

  for (let page = 0; page < 25 && token; page++) {
    if (collected.length >= params.maxComments || params.shouldStop?.() || seenTokens.has(token)) break;
    seenTokens.add(token);
    const res = await http.postJson(
      'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
      {
        context: INNERTUBE_CLIENT(params.language, params.country),
        continuation: token,
      },
      {
        http2: false,
        useBrowserHeaders: false,
        headers: YT_WEB_HEADERS,
        maxRetries: 2,
      },
    );
    if (res.statusCode !== 200 || !res.data) break;

    const parsed = parseYoutubeCommentsResponse(res.data, params.videoId);
    if (parsed.comments.length === 0) break;

    let addedOnPage = 0;
    for (const c of parsed.comments) {
      if (collected.length >= params.maxComments) break;
      if (seenIds.has(c.commentId)) continue;
      seenIds.add(c.commentId);
      addedOnPage += 1;
      collected.push(c);
    }
    if (addedOnPage === 0) break;

    token = parsed.nextToken;
  }

  return collected;
}
