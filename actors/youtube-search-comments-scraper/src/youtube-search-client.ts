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
    const withProto = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.startsWith('//')
        ? `https:${trimmed}`
        : `https://${trimmed}`;
    const url = new URL(withProto);
    const host = url.hostname.replace(/^(?:www\.|m\.|gaming\.)/i, '').toLowerCase();
    const [kind, id] = url.pathname.split('/').filter(Boolean);
    let candidate: string | undefined | null;
    if (host === 'youtu.be') candidate = kind;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
      const vParam = url.searchParams.get('v');
      if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) {
        candidate = vParam;
      } else if (kind === 'attribution_link') {
        const inner = url.searchParams.get('u');
        if (inner) {
          const innerUrl = new URL(inner, 'https://www.youtube.com');
          candidate = innerUrl.searchParams.get('v');
        }
      } else if (/^(?:shorts|embed|live|v)$/i.test(kind ?? '')) {
        candidate = id;
      }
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
  const m = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([KMB])?(?![a-zA-Z])/i);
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

    const commands = Array.isArray(data?.onResponseReceivedCommands)
      ? data.onResponseReceivedCommands
      : [];
    const out: any[] = [];
    for (const cmd of commands) {
      const appended = cmd?.appendContinuationItemsAction?.continuationItems;
      if (Array.isArray(appended)) out.push(...appended);
    }
    return out;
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
      : section?.videoRenderer || section?.lockupViewModel
        ? [section]
        : [];
    for (const entry of items) {
      if (entry?.lockupViewModel && !entry?.videoRenderer) {
        const lv = entry.lockupViewModel;
        if (
          typeof lv.contentType === 'string' &&
          lv.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' &&
          lv.contentType !== 'LOCKUP_CONTENT_TYPE_SHORT'
        ) {
          continue;
        }
        const videoId = typeof lv.contentId === 'string' ? lv.contentId.trim() : '';
        const title = readRunsText(lv.metadata?.lockupMetadataViewModel?.title);
        if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !title) continue;
        let channelName = 'Unknown';
        let viewCountText: string | null = null;
        let publishedTimeText: string | null = null;
        const metadataRows = Array.isArray(
          lv.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows,
        )
          ? lv.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows
          : [];
        const VIEW_METRIC_RE =
          /(?:\d[\d.,\s]*[KMB万億]?|\bno\b)\s*(?:views?|watching|回視聴|次观看|次觀看|visualizaciones|vues|Aufrufe|조회|visualizações)/i;
        const TIME_METRIC_RE =
          /(?:\d+\s*(?:second|minute|hour|day|week|month|year)s?\s*ago|\b(?:streamed|premiered|live)\b|前|il y a\s+\d+|vor\s+\d+|hace\s+\d+|há\s+\d+|刚刚|昨天)/i;

        // Row 0 is structurally the channel/byline row; Row 1+ holds view count and publish time metrics.
        for (let rowIdx = 0; rowIdx < metadataRows.length; rowIdx++) {
          const parts = (metadataRows[rowIdx]?.metadataParts ?? [])
            .map((part: any) => readRunsText(part?.text))
            .filter(Boolean) as string[];
          if (parts.length === 0) continue;

          if (rowIdx === 0) {
            const first = parts[0]!;
            if (!VIEW_METRIC_RE.test(first) && !TIME_METRIC_RE.test(first)) {
              channelName = first;
            }
            for (const txt of parts.slice(channelName === first ? 1 : 0)) {
              if (!viewCountText && VIEW_METRIC_RE.test(txt)) viewCountText = txt;
              else if (!publishedTimeText && TIME_METRIC_RE.test(txt)) publishedTimeText = txt;
            }
            continue;
          }

          const unmatchedMetrics: string[] = [];
          for (const txt of parts) {
            if (!viewCountText && VIEW_METRIC_RE.test(txt)) {
              viewCountText = txt;
            } else if (!publishedTimeText && TIME_METRIC_RE.test(txt)) {
              publishedTimeText = txt;
            } else {
              unmatchedMetrics.push(txt);
            }
          }
          // Non-English locale positional fallback on metric rows (e.g., ["12万 次", "3 天"])
          for (const txt of unmatchedMetrics) {
            if (!viewCountText && /\d/.test(txt)) {
              viewCountText = txt;
            } else if (!publishedTimeText) {
              publishedTimeText = txt;
            } else if (channelName === 'Unknown') {
              channelName = txt;
            }
          }
        }
        const avatarBrowse =
          lv.metadata?.lockupMetadataViewModel?.image?.decoratedAvatarViewModel?.rendererContext
            ?.commandContext?.onTap?.innertubeCommand?.browseEndpoint;
        const lvBrowseId =
          typeof avatarBrowse?.browseId === 'string' && avatarBrowse.browseId.trim()
            ? avatarBrowse.browseId.trim()
            : null;
        const lvCanonical =
          typeof avatarBrowse?.canonicalBaseUrl === 'string' && avatarBrowse.canonicalBaseUrl.trim()
            ? avatarBrowse.canonicalBaseUrl.trim()
            : null;
        const lvChannelUrl = lvCanonical
          ? `https://www.youtube.com${lvCanonical}`
          : lvBrowseId
            ? `https://www.youtube.com/channel/${lvBrowseId}`
            : null;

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
          channelId: lvBrowseId,
          channelUrl: lvChannelUrl,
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
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !title) continue;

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
  const root = nextPayload as Record<string, any>;

  // 1. Primary watch-next comment section (twoColumnWatchNextResults)
  const watchResults =
    root?.contents?.twoColumnWatchNextResults?.results?.results?.contents;
  if (Array.isArray(watchResults)) {
    for (const item of watchResults) {
      const section = item?.itemSectionRenderer;
      if (!section) continue;
      if (
        section.sectionIdentifier === 'comment-item-section' ||
        section.targetId === 'comments-section'
      ) {
        const contents = Array.isArray(section.contents) ? section.contents : [];
        for (const entry of contents) {
          const tok = entry?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
          if (typeof tok === 'string' && tok.length > 0) return tok;
        }
      }
    }
  }

  // 2. Engagement panels fallback
  const panels = root?.engagementPanels;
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
    const commentId = typeof cep?.properties?.commentId === 'string' ? cep.properties.commentId.trim() : '';
    const text = typeof cep?.properties?.content?.content === 'string'
      ? cep.properties.content.content.trim()
      : '';
    if (!commentId || !text) continue;

    const replyCount = parseCompactCount(cep?.toolbar?.replyCount);
    const authorDisplay =
      typeof cep?.author?.displayName === 'string' && cep.author.displayName.trim()
        ? cep.author.displayName.trim()
        : 'YouTube User';
    const authorChannelId =
      typeof cep?.author?.channelId === 'string' && cep.author.channelId.trim()
        ? cep.author.channelId.trim()
        : null;

    comments.push({
      recordType: 'comment',
      videoId,
      commentId,
      channelName: authorDisplay,
      authorChannelId,
      text,
      publishedTimeText:
        typeof cep?.properties?.publishedTime === 'string' && cep.properties.publishedTime.trim()
          ? cep.properties.publishedTime.trim()
          : null,
      likeCountText:
        typeof cep?.toolbar?.likeCountNotliked === 'string'
          ? cep.toolbar.likeCountNotliked.trim() || '0'
          : '0',
      replyCount,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
      scrapedAt: nowIso,
    });
  }

  // Extract next pagination token (and classic commentRenderer fallback if mutations were absent) from onResponseReceivedEndpoints
  let nextToken: string | null = null;
  const endpoints = Array.isArray(data?.onResponseReceivedEndpoints)
    ? data.onResponseReceivedEndpoints
    : [];
  const allowClassicFallback = comments.length === 0;
  for (const ep of endpoints) {
    const items =
      ep?.reloadContinuationItemsCommand?.continuationItems ??
      ep?.appendContinuationItemsAction?.continuationItems ??
      [];
    for (const item of items) {
      const tok = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      if (typeof tok === 'string' && tok.length > 10) {
        nextToken = tok;
        continue;
      }
      if (allowClassicFallback) {
        const cr = item?.commentThreadRenderer?.comment?.commentRenderer ?? item?.commentRenderer;
        if (!cr) continue;
        const commentId = typeof cr.commentId === 'string' ? cr.commentId.trim() : '';
        const text = readRunsText(cr.contentText);
        if (!commentId || !text) continue;
        const authorChannelId =
          typeof cr.authorEndpoint?.browseEndpoint?.browseId === 'string' &&
          cr.authorEndpoint.browseEndpoint.browseId.trim()
            ? cr.authorEndpoint.browseEndpoint.browseId.trim()
            : null;
        comments.push({
          recordType: 'comment',
          videoId,
          commentId,
          channelName: readRunsText(cr.authorText) || 'YouTube User',
          authorChannelId,
          text,
          publishedTimeText: readRunsText(cr.publishedTimeText) || null,
          likeCountText: readRunsText(cr.voteCount) || '0',
          replyCount: parseCompactCount(cr.replyCount ?? readRunsText(item?.commentThreadRenderer?.replies?.commentRepliesRenderer?.viewReplies?.buttonRenderer?.text)),
          videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
          scrapedAt: nowIso,
        });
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
    excludeVideoIds?: Set<string>;
    shouldStop?: () => boolean;
  },
): Promise<YoutubeSearchVideoRecord[]> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery || params.maxVideos <= 0) return [];
  const collected: YoutubeSearchVideoRecord[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  let continuation: string | null = null;
  const maxPages = Math.min(20, Math.ceil(params.maxVideos / 12) + 2);

  for (let page = 0; page < maxPages; page++) {
    if (collected.length >= params.maxVideos || params.shouldStop?.()) break;
    const body = continuation
      ? { context: INNERTUBE_CLIENT(params.language, params.country), continuation }
      : { context: INNERTUBE_CLIENT(params.language, params.country), query: cleanQuery };

    const res = await http.postJson('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', body, {
      http2: false,
      useBrowserHeaders: false,
      headers: YT_WEB_HEADERS,
      maxRetries: 2,
    });
    if (res.statusCode !== 200 || !res.data) break;

    const parsed = parseYoutubeSearchResponse(res.data, cleanQuery);
    if (parsed.videos.length === 0) break;

    const seenBeforePage = seenIds.size;
    for (const v of parsed.videos) {
      if (collected.length >= params.maxVideos) break;
      if (seenIds.has(v.videoId)) continue;
      seenIds.add(v.videoId);
      if (params.excludeVideoIds?.has(v.videoId)) continue;
      collected.push(v);
    }

    if (seenIds.size === seenBeforePage || !parsed.continuationToken || seenTokens.has(parsed.continuationToken)) break;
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
  if (params.maxComments <= 0 || params.shouldStop?.()) return [];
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
  const maxPages = Math.min(35, Math.ceil(params.maxComments / 15) + 3);

  for (let page = 0; page < maxPages && token; page++) {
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
