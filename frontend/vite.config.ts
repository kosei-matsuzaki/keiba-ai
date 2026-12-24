import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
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
