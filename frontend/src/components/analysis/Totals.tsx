import type { ReactNode } from 'react';

import { InfoTip } from '@/components/InfoTip';
import { useTween } from '@/hooks/useTween';
import { FEW_HITS, toneOf, type Result } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formatCount, formatPercent, formatSignedYen } from '@/lib/formatters';

interface TotalsProps {
  total: Result['total'];
  /** 回収率以外の値の下に添える 1 行。画面によって知りたい内訳が違う。 */
  notes: { profit: string; hitRate: string; bets: string };
  profitHint?: string;
}

/** 回収率・収支・的中率・点数。条件を変えると、前の値から滑らかに変わる。 */
export function Totals({ total, notes, profitHint }: TotalsProps) {
  const [roi, profit, hitRate, bets] = useTween([total.roi ?? 0, total.profit, total.hitRate ?? 0, total.bets]);
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Figure
          label="回収率"
          value={formatPercent(roi)}
          className={toneOf((total.roi ?? 0) >= 1)}
          note={total.ci && `95% 区間 ${formatPercent(total.ci[0], 0)}〜${formatPercent(total.ci[1], 0)}`}
          hint="払戻の合計を購入額の合計で割った値です。95% 区間は、開催日ごとのばらつきから計算した目安です。区間が 100% をまたぐ場合は、黒字か赤字かを判断できません。"
        />
        <Figure
          label="収支"
          value={formatSignedYen(profit)}
          className={toneOf(total.profit === 0 ? null : total.profit > 0)}
          note={notes.profit}
          hint={profitHint}
        />
        <Figure label="的中率" value={formatPercent(hitRate)} note={notes.hitRate} />
        <Figure label="点数" value={formatCount(Math.round(bets))} note={notes.bets} />
      </dl>
      {total.hits < FEW_HITS && (
        <p className="mt-3 text-xs text-warning">
          的中が {total.hits}点と少ないため、回収率と的中率は参考値です。
        </p>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  note,
  hint,
  className,
}: {
  label: string;
  value: string;
  note?: ReactNode;
  hint?: string;
  className?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-2xs text-muted-foreground">
        {label}
        {hint && <InfoTip label={label} text={hint} />}
      </dt>
      <dd className={cn('text-kpi mt-1 whitespace-nowrap', className)}>{value}</dd>
      {note && <dd className="mt-1 text-2xs text-muted-foreground">{note}</dd>}
    </div>
  );
}
