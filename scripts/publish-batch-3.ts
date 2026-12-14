import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishBatch, type Target } from './publish-batch.js';

export const BATCH_3_TARGETS: Target[] = [
  { slug: 'email-verifier-validator', id: 'ExampleActorID006', events: ['email-verified'] },
  { slug: 'youtube-channel-videos-scraper', id: 'ExampleActorID003', events: ['video-scraped', 'channel-scraped'] },
  { slug: 'linkedin-ad-library-scraper', id: 'ExampleActorID007', events: ['ad-scraped'] },
  { slug: 'website-markdown-rag-scraper', id: 'ExampleActorID002', events: ['page-extracted'] },
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBatch(BATCH_3_TARGETS).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
