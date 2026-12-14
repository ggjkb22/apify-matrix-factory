import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
} from '@factory/actor-core';
import { parseAtsBoardTarget, scrapeAtsCompanyJobs, type AtsJobRecord } from './ats-jobs-client.js';

export const AtsTechJobsInputSchema = z.object({
  boards: cleanStringList(1)
    .default(['greenhouse:anthropic', 'lever:spotify'])
    .describe('ATS company boards (greenhouse:anthropic, lever:spotify, ashby:openai, or career URLs)'),
  keywordFilter: z.string().trim().optional(),
  locationFilter: z.string().trim().optional(),
  remoteOnly: z.boolean().default(false),
  maxJobsPerBoard: z.number().int().min(1).max(500).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export const atsTechJobsActorDefinition: DualModeActorDefinition<typeof AtsTechJobsInputSchema> = {
  name: 'ats-tech-jobs-scraper',
  version: '1.0.0',
  description:
    'Scrape live tech job openings, departments, locations, remote status, salary ranges, and apply URLs from Greenhouse, Lever, and Ashby career boards via official public JSON APIs + Standby MCP.',
  inputSchema: AtsTechJobsInputSchema,
  events: {
    'job-scraped': {
      priceUsd: 0.0018, // $1.80 / 1,000 jobs
      title: 'Tech Job Posting Scraped',
      description: 'Charged once per verified active ATS job posting returned.',
      requiredFields: ['atsProvider', 'companySlug', 'jobId', 'title', 'applyUrl'],
      validator: (item: AtsJobRecord) =>
        Boolean(item.jobId && item.title && item.applyUrl.startsWith('http'))
          ? { valid: true }
          : { valid: false, reason: 'Incomplete ATS job record' },
    },
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 1,
    timeoutMs: 18_000,
    maxResponseBytes: 25 * 1024 * 1024, // Large tech boards like OpenAI/Stripe can exceed 5MB JSON
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let totalEmitted = 0;
    let boardsProcessed = 0;
    let boardsFailed = 0;
    const seen = new Set<string>();
    const seenBoards = new Set<string>();

    for (const board of input.boards) {
      if (isAborting() || billing.estimateMaxAffordableItems('job-scraped') <= 0) break;
      const parsedBoard = parseAtsBoardTarget(board);
      if (parsedBoard) {
        const boardKey = `${parsedBoard.provider}:${parsedBoard.region ?? 'global'}:${parsedBoard.slug}`;
        if (seenBoards.has(boardKey)) continue;
        seenBoards.add(boardKey);
      }

      const affordable = Math.min(
        input.maxJobsPerBoard,
        billing.estimateMaxAffordableItems('job-scraped'),
      );
      if (affordable <= 0) break;

      let jobs: AtsJobRecord[];
      try {
        jobs = await scrapeAtsCompanyJobs(http, {
          boardTarget: board,
          keywordFilter: input.keywordFilter,
          locationFilter: input.locationFilter,
          remoteOnly: input.remoteOnly,
          maxJobs: affordable,
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        boardsFailed += 1;
        log.warning(
          `[AtsTechJobs] Failed board "${board}": ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      boardsProcessed += 1;
      if (jobs[0]) {
        const resolvedKey = `${jobs[0].atsProvider}:${parsedBoard?.region ?? 'global'}:${jobs[0].companySlug}`;
        seenBoards.add(resolvedKey);
      }

      let pushedCount = 0;
      for (const job of jobs) {
        if (isAborting() || billing.estimateMaxAffordableItems('job-scraped') <= 0) break;
        const key = `${job.atsProvider}/${job.companySlug}/${job.jobId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const { pushed } = await billing.chargeAndPush(job, { eventName: 'job-scraped' });
        if (pushed) {
          pushedCount += 1;
          totalEmitted += 1;
        }
      }
      log.info(`[AtsTechJobs] Board "${board}" -> pushed ${pushedCount} jobs.`);
    }

    if (boardsFailed > 0 && boardsProcessed === 0 && !isAborting()) {
      throw new Error(`All ${boardsFailed} requested ATS boards failed to load.`);
    }

    return { boardsProcessed, boardsFailed, totalJobsEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: 'search_ats_tech_jobs',
      description:
        'Fetch live open jobs from any company hosted on Greenhouse, Lever, or Ashby (e.g. "greenhouse:anthropic", "ashby:openai", "lever:spotify") with optional keyword/location/remote filters.',
      inputShape: {
        boardTarget: z
          .string()
          .trim()
          .min(1)
          .describe('Company board slug or URL (e.g. "greenhouse:anthropic", "ashby:openai", "lever:spotify")'),
        keywordFilter: z.string().trim().optional(),
        locationFilter: z.string().trim().optional(),
        remoteOnly: z.boolean().default(false),
        maxJobs: z.number().int().min(1).max(100).default(15),
      },
      handler: async ({ args, http, billing }) => {
        const maxJobs = Math.min(args.maxJobs, billing.estimateMaxAffordableItems('job-scraped'));
        if (maxJobs <= 0) {
          return {
            items: [],
            chargeEventName: 'job-scraped',
            summaryText: `Budget insufficient to fetch ATS jobs for "${args.boardTarget}".`,
          };
        }
        const jobs = await scrapeAtsCompanyJobs(http, {
          boardTarget: args.boardTarget,
          keywordFilter: args.keywordFilter,
          locationFilter: args.locationFilter,
          remoteOnly: args.remoteOnly,
          maxJobs,
        });
        return {
          items: jobs,
          chargeEventName: 'job-scraped',
          summaryText: `Found ${jobs.length} active tech jobs for "${args.boardTarget}".`,
        };
      },
    }),
  ],
};
