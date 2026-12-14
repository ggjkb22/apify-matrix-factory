import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  withTargetDefaults,
  type DualModeActorDefinition,
  type McpToolResult,
} from '@factory/actor-core';
import {
  extractVideoId,
  extractVideoIdFromUrl,
  fetchYoutubeVideoComments,
  searchYoutubeVideos,
  type YoutubeCommentRecord,
  type YoutubeSearchVideoRecord,
} from './youtube-search-client.js';

const inputFields = z.object({
  searchQueries: cleanStringList(0).describe('YouTube search keywords'),
  videoUrls: cleanStringList(0).describe('YouTube video URLs or 11-char IDs to extract comments from'),
  maxVideosPerQuery: z.number().int().min(1).max(200).default(10),
  maxCommentsPerVideo: z.number().int().min(1).max(500).default(15),
  country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
  language: z.string().trim().min(2).max(10).default('en'),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const YoutubeSearchCommentsInputSchema = z.preprocess(
  (input) => withTargetDefaults(input, ['searchQueries', 'videoUrls'], {
    searchQueries: ['AI agents tutorial'],
  }),
  inputFields,
);

export const youtubeSearchCommentsActorDefinition: DualModeActorDefinition<
  typeof YoutubeSearchCommentsInputSchema
> = {
  name: 'youtube-search-comments-scraper',
  version: '1.0.0',
  description:
    'Fast pure-HTTP YouTube keyword video search and paginated video comments extractor via Innertube API + Standby MCP Server.',
  inputSchema: YoutubeSearchCommentsInputSchema,
  events: {
    'video-scraped': {
      priceUsd: 0.0015, // $1.50 / 1,000 videos
      title: 'YouTube Video Scraped',
      description: 'Charged once per verified YouTube search video record returned.',
      requiredFields: ['videoId', 'title', 'videoUrl'],
      validator: (item: YoutubeSearchVideoRecord) =>
        Boolean(item.videoId && item.title)
          ? { valid: true }
          : { valid: false, reason: 'Missing videoId or title' },
    },
    'comment-scraped': {
      priceUsd: 0.0005, // $0.50 / 1,000 comments
      title: 'YouTube Comment Scraped',
      description: 'Charged once per verified YouTube viewer comment returned.',
      requiredFields: ['videoId', 'commentId', 'text'],
      validator: (item: YoutubeCommentRecord) =>
        Boolean(item.commentId && item.text)
          ? { valid: true }
          : { valid: false, reason: 'Empty comment payload' },
    },
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 2,
    timeoutMs: 18_000,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let videosEmitted = 0;
    let commentsEmitted = 0;
    let attemptedTargets = 0;
    let succeededTargets = 0;
    let failedTargets = 0;
    let lastError: unknown;
    const seenQueryKeys = new Set<string>();
    const uniqueQueries: string[] = [];
    for (const rawQ of input.searchQueries) {
      const clean = rawQ.trim().replace(/\s+/g, ' ');
      const lower = clean.toLowerCase();
      if (!clean || seenQueryKeys.has(lower)) continue;
      seenQueryKeys.add(lower);
      uniqueQueries.push(clean);
    }
    const seenSearchVideos = new Set<string>();
    const seenCommentVideos = new Set<string>();

    for (const q of uniqueQueries) {
      if (isAborting() || billing.estimateMaxAffordableItems('video-scraped') <= 0) break;
      const effectiveMaxVideos = Math.min(
        input.maxVideosPerQuery,
        billing.estimateMaxAffordableItems('video-scraped'),
      );
      if (effectiveMaxVideos <= 0) break;
      attemptedTargets += 1;

      try {
        const videos = await searchYoutubeVideos(http, {
          query: q,
          maxVideos: effectiveMaxVideos,
          country: input.country,
          language: input.language,
          excludeVideoIds: seenSearchVideos,
          shouldStop: () => isAborting() || billing.estimateMaxAffordableItems('video-scraped') <= 0,
        });
        let queryPushed = 0;
        for (const v of videos) {
          if (isAborting() || billing.estimateMaxAffordableItems('video-scraped') <= 0) break;
          if (seenSearchVideos.has(v.videoId)) continue;
          const { pushed } = await billing.chargeAndPush(v, { eventName: 'video-scraped' });
          if (pushed) {
            seenSearchVideos.add(v.videoId);
            queryPushed += 1;
            videosEmitted += 1;
          }
        }
        succeededTargets += 1;
        log.info(`[YouTubeSearch] Query "${q}" -> pushed ${queryPushed} unique videos.`);
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[YouTubeSearch] Query "${q}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
      }
    }

    for (const rawUrl of input.videoUrls) {
      if (isAborting() || billing.estimateMaxAffordableItems('comment-scraped') <= 0) break;
      const vid = extractVideoId(rawUrl);
      if (!vid) {
        log.warning(`[YouTubeComments] Invalid video URL/ID "${rawUrl}" — skipped ($0.00).`);
        continue;
      }
      if (seenCommentVideos.has(vid)) continue;
      seenCommentVideos.add(vid);

      const effectiveMaxComments = Math.min(
        input.maxCommentsPerVideo,
        billing.estimateMaxAffordableItems('comment-scraped'),
      );
      if (effectiveMaxComments <= 0) break;
      attemptedTargets += 1;

      try {
        const comments = await fetchYoutubeVideoComments(http, {
          videoId: vid,
          maxComments: effectiveMaxComments,
          country: input.country,
          language: input.language,
          shouldStop: () => isAborting() || billing.estimateMaxAffordableItems('comment-scraped') <= 0,
        });
        let videoCommentsPushed = 0;
        for (const c of comments) {
          if (isAborting() || billing.estimateMaxAffordableItems('comment-scraped') <= 0) break;
          const { pushed } = await billing.chargeAndPush(c, { eventName: 'comment-scraped' });
          if (pushed) {
            videoCommentsPushed += 1;
            commentsEmitted += 1;
          }
        }
        succeededTargets += 1;
        log.info(`[YouTubeComments] Video ${vid} -> pushed ${videoCommentsPushed} comments.`);
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[YouTubeComments] Video ${vid} failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
      }
    }

    if (attemptedTargets > 0 && succeededTargets === 0 && videosEmitted === 0 && commentsEmitted === 0 && lastError) {
      throw lastError;
    }

    return { videosEmitted, commentsEmitted, failedTargets };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_youtube_and_comments',
      description:
        'Search YouTube videos by keyword OR extract paginated viewer comments for a YouTube video URL/ID.',
      inputShape: {
        queryOrVideoUrl: z
          .string()
          .trim()
          .min(1)
          .describe('Keyword query (e.g. "AI agents") OR YouTube video URL/ID for comments'),
        mode: z
          .enum(['auto', 'search', 'comments'])
          .default('auto')
          .describe('Optional routing override: "search" for keyword search, "comments" for video comments, or "auto"'),
        maxResults: z.number().int().min(1).max(100).default(15),
        country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
        language: z.string().trim().min(2).max(10).default('en'),
      },
      handler: async ({ args, http, billing, isAborting }): Promise<McpToolResult<YoutubeSearchVideoRecord | YoutubeCommentRecord>> => {
        const raw = args.queryOrVideoUrl.trim();
        const urlVid = extractVideoIdFromUrl(raw);
        const bareVid = /^[A-Za-z0-9_-]{11}$/.test(raw) ? raw : null;
        // In "auto" mode, bare 11-char strings that look like lowercase/hyphenated English words (e.g. "claude-code", "open-source", "programming")
        // are search keywords, whereas mixed-case/alphanumeric IDs (e.g. "dQw4w9WgXcQ") or explicit URLs target comments.
        const looksLikeYoutubeId = Boolean(
          urlVid || (bareVid && /[A-Z]/.test(bareVid) && /[a-z0-9]/.test(bareVid)),
        );
        const targetCommentVid =
          args.mode === 'comments'
            ? extractVideoId(raw)
            : args.mode === 'auto' && looksLikeYoutubeId
              ? (urlVid ?? bareVid)
              : null;

        if (args.mode === 'comments' && !targetCommentVid) {
          throw new Error(`Invalid YouTube video URL or 11-character video ID for mode="comments": "${raw}"`);
        }

        if (targetCommentVid) {
          const effectiveMaxComments = Math.min(
            args.maxResults,
            billing.estimateMaxAffordableItems('comment-scraped'),
          );
          const comments =
            effectiveMaxComments > 0
              ? await fetchYoutubeVideoComments(http, {
                  videoId: targetCommentVid,
                  maxComments: effectiveMaxComments,
                  country: args.country,
                  language: args.language,
                  shouldStop: () => Boolean(isAborting?.()) || billing.estimateMaxAffordableItems('comment-scraped') <= 0,
                })
              : [];
          if (comments.length > 0 || args.mode === 'comments' || Boolean(urlVid) || effectiveMaxComments <= 0) {
            return {
              items: comments,
              chargeEventName: 'comment-scraped',
              summaryText: `Extracted ${comments.length} YouTube comments for video ${targetCommentVid}.`,
            };
          }
        }
        const effectiveMaxVideos = Math.min(
          args.maxResults,
          billing.estimateMaxAffordableItems('video-scraped'),
        );
        const videos =
          effectiveMaxVideos > 0
            ? await searchYoutubeVideos(http, {
                query: raw,
                maxVideos: effectiveMaxVideos,
                country: args.country,
                language: args.language,
                shouldStop: () => Boolean(isAborting?.()) || billing.estimateMaxAffordableItems('video-scraped') <= 0,
              })
            : [];
        return {
          items: videos,
          chargeEventName: 'video-scraped',
          summaryText: `Found ${videos.length} YouTube videos for "${raw}".`,
        };
      },
    }),
  ],
};
