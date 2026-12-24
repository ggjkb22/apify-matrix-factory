import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scaffoldActor, validateActorSlug } from '../tools/create-actor/src/generator.js';
import { buildExampleRunInputFromSchema, collectActorSourceFiles } from '../tools/web-console/src/apify-cloud.js';
import { SEO_PRESETS, VALID_APIFY_CATEGORIES } from '../tools/web-console/src/server.js';
import { BATCH_2_TARGETS } from '../scripts/publish-batch-2.js';
import { BATCH_3_TARGETS } from '../scripts/publish-batch-3.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

describe('Cloud Independent Packaging Iron Rule & create-actor Scaffolder', () => {
  const flagshipActors = [
    'google-ads-transparency-scraper',
    'youtube-transcript-extractor',
    'apple-app-store-scraper',
    'google-news-rss-scraper',
    'shopify-store-products-scraper',
    'website-contact-email-scraper',
    'google-play-store-scraper',
    'youtube-search-comments-scraper',
    'google-autocomplete-scraper',
    'ats-tech-jobs-scraper',
    'email-verifier-validator',
    'youtube-channel-videos-scraper',
    'linkedin-ad-library-scraper',
    'website-markdown-rag-scraper',
  ];

  for (const slug of flagshipActors) {
    it(`verifies "${slug}" is 100% standalone-ready for Web One-Click Push and apify-cli push`, async () => {
      const actorDir = path.join(repoRoot, 'actors', slug);

      // 1. package.json MUST NOT reference @factory/* or workspace:* (prevents Cloud npm install 404!)
      const pkgRaw = await fs.readFile(path.join(actorDir, 'package.json'), 'utf8');
      const pkg = JSON.parse(pkgRaw) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const [depName, depVer] of Object.entries(allDeps)) {
        expect(depName.startsWith('@factory/')).toBe(false);
        expect(depVer.startsWith('workspace:')).toBe(false);
      }
      expect(pkg.dependencies).toHaveProperty('apify');
      expect(pkg.dependencies).toHaveProperty('got-scraping');
      expect(pkg.dependencies).toHaveProperty('@modelcontextprotocol/sdk');
      expect(pkg.dependencies).toHaveProperty('zod');
      expect((pkg as Record<string, any>).overrides).toHaveProperty('@crawlee/core');

      // 1b. SEO_PRESETS & valid Apify Store categories parity
      const seo = SEO_PRESETS[slug];
      expect(seo).toBeDefined();
      expect(seo!.seoTitle.length).toBeGreaterThan(10);
      expect(seo!.seoTitle.length).toBeLessThanOrEqual(60);
      expect(seo!.seoDescription.length).toBeGreaterThan(40);
      expect(seo!.seoDescription.length).toBeLessThanOrEqual(160);
      expect(seo!.categories.length).toBeGreaterThan(0);
      for (const cat of seo!.categories) {
        expect(VALID_APIFY_CATEGORIES.has(cat)).toBe(true);
      }

      // 2. dist/main.js MUST exist and inline @factory/actor-core completely
      const bundleJs = await fs.readFile(path.join(actorDir, 'dist', 'main.js'), 'utf8');
      expect(bundleJs.length).toBeGreaterThan(5_000);
      expect(bundleJs).not.toContain('@factory/actor-core');
      expect(bundleJs).toContain('x-apify-container-server-readiness-probe');
      expect(bundleJs).toContain('SANITY_CHECK_FAILED');

      // 3. Dockerfile MUST use official apify/actor-node:20 base image
      const dockerfile = await fs.readFile(path.join(actorDir, 'Dockerfile'), 'utf8');
      expect(dockerfile).toContain('FROM apify/actor-node:20');

      // 4. .actor/actor.json MUST enable Standby MCP on /mcp
      const actorJson = JSON.parse(
        await fs.readFile(path.join(actorDir, '.actor', 'actor.json'), 'utf8'),
      );
      expect(actorJson.actorSpecification).toBe(1);
      expect(actorJson.usesStandbyMode).toBe(true);
      expect(actorJson.webServerMcpPath).toBe('/mcp');
      expect(actorJson.outputSchema).toBe('./output_schema.json');

      const outputSchema = JSON.parse(
        await fs.readFile(path.join(actorDir, '.actor', 'output_schema.json'), 'utf8'),
      );
      expect(outputSchema.$schema).toBe('https://apify.com/schemas/v1/output.ide.json');
      expect(outputSchema.actorOutputSchemaVersion).toBe(1);
      expect(outputSchema.properties?.results?.template).toBe(
        '{{links.apiDefaultDatasetUrl}}/items',
      );
      expect(outputSchema.properties?.runSummary?.template).toBe(
        '{{links.apiDefaultKeyValueStoreUrl}}/records/RUN_SUMMARY',
      );

      const datasetSchema = JSON.parse(
        await fs.readFile(path.join(actorDir, '.actor', 'dataset_schema.json'), 'utf8'),
      );
      expect(datasetSchema.$schema).toBe('https://apify.com/schemas/v1/dataset.ide.json');
      expect(datasetSchema.actorSpecification).toBe(1);
      expect(typeof datasetSchema.title).toBe('string');
      expect(typeof datasetSchema.description).toBe('string');
      const dsProps = Object.values(datasetSchema.fields?.properties ?? {}) as Array<Record<string, any>>;
      expect(dsProps.length).toBeGreaterThan(0);
      for (const dsProp of dsProps) {
        expect(typeof dsProp.description).toBe('string');
        expect(dsProp.description.length).toBeGreaterThan(0);
      }

      // 5. .actor/input_schema.json MUST have pre-filled Start-ready defaults and Apify-required descriptions
      const inputSchema = JSON.parse(
        await fs.readFile(path.join(actorDir, '.actor', 'input_schema.json'), 'utf8'),
      );
      expect(inputSchema.$schema).toBe('https://apify.com/schemas/v1/input.ide.json');
      expect(typeof inputSchema.description).toBe('string');
      expect(inputSchema.description.length).toBeGreaterThan(10);
      expect(inputSchema.properties?.maxTotalChargeUsd?.minimum).toBe(0.0001);
      const propValues = Object.values(inputSchema.properties ?? {}) as Array<Record<string, any>>;
      const hasSampleInput = propValues.some(
        (p) => [p.prefill, p.default].some((sample) => Array.isArray(sample) && sample.length > 0),
      );
      expect(hasSampleInput).toBe(true);
      for (const prop of propValues) {
        expect(typeof prop.title).toBe('string');
        expect(prop.title.length).toBeGreaterThan(0);
        expect(typeof prop.description).toBe('string');
        expect(prop.description.length).toBeGreaterThan(0);
        if (prop.type === 'array') {
          expect(prop.items?.type).toBe('string');
        }
        if (prop.type === 'string' && Array.isArray(prop.enum)) {
          expect(prop.editor).toBe('select');
        }
      }
      const exampleInput = await buildExampleRunInputFromSchema(actorDir);
      expect(exampleInput?.body).toBeTruthy();
      expect(exampleInput?.body).not.toContain('helloWorld');

      // 6. Store README, icon & Chinese docs catalog parity
      const readme = await fs.readFile(path.join(actorDir, 'README.md'), 'utf8');
      expect(readme.split(/\r?\n/).length).toBeGreaterThanOrEqual(80);
      expect(readme).not.toContain('<YOUR-APIFY-USERNAME>');
      expect(readme).toContain(`https://furry-mead--${slug}.apify.actor/mcp`);
      expect(readme).toContain('apify-actor-start');
      expect(readme).toMatch(/^##\s+.*Use Cases/m);
      for (const sec of ['## 1.', '## 2.', '## 3.', '## 4.', '## 5.']) {
        expect(readme).toContain(sec);
      }

      const iconStat = await fs.stat(path.join(repoRoot, 'assets', 'icons', `${slug}.png`));
      expect(iconStat.size).toBeGreaterThan(1_000);

      const zhDocs = JSON.parse(
        await fs.readFile(path.join(repoRoot, 'tools', 'web-console', 'public', 'actor-docs.zh.json'), 'utf8'),
      );
      expect(zhDocs).toHaveProperty(slug);

      // 7. Web One-Click Cloud Upload collector packs all required files & excludes node_modules / sourcemaps
      const cloudSourceFiles = await collectActorSourceFiles(actorDir);
      const fileNames = cloudSourceFiles.map((f) => f.name);
      expect(fileNames).toContain('.actor/actor.json');
      expect(fileNames).toContain('.actor/input_schema.json');
      expect(fileNames).toContain('.actor/output_schema.json');
      expect(fileNames).toContain('.actor/dataset_schema.json');
      expect(fileNames).toContain('Dockerfile');
      expect(fileNames).toContain('package.json');
      expect(fileNames).toContain('README.md');
      expect(fileNames).toContain('dist/main.js');
      expect(fileNames.some((n) => n.includes('node_modules'))).toBe(false);
      expect(fileNames.some((n) => n.endsWith('.map'))).toBe(false);
    });
  }

  it('uses the documented CLI event and price instead of silently applying defaults', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'apify-cli-test-'));
    try {
      const cliDir = path.join(tempRoot, 'tools/create-actor/src');
      await fs.cp(path.join(repoRoot, 'tools/create-actor/src'), cliDir, { recursive: true });
      await fs.writeFile(path.join(tempRoot, 'package.json'), '{"type":"module"}');
      await promisify(execFile)(process.execPath, [
        '--import', 'tsx', path.join(cliDir, 'cli.ts'), 'test-actor',
        '--event', 'row-verified', '--price', '2.5',
      ], { cwd: repoRoot });
      const actorDef = await fs.readFile(path.join(tempRoot, 'actors/test-actor/src/actor-definition.ts'), 'utf8');
      const main = await fs.readFile(path.join(tempRoot, 'actors/test-actor/src/main.ts'), 'utf8');
      expect(actorDef).toContain("'row-verified'");
      expect(actorDef).toContain('priceUsd: 0.0025');
      expect(main).toContain('./actor-definition.js');
      for (const options of [{ pricePerThousandUsd: NaN }, { pricePerThousandUsd: -1 }, { eventName: 'apify-actor-start' }]) {
        await expect(scaffoldActor({ ...options, rootDir: tempRoot, slug: 'invalid-input' })).rejects.toThrow();
      }
      for (const badSlug of ['ab', 'a'.repeat(64), 'Bad-Upper', 'bad--slug']) {
        expect(() => validateActorSlug(badSlug)).toThrow();
      }
      expect(await fs.readdir(path.join(tempRoot, 'actors'))).toEqual(['test-actor']);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('scaffolds a standalone Actor that compiles against the shared core', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'apify-factory-test-'));
    try {
      const { actorDir, filesCreated } = await scaffoldActor({
        slug: 'trustpilot-reviews-extractor',
        rootDir: tempRoot,
        pricePerThousandUsd: 2.5,
      });

      expect(filesCreated).toContain('.actor/actor.json');
      expect(filesCreated).toContain('.actor/input_schema.json');
      expect(filesCreated).toContain('.actor/output_schema.json');
      expect(filesCreated).toContain('.actor/dataset_schema.json');
      expect(filesCreated).toContain('Dockerfile');
      expect(filesCreated).toContain('README.md');

      const generatedPkg = JSON.parse(
        await fs.readFile(path.join(actorDir, 'package.json'), 'utf8'),
      );
      expect(Object.keys(generatedPkg.dependencies)).not.toContain('@factory/actor-core');

      const generatedActorJson = JSON.parse(
        await fs.readFile(path.join(actorDir, '.actor', 'actor.json'), 'utf8'),
      );
      expect(generatedActorJson.usesStandbyMode).toBe(true);
      expect(generatedActorJson.webServerMcpPath).toBe('/mcp');

      await fs.copyFile(path.join(repoRoot, 'tsconfig.base.json'), path.join(tempRoot, 'tsconfig.base.json'));
      await fs.cp(path.join(repoRoot, 'packages/actor-core/src'), path.join(tempRoot, 'packages/actor-core/src'), { recursive: true });
      await fs.symlink(path.join(repoRoot, 'node_modules'), path.join(tempRoot, 'node_modules'), 'junction');
      const compiler = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
      await promisify(execFile)(process.execPath, [compiler, '--noEmit', '-p', path.join(actorDir, 'tsconfig.json')]);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('keeps publication targets portable and aligned with the actual Actor events', async () => {
    const allBatchTargets = [...BATCH_2_TARGETS, ...BATCH_3_TARGETS];
    const slugs = allBatchTargets.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(allBatchTargets.length);
    for (const target of allBatchTargets) {
      expect(flagshipActors).toContain(target.slug);
      expect(target.id).toBeUndefined();
      expect(target.events.length).toBeGreaterThan(0);
      const definitions = await import(`../actors/${target.slug}/src/actor-definition.ts`);
      const definition = Object.values(definitions).find(
        (value: any) => value?.name === target.slug && value?.events,
      ) as { events: Record<string, unknown> };
      expect([...target.events].sort()).toEqual(Object.keys(definition.events).sort());
    }
  });
});
