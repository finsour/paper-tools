import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string) => fileURLToPath(new URL(`./packages/${path}`, import.meta.url));

export default defineConfig({
  // The tests read the sources, so they need no build first.
  resolve: { alias: { 'jbig2-encoder': src('jbig2-encoder/src/index.ts') } },
  test: { include: ['packages/*/tests/**/*.test.ts'], testTimeout: 30_000 },
});
