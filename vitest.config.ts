import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@factory/actor-core': path.resolve(import.meta.dirname, 'packages/actor-core/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'packages/**/*.test.ts', 'actors/**/*.test.ts', 'tools/**/*.test.ts'],
    testTimeout: 30000,
    globals: false,
  },
});
