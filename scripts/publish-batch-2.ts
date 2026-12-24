import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishBatch, type Target } from './publish-batch.js';

export const BATCH_2_TARGETS: Target[] = [
  { slug: 'website-contact-email-scraper', events: ['domain-enriched'] },
  { slug: 'google-play-store-scraper', events: ['review-scraped', 'app-scraped'] },
  { slug: 'youtube-search-comments-scraper', events: ['video-scraped', 'comment-scraped'] },
  { slug: 'google-autocomplete-scraper', events: ['keyword-expanded'] },
  { slug: 'ats-tech-jobs-scraper', events: ['job-scraped'] },
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBatch(BATCH_2_TARGETS).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
