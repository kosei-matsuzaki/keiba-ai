import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { router } from './router';
import { queryClient } from './lib/query-client';
import { Toaster } from '@/components/ui/toaster';
import './globals.css';

// 初回描画前のテーマ適用 (FOUC 回避): React のレンダリング前に localStorage から
// 復元して html.classList に反映する。以後の切り替えは useTheme hook が担当する。
(() => {
  try {
    const saved = window.localStorage.getItem('keiba-ai:theme');
    const theme = saved === 'light' ? 'light' : 'dark';
    if (theme === 'dark') document.documentElement.classList.add('dark');
  } catch {
    document.documentElement.classList.add('dark');
  }
})();

function render() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster />
      </QueryClientProvider>
    </React.StrictMode>
  );
}

// デモモード (`pnpm dev:demo`) では、架空のデータを返す MSW を起動してから描画する。
// 条件はビルドの時点で決まるため、通常のビルドには src/demo/ も msw も含まれない。
if (import.meta.env.VITE_DEMO === '1') {
  import('./demo/start').then(({ startDemo }) => startDemo()).then(render);
} else {
  render();
}
