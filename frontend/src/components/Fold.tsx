import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import { cn } from '@/lib/cn';

interface FoldProps {
  title: ReactNode;
  /** 見出しの隣に添える件数や状態。畳んだままでも要点が分かるようにする。 */
  meta?: ReactNode;
  /** 行の右端に示す金額や成績。 */
  aside?: ReactNode;
  /** 開閉を呼び出し側で管理するときに渡す。渡さなければ、畳んだ状態から始める。 */
  open?: boolean;
  onToggle?: () => void;
  /** 開いたときの中身。行ごとに上下 12px の余白を持たせる。無ければ、開けない行になる。 */
  children?: ReactNode;
}

const ROW = 'flex min-h-14 w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-left';

/** 開く行を縦に並べる 1 枚の面。見出し、開いた中身、画面のほかの表の左端がそろう。 */
export function FoldList({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-border rounded-sm bg-card">{children}</div>;
}

/** 押すと中身が開く 1 行。`FoldList` の中に並べる。 */
export function Fold({ title, meta, aside, open, onToggle, children }: FoldProps) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const foldable = children != null;
  const row = (
    <>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span className="whitespace-nowrap font-bold">{title}</span>
        {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
      </span>
      {/* 狭い画面では、金額を見出しの下の段に置く */}
      {aside && <span className="order-last basis-full sm:order-none sm:basis-auto">{aside}</span>}
      <ChevronDown
        className={cn(
          'h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
          shown && 'rotate-180',
          // 開けない行でも場所を空け、上下の行と金額の右端をそろえる
          !foldable && 'invisible'
        )}
        aria-hidden="true"
      />
    </>
  );
  return (
    <div>
      <h3>
        {foldable ? (
          <button
            type="button"
            aria-expanded={shown}
            onClick={onToggle ?? (() => setOwn(!own))}
            className={cn(
              ROW,
              'rounded-sm transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary'
            )}
          >
            {row}
          </button>
        ) : (
          <span className={ROW}>{row}</span>
        )}
      </h3>
      {foldable && shown && <div className="px-4 pb-1">{children}</div>}
    </div>
  );
}
