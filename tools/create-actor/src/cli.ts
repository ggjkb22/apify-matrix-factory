import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scaffoldActor } from './generator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      price: { type: 'string' },
      'price-per-1k': { type: 'string' },
      event: { type: 'string' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [slug] = positionals;

  if (!slug || values.help) {
    console.log(`
Apify Matrix Factory — Commercial PPE + MCP Actor Generator
===========================================================
Usage:
  npm run create-actor -- <actor-slug> [--title "Custom Title"] [--price 2.5] [--event item-scraped] [--force]

Example:
  npm run create-actor -- shopify-store-leads-scraper
`);
    if (!slug && !values.help) {
      process.exitCode = 1;
    }
    return;
  }

  if (positionals.length !== 1) throw new Error('Provide exactly one Actor slug.');
  if (values.price !== undefined && values['price-per-1k'] !== undefined) {
    throw new Error('Specify the price only once.');
  }
  const priceRaw = values.price ?? values['price-per-1k'];
  if (priceRaw !== undefined && !priceRaw.trim()) {
    throw new Error('Price flag cannot be empty.');
  }

  const startedAt = Date.now();
  const { actorDir, filesCreated } = await scaffoldActor({
    slug: slug.trim(),
    rootDir: repoRoot,
    title: values.title?.trim() || undefined,
    eventName: values.event,
    pricePerThousandUsd: priceRaw === undefined ? undefined : Number(priceRaw),
    force: values.force,
  });

  console.log(`\n🚀 Scaffolded standalone commercial Actor "${slug}" in ${Date.now() - startedAt}ms!`);
  console.log(`📁 Location: ${actorDir}`);
  for (const f of filesCreated) {
    console.log(`   ✔ ${f}`);
  }
  console.log(`\nNext steps:`);
  console.log(`  1. Implement scraping logic in actors/${slug}/src/actor-definition.ts`);
  console.log(`  2. Build standalone bundle: cd actors/${slug} && npm run build`);
  console.log(`  3. Deploy to Apify Cloud  : cd actors/${slug} && npx apify-cli push\n`);
}

main().catch((err) => {
  console.error(`\n❌ [create-actor Error]: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
