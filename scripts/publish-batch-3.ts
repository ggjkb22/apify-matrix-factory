import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishBatch, type Target } from './publish-batch.js';

export const BATCH_3_TARGETS: Target[] = [
  { slug: 'email-verifier-validator', events: ['email-verified'] },
  { slug: 'youtube-channel-videos-scraper', events: ['video-scraped', 'channel-scraped'] },
  { slug: 'linkedin-ad-library-scraper', events: ['ad-scraped'] },
  { slug: 'website-markdown-rag-scraper', events: ['page-extracted'] },
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBatch(BATCH_3_TARGETS).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
