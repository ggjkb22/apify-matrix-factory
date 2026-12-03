import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  splitting: false,
  sourcemap: true,
  // Inline @factory/actor-core directly into dist/main.js so `apify push` builds standalone in Cloud Docker
  noExternal: [/^@factory\//],
  external: [
    'apify',
    'crawlee',
    'got-scraping',
    '@modelcontextprotocol/sdk',
    /^@modelcontextprotocol\/sdk\//,
    'zod',
    /^zod\//,
  ],
});
