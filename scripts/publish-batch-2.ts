import { publishBatch } from './publish-batch.js';

await publishBatch([
  { slug: 'website-contact-email-scraper', id: 'ExampleActorID001', events: ['domain-enriched'] },
  { slug: 'google-play-store-scraper', id: 'ExampleActorID005', events: ['review-scraped', 'app-scraped'] },
  { slug: 'youtube-search-comments-scraper', id: 'ExampleActorID000', events: ['video-scraped', 'comment-scraped'] },
  { slug: 'google-autocomplete-scraper', id: 'ExampleActorID008', events: ['keyword-expanded'] },
  { slug: 'ats-tech-jobs-scraper', id: 'ExampleActorID004', events: ['job-scraped'] },
]).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
