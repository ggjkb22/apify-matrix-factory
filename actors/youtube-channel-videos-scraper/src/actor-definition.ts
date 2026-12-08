import { z } from 'zod';
import { defineMcpTool, type DualModeActorDefinition } from '@factory/actor-core';
import {
  normalizeChannelInput,
  scrapeYouTubeChannel,
  type YouTubeChannelProfileRecord,
  type YouTubeChannelVideoRecord,
} from './youtube-channel-client.js';

export const YouTubeChannelInputSchema = z.object({
  channels: z
    .array(z.string().trim().min(1))
    .min(1)
    .default(['@Apify'])
    .describe('YouTube channel handles (@Apify), full channel URLs, or UC... channel IDs'),
  includeChannelProfile: z.boolean().default(true),
  includeVideos: z.boolean().default(true),
  maxVideosPerChannel: z.number().int().min(1).max(500).default(20),
  includeShorts: z.boolean().default(true),
  maxShortsPerChannel: z.number().int().min(1).max(300).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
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
      const affordableMedia = billing.estimateMaxAffordableItems('video-scraped');
      const wantVideos = input.includeVideos && affordableMedia > 0;
      const wantShorts = input.includeShorts && affordableMedia > 0;
      if (!wantProfile && !wantVideos && !wantShorts) break;

      const res = await scrapeYouTubeChannel(http, {
        channelInput: ch,
        includeChannelProfile: wantProfile,
        includeVideos: wantVideos,
        maxVideos: input.maxVideosPerChannel,
        includeShorts: wantShorts,
        maxShorts: input.maxShortsPerChannel,
        maxCombinedMedia: affordableMedia,
        shouldStop: () => isAborting() || billing.isBudgetExhausted(),
      });

      if (!res.profile && res.videos.length === 0 && res.shorts.length === 0) {
        log.warning(`[YouTubeChannel] Could not resolve channel "${ch}" — $0.00 charged.`);
        continue;
      }

      let profilePushed = false;
      if (
        res.profile &&
        !seenChannels.has(res.profile.channelId) &&
        !isAborting() &&
        !billing.isBudgetExhausted()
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
        if (isAborting() || billing.isBudgetExhausted()) break;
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

    return { channelsEmitted, videosEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'scrape_youtube_channel_videos',
      description:
        'Fetch YouTube channel profile stats (subscribers, bio, business emails) plus latest long-form Videos and Shorts for any @handle, URL, or UC channel ID.',
      inputShape: {
        channel: z.string().trim().min(1).describe('YouTube @handle, channel URL, or UC... channel ID (e.g., "@Apify")'),
        maxVideos: z.number().int().min(1).max(60).default(10),
        includeShorts: z.boolean().default(true),
        maxShorts: z.number().int().min(0).max(40).default(5),
      },
      handler: async ({ args, http, billing }) => {
        const wantProfile = billing.estimateMaxAffordableItems('channel-scraped') > 0;
        const affordableMedia = billing.estimateMaxAffordableItems('video-scraped');
        const res = await scrapeYouTubeChannel(http, {
          channelInput: args.channel,
          includeChannelProfile: wantProfile,
          includeVideos: affordableMedia > 0,
          maxVideos: args.maxVideos,
          includeShorts: args.includeShorts && args.maxShorts > 0 && affordableMedia > 0,
          maxShorts: args.maxShorts,
          maxCombinedMedia: affordableMedia,
          shouldStop: () => billing.isBudgetExhausted(),
        });
        const items = [...(res.profile ? [res.profile] : []), ...res.videos, ...res.shorts];
        return {
          items,
          getChargeEventName: (item) => item.recordType === 'channel' ? 'channel-scraped' : 'video-scraped',
          summaryText: res.profile
            ? `Channel "${res.profile.channelTitle}" (${res.profile.subscriberCountText ?? 'N/A'}): returned ${res.videos.length} videos and ${res.shorts.length} Shorts.`
            : `Could not resolve YouTube channel "${args.channel}" ($0.00 charged).`,
        };
      },
    }),
  ],
};
