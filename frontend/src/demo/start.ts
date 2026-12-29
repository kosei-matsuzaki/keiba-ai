/**
 * デモモード (`pnpm dev:demo`)。API の代わりに、ブラウザーの中の MSW が架空のデータを返す。
 *
 * 画面写真の撮影 (scripts/screenshots.mjs) に使う。取り込んだデータは JRA-VAN の規約で
 * 外部に見せられないため、README とポートフォリオには、このモードで撮った画面だけを載せる。
 */
import { setupWorker } from 'msw/browser';

import { installDemoClock } from './clock';
import { handlers } from './handlers';

export async function startDemo() {
  installDemoClock();
  await setupWorker(...handlers).start({
    // 一覧に無い要求 (画面の部品や書体) は、そのまま通す。`/api/*` は handlers の最後で 404 にしている
    onUnhandledRequest: 'bypass',
    quiet: true,
  });
  // 撮影のスクリプトは、この印が無い画面 (実際のデータの画面) を撮らない
  document.documentElement.dataset.demo = 'msw';
}
