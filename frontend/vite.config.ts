import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * デモモードでだけ、MSW の Service Worker を `/mockServiceWorker.js` で配る。
 *
 * public/ に置くと通常のビルドにも入るため、node_modules から直接返す。インストールした msw と
 * 必ず同じ版になる利点もある。
 */
const demoWorker = (): Plugin => ({
  name: 'keiba-demo-worker',
  apply: (_config, { mode, command }) => mode === 'demo' && command === 'serve',
  configureServer(server) {
    const file = path.resolve(__dirname, 'node_modules/msw/lib/mockServiceWorker.js');
    server.middlewares.use('/mockServiceWorker.js', (_req, res) => {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(readFileSync(file));
    });
  },
});

export default defineConfig({
  plugins: [react(), demoWorker()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/__tests__/setup.ts'],
    globals: true,
    // 既定の 5 秒では、全ファイルを並列実行したときに jsdom の環境構築が重なり、
    // タイムアウトする (単体実行では成功し、全体実行でのみ失敗する)。
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
