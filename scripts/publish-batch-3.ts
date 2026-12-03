import { publishBatch } from './publish-batch.js';

await publishBatch([
  { slug: 'email-verifier-validator', id: 'ExampleActorID006', events: ['email-verified'] },
  { slug: 'youtube-channel-videos-scraper', id: 'ExampleActorID003', events: ['video-scraped', 'channel-scraped'] },
  { slug: 'linkedin-ad-library-scraper', id: 'ExampleActorID007', events: ['ad-scraped'] },
  { slug: 'website-markdown-rag-scraper', id: 'ExampleActorID002', events: ['page-extracted'] },
]).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
