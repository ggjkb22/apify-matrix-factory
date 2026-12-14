import fs from 'node:fs/promises';
import path from 'node:path';

export interface CreateActorOptions {
  slug: string;
  rootDir: string;
  title?: string;
  eventName?: string;
  pricePerThousandUsd?: number;
  force?: boolean;
}

function slugToTitle(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function slugToSnake(slug: string): string {
  return slug.replace(/-/g, '_');
}

export function validateActorSlug(slug: string): void {
  if (slug.length < 3 || slug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error(
      `Invalid Actor slug "${slug}". Must be 3–63 chars lowercase kebab-case (e.g., "tiktok-shop-product-scraper").`,
    );
  }
}

export async function scaffoldActor(options: CreateActorOptions): Promise<{
  actorDir: string;
  filesCreated: string[];
}> {
  validateActorSlug(options.slug);

  const actorDir = path.resolve(options.rootDir, 'actors', options.slug);
  const title = (options.title?.trim() || slugToTitle(options.slug));
  const eventName = options.eventName ?? 'item-scraped';
  const pricePerThousand = options.pricePerThousandUsd ?? 2.5;
  const pricePerItem = Number((pricePerThousand / 1000).toFixed(6));
  if (
    eventName.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(eventName) ||
    eventName.startsWith('apify-')
  ) {
    throw new Error('Choose a lowercase, hyphen-separated custom event name (max 64 chars).');
  }
  if (!Number.isFinite(pricePerThousand) || pricePerThousand <= 0 || pricePerItem <= 0) {
    throw new Error('Price per 1,000 events must be finite and yield a positive per-event price.');
  }
  const mcpToolName = `run_${slugToSnake(options.slug)}`;

  const actorJson = {
    actorSpecification: 1,
    name: options.slug,
    title,
    description: `Fast, pure-HTTP ${title} with Pay-Per-Event pricing and built-in Standby MCP Server for AI Agents.`,
    version: '1.0',
    buildTag: 'latest',
    usesStandbyMode: true,
    webServerMcpPath: '/mcp',
    categories: ['AUTOMATION', 'AI', 'DEVELOPER_TOOLS'],
    meta: {
      templateId: 'apify-matrix-factory-ppe-mcp',
    },
    inputSchema: './input_schema.json',
    outputSchema: './output_schema.json',
    dockerfile: '../Dockerfile',
    storages: {
      dataset: './dataset_schema.json',
    },
  };

  const inputSchemaJson = {
    $schema: 'https://apify.com/schemas/v1/input.ide.json',
    title: `${title} Input`,
    description: `Configure target queries or URLs, result limit, and optional USD spend cap for ${title}. Pre-filled to run immediately.`,
    type: 'object',
    schemaVersion: 1,
    properties: {
      queries: {
        title: 'Target Queries or URLs',
        type: 'array',
        items: { type: 'string' },
        description: 'Enter one or more target queries, domains, or URLs. Pre-filled so you can click Start immediately!',
        editor: 'stringList',
        default: ['apify.com'],
        prefill: ['apify.com'],
        minItems: 1,
      },
      maxItems: {
        title: 'Max Results',
        type: 'integer',
        description: 'Maximum number of verified items to return.',
        default: 20,
        prefill: 20,
        minimum: 1,
        maximum: 10000,
      },
      maxTotalChargeUsd: {
        title: 'Max Total Charge (USD Safety Cap)',
        type: 'number',
        description: 'Optional hard budget ceiling in USD for this run.',
        minimum: 0.0001,
      },
      proxyConfiguration: {
        title: 'Proxy Configuration (Optional)',
        type: 'object',
        description: 'Defaults to $0 direct HTTP fingerprint rotation. Configure datacenter proxies only if needed.',
        editor: 'proxy',
        sectionCaption: 'Advanced & Proxy Settings',
      },
    },
    required: ['queries'],
  };

  const datasetSchemaJson = {
    $schema: 'https://apify.com/schemas/v1/dataset.ide.json',
    actorSpecification: 1,
    title: `${title} Dataset`,
    description: `Verified structured records extracted by ${title}.`,
    fields: {
      type: 'object',
      properties: {
        query: { type: 'string', title: 'Query', description: 'Original target query or URL supplied in input.' },
        title: { type: 'string', title: 'Title', description: 'Extracted primary page title or headline.' },
        url: { type: 'string', title: 'URL', description: 'Final resolved canonical target URL.' },
        scrapedAt: { type: 'string', title: 'Scraped At', description: 'ISO-8601 UTC timestamp when the record was scraped.' },
      },
    },
    views: {
      overview: {
        title: 'Overview',
        transformation: {
          fields: ['query', 'title', 'url', 'scrapedAt'],
        },
        display: {
          component: 'table',
          properties: {
            query: { label: 'Query', format: 'text' },
            title: { label: 'Title', format: 'text' },
            url: { label: 'Target URL', format: 'link' },
            scrapedAt: { label: 'Scraped At', format: 'date' },
          },
        },
      },
    },
  };

  const packageJson = {
    name: options.slug,
    version: '1.0.0',
    private: true,
    description: `${title} — Standalone Apify PPE + Standby MCP Actor`,
    type: 'module',
    main: 'dist/main.js',
    scripts: {
      build: 'tsup',
      start: 'node dist/main.js',
      'start:standby': 'node dist/main.js --standby',
      prepush: 'npm run build',
    },
    dependencies: {
      '@modelcontextprotocol/sdk': '^1.32.0',
      apify: '^3.8.0',
      'got-scraping': '^4.2.0',
      zod: '^4.6.7',
    },
    overrides: {
      '@crawlee/core': { minimatch: '11.0.10' },
      'get-uri@6.0.5': { 'basic-ftp': '6.2.6' },
    },
  };

  const tsconfigJson = {
    extends: '../../tsconfig.base.json',
    compilerOptions: {
      baseUrl: '.',
      paths: {
        '@factory/actor-core': ['../../packages/actor-core/src/index.ts'],
      },
      noEmit: true,
    },
    include: ['src/**/*.ts', 'tsup.config.ts'],
  };

  const tsupConfigTs = `import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  splitting: false,
  sourcemap: true,
  // Bundle @factory/actor-core directly into dist/main.js for 100% standalone Apify Cloud Docker builds
  noExternal: [/^@factory\\//],
  external: [
    'apify',
    'crawlee',
    /^@crawlee\\//,
    'got-scraping',
    '@modelcontextprotocol/sdk',
    /^@modelcontextprotocol\\/sdk\\//,
    'zod',
    /^zod\\//,
  ],
});
`;

  const dockerfile = `FROM apify/actor-node:20

COPY package*.json ./
RUN npm --quiet set progress=false \\
    && npm install --omit=dev --omit=optional \\
    && rm -rf ~/.npm

COPY .actor ./.actor
COPY dist ./dist
COPY README.md ./README.md

CMD ["node", "dist/main.js"]
`;

  const dockerignore = `node_modules
storage
apify_storage
crawlee_storage
.git
src
*.test.ts
tsconfig.json
tsup.config.ts
.env
*.log
dist/*.map
`;

  const actorDefinitionTs = `import { z } from 'zod';
import {
  cleanStringList,
  defineMcpTool,
  isAbortError,
  isUnusableHtmlPage,
  ProxyConfigurationSchema,
  type DualModeActorDefinition,
  type HttpEngine,
} from '@factory/actor-core';

const actorTitle = ${JSON.stringify(title)};

export const InputSchema = z.object({
  queries: cleanStringList(1).default(['apify.com']),
  maxItems: z.number().int().min(1).max(10000).default(20),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema,
});

export type ActorInput = z.infer<typeof InputSchema>;

export interface ScrapedRecord {
  [key: string]: unknown;
  query: string;
  title: string;
  url: string;
  scrapedAt: string;
}

function normalizeTargetUrl(rawQuery: string): string | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\\/\\//i.test(trimmed) ? trimmed : \`https://\${trimmed}\`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

function decodeTitleEntities(raw: string): string {
  return raw
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\\s+/g, ' ')
    .trim();
}

async function fetchVerifiedPage(http: HttpEngine, targetUrl: string, query: string): Promise<ScrapedRecord | null> {
  const res = await http.request({ url: targetUrl, method: 'GET', publicTarget: true, http2: false });
  if (res.statusCode !== 200 || isUnusableHtmlPage(res.text, res.headers)) return null;
  const rawTitle = res.text.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1];
  const title = rawTitle ? decodeTitleEntities(rawTitle.replace(/<[^>]+>/g, ' ')) : '';
  if (!title) return null;
  return { query, title, url: res.url || targetUrl, scrapedAt: new Date().toISOString() };
}

export const actorDefinition: DualModeActorDefinition<typeof InputSchema> = {
  name: '${options.slug}',
  version: '1.0.0',
  description: ${JSON.stringify(title + ' with Pay-Per-Event billing guard and Standby MCP endpoint.')},
  inputSchema: InputSchema,
  events: {
    '${eventName}': {
      priceUsd: ${pricePerItem},
      title: 'Scraped Item',
      description: 'Charged once per verified, non-empty item returned.',
      requiredFields: ['query', 'title', 'url'],
    },
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http, billing, log, isAborting }) => {
    let emitted = 0;
    let attempted = 0;
    let failed = 0;
    let lastError: unknown;
    const seenUrls = new Set<string>();
    const limit = Math.min(input.maxItems, billing.estimateMaxAffordableItems('${eventName}'));
    for (const rawQuery of input.queries) {
      if (isAborting() || billing.isBudgetExhausted() || emitted >= limit) break;
      const canonicalUrl = normalizeTargetUrl(rawQuery);
      if (!canonicalUrl || seenUrls.has(canonicalUrl)) continue;
      seenUrls.add(canonicalUrl);
      attempted += 1;

      try {
        const record = await fetchVerifiedPage(http, canonicalUrl, rawQuery.trim());
        if (!record) continue;

        const { pushed } = await billing.chargeAndPush(record, {
          eventName: '${eventName}',
        });
        if (pushed) {
          emitted += 1;
          log.info(\`Scraped verified item #\${emitted}: \${record.title}\`);
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        failed += 1;
        lastError = err;
        log.warning(\`Skipping "\${rawQuery}": \${err instanceof Error ? err.message : String(err)}\`);
      }
    }
    if (attempted > 0 && failed === attempted && emitted === 0 && lastError) {
      throw lastError;
    }
    return { emitted, failed };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: '${mcpToolName}',
      description: ${JSON.stringify('Run ' + title + ' in real time and return structured JSON records.')},
      inputShape: {
        queries: z.array(z.string().trim().min(1)).min(1).describe('Target queries or URLs'),
        maxItems: z.number().int().min(1).max(100).default(10).describe('Max items to return'),
      },
      handler: async ({ args, http, billing, isAborting }) => {
        const items: ScrapedRecord[] = [];
        const seenUrls = new Set<string>();
        const limit = Math.min(args.maxItems, billing.estimateMaxAffordableItems('${eventName}'));
        for (const rawQuery of args.queries) {
          if (isAborting?.() || items.length >= limit || billing.isBudgetExhausted()) break;
          const canonicalUrl = normalizeTargetUrl(rawQuery);
          if (!canonicalUrl || seenUrls.has(canonicalUrl)) continue;
          seenUrls.add(canonicalUrl);
          try {
            const record = await fetchVerifiedPage(http, canonicalUrl, rawQuery.trim());
            if (record) items.push(record);
          } catch (err) {
            if (isAbortError(err)) throw err;
            // Skip unreachable target in batch MCP call
          }
        }
        return {
          items,
          chargeEventName: '${eventName}',
          summaryText: \`Extracted \${items.length} verified records via \${actorTitle}.\`,
        };
      },
    }),
  ],
};
`;

  const mainTs = `import { runDualModeActor } from '@factory/actor-core';
import { actorDefinition } from './actor-definition.js';

await runDualModeActor(actorDefinition);
`;

  const readmeMd = `# ${title} (Pay-Per-Event + MCP Server)

Extract clean, structured data in seconds with **zero login cookies**, **zero browser overhead**, and **strict Pay-Per-Event protection** — you only pay for verified, non-empty results. Built-in **Apify Standby MCP Server** lets Claude Desktop, Cursor, n8n, and custom AI Agents invoke this scraper in real time.

---

## Why Use ${title} & Key Use Cases

- **Zero-Browser Speed & Reliability**: Pure HTTP extraction avoids Chromium memory overhead and runs cleanly in 256 MB containers.
- **Pay-Per-Event Quality Guard**: Built-in \`BillingGuard\` blocks charges on empty, 404, or anti-bot pages automatically.
- **Workflow Automation**: Connect structured JSON outputs directly to n8n, Make, Zapier, Airtable, or data warehouses.
- **Native AI Agent Integration**: Expose real-time extraction over Streamable HTTP MCP (\`/mcp\`) for Claude, Cursor, and custom LLM agents.

---

## 1. What Goes In (Input Parameters)

Click **Start** right away using the pre-filled defaults, or customize your run:

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| \`queries\` | \`string[]\` | \`["apify.com"]\` | Target domains, keywords, or URLs to extract |
| \`maxItems\` | \`integer\` | \`20\` | Maximum verified records to output |
| \`maxTotalChargeUsd\` | \`number\` | *(optional)* | Hard USD budget cap — stops immediately when reached |

### Example Input JSON

\`\`\`json
{
  "queries": ["apify.com"],
  "maxItems": 20
}
\`\`\`

---

## 2. Sample JSON Output

\`\`\`json
{
  "query": "apify.com",
  "title": "Apify: Full-stack web scraping and data extraction platform",
  "url": "https://apify.com/",
  "scrapedAt": "2026-12-01T09:00:00.000Z"
}
\`\`\`

---

## 3. Transparent Pay-Per-Event Pricing

Apify charges a separate \`apify-actor-start\` event at $0.00005 per GB of allocated memory (minimum one event per start). Result-event prices are listed separately.

| Event Name | FREE Tier | BRONZE | SILVER | GOLD | When Charged |
| :--- | :--- | :--- | :--- | :--- | :--- |
| \`${eventName}\` | **$${pricePerThousand.toFixed(2)} / 1,000** | **$${(pricePerThousand * 0.9).toFixed(2)} / 1,000** | **$${(pricePerThousand * 0.8).toFixed(2)} / 1,000** | **$${(pricePerThousand * 0.7).toFixed(2)} / 1,000** | Only when a non-empty, verified record passes sanity check |

---

## 4. Connect to Claude / Cursor / AI Agents via Standby MCP

This Actor natively exposes a **Streamable HTTP MCP Server** at \`/mcp\`:

\`\`\`json
{
  "mcpServers": {
    "${options.slug}": {
      "type": "streamable-http",
      "url": "https://<ACTOR-OWNER-USERNAME>--${options.slug}.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_APIFY_API_TOKEN>"
      }
    }
  }
}
\`\`\`

**Available MCP Tool:** \`${mcpToolName}\`

You can also connect via the official **Apify Multi-Tool MCP Gateway**:

\`\`\`text
https://mcp.apify.com/?tools=<ACTOR-OWNER-USERNAME>/${options.slug}
\`\`\`

---

## 5. Frequently Asked Questions (FAQ)

- **Am I charged if a target returns 404, empty data, or blocks the request?**
  No result event is charged. Our built-in \`BillingGuard\` inspects every record before billing and suppresses charges on empty, malformed, or blocked responses.
- **Are duplicate input queries billed twice?**
  **No.** Duplicate targets in a batch or MCP call are automatically deduplicated before network requests and billing.
- **Do I need expensive residential proxies or cookies?**
  **No.** Pure HTTP fingerprint rotation works out of the box with zero cookies or headless browser overhead.
- **How do I cap my spend?**
  Set \`maxTotalChargeUsd\` in input or configure Apify's native *Maximum cost per run* limit in Console.
`;

  const outputSchemaJson = {
    $schema: 'https://apify.com/schemas/v1/output.ide.json',
    actorOutputSchemaVersion: 1,
    title: `${title} Output`,
    description: `Verified structured results extracted by ${title}.`,
    properties: {
      results: {
        type: 'string',
        title: 'Results (Full JSON)',
        template: '{{links.apiDefaultDatasetUrl}}/items',
      },
      overview: {
        type: 'string',
        title: 'Overview Table',
        template: '{{links.apiDefaultDatasetUrl}}/items?view=overview',
      },
      runSummary: {
        type: 'string',
        title: 'Run Summary & PPE Margin Telemetry',
        description: 'Execution summary, event counts, and unit-economics telemetry stored in Default Key-Value Store.',
        template: '{{links.apiDefaultKeyValueStoreUrl}}/records/RUN_SUMMARY',
      },
    },
  };

  const filesToWrite: Array<[string, string]> = [
    ['.actor/actor.json', `${JSON.stringify(actorJson, null, 2)}\n`],
    ['.actor/input_schema.json', `${JSON.stringify(inputSchemaJson, null, 2)}\n`],
    ['.actor/output_schema.json', `${JSON.stringify(outputSchemaJson, null, 2)}\n`],
    ['.actor/dataset_schema.json', `${JSON.stringify(datasetSchemaJson, null, 2)}\n`],
    ['package.json', `${JSON.stringify(packageJson, null, 2)}\n`],
    ['tsconfig.json', `${JSON.stringify(tsconfigJson, null, 2)}\n`],
    ['tsup.config.ts', tsupConfigTs],
    ['Dockerfile', dockerfile],
    ['.dockerignore', dockerignore],
    ['src/actor-definition.ts', actorDefinitionTs],
    ['src/main.ts', mainTs],
    ['README.md', readmeMd],
  ];

  await fs.mkdir(path.dirname(actorDir), { recursive: true });
  try {
    await fs.mkdir(actorDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!options.force || !(await fs.lstat(actorDir)).isDirectory()) {
      throw new Error(`Directory already exists: ${actorDir} (pass --force to overwrite an Actor directory)`);
    }
  }
  const created: string[] = [];
  for (const [relPath, content] of filesToWrite) {
    const fullPath = path.join(actorDir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf8');
    created.push(relPath);
  }

  return { actorDir, filesCreated: created };
}
