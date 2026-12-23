import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths, so the built page can be hosted in any folder.
  base: './',
  worker: { format: 'es' },
});
