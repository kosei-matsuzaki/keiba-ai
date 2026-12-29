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
  /** 開いたときの中身。無ければ、開けない行になる。 */
  children?: ReactNode;
}

const ROW = 'flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-left';

/** 押すと中身が開く 1 行。縦に並べると、罫線で区切られた一覧になる。 */
export function Fold({ title, meta, aside, open, onToggle, children }: FoldProps) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const foldable = children != null;
  const row = (
    <>
      <span className={cn('flex flex-1 items-center gap-2 text-sm', !foldable && 'pl-6')}>
        {foldable && (
          <ChevronDown
            className={cn('h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none', !shown && '-rotate-90')}
            aria-hidden="true"
          />
        )}
        <span className="shrink-0 whitespace-nowrap font-bold">{title}</span>
        {meta && <span className="min-w-32 text-xs text-muted-foreground">{meta}</span>}
      </span>
      {aside}
    </>
  );
  return (
    <div className="border-b border-border first:border-t">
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
      {foldable && shown && <div className="pb-4 sm:pl-6">{children}</div>}
    </div>
  );
}
