import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import {
  normalizeChannelInput,
  scrapeYouTubeChannel,
  type YouTubeChannelProfileRecord,
  type YouTubeChannelVideoRecord,
} from './youtube-channel-client.js';

export const YouTubeChannelInputSchema = z.object({
  channels: cleanStringList(1)
    .default(['@Apify'])
    .describe('YouTube channel handles (@Apify), full channel URLs, or UC... channel IDs'),
  includeChannelProfile: z.boolean().default(true),
  includeVideos: z.boolean().default(true),
  maxVideosPerChannel: z.number().int().min(1).max(500).default(20),
  includeShorts: z.boolean().default(true),
  maxShortsPerChannel: z.number().int().min(1).max(300).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const youtubeChannelVideosActorDefinition: DualModeActorDefinition<
  typeof YouTubeChannelInputSchema
> = {
  name: 'youtube-channel-videos-scraper',
  version: '1.0.0',
  description:
    'Extract YouTube channel metadata, subscriber stats, business emails/links, and paginated Videos & Shorts via pure HTTP InnerTube JSON API + Standby MCP Server.',
  inputSchema: YouTubeChannelInputSchema,
  events: {
    'channel-scraped': {
      priceUsd: 0.0025, // $2.50 / 1,000 channels
      title: 'YouTube Channel Profile Scraped',
      description: 'Charged once per verified YouTube channel profile record returned.',
      requiredFields: ['channelId', 'title', 'url'],
      validator: (item: YouTubeChannelProfileRecord) =>
        Boolean(item.channelId && item.title)
          ? { valid: true }
          : { valid: false, reason: 'Missing channelId or title' },
    },
    'video-scraped': {
      priceUsd: 0.0012, // $1.20 / 1,000 videos/shorts
      title: 'YouTube Video or Short Scraped',
      description: 'Charged once per verified YouTube long-form video or Short record returned.',
      requiredFields: ['channelId', 'videoId', 'title', 'url'],
      validator: (item: YouTubeChannelVideoRecord) =>
        Boolean(item.videoId && item.title)
          ? { valid: true }
          : { valid: false, reason: 'Missing videoId or title' },
    },
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 2,
    timeoutMs: 15_000,
    maxResponseBytes: 6 * 1024 * 1024,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let channelsEmitted = 0;
    let videosEmitted = 0;
    let attemptedChannels = 0;
    let failedChannels = 0;
    let lastError: unknown;
    const seenInputs = new Set<string>();
    const seenChannels = new Set<string>();
    const seenVideos = new Set<string>();

    for (const ch of input.channels) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const norm = normalizeChannelInput(ch);
      if (!norm) {
        log.warning(`[YouTubeChannel] Invalid channel input "${ch}" — $0.00 charged.`);
        continue;
      }
      const inputKey = norm.browseId ?? norm.resolveUrl!.toLowerCase();
      if (seenInputs.has(inputKey)) continue;
      seenInputs.add(inputKey);

      const wantProfile =
        input.includeChannelProfile && billing.estimateMaxAffordableItems('channel-scraped') > 0;
      const affordableMedia = wantProfile
        ? billing.estimateMaxAffordableBundle(
            { 'video-scraped': 1 },
            { datasetItemsPerBundle: 1, reserveEvents: { 'channel-scraped': 1 }, reserveDatasetItems: 1 },
          )
        : billing.estimateMaxAffordableItems('video-scraped');
      const wantVideos = input.includeVideos && affordableMedia > 0;
      const wantShorts = input.includeShorts && affordableMedia > 0;
      if (!wantProfile && !wantVideos && !wantShorts) break;

      attemptedChannels += 1;
      let res: Awaited<ReturnType<typeof scrapeYouTubeChannel>>;
      try {
        res = await scrapeYouTubeChannel(http, {
          channelInput: ch,
          includeChannelProfile: wantProfile,
          includeVideos: wantVideos,
          maxVideos: input.maxVideosPerChannel,
          includeShorts: wantShorts,
          maxShorts: input.maxShortsPerChannel,
          maxCombinedMedia: affordableMedia,
          shouldStop: () => isAborting() || billing.isBudgetExhausted(),
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedChannels += 1;
        lastError = err;
        log.warning(
          `[YouTubeChannel] Channel "${ch}" failed: ${err instanceof Error ? err.message : String(err)} — continuing ($0.00 charged).`,
        );
        continue;
      }

      if (!res.profile && res.videos.length === 0 && res.shorts.length === 0) {
        log.warning(`[YouTubeChannel] Could not resolve channel "${ch}" — $0.00 charged.`);
        continue;
      }

      let profilePushed = false;
      if (
        res.profile &&
        !seenChannels.has(res.profile.channelId) &&
        !isAborting() &&
        billing.estimateMaxAffordableItems('channel-scraped') > 0
      ) {
        const { pushed } = await billing.chargeAndPush(res.profile, {
          eventName: 'channel-scraped',
        });
        if (pushed) {
          profilePushed = true;
          channelsEmitted += 1;
          seenChannels.add(res.profile.channelId);
        }
      }

      let chVideosPushed = 0;
      for (const v of [...res.videos, ...res.shorts]) {
        if (isAborting() || billing.estimateMaxAffordableItems('video-scraped') <= 0) break;
        if (seenVideos.has(v.videoId)) continue;
        const { pushed } = await billing.chargeAndPush(v, { eventName: 'video-scraped' });
        if (pushed) {
          seenVideos.add(v.videoId);
          chVideosPushed += 1;
          videosEmitted += 1;
        }
      }

      log.info(
        `[YouTubeChannel] ${ch}: profilePushed=${profilePushed}, videosAndShortsPushed=${chVideosPushed}.`,
      );
    }

    if (
      attemptedChannels > 0 &&
      failedChannels === attemptedChannels &&
      channelsEmitted === 0 &&
      videosEmitted === 0 &&
      lastError
    ) {
      throw lastError;
    }

    return { channelsEmitted, videosEmitted, failedChannels };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'scrape_youtube_channel_videos',
      description:
        'Fetch YouTube channel profile stats (subscribers, bio, business emails) plus latest long-form Videos and Shorts for any @handle, URL, or UC channel ID.',
      inputShape: {
        channel: z.string().trim().min(1).describe('YouTube @handle, channel URL, or UC... channel ID (e.g., "@Apify")'),
        includeChannelProfile: z.boolean().default(true).describe('Include channel profile stats record'),
        maxVideos: z.number().int().min(0).max(60).default(10),
        includeShorts: z.boolean().default(true),
        maxShorts: z.number().int().min(0).max(40).default(5),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const wantProfile =
          (args.includeChannelProfile ?? true) && billing.estimateMaxAffordableItems('channel-scraped') > 0;
        const affordableMedia = wantProfile
          ? billing.estimateMaxAffordableBundle(
              { 'video-scraped': 1 },
              { datasetItemsPerBundle: 1, reserveEvents: { 'channel-scraped': 1 }, reserveDatasetItems: 1 },
            )
          : billing.estimateMaxAffordableItems('video-scraped');
        const res = await scrapeYouTubeChannel(http, {
          channelInput: args.channel,
          includeChannelProfile: wantProfile,
          includeVideos: args.maxVideos > 0 && affordableMedia > 0,
          maxVideos: args.maxVideos,
          includeShorts: args.includeShorts && args.maxShorts > 0 && affordableMedia > 0,
          maxShorts: args.maxShorts,
          maxCombinedMedia: affordableMedia,
          shouldStop: () => Boolean(isAborting?.()) || billing.isBudgetExhausted(),
        });
        const actualAffordableMedia = res.profile
          ? billing.estimateMaxAffordableBundle(
              { 'video-scraped': 1 },
              { datasetItemsPerBundle: 1, reserveEvents: { 'channel-scraped': 1 }, reserveDatasetItems: 1 },
            )
          : billing.estimateMaxAffordableItems('video-scraped');
        const cappedVideos = res.videos.slice(0, actualAffordableMedia);
        const remainingMediaSlots = Math.max(0, actualAffordableMedia - cappedVideos.length);
        const cappedShorts = res.shorts.slice(0, remainingMediaSlots);
        const items = [...(res.profile ? [res.profile] : []), ...cappedVideos, ...cappedShorts];
        const summaryText =
          items.length === 0
            ? `Could not resolve YouTube channel "${args.channel}" ($0.00 charged).`
            : res.profile
              ? `Channel "${res.profile.channelTitle}" (${res.profile.subscriberCountText ?? 'N/A'}): returned ${cappedVideos.length} videos and ${cappedShorts.length} Shorts.`
              : `Returned ${cappedVideos.length} videos and ${cappedShorts.length} Shorts for "${args.channel}".`;
        return {
          items,
          getChargeEventName: (item) => (item.recordType === 'channel' ? 'channel-scraped' : 'video-scraped'),
          summaryText,
        };
      },
    }),
  ],
};
