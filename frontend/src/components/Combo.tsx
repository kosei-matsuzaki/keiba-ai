import { Fragment } from 'react';
import { ChevronRight } from 'lucide-react';

import { Umaban } from '@/components/Umaban';
import { cn } from '@/lib/cn';

interface ComboProps {
  type: string;
  /** 「3-7-12」。馬単と三連単は「3→7→12」。 */
  combo: string;
  /** 出走頭数。分からなければ、色を付けずに数字のみを表示する。 */
  runners: number | null;
  className?: string;
}

/** 着順どおりに当てる券種。馬番の間に矢印を入れ、順番があることを示す。 */
const ORDERED = ['馬単', '三連単'];

/** 買い目を枠色の馬番で並べる。枠連の数字は枠番なので、枠の色をそのまま使用する。 */
export function Combo({ type, combo, runners, className }: ComboProps) {
  const numbers = combo.split(/[-→]/).map(Number);
  if (!runners || numbers.some((n) => !Number.isInteger(n) || n < 1)) {
    return <span className={cn('font-mono text-sm tabular-nums', className)}>{combo}</span>;
  }
  const arrow = ORDERED.includes(type);
  return (
    <span role="img" aria-label={combo} className={cn('inline-flex items-center gap-1', className)}>
      {numbers.map((n, i) => (
        <Fragment key={i}>
          {i > 0 && arrow && <ChevronRight className="-mx-1 h-3 w-3 text-muted-foreground" aria-hidden="true" />}
          {/* 8 頭以下では馬番と枠番が一致する */}
          <Umaban n={n} runners={type === '枠連' ? 8 : runners} />
        </Fragment>
      ))}
    </span>
  );
}
