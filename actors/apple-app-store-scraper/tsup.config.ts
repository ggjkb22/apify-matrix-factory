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
