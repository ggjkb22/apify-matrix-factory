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

const INNERTUBE_CLIENT = (hl: string, gl: string) => ({
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250201.00.00',
    hl,
    gl: gl.toUpperCase(),
  },
});

export function extractVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = url.hostname.replace(/^(?:www\.|m\.)/, '');
    const [kind, id] = url.pathname.split('/').filter(Boolean);
    let candidate: string | undefined | null;
    if (host === 'youtu.be') candidate = kind;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      candidate = kind === 'watch' ? url.searchParams.get('v') : /^(?:shorts|embed|live|v)$/.test(kind ?? '') ? id : null;
    }
    return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function readRunsText(node: any): string {
  if (!node) return '';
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

    const replyRaw = cep?.toolbar?.replyCount ?? cep?.properties?.replyLevel ?? '0';
    const replyCount = parseInt(String(replyRaw).replace(/[^\d]/g, ''), 10) || 0;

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
  params: { query: string; maxVideos: number; country: string; language: string },
): Promise<YoutubeSearchVideoRecord[]> {
  const collected: YoutubeSearchVideoRecord[] = [];
  const seenIds = new Set<string>();
  let continuation: string | null = null;

  for (let page = 0; page < 12; page++) {
    if (collected.length >= params.maxVideos) break;
    const body = continuation
      ? { context: INNERTUBE_CLIENT(params.language, params.country), continuation }
      : { context: INNERTUBE_CLIENT(params.language, params.country), query: params.query };

    const res = await http.postJson('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', body, {
      http2: false,
      maxRetries: 2,
    });
    if (res.statusCode !== 200 || !res.data) break;

    const parsed = parseYoutubeSearchResponse(res.data, params.query);
    if (parsed.videos.length === 0) break;

    for (const v of parsed.videos) {
      if (collected.length >= params.maxVideos) break;
      if (seenIds.has(v.videoId)) continue;
      seenIds.add(v.videoId);
      collected.push(v);
    }

    if (!parsed.continuationToken) break;
    continuation = parsed.continuationToken;
  }

  return collected;
}

export async function fetchYoutubeVideoComments(
  http: HttpEngine,
  params: { videoId: string; maxComments: number; country: string; language: string },
): Promise<YoutubeCommentRecord[]> {
  const initialRes = await http.postJson(
    'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
    {
      context: INNERTUBE_CLIENT(params.language, params.country),
      videoId: params.videoId,
    },
    { http2: false, maxRetries: 2 },
  );
  if (initialRes.statusCode !== 200 || !initialRes.data) return [];

  let token = extractCommentPanelToken(initialRes.data);
  if (!token) return [];

  const collected: YoutubeCommentRecord[] = [];
  const seenIds = new Set<string>();

  for (let page = 0; page < 25 && token; page++) {
    if (collected.length >= params.maxComments) break;
    const res = await http.postJson(
      'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
      {
        context: INNERTUBE_CLIENT(params.language, params.country),
        continuation: token,
      },
      { http2: false, maxRetries: 2 },
    );
    if (res.statusCode !== 200 || !res.data) break;

    const parsed = parseYoutubeCommentsResponse(res.data, params.videoId);
    if (parsed.comments.length === 0) break;

    for (const c of parsed.comments) {
      if (collected.length >= params.maxComments) break;
      if (seenIds.has(c.commentId)) continue;
      seenIds.add(c.commentId);
      collected.push(c);
    }

    token = parsed.nextToken;
  }

  return collected;
}
