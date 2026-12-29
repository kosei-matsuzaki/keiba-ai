import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Combo } from '@/components/Combo';
import { Umaban } from '@/components/Umaban';
import { cn } from '@/lib/cn';
import { BET_LABEL, comboPicksOf, picksOf, placeRange, type ComboPick, type Pick } from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio, formatYen } from '@/lib/formatters';
import type { EdgeRace } from '@/types/api';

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
            className="grid grid-cols-[2.5rem_minmax(0,1fr)_2.75rem_5.5rem] items-center gap-x-3 px-3 py-2 sm:grid-cols-[2.5rem_minmax(0,1fr)_7.5rem_5.5rem_4rem_5.5rem]"
          >
            <span className="text-sm font-bold">{BET_LABEL[p.bet]}</span>
            <div className="flex min-w-0 items-center gap-2">
              <Umaban n={p.runner.post_position} runners={p.runners} />
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{p.runner.horse_name}</div>
                <div className="text-2xs text-muted-foreground">
                  {r ? (
                    <Link to={r.to} className="underline-offset-2 hover:text-foreground hover:underline">
                      {r.label}
                    </Link>
                  ) : (
                    up.length > 0 && `主な要因: ${up.slice(0, 3).join('、')}`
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
            <Outcome stake={p.stake} paid={p.paid} />
          </li>
        );
      })}
    </ul>
  );
}

/** 連系の購入候補 (試験中)。 */
export function ComboList({ combos, runners }: { combos: ComboPick[]; runners: number }) {
  return (
    <ul className="divide-y divide-border rounded-sm bg-card">
      {combos.map((c) => (
        <li
          key={`${c.type} ${c.combo}`}
          className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_5.5rem] items-center gap-x-3 px-3 py-2 sm:grid-cols-[2.75rem_minmax(0,1fr)_7.5rem_4rem_5.5rem]"
        >
          <span className="text-sm font-bold">{c.type}</span>
          <Combo type={c.type} combo={c.combo} runners={runners} className="flex-wrap" />
          <Cell label="想定オッズ" className="hidden sm:block">
            {formatOdds(c.price)}
          </Cell>
          <Cell label="期待値">{formatRatio(c.ev)}</Cell>
          <Outcome stake={c.stake} paid={c.paid} />
        </li>
      ))}
    </ul>
  );
}

/** 購入額。結果が確定していれば、その金額で購入した場合の払戻を加える。 */
export function Outcome({ stake, paid }: { stake: number; paid: number | null }) {
  if (paid === null) return <Cell label="購入額">{formatYen(stake)}</Cell>;
  return (
    <Cell label={`購入額 ${formatYen(stake)}`}>
      {paid > 0 ? (
        <span className="text-success">{formatYen((paid * stake) / 100)}</span>
      ) : (
        <span className="font-normal text-muted-foreground">不的中</span>
      )}
    </Cell>
  );
}

export function Cell({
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
      <div className="whitespace-nowrap text-2xs text-muted-foreground">{label}</div>
      <div className="font-mono text-sm font-bold tabular-nums">{children}</div>
    </div>
  );
}

/** 購入候補を推奨の購入額で購入した場合の、確定済みの分の成績。締切前に選べなかった候補は数えない。 */
export function PickResult({ races }: { races: EdgeRace[] }) {
  const fixed = races.filter((r) => r.odds === 'fixed');
  const combos = fixed.flatMap(comboPicksOf);
  return (
    <div className="flex flex-col items-end">
      <ResultLine bets={picksOf(fixed)} />
      <ResultLine label="試験中" bets={combos} />
    </div>
  );
}

function ResultLine({ label, bets }: { label?: string; bets: { stake: number; paid: number | null }[] }) {
  const done = bets.filter((b) => b.paid !== null);
  if (done.length === 0) return null;
  const roi = done.reduce((s, b) => s + (b.paid! * b.stake) / 100, 0) / done.reduce((s, b) => s + b.stake, 0);
  return (
    <p className="text-sm text-muted-foreground">
      {label && <span className="mr-2 text-2xs text-warning">{label}</span>}
      {done.length}点中 {done.filter((b) => b.paid! > 0).length}点的中、回収率{' '}
      <span
        className={cn('font-mono text-base font-bold tabular-nums', roi >= 1 ? 'text-primary' : 'text-destructive')}
      >
        {formatPercent(roi, 0)}
      </span>
    </p>
  );
}
