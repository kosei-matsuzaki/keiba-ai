import { Link, useLocation } from 'react-router-dom';
import { LogOut, Moon, Sun } from 'lucide-react';

import { BrandMark } from '@/components/BrandMark';
import { useIsOwner } from '@/hooks/useHealth';
import { useTheme } from '@/hooks/useTheme';
import { cn } from '@/lib/cn';
import { isRemote } from '@/lib/remote';

// 並びは週次の作業順 (購入する → レースを見る → 収支を照合する → モデルを確かめる → 設定)。
const NAV = [
  { to: '/buy', label: '購入', match: /^\/buy/ },
  // 旧ブックマーク (/races, /upcoming, /past) から開いた直後の一瞬もここを選択中にする
  { to: '/race', label: 'レース', match: /^\/($|race|upcoming|past)/ },
  { to: '/ledger', label: '収支', match: /^\/ledger/ },
  { to: '/models', label: 'モデル', match: /^\/models/ },
  ...(isRemote ? [] : [{ to: '/settings', label: '設定', match: /^\/(settings|ingest)/ }]),
];

const ICON_BUTTON =
  'flex w-9 shrink-0 items-center justify-center text-white/75 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white';

export function Topbar() {
  const { pathname } = useLocation();
  const [theme, , toggleTheme] = useTheme();
  const owner = useIsOwner();
  const themeLabel = theme === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替';
  return (
    <header
      aria-label="トップナビゲーション"
      className="z-30 flex h-14 shrink-0 items-stretch gap-2 bg-turf px-4 text-white sm:gap-10 sm:px-6"
    >
      <Link to="/race" aria-label="KEIBA AI" className="flex items-center gap-2">
        <BrandMark className="h-5 w-5" />
        <span className="hidden text-base font-bold sm:inline">KEIBA AI</span>
      </Link>
      <nav aria-label="主要画面" className="flex flex-1 items-stretch gap-1 sm:gap-2">
        {NAV.filter(({ to }) => owner || to !== '/ledger').map(({ to, label, match }) => {
          const active = match.test(pathname);
          return (
            <Link
              key={to}
              to={to}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center border-b-[3px] border-t-[3px] border-t-transparent px-2 text-sm transition-colors sm:px-3',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white',
                active
                  ? 'border-b-white font-bold'
                  : 'border-b-transparent text-white/75 hover:text-white'
              )}
            >
              {label}
            </Link>
          );
        })}
      </nav>
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={themeLabel}
        title={themeLabel}
        className={ICON_BUTTON}
      >
        {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </button>
      {isRemote && (
        <form method="post" action="/logout" className="flex">
          <button type="submit" aria-label="ログアウト" title="ログアウト" className={ICON_BUTTON}>
            <LogOut className="h-4 w-4" />
          </button>
        </form>
      )}
    </header>
  );
}
