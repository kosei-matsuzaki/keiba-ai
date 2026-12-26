import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Umaban } from '@/components/Umaban';
import { cn } from '@/lib/cn';
import { BET_LABEL, placeRange, type Pick } from '@/lib/edge';
import { formatCount, formatOdds, formatPercent, formatRatio } from '@/lib/formatters';

interface PickListProps {
  picks: Pick[];
  /** レース名の列。1 レースだけを表示する画面では渡さない。 */
  race?: (raceId: string) => { label: string; to: string };
}

/** 購入候補の一覧。結果が確定していれば、的中と払戻も並べる。 */
export function PickList({ picks, race }: PickListProps) {
  return (
    <ul className="divide-y divide-border rounded-sm bg-card">
      {picks.map((p) => {
        const r = race?.(p.raceId);
        const up = (p.runner.factors?.[p.bet] ?? []).filter((x) => x.effect >= 0.03 * p.market).map((x) => x.label);
        return (
          <li
            key={`${p.raceId}-${p.bet}-${p.runner.post_position}`}
            className="grid grid-cols-[2.5rem_minmax(0,1fr)_2.75rem_3.25rem] items-center gap-x-3 px-3 py-2 sm:grid-cols-[2.5rem_minmax(0,1fr)_7.5rem_5.5rem_4rem_6rem]"
          >
            <span className="text-sm font-bold">{BET_LABEL[p.bet]}</span>
            <div className="flex min-w-0 items-center gap-2">
              <Umaban n={p.runner.post_position} runners={p.runners} />
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{p.runner.horse_name}</div>
                <div className="truncate text-2xs text-muted-foreground">
                  {r ? (
                    <Link to={r.to} className="underline-offset-2 hover:text-foreground hover:underline">
                      {r.label}
                    </Link>
                  ) : up.length > 0 ? (
                    `${up.slice(0, 2).join('・')}を市場より高く評価`
                  ) : (
                    '券種間のオッズの差から選定'
                  )}
                </div>
              </div>
            </div>
            <Cell label="AI / 市場" className="hidden sm:block">
              {formatPercent(p.ai, 0)}
              <span className="font-normal text-muted-foreground"> / {formatPercent(p.market, 0)}</span>
            </Cell>
            <Cell label={`${BET_LABEL[p.bet]}オッズ`} className="hidden sm:block">
              {p.bet === 'place' ? placeRange(p.runner) : formatOdds(p.odds)}
            </Cell>
            <Cell label="期待値">
              <span className="text-primary">{formatRatio(p.ev)}</span>
            </Cell>
            {p.paid != null && (
              <Cell label="結果">
                {p.paid > 0 ? (
                  <span className="text-primary">{formatCount(p.paid)}円</span>
                ) : (
                  <span className="font-normal text-muted-foreground">不的中</span>
                )}
              </Cell>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Cell({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('text-right', className)}>
      <div className="text-2xs text-muted-foreground">{label}</div>
      <div className="font-mono text-sm font-bold tabular-nums">{children}</div>
    </div>
  );
}

/** 1 点 100 円で購入した場合の、確定済みの分の収支。締切前に選べなかった候補は数えない。 */
export function PickResult({ picks }: { picks: Pick[] }) {
  const done = picks.filter((p) => p.fixed && p.paid != null);
  if (done.length === 0) return null;
  const paid = done.reduce((s, p) => s + (p.paid ?? 0), 0);
  const hits = done.filter((p) => (p.paid ?? 0) > 0).length;
  const roi = paid / (done.length * 100);
  return (
    <p className="text-sm text-muted-foreground">
      {done.length}点中 {hits}点的中、回収率{' '}
      <span
        className={cn(
          'font-mono text-base font-bold tabular-nums',
          roi >= 1 ? 'text-primary' : 'text-destructive'
        )}
      >
        {formatPercent(roi, 0)}
      </span>
    </p>
  );
}
