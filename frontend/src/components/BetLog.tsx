import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, Plus, Trash2 } from 'lucide-react';

import { Combo } from '@/components/Combo';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { useDeleteBets } from '@/hooks/useDeleteBets';
import { toneOf } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formationsOf, type Formation } from '@/lib/formation';
import { formatSignedYen, formatYen } from '@/lib/formatters';
import type { RaceBets, Sum } from '@/lib/ledger';
import type { BetRecordOut } from '@/types/api';

/** まとめられない買い目がこれより多ければ畳み、的中したものだけを見せる。 */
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
  onAdd: (race: RaceBets) => void;
  /** 広い画面で、高さが近くなるように 2 列へ分ける。 */
  split?: boolean;
  /** 1 レースだけの画面で、画面の見出しと重なるレース名と合計を省く。 */
  bare?: boolean;
}

/** 購入した馬券を、レースごと、券種ごとにまとめた一覧。`Fold` の中に置く。 */
export function BetLog({ races, onAdd, split = false, bare = false }: BetLogProps) {
  const columns = useMemo(() => (split ? halves(races) : [races]), [races, split]);
  return (
    <div className={cn('grid items-start gap-x-10', columns.length > 1 && 'xl:grid-cols-2')}>
      {columns.map((of) => (
        <ul key={of[0].raceId} className="min-w-0">
          {of.map((race) => (
            <RaceItem key={race.raceId} race={race} onAdd={() => onAdd(race)} bare={bare} />
          ))}
        </ul>
      ))}
    </div>
  );
}

/** 1 レースの、おおよその段数。 */
const heightOf = (race: RaceBets) =>
  race.types.reduce((n, { type, bets }) => {
    const groups = groupsOf(type, bets);
    return n + (groups ? groups.reduce((m, g) => m + g.formations.flat().length + (g.hits.length > 0 ? 1 : 0), 0) : 1);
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

function RaceItem({ race, onAdd, bare }: { race: RaceBets; onAdd: () => void; bare: boolean }) {
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<number[]>([]);
  const remove = useDeleteBets();
  const all = race.types.flatMap((t) => t.bets.map((b) => b.id));
  const toggle = (id: number) =>
    setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const finish = () => {
    setEditing(false);
    setChosen([]);
  };
  const edit = (
    <Button
      variant={bare ? 'outline' : 'ghost'}
      size="sm"
      className={cn(!bare && '-ml-2 px-2')}
      aria-label={`${race.label} の記録を${editing ? '編集し終える' : '編集'}`}
      onClick={() => (editing ? finish() : setEditing(true))}
    >
      {editing ? '完了' : '編集'}
    </Button>
  );

  return (
    <li className="border-t border-border py-3">
      {!bare && (
        <div className="mb-1 flex items-center gap-x-3">
          <h4 className="flex min-w-0 items-baseline gap-2 text-sm">
            <Link
              to={`/race/${race.raceId}?date=${race.date}`}
              className="shrink-0 font-bold underline-offset-2 hover:underline"
            >
              {race.label}
            </Link>
            <span className="truncate text-muted-foreground">{race.name}</span>
          </h4>
          {edit}
          <span className="ml-auto hidden shrink-0 text-2xs text-muted-foreground sm:inline">
            {formatYen(race.sum.stake)}購入
          </span>
          <span
            className={cn(
              'ml-auto min-w-16 shrink-0 text-right font-mono text-sm font-bold tabular-nums sm:ml-0',
              race.sum.profit === null ? 'text-warning' : toneOf(race.sum.profit === 0 ? null : race.sum.profit > 0)
            )}
          >
            {race.sum.profit === null ? '結果待ち' : formatSignedYen(race.sum.profit)}
          </span>
        </div>
      )}
      <ul className={cn('grid gap-y-3', bare && race.types.length > 1 && 'gap-x-10 lg:grid-cols-2')}>
        {race.types.map(({ type, bets }) => (
          <TypeRow
            key={type}
            type={type}
            bets={bets}
            runners={race.runners}
            chosen={editing ? chosen : null}
            onToggle={toggle}
          />
        ))}
      </ul>
      {(editing || bare) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {bare && edit}
          {editing && (
            <>
              <Button variant="outline" size="sm" onClick={onAdd}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                馬券を追加
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setChosen(chosen.length === all.length ? [] : all)}
              >
                {chosen.length === all.length ? 'すべて外す' : 'すべて選択'}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="ml-auto"
                disabled={chosen.length === 0 || remove.isPending}
                onClick={() => remove.mutate(chosen, { onSuccess: finish })}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                {chosen.length > 0 ? `${chosen.length}点を削除` : '削除する馬券を選択'}
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** 同じ金額で購入した馬券を、買い方の形にまとめる。1 つでもまとまらない金額があれば null。 */
function groupsOf(type: string, bets: BetRecordOut[]) {
  const groups: { stake: number; points: number; formations: Formation[]; hits: string[] }[] = [];
  for (const stake of new Set(bets.map((b) => b.stake))) {
    const of = bets.filter((b) => b.stake === stake);
    const combos = of.map((b) => b.combo);
    const formations = formationsOf(type, combos);
    if (!formations) return null;
    const hits = of.filter((b) => (b.payout ?? 0) > 0).map((b) => b.combo);
    groups.push({ stake, points: of.length, formations, hits });
  }
  return groups;
}

const FORM = 'grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2 gap-y-1';

/** 馬券の購入票のように、着順や軸ごとに 1 行とし、選んだ馬を並べる。 */
function FormationRows({ rows, runners }: { rows: Formation; runners: number | null }) {
  return (
    <dl className={FORM}>
      {rows.map(({ label, horses }) => (
        <div key={label} className="contents">
          <dt className="whitespace-nowrap text-2xs leading-6 text-muted-foreground">{label}</dt>
          <dd className="flex flex-wrap gap-1">
            {horses.map((n) =>
              runners ? (
                <Umaban key={n} n={n} runners={runners} />
              ) : (
                <span key={n} className="font-mono text-sm tabular-nums">{n}</span>
              )
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function TypeRow({
  type,
  bets,
  runners,
  chosen,
  onToggle,
}: {
  type: string;
  bets: BetRecordOut[];
  runners: number | null;
  /** 削除するために選んだ記録。編集中でなければ null。 */
  chosen: number[] | null;
  onToggle: (id: number) => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const groups = useMemo(() => groupsOf(type, bets), [type, bets]);
  const formed = groups !== null && chosen === null;
  const folded = !formed && bets.length > FOLD && !unfolded && chosen === null;
  const hits = bets.filter((b) => (b.payout ?? 0) > 0);
  const shown = formed ? [] : folded ? hits : bets;
  const paid = bets.reduce((s, b) => s + (b.payout ?? 0), 0);
  const pending = bets.some((b) => b.settled_at === null);
  // 編集中は、押しやすい高さのボタンに文字の高さをそろえる
  const line = chosen ? 'leading-8' : 'leading-6';
  const same = bets.every((b) => b.stake === bets[0].stake);
  // 金額が 1 通りなら、点数と金額は払戻の隣にまとめる
  const cost = `${bets.length > 1 ? `${bets.length}点${same ? ' 各' : ''}` : ''}${same ? formatYen(bets[0].stake) : ''}`;
  return (
    <li className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-start gap-x-3">
      <span className={cn('text-sm font-bold', line)}>{type}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {formed &&
          groups.map(({ stake, points, formations, hits: won }) => (
            <div key={stake} className="flex w-full flex-col gap-1">
              {formations.map((rows, i) => (
                <FormationRows key={i} rows={rows} runners={runners} />
              ))}
              {won.length > 0 && (
                <div className={FORM}>
                  <span className="text-2xs font-bold leading-6 text-success">的中</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                    {won.map((combo) => (
                      <Combo key={combo} type={type} combo={combo} runners={runners} />
                    ))}
                  </span>
                </div>
              )}
              {!same && (
                <span className="text-2xs text-muted-foreground">
                  {points}点 各{formatYen(stake)}
                </span>
              )}
            </div>
          ))}
        {shown.map((b) => {
          const hit = (b.payout ?? 0) > 0;
          const body = (
            <>
              <Combo type={type} combo={b.combo} runners={runners} />
              {!same && <span className="ml-1 text-2xs text-muted-foreground">{formatYen(b.stake)}</span>}
            </>
          );
          return chosen ? (
            <Chip
              key={b.id}
              on={chosen.includes(b.id)}
              aria-label={`${type} ${b.combo} を選ぶ`}
              className="inline-flex items-center"
              onClick={() => onToggle(b.id)}
            >
              <span className="font-mono text-sm tabular-nums">{b.combo}</span>
            </Chip>
          ) : (
            <span
              key={b.id}
              // 的中した買い目があるときは、外れた買い目を薄くする
              className={cn('inline-flex items-center', hits.length > 0 && b.settled_at !== null && !hit && 'opacity-40')}
            >
              {body}
              {hit && (
                <span
                  role="img"
                  aria-label="的中"
                  className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-success text-background"
                >
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                </span>
              )}
            </span>
          );
        })}
        {!formed && bets.length > FOLD && chosen === null && (
          <button
            type="button"
            onClick={() => setUnfolded(!unfolded)}
            className="rounded-sm text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            {unfolded ? '買い目を畳む' : hits.length ? `ほか${bets.length - hits.length}点を表示` : '買い目を表示'}
          </button>
        )}
      </div>
      <span className="flex flex-col items-end whitespace-nowrap sm:flex-row sm:gap-3">
        <span
          className={cn(
            'min-w-16 text-right font-mono text-sm tabular-nums sm:order-last',
            line,
            paid > 0 ? 'font-bold text-success' : pending ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {paid > 0 ? formatYen(paid) : pending ? '結果待ち' : '不的中'}
        </span>
        <span className={cn('text-2xs text-muted-foreground', chosen ? 'sm:leading-8' : 'sm:leading-6')}>{cost}</span>
      </span>
    </li>
  );
}
