import { defineConfig } from 'vite';
export default defineConfig({
  root: 'ui',
  optimizeDeps: { include: ['studio-typescript', '@lezer/markdown'] },
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: { outDir: '../dist', emptyOutDir: true },
});
