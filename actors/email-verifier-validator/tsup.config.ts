import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  splitting: false,
  sourcemap: true,
  clean: true,
  bundle: true,
  noExternal: [/^@factory\//],
  external: [
    'apify',
    'crawlee',
    'got-scraping',
    '@modelcontextprotocol/sdk',
    /^@modelcontextprotocol\//,
    'zod',
    /^zod\//,
  ],
});
