import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Pencil } from 'lucide-react';

import { Combo } from '@/components/Combo';
import { DIM, Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { toneOf } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formationsOf, numbersOf, type Formation } from '@/lib/formation';
import { formatSignedYen, formatYen } from '@/lib/formatters';
import type { RaceBets, Sum } from '@/lib/ledger';
import type { BetRecordOut } from '@/types/api';

/** まとめられない買い目がこれより多ければ畳む。 */
const FOLD = 6;

/** 1 日分の購入・払戻・収支。 */
export function SumColumns({ sum }: { sum: Sum }) {
  return (
    <dl className="grid w-full grid-cols-[1fr_1fr_1fr] gap-x-3 text-right sm:w-72">
      <Column label="購入">{formatYen(sum.stake)}</Column>
      <Column label="払戻">{sum.profit === null ? '—' : formatYen(sum.paid)}</Column>
      <Column label="収支">
        {sum.profit === null ? (
          <span className="text-warning">結果待ち</span>
        ) : (
          <span className={cn('font-bold', toneOf(sum.profit === 0 ? null : sum.profit > 0))}>
            {formatSignedYen(sum.profit)}
          </span>
        )}
      </Column>
    </dl>
  );
}

function Column({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-nowrap font-mono text-sm tabular-nums">{children}</dd>
    </div>
  );
}

interface BetLogProps {
  races: RaceBets[];
  onEdit: (race: RaceBets) => void;
}

/** 購入した馬券を、レースごと、券種ごとにまとめた一覧。`Fold` の中に置く。広い画面では 2 列に分ける。 */
export function BetLog({ races, onEdit }: BetLogProps) {
  const columns = useMemo(() => halves(races), [races]);
  return (
    <div className={cn('grid items-start gap-x-10', columns.length > 1 && 'xl:grid-cols-2')}>
      {columns.map((of) => (
        <ul key={of[0].raceId} className="min-w-0">
          {of.map((race) => (
            <RaceItem key={race.raceId} race={race} onEdit={() => onEdit(race)} wide={races.length === 1} />
          ))}
        </ul>
      ))}
    </div>
  );
}

const isHit = (b: BetRecordOut) => (b.payout ?? 0) > 0;

/** 1 レースの、おおよその段数。 */
const heightOf = (race: RaceBets) =>
  race.types.reduce((n, { type, bets }) => {
    const groups = groupsOf(type, bets);
    const rows = groups ? groups.reduce((m, g) => m + g.formations.flat().length, 0) : 1;
    return n + rows;
  }, 2);

/** 並び順を保ったまま、左右の高さの差が最も小さくなる位置で分ける。 */
function halves(races: RaceBets[]): RaceBets[][] {
  if (races.length < 2) return [races];
  const heights = races.map(heightOf);
  const total = heights.reduce((s, h) => s + h, 0);
  let left = 0;
  let best = { at: 1, gap: Infinity };
  for (let at = 1; at < races.length; at++) {
    left += heights[at - 1];
    const gap = Math.abs(total - 2 * left);
    if (gap < best.gap) best = { at, gap };
  }
  return [races.slice(0, best.at), races.slice(best.at)];
}

/** 1 レース分の馬券。`wide` は、横幅をすべて使えるときに、券種を 2 列に並べる。 */
function RaceItem({ race, onEdit, wide }: { race: RaceBets; onEdit: () => void; wide: boolean }) {
  return (
    <li className="border-t border-border py-3">
      <div className="mb-2 flex items-center gap-x-3">
        <h4 className="flex min-w-0 items-baseline gap-2 text-sm">
          <Link
            to={`/race/${race.raceId}?date=${race.date}`}
            className="hit-area focus-ring shrink-0 rounded-sm font-bold underline-offset-2 hover:underline"
          >
            {race.label}
          </Link>
          <span className="truncate text-muted-foreground">{race.name}</span>
        </h4>
        <Button variant="outline" size="sm" className="ml-auto shrink-0 px-2" aria-label={`${race.label} の馬券を編集`} onClick={onEdit}>
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          編集
        </Button>
        <span className="hidden min-w-20 shrink-0 text-right text-2xs text-muted-foreground sm:inline">
          {formatYen(race.sum.stake)}購入
        </span>
        <span
          className={cn(
            'min-w-16 shrink-0 text-right font-mono text-sm font-bold tabular-nums',
            race.sum.profit === null ? 'text-warning' : toneOf(race.sum.profit === 0 ? null : race.sum.profit > 0)
          )}
        >
          {race.sum.profit === null ? '結果待ち' : formatSignedYen(race.sum.profit)}
        </span>
      </div>
      <ul className={cn('grid gap-y-3', wide && race.types.length > 1 && 'gap-x-10 lg:grid-cols-2')}>
        {race.types.map(({ type, bets }) => (
          <TypeRow key={type} type={type} bets={bets} runners={race.runners} />
        ))}
      </ul>
    </li>
  );
}

/** 同じ金額で購入した馬券を、買い方の形にまとめる。1 つでもまとまらない金額があれば null。 */
function groupsOf(type: string, bets: BetRecordOut[]) {
  const groups: { stake: number; points: number; formations: Formation[] }[] = [];
  for (const stake of new Set(bets.map((b) => b.stake))) {
    const of = bets.filter((b) => b.stake === stake);
    const combos = of.map((b) => b.combo);
    const formations = formationsOf(type, combos);
    if (!formations) return null;
    groups.push({ stake, points: of.length, formations });
  }
  return groups;
}

/** 馬券の購入票のように、着順や軸ごとに 1 行とし、選んだ馬を並べる。 */
function FormationRows({
  rows,
  runners,
  dim,
}: {
  rows: Formation;
  runners: number | null;
  /** 的中に含まれず、薄くする馬か。 */
  dim: (no: number, label: string) => boolean;
}) {
  return (
    <dl className="grid grid-cols-[minmax(2rem,max-content)_minmax(0,1fr)] gap-x-2 gap-y-1">
      {rows.map(({ label, horses }) => (
        <div key={label} className="contents">
          <dt className="whitespace-nowrap text-2xs leading-6 text-muted-foreground">{label}</dt>
          <dd className="flex flex-wrap gap-1">
            {horses.map((n) => {
              const faded = dim(n, label) && DIM;
              return runners ? (
                <Umaban key={n} n={n} runners={runners} className={cn(faded)} />
              ) : (
                <span key={n} className={cn('font-mono text-sm tabular-nums', faded)}>{n}</span>
              );
            })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function TypeRow({ type, bets, runners }: { type: string; bets: BetRecordOut[]; runners: number | null }) {
  const [unfolded, setUnfolded] = useState(false);
  const groups = useMemo(() => groupsOf(type, bets), [type, bets]);
  const formed = groups !== null;
  const folded = !formed && bets.length > FOLD && !unfolded;
  const hits = [...new Set(bets.filter(isHit).map((b) => b.combo))];
  const shown = formed ? [] : folded ? bets.filter(isHit) : bets;
  const paid = bets.reduce((s, b) => s + (b.payout ?? 0), 0);
  const pending = bets.some((b) => b.settled_at === null);
  // 着順ごとの行では、その着順で的中した馬だけを残す。ほかの行では、的中した買い目に含まれる馬を残す
  const won = hits.map(numbersOf);
  const dim = (no: number, label: string) => {
    const place = /^([123])着$/.exec(label);
    return !pending && !won.some((of) => (place ? of[Number(place[1]) - 1] === no : of.includes(no)));
  };
  const same = bets.every((b) => b.stake === bets[0].stake);
  // 金額が 1 通りなら、点数と金額は払戻の隣にまとめる
  const cost = `${bets.length > 1 ? `${bets.length}点${same ? ' 各' : ''}` : ''}${same ? formatYen(bets[0].stake) : ''}`;
  return (
    <li className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-start gap-x-3">
      <span className="text-sm font-bold leading-6">{type}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {formed &&
          groups.map(({ stake, points, formations }) => (
            <div key={stake} className="flex w-full flex-col gap-1">
              {formations.map((rows, i) => (
                <FormationRows key={i} rows={rows} runners={runners} dim={dim} />
              ))}
              {!same && (
                <span className="text-2xs text-muted-foreground">
                  {points}点 各{formatYen(stake)}
                </span>
              )}
            </div>
          ))}
        {shown.map((b) => (
          <span key={b.id} className="inline-flex items-center">
            <Combo type={type} combo={b.combo} runners={runners} className={cn(!pending && !isHit(b) && DIM)} />
            {!same && <span className="ml-1 text-2xs text-muted-foreground">{formatYen(b.stake)}</span>}
          </span>
        ))}
        {!formed && bets.length > FOLD && (
          <Button variant="outline" size="sm" className="px-2" onClick={() => setUnfolded(!unfolded)}>
            {unfolded ? '畳む' : `${shown.length > 0 ? 'ほか' : ''}${bets.length - shown.length}点を表示`}
          </Button>
        )}
        {/* 濃淡だけでは読み上げに伝わらない */}
        {hits.length > 0 && <span className="sr-only">的中 {hits.join('、')}</span>}
      </div>
      <span className="flex flex-col items-end whitespace-nowrap sm:flex-row sm:gap-3">
        <span
          className={cn(
            'min-w-16 text-right font-mono text-sm leading-6 tabular-nums sm:order-last',
            paid > 0 ? 'font-bold text-success' : pending ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {paid > 0 ? formatYen(paid) : pending ? '結果待ち' : '不的中'}
        </span>
        <span className="text-2xs text-muted-foreground sm:leading-6">{cost}</span>
      </span>
    </li>
  );
}
