import { z } from 'zod';
import { defineMcpTool, type DualModeActorDefinition } from '@factory/actor-core';
import {
  extractYoutubeTranscriptForInput,
  extractYoutubeVideoId,
  type YoutubeTranscriptRecord,
} from './youtube-client.js';

function uniqueVideos(urls: string[]): string[] {
  const seen = new Set<string>();
  return urls.filter((raw) => {
    const key = extractYoutubeVideoId(raw).videoId ?? raw.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const YoutubeTranscriptInputSchema = z.object({
  videoUrls: z
    .array(z.string().trim().min(1))
    .min(1)
    .default(['https://www.youtube.com/watch?v=dQw4w9WgXcQ'])
    .describe('YouTube watch URLs, Shorts links, youtu.be links, or 11-character video IDs'),
  preferredLanguage: z
    .string()
    .trim()
    .min(1)
    .default('en')
    .describe('Preferred ISO language code (e.g., "en", "es", "zh-Hans", "ja", "de", "fr", or "auto")'),
  fallbackToAnyLanguage: z
    .boolean()
    .default(true)
    .describe('If preferred language is unavailable, automatically fall back to the video primary subtitle track'),
  translateToLanguage: z
    .string()
    .optional()
    .describe('Optional target language code to auto-translate translatable subtitle tracks into'),
  includeSegments: z
    .boolean()
    .default(true)
    .describe('Include millisecond-level timestamped segments array alongside merged fullText'),
  maxTotalChargeUsd: z
    .number()
    .positive()
    .optional()
    .describe('Optional hard USD spend ceiling for this run'),
  proxyConfiguration: z
    .object({
      useApifyProxy: z.boolean().optional(),
      apifyProxyGroups: z.array(z.string()).optional(),
      proxyUrls: z.array(z.string()).optional(),
    })
    .optional(),
});

export type YoutubeTranscriptInput = z.infer<typeof YoutubeTranscriptInputSchema>;

function validateTranscriptRecord(item: YoutubeTranscriptRecord): {
  valid: boolean;
  reason?: string;
} {
  if (!item.videoId || !/^[A-Za-z0-9_-]{11}$/.test(item.videoId)) {
    return { valid: false, reason: 'Invalid YouTube videoId' };
  }
  if (!item.title || item.title.trim().length === 0) {
    return { valid: false, reason: 'Missing video title metadata' };
  }
  if (!item.fullText || item.fullText.trim().length === 0 || item.segmentCount <= 0) {
    return { valid: false, reason: 'Transcript text is empty — never bill for empty transcripts' };
  }
  return { valid: true };
}

export const youtubeTranscriptActorDefinition: DualModeActorDefinition<
  typeof YoutubeTranscriptInputSchema
> = {
  name: 'youtube-transcript-extractor',
  version: '1.0.0',
  description:
    'Ultra-fast (<15KB/video) pure-HTTP YouTube & Shorts multilingual transcript, millisecond timeline, and metadata extractor + Standby MCP Server for LLMs & RAG.',
  inputSchema: YoutubeTranscriptInputSchema,
  events: {
    'video-transcribed': {
      priceUsd: 0.0025, // $2.50 / 1,000 transcribed videos on FREE tier
      title: 'Video Transcribed',
      description:
        'Charged once per video returning a verified non-empty transcript. Private or captionless videos are NEVER charged.',
      requiredFields: ['videoId', 'title', 'fullText', 'languageCode'],
      validator: validateTranscriptRecord,
    },
  },
  httpOptions: {
    maxConcurrency: 10,
    maxRetries: 3,
    timeoutMs: 15_000,
    rejectMediaStreams: true,
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let transcribedCount = 0;
    const skippedVideos: Array<{ input: string; code: string; reason: string }> = [];

    // Deduplicate while preserving input order
    const targets = uniqueVideos(input.videoUrls);

    // Process in concurrent waves of up to 5 while strictly respecting budget ceilings
    const waveSize = 5;
    let cursor = 0;
    while (cursor < targets.length) {
      if (isAborting() || billing.isBudgetExhausted()) break;
      const affordable = billing.estimateMaxAffordableItems('video-transcribed');
      if (affordable <= 0) break;
      const step = Math.min(waveSize, affordable);
      const batch = targets.slice(cursor, cursor + step);
      cursor += batch.length;

      const outcomes = await Promise.all(
        batch.map((rawUrl) =>
          extractYoutubeTranscriptForInput(rawUrl, {
            http,
            preferredLanguage: input.preferredLanguage,
            fallbackToAnyLanguage: input.fallbackToAnyLanguage,
            translateToLanguage: input.translateToLanguage,
            includeSegments: input.includeSegments,
          }),
        ),
      );

      for (const outcome of outcomes) {
        if (isAborting() || billing.isBudgetExhausted()) break;

        if (!outcome.ok) {
          skippedVideos.push({
            input: outcome.inputUrlOrId,
            code: outcome.code,
            reason: outcome.reason,
          });
          log.warning(
            `[YouTubeTranscript] Skipped "${outcome.inputUrlOrId}" (${outcome.code}: ${outcome.reason}) — $0.00 charged.`,
          );
          continue;
        }

        const { pushed } = await billing.chargeAndPush(outcome.record, {
          eventName: 'video-transcribed',
        });

        if (pushed) {
          transcribedCount += 1;
          log.info(
            `[YouTubeTranscript] #${transcribedCount} "${outcome.record.title}" [${outcome.record.languageCode}${outcome.record.isAutoGenerated ? '/auto' : '/manual'}] — ${outcome.record.wordCount} words (${(outcome.record.bytesFetchedForVideo / 1024).toFixed(1)} KB wire traffic)`,
          );
        }
      }
    }

    return {
      requestedVideos: targets.length,
      transcribedVideos: transcribedCount,
      skippedFreeCount: skippedVideos.length,
      skippedVideos,
    };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'extract_youtube_transcript',
      description:
        'Extract clean merged full-text transcript, millisecond-level timestamped segments, language metadata, and video details from one or more YouTube / YouTube Shorts URLs or video IDs.',
      inputShape: {
        videoUrls: z
          .array(z.string().trim().min(1))
          .min(1)
          .max(25)
          .describe('One or more YouTube video URLs, Shorts URLs, or 11-char video IDs'),
        preferredLanguage: z
          .string()
          .trim()
          .min(1)
          .default('en')
          .describe('Preferred subtitle language code (e.g., "en", "zh-Hans", "es", "ja")'),
        fallbackToAnyLanguage: z.boolean().default(true),
        translateToLanguage: z.string().optional(),
        includeSegments: z
          .boolean()
          .default(true)
          .describe('Set false to omit segment-by-segment timestamps and save LLM context tokens'),
      },
      handler: async ({ args, http, billing }) => {
        const items: YoutubeTranscriptRecord[] = [];
        const errors: string[] = [];
        const targets = uniqueVideos(args.videoUrls);
        const maxAffordable = billing.estimateMaxAffordableItems('video-transcribed');

        for (const rawUrl of targets) {
          if (items.length >= maxAffordable || billing.isBudgetExhausted()) break;
          const outcome = await extractYoutubeTranscriptForInput(rawUrl, {
            http,
            preferredLanguage: args.preferredLanguage,
            fallbackToAnyLanguage: args.fallbackToAnyLanguage,
            translateToLanguage: args.translateToLanguage,
            includeSegments: args.includeSegments,
          });
          if (outcome.ok) {
            items.push(outcome.record);
          } else {
            errors.push(`${rawUrl}: ${outcome.code} (${outcome.reason})`);
          }
        }

        const summaryLines = [
          `Transcribed ${items.length}/${targets.length} YouTube video(s).`,
        ];
        if (errors.length > 0) {
          summaryLines.push(`Unbilled skips: ${errors.join('; ')}`);
        }

        return {
          items,
          chargeEventName: 'video-transcribed',
          summaryText: summaryLines.join(' '),
        };
      },
    }),
  ],
};
