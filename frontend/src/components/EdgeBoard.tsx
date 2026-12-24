import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { HorsePastRuns } from '@/components/HorsePastRuns';
import { Umaban } from '@/components/Umaban';
import { cn } from '@/lib/cn';
import { BET_LABEL, scaleMax, viewOf } from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio } from '@/lib/formatters';
import type { EdgeBet, EdgeRace, EdgeRunner, EntrySummary } from '@/types/api';

type SortKey = 'no' | 'ai' | 'ev' | 'odds' | 'finish';

interface Row {
  entry: EntrySummary;
  runner: EdgeRunner | null;
  view: ReturnType<typeof viewOf> | null;
}

/** 並べ替えの値。大きいほど上に来る。値の無い馬は常に下に置く。 */
const SORT_VALUE: Record<SortKey, (r: Row) => number | null> = {
  no: (r) => (r.entry.post_position == null ? null : -r.entry.post_position),
  ai: (r) => r.view?.ai ?? null,
  ev: (r) => r.view?.ev ?? null,
  odds: (r) => {
    const odds = r.view?.odds ?? r.entry.odds_win;
    return odds == null ? null : -odds;
  },
  finish: (r) => (r.entry.finish_position == null ? null : -r.entry.finish_position),
};

interface EdgeBoardProps {
  entries: EntrySummary[];
  /** 割安度。オッズが揃っていないレースでは null で、出馬表だけを表示する。 */
  edge: EdgeRace | null;
  raceDate: string;
}

/**
 * 出馬表。1 頭を 1 本のレーンに見立て、市場の見立て (縦線) と AI の見立て (馬番) の
 * 位置の差で、どの馬がオッズのわりに評価されていないかを示す。
 *
 * 馬番が縦線より右にあれば、AI は市場より高く見ている。差が大きくても、オッズから引かれる
 * 控除率を超えなければ買い候補にはならないため、期待値を隣に並べる。
 */
export function EdgeBoard({ entries, edge, raceDate }: EdgeBoardProps) {
  const [bet, setBet] = useState<EdgeBet>('place');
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
        return { entry, runner, view: runner && viewOf(runner, bet) };
      })
      .sort((a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || 0);
  }, [entries, byNo, bet, key]);

  const hasResults = entries.some((e) => e.finish_position != null);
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
        'grid-cols-[1.75rem_minmax(0,1fr)_3.25rem_3.25rem] md:grid-cols-[1.75rem_minmax(9rem,13rem)_minmax(12rem,1fr)_4rem_4rem_4rem_4rem]',
        hasResults &&
          'grid-cols-[1.75rem_minmax(0,1fr)_3.25rem_3.25rem_2.5rem] md:grid-cols-[1.75rem_minmax(9rem,13rem)_minmax(12rem,1fr)_4rem_4rem_4rem_4rem_3rem]'
      )
    : hasResults
      ? 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem_3rem]'
      : 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem]';
  const line = cn('grid items-center gap-x-3 px-3', cols);

  const head = (label: string, k: SortKey, className?: string) => (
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
    </div>
  );

  return (
    <div>
      {edge && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div role="group" aria-label="券種" className="inline-flex rounded-sm bg-card-elevated p-0.5">
            {(['place', 'win'] as const).map((b) => (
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
          {head(edge && bet === 'place' ? '払戻見込' : '単勝', 'odds')}
          {edge ? (
            head('期待値', 'ev')
          ) : (
            <div role="columnheader" className="text-right">
              人気
            </div>
          )}
          {hasResults && head('着順', 'finish')}
        </div>

        {rows.map(({ entry, runner, view }) => {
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
                        買い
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
                      entry.popularity != null && `${entry.popularity}番人気`,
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
                <Num>{formatOdds(view?.odds ?? entry.odds_win)}</Num>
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
                  {runner && <Reasons runner={runner} />}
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
      {edge && bet === 'place' && (
        <p className="mt-2 text-2xs text-muted-foreground">
          払戻見込は、一緒に3着以内へ入りそうな馬の人気をふまえた複勝の倍率です。
          {BET_LABEL.place}の払戻は、ほかにどの馬が来るかで変わります。
        </p>
      )}
    </div>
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
        市場の見立て
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3.5 w-3.5 rounded-sm border border-border-strong bg-card" aria-hidden="true" />
        AI の見立て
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

/** 市場の見立てから動かした材料。オッズ比で 3% に満たないものは省く。 */
function Reasons({ runner }: { runner: EdgeRunner }) {
  const shown = runner.reasons.filter((r) => Math.abs(r.effect) >= 0.03);
  if (shown.length === 0) {
    return <p className="text-xs text-muted-foreground">AI の見立ては市場とほぼ同じです。</p>;
  }
  return (
    <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs">
      <dt className="text-muted-foreground">市場の見立てを動かした材料</dt>
      {shown.map((r) => (
        <dd key={r.label}>
          {r.label}
          <span
            className={cn(
              'ml-1.5 font-mono font-bold tabular-nums',
              r.effect > 0 ? 'text-primary' : 'text-destructive'
            )}
          >
            {r.effect > 0 ? '+' : '−'}
            {Math.round(Math.abs(Math.expm1(r.effect)) * 100)}%
          </span>
        </dd>
      ))}
    </dl>
  );
}
