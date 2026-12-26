import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { HorsePastRuns } from '@/components/HorsePastRuns';
import { Umaban } from '@/components/Umaban';
import { cn } from '@/lib/cn';
import { BET_ORDER, factorsOf, placeRange, scaleMax, viewOf } from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio } from '@/lib/formatters';
import { clockOf } from '@/lib/raceTime';
import type { EdgeBet, EdgeRace, EdgeRunner, EntrySummary } from '@/types/api';

type SortKey = 'no' | 'ai' | 'ev' | 'odds' | 'finish';

interface Row {
  entry: EntrySummary;
  runner: EdgeRunner | null;
  view: ReturnType<typeof viewOf> | null;
  /** 表示しているオッズの時点での人気。 */
  rank: number | null;
}

/** 並べ替えの値。大きいほど上に来る。値の無い馬は常に下に置く。 */
const SORT_VALUE: Record<SortKey, (r: Row) => number | null> = {
  no: (r) => (r.entry.post_position == null ? null : -r.entry.post_position),
  ai: (r) => r.view?.ai ?? null,
  ev: (r) => r.view?.ev ?? null,
  odds: (r) => {
    const odds = r.runner?.win_odds ?? r.entry.odds_win;
    return odds == null ? null : -odds;
  },
  finish: (r) => (r.entry.finish_position == null ? null : -r.entry.finish_position),
};

interface EdgeBoardProps {
  entries: EntrySummary[];
  /** Edge の予測。オッズが揃っていないレースでは null で、出馬表だけを表示する。 */
  edge: EdgeRace | null;
  raceDate: string;
}

/**
 * 出馬表。1 頭を 1 本のレーンに見立て、市場の予測 (縦線) と AI の予測 (馬番) の
 * 位置の差で、どの馬がオッズのわりに評価されていないかを示す。
 *
 * 馬番が縦線より右にあれば、AI は市場より高く見ている。差が大きくても、オッズから引かれる
 * 控除率を超えなければ購入候補にはならないため、期待値を隣に並べる。
 */
export function EdgeBoard({ entries, edge, raceDate }: EdgeBoardProps) {
  const [bet, setBet] = useState<EdgeBet>('win');
  const [sort, setSort] = useState<SortKey | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const byNo = useMemo(
    () => new Map(edge?.runners.map((r) => [r.post_position, r]) ?? []),
    [edge]
  );
  const key: SortKey = sort ?? (edge ? 'ai' : 'no');
  const rows = useMemo(() => {
    const value = SORT_VALUE[key];
    return entries
      .map<Row>((entry) => {
        const runner = entry.post_position == null ? null : byNo.get(entry.post_position) ?? null;
        const rank = runner
          ? [...byNo.values()].filter((x) => x.win_odds < runner.win_odds).length + 1
          : entry.popularity;
        return { entry, runner, view: runner && viewOf(runner, bet), rank };
      })
      .sort((a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || 0);
  }, [entries, byNo, bet, key]);

  const hasResults = entries.some((e) => e.finish_position != null);
  // 予測の計算に使った発走前のオッズの下に、確定オッズを並べる
  const showFinal = hasResults && edge != null && edge.odds !== 'confirmed';
  const max = scaleMax(rows.flatMap((r) => (r.view ? [r.view.ai, r.view.market] : [])));

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const cols = edge
    ? cn(
        'grid-cols-[1.75rem_minmax(0,1fr)_4.5rem_3.25rem] md:grid-cols-[1.75rem_minmax(9rem,13rem)_minmax(10rem,1fr)_3.5rem_3.5rem_4rem_5.5rem_4rem]',
        hasResults &&
          'grid-cols-[1.75rem_minmax(0,1fr)_4.5rem_3.25rem_2.5rem] md:grid-cols-[1.75rem_minmax(9rem,13rem)_minmax(10rem,1fr)_3.5rem_3.5rem_4rem_5.5rem_4rem_3rem]'
      )
    : hasResults
      ? 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem_3rem]'
      : 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem]';
  const line = cn('grid items-center gap-x-3 px-3', cols);

  const oddsNote = edge && edge.odds !== 'confirmed' && (
    <span className="block whitespace-nowrap">
      {showFinal && '上段 '}
      {edge.odds_at ? clockOf(edge.odds_at) : edge.minutes_before == null ? '発走前' : `約${edge.minutes_before}分前`}
      {showFinal ? <span className="block">下段 確定</span> : edge.odds_at && ' 時点'}
    </span>
  );

  const head = (label: string, k: SortKey, className?: string, note?: ReactNode) => (
    <div
      role="columnheader"
      aria-sort={key === k ? 'descending' : 'none'}
      className={cn('text-right', className)}
    >
      <button
        type="button"
        onClick={() => setSort(k)}
        className={cn(
          'whitespace-nowrap rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
          key === k && 'font-bold text-foreground'
        )}
      >
        {label}
      </button>
      {note}
    </div>
  );

  return (
    <div>
      {edge && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div role="group" aria-label="券種" className="inline-flex rounded-sm bg-card-elevated p-0.5">
            {BET_ORDER.map((b) => (
              <button
                key={b}
                type="button"
                aria-pressed={bet === b}
                onClick={() => setBet(b)}
                className={cn(
                  'rounded-sm px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
                  bet === b ? 'bg-card font-bold' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {b === 'place' ? '3着以内（複勝）' : '1着（単勝）'}
              </button>
            ))}
          </div>
          <Legend />
        </div>
      )}

      <div role="table" aria-label="出馬表" className="rounded-sm bg-card">
        <div
          role="row"
          className={cn(line, 'border-b border-border-strong py-2 text-2xs text-muted-foreground')}
        >
          {head('番', 'no', 'text-center')}
          <div role="columnheader">馬名</div>
          {edge && (
            <div role="columnheader" className="relative hidden h-4 md:block">
              {[0, 1, 2, 3, 4].map((i) => (
                <span
                  key={i}
                  className="absolute -translate-x-1/2 font-mono tabular-nums"
                  style={{ left: `${i * 25}%` }}
                >
                  {formatPercent((max * i) / 4, max < 0.2 ? 1 : 0)}
                </span>
              ))}
            </div>
          )}
          {edge && head('AI', 'ai', 'hidden md:block')}
          {edge && (
            <div role="columnheader" className="hidden text-right md:block">
              市場
            </div>
          )}
          {head(edge ? '単勝オッズ' : '単勝', 'odds', cn(edge && bet === 'place' && 'hidden md:block'), oddsNote)}
          {edge && (
            <div role="columnheader" className={cn('whitespace-nowrap text-right', bet === 'win' && 'hidden md:block')}>
              複勝オッズ
              {oddsNote}
            </div>
          )}
          {edge ? (
            head('期待値', 'ev')
          ) : (
            <div role="columnheader" className="text-right">
              人気
            </div>
          )}
          {hasResults && head('着順', 'finish')}
        </div>

        {rows.map(({ entry, runner, view, rank }) => {
          const isOpen = open.has(entry.horse_id);
          return (
            <Fragment key={entry.horse_id}>
              <div
                role="row"
                className={cn(
                  line,
                  'relative cursor-pointer border-b border-border py-1.5 last:border-0 hover:bg-card-elevated',
                  view?.pick && 'bg-primary/10 hover:bg-primary/15'
                )}
                onClick={() => toggle(entry.horse_id)}
              >
                <div role="cell">
                  <Umaban n={entry.post_position} runners={entries.length} />
                </div>
                <div role="cell" className="min-w-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    className="flex max-w-full items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                  >
                    <span className="truncate text-sm font-bold">
                      {entry.horse_name ?? entry.horse_id}
                    </span>
                    {view?.pick && (
                      <span className="shrink-0 rounded-sm bg-primary px-1 text-2xs font-bold text-primary-foreground">
                        候補
                      </span>
                    )}
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        'h-3 w-3 shrink-0 text-subtle-foreground transition-transform motion-reduce:transition-none',
                        isOpen && 'rotate-90'
                      )}
                    />
                  </button>
                  <div className="truncate text-2xs text-muted-foreground">
                    {[
                      `${entry.sex ?? ''}${entry.age ?? ''}`,
                      entry.jockey_name,
                      entry.horse_weight != null &&
                        `${entry.horse_weight}kg${
                          entry.horse_weight_diff != null
                            ? `(${entry.horse_weight_diff > 0 ? '+' : ''}${entry.horse_weight_diff})`
                            : ''
                        }`,
                      rank != null && `${rank}番人気`,
                    ]
                      .filter(Boolean)
                      .join('　')}
                  </div>
                </div>
                {edge && (
                  <div
                    role="cell"
                    className="order-last col-span-full pl-10 pr-2 pt-1 md:order-none md:col-span-1 md:p-0"
                  >
                    {view && (
                      <Lane
                        ai={view.ai}
                        market={view.market}
                        max={max}
                        no={entry.post_position}
                        runners={entries.length}
                      />
                    )}
                  </div>
                )}
                {edge && (
                  <Num className="hidden font-bold md:block">
                    {view && formatPercent(view.ai)}
                  </Num>
                )}
                {edge && (
                  <Num className="hidden text-muted-foreground md:block">
                    {view && formatPercent(view.market)}
                  </Num>
                )}
                <Num className={cn(edge && bet === 'place' && 'hidden md:block')}>
                  {formatOdds(runner?.win_odds ?? entry.odds_win)}
                  {showFinal && <Final>{formatOdds(entry.odds_win)}</Final>}
                </Num>
                {edge && (
                  <Num className={cn(bet === 'win' && 'hidden md:block')}>
                    {runner && (
                      <>
                        <span className="whitespace-nowrap">{placeRange(runner)}</span>
                        {showFinal && (
                          <Final>
                            {entry.odds_place
                              ? placeRange({ place_low: entry.odds_place[0], place_high: entry.odds_place[1] })
                              : '—'}
                          </Final>
                        )}
                      </>
                    )}
                  </Num>
                )}
                {edge ? (
                  <Num className={cn(view && view.ev >= 1 ? 'font-bold text-primary' : 'text-muted-foreground')}>
                    {view && formatRatio(view.ev)}
                  </Num>
                ) : (
                  <Num>{entry.popularity}</Num>
                )}
                {hasResults && (
                  <Num className={cn((entry.finish_position ?? 99) <= 3 ? 'font-bold' : 'text-muted-foreground')}>
                    {entry.finish_position ?? '—'}
                  </Num>
                )}
              </div>
              {isOpen && (
                <div className="space-y-3 border-b border-border bg-card-elevated/60 px-3 py-3 md:px-6">
                  {runner && <Factors runner={runner} bet={bet} />}
                  <div className="overflow-x-auto">
                    <div className="min-w-[60rem]">
                      <HorsePastRuns horseId={entry.horse_id} before={raceDate} />
                    </div>
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
      {edge && (
        <p className="mt-2 max-w-3xl text-2xs text-muted-foreground">
          オッズと人気は、{oddsTime(edge)}の値です。
          {showFinal && '予測と期待値は、上段のオッズで計算しています。'}
          {bet === 'place'
            ? '複勝のオッズは、ともに3着以内に入る馬によって払戻が変わるため、下限と上限の幅で発表されます。期待値は、的中した場合の払戻を過去の傾向から推定し、AI の予測に掛けて計算します。'
            : '期待値は、AI の予測に単勝オッズを掛けて計算します。'}
          馬の行を開くと、期待値の計算と、AI と市場の予測の差の要因を確認できます。内訳の合計は差に一致します。「実績」は、オッズから見込まれる成績との差を表します。初出走の馬に過去走の成績は使用せず、過去走が無いことによる分を「過去走なし」と表示します。
        </p>
      )}
    </div>
  );
}

/** 表のオッズの時点。 */
function oddsTime(edge: EdgeRace): string {
  if (edge.odds === 'confirmed') return '締切後';
  if (edge.odds_at) return `${clockOf(edge.odds_at)} 時点`;
  return edge.minutes_before == null ? '発走前' : `発走の約 ${edge.minutes_before} 分前`;
}

/** 確定オッズ。上段の、発走前のオッズと並べる。 */
function Final({ children }: { children: ReactNode }) {
  return (
    <span className="block whitespace-nowrap text-2xs text-muted-foreground">
      <span className="sr-only">確定 </span>
      {children}
    </span>
  );
}

function Num({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div role="cell" className={cn('text-right font-mono text-sm tabular-nums', className)}>
      {children}
    </div>
  );
}

/** 市場 (縦線) から AI (馬番) までの差を 1 本のレーンに描く。 */
function Lane({
  ai,
  market,
  max,
  no,
  runners,
}: {
  ai: number;
  market: number;
  max: number;
  no: number | null;
  runners: number;
}) {
  const a = Math.min(ai / max, 1) * 100;
  const m = Math.min(market / max, 1) * 100;
  const up = ai >= market;
  return (
    <div
      role="img"
      aria-label={`AI ${formatPercent(ai)}、市場 ${formatPercent(market)}`}
      className="relative h-6"
      style={{
        backgroundImage:
          'linear-gradient(to right, hsl(var(--border)) 1px, transparent 1px)',
        backgroundSize: '25% 100%',
      }}
    >
      <span
        className={cn(
          'absolute top-1/2 h-1.5 -translate-y-1/2',
          up ? 'bg-primary' : 'bg-subtle-foreground/50'
        )}
        style={{ left: `${Math.min(a, m)}%`, width: `${Math.abs(a - m)}%` }}
      />
      <span
        className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 bg-foreground"
        style={{ left: `${m}%` }}
      />
      <span
        className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 rounded-sm ring-2 ring-card"
        style={{ left: `${a}%` }}
      >
        <Umaban n={no} runners={runners} size="sm" className="flex" />
      </span>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3.5 w-0.5 bg-foreground" aria-hidden="true" />
        市場の予測
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3.5 w-3.5 rounded-sm border border-border-strong bg-card" aria-hidden="true" />
        AI の予測
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-1.5 w-5 bg-primary" aria-hidden="true" />
        市場より高い
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-1.5 w-5 bg-subtle-foreground/50" aria-hidden="true" />
        市場より低い
      </span>
    </div>
  );
}

/** 0.1 ポイント単位の差。 */
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${(Math.abs(value) / 10).toFixed(1)}`;

/** 選択中の券種について、市場の予測から AI の予測までの差を要因ごとに示す。 */
function Factors({ runner, bet }: { runner: EdgeRunner; bet: EdgeBet }) {
  const { ai, market, odds, ev } = viewOf(runner, bet);
  const { total, items } = factorsOf(runner, bet);
  const value = (
    <p>
      <span className="text-muted-foreground">期待値</span>
      <span className="ml-2 font-mono font-bold tabular-nums">{formatRatio(ev)}</span>
      <span className="ml-2 text-muted-foreground">
        AI の予測 {formatPercent(ai, 1)} × {bet === 'win' ? '単勝オッズ' : '払戻の推定'} {formatOdds(odds)}倍
      </span>
    </p>
  );
  if (!runner.factors) return <div className="text-xs">{value}</div>;
  return (
    <div className="flex flex-col gap-1 text-xs">
      {value}
      <p>
        <span className="text-muted-foreground">{bet === 'win' ? '1着' : '3着以内'}の予測</span>
        <span className="ml-2 font-mono tabular-nums">
          市場 {formatPercent(market)} → AI {formatPercent(ai)}
        </span>
        <span className="ml-2 text-muted-foreground">差 {signed(total)} ポイント</span>
      </p>
      {items.length > 0 && (
        <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <dt className="text-muted-foreground">差の内訳</dt>
          {items.map((f) => (
            <dd key={f.label}>
              {f.label}
              <span
                className={cn(
                  'ml-1.5 font-mono font-bold tabular-nums',
                  f.value > 0 ? 'text-primary' : 'text-destructive'
                )}
              >
                {signed(f.value)}
              </span>
            </dd>
          ))}
        </dl>
      )}
      {items.length > 0 && (
        <p className="text-2xs text-muted-foreground">
          ＋と−は、成績の良し悪しではなく、オッズに織り込まれた評価を上げたか下げたかを表します。着順が良い馬は、人気になりすぎる分だけ
          − になることがあります。
        </p>
      )}
    </div>
  );
}
