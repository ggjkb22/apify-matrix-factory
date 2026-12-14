import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishBatch, type Target } from './publish-batch.js';

export const BATCH_2_TARGETS: Target[] = [
  { slug: 'website-contact-email-scraper', id: 'ExampleActorID001', events: ['domain-enriched'] },
  { slug: 'google-play-store-scraper', id: 'ExampleActorID005', events: ['review-scraped', 'app-scraped'] },
  { slug: 'youtube-search-comments-scraper', id: 'ExampleActorID000', events: ['video-scraped', 'comment-scraped'] },
  { slug: 'google-autocomplete-scraper', id: 'ExampleActorID008', events: ['keyword-expanded'] },
  { slug: 'ats-tech-jobs-scraper', id: 'ExampleActorID004', events: ['job-scraped'] },
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBatch(BATCH_2_TARGETS).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
