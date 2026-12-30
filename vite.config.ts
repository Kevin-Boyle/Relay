import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const service = `http://127.0.0.1:${process.env.RELAY_PORT ?? 4750}`;

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  // The page rules of the service permit no fonts or pictures inside other files.
  build: { outDir: '../../dist', emptyOutDir: true, assetsInlineLimit: 0 },
  server: {
    host: '127.0.0.1',
    // The service accepts only its own name, so the development server uses that name.
    proxy: { '/api': { target: service, changeOrigin: true, headers: { origin: service } } },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
});
