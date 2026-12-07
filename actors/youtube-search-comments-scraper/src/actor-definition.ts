import { z } from 'zod';
import { defineMcpTool, withTargetDefaults, type DualModeActorDefinition, type McpToolResult } from '@factory/actor-core';
import {
  extractVideoId,
  extractVideoIdFromUrl,
  fetchYoutubeVideoComments,
  searchYoutubeVideos,
  type YoutubeCommentRecord,
  type YoutubeSearchVideoRecord,
} from './youtube-search-client.js';

const inputFields = z.object({
  searchQueries: z
    .array(z.string().min(1))
    .default([])
    .describe('YouTube search keywords'),
  videoUrls: z
    .array(z.string().min(1))
    .default([])
    .describe('YouTube video URLs or 11-char IDs to extract comments from'),
  maxVideosPerQuery: z.number().int().min(1).max(200).default(10),
  maxCommentsPerVideo: z.number().int().min(1).max(500).default(15),
  country: z.string().trim().regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code').default('US'),
  language: z.string().trim().min(2).max(10).default('en'),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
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
    const seenQueries = new Set(input.searchQueries.map((q) => q.trim()).filter(Boolean));
    const seenSearchVideos = new Set<string>();
    const seenCommentVideos = new Set<string>();

    for (const q of seenQueries) {
      if (isAborting()) break;
      const videos = await searchYoutubeVideos(http, {
        query: q,
        maxVideos: input.maxVideosPerQuery,
        country: input.country,
        language: input.language,
        shouldStop: isAborting,
      });
      let queryPushed = 0;
      for (const v of videos) {
        if (isAborting()) break;
        if (seenSearchVideos.has(v.videoId)) continue;
        seenSearchVideos.add(v.videoId);
        const { pushed } = await billing.chargeAndPush(v, { eventName: 'video-scraped' });
        if (pushed) {
          queryPushed += 1;
          videosEmitted += 1;
        }
      }
      log.info(`[YouTubeSearch] Query "${q}" -> pushed ${queryPushed} unique videos.`);
    }

    for (const rawUrl of input.videoUrls) {
      if (isAborting()) break;
      const vid = extractVideoId(rawUrl);
      if (vid && seenCommentVideos.has(vid)) continue;
      if (vid) seenCommentVideos.add(vid);
      if (!vid) {
        log.warning(`[YouTubeComments] Invalid video URL/ID "${rawUrl}" — skipped ($0.00).`);
        continue;
      }
      const comments = await fetchYoutubeVideoComments(http, {
        videoId: vid,
        maxComments: input.maxCommentsPerVideo,
        country: input.country,
        language: input.language,
        shouldStop: isAborting,
      });
      let videoCommentsPushed = 0;
      for (const c of comments) {
        if (isAborting()) break;
        const { pushed } = await billing.chargeAndPush(c, { eventName: 'comment-scraped' });
        if (pushed) {
          videoCommentsPushed += 1;
          commentsEmitted += 1;
        }
      }
      log.info(`[YouTubeComments] Video ${vid} -> pushed ${videoCommentsPushed} comments.`);
    }

    return { videosEmitted, commentsEmitted };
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
      handler: async ({ args, http }): Promise<McpToolResult<YoutubeSearchVideoRecord | YoutubeCommentRecord>> => {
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

        if (targetCommentVid) {
          const comments = await fetchYoutubeVideoComments(http, {
            videoId: targetCommentVid,
            maxComments: args.maxResults,
            country: args.country,
            language: args.language,
          });
          if (comments.length > 0 || args.mode === 'comments' || Boolean(urlVid)) {
            return {
              items: comments,
              chargeEventName: 'comment-scraped',
              summaryText: `Extracted ${comments.length} YouTube comments for video ${targetCommentVid}.`,
            };
          }
        }
        const videos = await searchYoutubeVideos(http, {
          query: raw,
          maxVideos: args.maxResults,
          country: args.country,
          language: args.language,
        });
        return {
          items: videos,
          chargeEventName: 'video-scraped',
          summaryText: `Found ${videos.length} YouTube videos for "${raw}".`,
        };
      },
    }),
  ],
};
