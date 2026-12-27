import { useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';

import { Topbar } from '@/components/Topbar';
import { fetchHealth } from '@/lib/api';

/**
 * AppShell: Topbar (top) + scrollable main area (below).
 * The Outlet renders the current route's component.
 */
export function App() {
  // ky API client は遅延初期化のため、最初の fetch で TLS handshake が発生する。
  // App のマウント直後に fetchHealth() を呼び、結果を待たずに進めることで、
  // 各ページのポーリングが始まる前に client を初期化しておく。
  useEffect(() => {
    fetchHealth().catch(() => {
      // 起動直後に backend の準備ができていない可能性があるため、失敗は無視する。
      // 各ページの useQuery が改めて再試行する。
    });
  }, []);

  // スクロールするのは window ではなく main のため、別の画面へ移っても位置が残る。
  // リンクで移ったときは先頭から表示し、ブラウザの「戻る」では動かさない。
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const action = useNavigationType();
  useEffect(() => {
    if (action !== 'POP' && main.current) main.current.scrollTop = 0;
  }, [pathname, action]);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <Topbar />
      {/* 1920px 幅でカードが伸びきって視線移動が長くなるのを防ぐため、
          コンテンツ幅に上限を設ける。横に広げたい表は、その表で
          max-w-none / overflow-x-auto を指定する。 */}
      <main ref={main} aria-label="メインコンテンツ" className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1440px]">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
