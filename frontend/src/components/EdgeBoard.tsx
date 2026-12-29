import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { HorsePastRuns } from '@/components/HorsePastRuns';
import { SectionHeading } from '@/components/SectionHeading';
import { Umaban } from '@/components/Umaban';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { BET_LABEL, BET_ORDER, factorsOf, isEve, placeRange, scaleMax, viewOf } from '@/lib/edge';
import { formatOdds, formatPercent, formatRatio } from '@/lib/formatters';
import { clockOf } from '@/lib/raceTime';
import type { EdgeBet, EdgeRace, EdgeRunner, EntrySummary } from '@/types/api';

type Measure = 'ai' | 'odds' | 'ev';
type SortKey = 'no' | 'finish' | `${EdgeBet}-${Measure}`;

interface Row {
  entry: EntrySummary;
  runner: EdgeRunner | null;
  /** 表示しているオッズの時点での人気。 */
  rank: number | null;
}

/** 並べ替えの値。大きいほど上に来る。値の無い馬は常に下に置く。 */
function sortValue({ entry, runner }: Row, key: SortKey): number | null {
  const low = (x: number | null) => (x == null ? null : -x);
  if (key === 'no') return low(entry.post_position);
  if (key === 'finish') return low(entry.finish_position);
  if (!runner) return key === 'win-odds' ? low(entry.odds_win) : null;
  const [bet, measure] = key.split('-') as [EdgeBet, Measure];
  if (measure === 'odds') return low(bet === 'win' ? runner.win_odds : runner.place_low);
  return viewOf(runner, bet)[measure];
}

const MEASURES: { key: Measure; label: string }[] = [
  { key: 'ai', label: 'AI' },
  { key: 'odds', label: 'オッズ' },
  { key: 'ev', label: '期待値' },
];

/** 狭い画面での並べ替えの選択肢。広い画面では、列の見出しを押す。 */
const SORTS: { key: SortKey; label: string }[] = [
  ...BET_ORDER.flatMap((bet) =>
    MEASURES.map((m) => ({ key: `${bet}-${m.key}` as const, label: `${BET_LABEL[bet]}の${m.label}` }))
  ),
  { key: 'no', label: '馬番' },
  { key: 'finish', label: '着順' },
];

/**
 * 広い画面では 1 頭を 1 行にする。狭い画面では「馬名」「単勝」「複勝」の 3 段に分け、
 * 単勝と複勝の同じ列を上下にそろえる。どちらも横には送らない。
 */
const NARROW = 'grid-cols-[1.75rem_minmax(0,1fr)_5.5rem_2.5rem] ';
const COLS = {
  results:
    NARROW + 'lg:grid-cols-[1.75rem_minmax(9rem,14rem)_minmax(8rem,1fr)_3.75rem_3.5rem_minmax(8rem,1fr)_5.25rem_3.5rem_2.5rem]',
  before:
    NARROW + 'lg:grid-cols-[1.75rem_minmax(9rem,14rem)_minmax(8rem,1fr)_3.75rem_3.5rem_minmax(8rem,1fr)_5.25rem_3.5rem]',
};
/** 単勝と複勝の 3 列ずつを、薄い面で区切る。狭い画面では面にせず、中の列をそのまま並べる。 */
const BAND = 'contents lg:col-span-3 lg:grid lg:grid-cols-subgrid lg:items-center lg:self-stretch lg:bg-foreground/[0.09] lg:px-3';

/** 予測が無いレースの列。馬番、馬名、単勝、人気 (と着順)。 */
const PLAIN = {
  results: 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem_3rem]',
  before: 'grid-cols-[1.75rem_minmax(0,1fr)_4rem_3rem]',
};

interface EdgeBoardProps {
  entries: EntrySummary[];
  /** Edge の予測。オッズが揃っていないレースでは null で、出馬表だけを表示する。 */
  edge: EdgeRace | null;
  raceDate: string;
}

/**
 * 出馬表。単勝 (1着) と複勝 (3着以内) の、AI の予測、オッズ、期待値を 1 つの表に並べる。
 *
 * 広い画面では、比べる相手を下の段に置く。AI の下は市場の予測、オッズの下は確定オッズとする。
 * 狭い画面では、市場の予測を帯の縦線だけで示し、確定オッズは行を開くと見せる。
 */
export function EdgeBoard({ entries, edge, raceDate }: EdgeBoardProps) {
  const [sort, setSort] = useState<SortKey | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const byNo = useMemo(
    () => new Map(edge?.runners.map((r) => [r.post_position, r]) ?? []),
    [edge]
  );
  const key: SortKey = sort ?? (edge ? 'win-ai' : 'no');
  const rows = useMemo(
    () =>
      entries
        .map<Row>((entry) => {
          const runner = entry.post_position == null ? null : byNo.get(entry.post_position) ?? null;
          const rank = runner
            ? [...byNo.values()].filter((x) => x.win_odds < runner.win_odds).length + 1
            : entry.popularity;
          return { entry, runner, rank };
        })
        .sort((a, b) => (sortValue(b, key) ?? -Infinity) - (sortValue(a, key) ?? -Infinity) || 0),
    [entries, byNo, key]
  );
  const max = useMemo(() => {
    const of = (bet: EdgeBet) =>
      scaleMax((edge?.runners ?? []).flatMap((r) => [viewOf(r, bet).ai, viewOf(r, bet).market]));
    return { win: of('win'), place: of('place') };
  }, [edge]);

  const hasResults = entries.some((e) => e.finish_position != null);
  // 予測の計算に使った発走前のオッズの下に、確定オッズを並べる
  const showFinal = hasResults && edge != null;
  // 当日のオッズが届くまでは、まだ購入候補を選んでいない
  const eve = edge != null && isEve(edge, raceDate);
  const line = cn(
    'grid items-center gap-x-2 px-3 lg:gap-x-3',
    (edge ? COLS : PLAIN)[hasResults ? 'results' : 'before']
  );

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const head = (label: string, k: SortKey, { name, sub, className }: { name?: string; sub?: string; className?: string } = {}) => (
    <div
      key={k}
      role="columnheader"
      aria-sort={key === k ? 'descending' : 'none'}
      className={cn('text-right', className)}
    >
      <button
        type="button"
        aria-label={name}
        onClick={() => setSort(k)}
        className={cn(
          'whitespace-nowrap rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
          key === k && 'font-bold text-foreground underline underline-offset-4'
        )}
      >
        {label}
      </button>
      {sub && <span className="block whitespace-nowrap">{sub}</span>}
    </div>
  );
  const subOf: Record<Measure, string | undefined> = {
    ai: '市場',
    odds: showFinal ? '確定' : undefined,
    ev: undefined,
  };

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        aside={
          edge && (
            <span className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-2xs text-muted-foreground">
              <Legend />
              オッズ {edge.odds_at ? `${clockOf(edge.odds_at)} 時点` : edge.minutes_before == null ? '発走前' : `発走約${edge.minutes_before}分前`}
              <Select value={key} onValueChange={(k) => setSort(k as SortKey)}>
                <SelectTrigger aria-label="並べ替え" className="w-auto gap-2 lg:hidden">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORTS.filter((x) => hasResults || x.key !== 'finish').map((x) => (
                    <SelectItem key={x.key} value={x.key}>
                      {x.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </span>
          )
        }
      >
        出馬表
      </SectionHeading>
      <div role="table" aria-label="出馬表" className="rounded-sm bg-card">
        <div className="sticky top-0 z-10 rounded-t-sm border-b border-border-strong bg-card text-2xs text-muted-foreground">
          {edge && (
            <div aria-hidden="true" className={cn(line, 'py-2 lg:hidden')}>
              <span className="col-span-2 flex items-center gap-1">
                <span className="h-3 w-0.5 bg-foreground" />
                市場
                <span className="ml-auto">AI</span>
              </span>
              <span className="text-right">オッズ</span>
              <span className="text-right">期待値</span>
            </div>
          )}
          {edge && (
            <div aria-hidden="true" className={cn(line, 'hidden text-xs font-bold text-foreground lg:grid')}>
              <span className="col-span-2" />
              <span className={cn(BAND, 'pt-2')}>
                <span className="col-span-3 text-center">単勝（1着）</span>
              </span>
              <span className={cn(BAND, 'pt-2')}>
                <span className="col-span-3 text-center">複勝（3着以内）</span>
              </span>
            </div>
          )}
          <div role="row" className={cn(line, 'items-start', edge ? 'hidden lg:grid' : 'py-2')}>
            {head('番', 'no', { className: cn('text-center', edge && 'pt-1') })}
            <div role="columnheader" className={cn(edge && 'pt-1')}>
              馬名
            </div>
            {hasResults && head('着順', 'finish', { className: cn('order-last', edge && 'pt-1') })}
            {edge ? (
              BET_ORDER.map((bet) => (
                <div key={bet} role="presentation" className={cn(BAND, 'pb-2 pt-1 lg:items-start')}>
                  {MEASURES.map((m) =>
                    head(m.label, `${bet}-${m.key}`, { name: `${BET_LABEL[bet]}の${m.label}`, sub: subOf[m.key] })
                  )}
                </div>
              ))
            ) : (
              <>
                {head('単勝', 'win-odds')}
                <div role="columnheader" className="text-right">
                  人気
                </div>
              </>
            )}
          </div>
        </div>

        {rows.map(({ entry, runner, rank }) => {
          const isOpen = open.has(entry.horse_id);
          const picked = runner != null && (runner.pick_win || runner.pick_place);
          return (
            <Fragment key={entry.horse_id}>
              <div
                role="row"
                className={cn(
                  line,
                  'cursor-pointer gap-y-1 border-b border-border last:border-0 hover:bg-card-elevated',
                  edge ? 'py-3 lg:py-0' : 'py-2',
                  picked && 'bg-primary/10 hover:bg-primary/15'
                )}
                onClick={() => toggle(entry.horse_id)}
              >
                <div role="cell">
                  <Umaban n={entry.post_position} runners={entries.length} />
                </div>
                <div
                  role="cell"
                  className={cn(
                    'min-w-0',
                    edge && runner && 'mb-1 lg:mb-0',
                    edge && 'lg:py-2',
                    edge && (hasResults ? 'col-span-2 lg:col-span-1' : 'col-span-3 lg:col-span-1')
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    className="flex max-w-full items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                  >
                    <span className="truncate text-sm font-bold">{entry.horse_name ?? entry.horse_id}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        'h-3 w-3 shrink-0 text-subtle-foreground transition-transform motion-reduce:transition-none',
                        isOpen && 'rotate-90'
                      )}
                    />
                  </button>
                  <div className="min-w-0 truncate text-2xs text-muted-foreground">
                    {[
                      `${entry.sex ?? ''}${entry.age ?? ''}`,
                      entry.jockey_name,
                      rank != null && `${rank}番人気`,
                      entry.horse_weight != null &&
                        `${entry.horse_weight}kg${
                          entry.horse_weight_diff != null
                            ? `(${entry.horse_weight_diff > 0 ? '+' : ''}${entry.horse_weight_diff})`
                            : ''
                        }`,
                    ]
                      .filter(Boolean)
                      .join('　')}
                  </div>
                </div>
                {hasResults && (
                  <Num
                    className={cn(
                      edge ? 'lg:order-last' : 'order-last',
                      (entry.finish_position ?? 99) <= 3 ? 'font-bold' : 'text-muted-foreground'
                    )}
                  >
                    {entry.finish_position ?? '—'}
                    {edge && entry.finish_position != null && <span className="text-2xs lg:hidden">着</span>}
                  </Num>
                )}
                {edge ? (
                  BET_ORDER.map((bet) => (
                    <Bet
                      key={bet}
                      bet={bet}
                      runner={runner}
                      final={showFinal ? entry : null}
                      max={max[bet]}
                    />
                  ))
                ) : (
                  <>
                    <Num>{formatOdds(entry.odds_win)}</Num>
                    <Num>{entry.popularity}</Num>
                  </>
                )}
              </div>
              {isOpen && (
                <div className="space-y-4 border-b border-border bg-card-elevated/60 px-3 py-3 lg:px-6">
                  {runner && (
                    <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
                      {BET_ORDER.map((bet) => (
                        <Factors
                          key={bet}
                          runner={runner}
                          bet={bet}
                          short={!eve && isShort(runner, bet)}
                          final={showFinal ? entry : null}
                        />
                      ))}
                    </div>
                  )}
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
    </section>
  );
}

/** 期待値は 1 以上でも、購入額が 100 円に届かない馬か。 */
function isShort(runner: EdgeRunner, bet: EdgeBet) {
  const { ev, pick } = viewOf(runner, bet);
  return ev >= 1 && !pick;
}

/** 確定したオッズ。複勝は、発表が届いていなければ「—」。 */
const settledOdds = (entry: EntrySummary, bet: EdgeBet) =>
  bet === 'win'
    ? formatOdds(entry.odds_win)
    : entry.odds_place
      ? placeRange({ place_low: entry.odds_place[0], place_high: entry.odds_place[1] })
      : '—';

/** 1 頭の 1 券種分の、AI の予測、オッズ、期待値。狭い画面では、券種の名前から始まる 1 段になる。 */
function Bet({
  bet,
  runner,
  final,
  max,
}: {
  bet: EdgeBet;
  runner: EdgeRunner | null;
  /** 確定オッズを示すときに渡す。 */
  final: EntrySummary | null;
  max: number;
}) {
  if (!runner) return <div role="cell" className={cn(BAND, 'hidden')} />;
  const v = viewOf(runner, bet);
  return (
    <div role="presentation" className={BAND}>
      <span aria-hidden="true" className="whitespace-nowrap text-center text-2xs text-muted-foreground lg:hidden">
        {BET_LABEL[bet]}
      </span>
      <div role="cell" className="flex items-center justify-end gap-3">
        <Lane ai={v.ai} market={v.market} max={max} />
        <span className="w-11 shrink-0 text-right font-mono text-sm tabular-nums">
          <span className="font-bold">{formatPercent(v.ai)}</span>
          <Sub label="市場">{formatPercent(v.market)}</Sub>
        </span>
      </div>
      <Num>
        <span className="whitespace-nowrap">{bet === 'win' ? formatOdds(runner.win_odds) : placeRange(runner)}</span>
        {final && <Sub label="確定">{settledOdds(final, bet)}</Sub>}
      </Num>
      <Num>
        <span className={cn(v.ev >= 1 ? 'font-bold text-primary' : 'text-muted-foreground')}>{formatRatio(v.ev)}</span>
      </Num>
    </div>
  );
}

/** 列の下の段。見出しの下の段と対応するので、名前は読み上げだけに入れる。狭い画面では省く。 */
function Sub({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="hidden whitespace-nowrap text-2xs font-normal text-muted-foreground lg:block">
      <span className="sr-only">{label} </span>
      {children}
    </span>
  );
}

/** 帯の見方。帯を示す広い画面だけに出す。 */
function Legend() {
  const items = [
    { mark: 'h-3.5 w-0.5 bg-foreground', label: '市場' },
    { mark: 'h-2 w-5 bg-primary', label: 'AI が市場より高い' },
    { mark: 'h-2 w-5 bg-subtle-foreground/50', label: 'AI が市場より低い' },
  ];
  return (
    <>
      {items.map(({ mark, label }) => (
        <span key={label} className="hidden items-center gap-2 lg:inline-flex">
          <span className={mark} aria-hidden="true" />
          {label}
        </span>
      ))}
    </>
  );
}

function Num({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div role="cell" className={cn('text-right font-mono text-sm tabular-nums', className)}>
      {children}
    </div>
  );
}

/** 市場 (縦線) から AI までの差を示す帯。数値を隣に並べるので、読み上げない。 */
function Lane({ ai, market, max }: { ai: number; market: number; max: number }) {
  const a = Math.min(ai / max, 1) * 100;
  const m = Math.min(market / max, 1) * 100;
  return (
    <span aria-hidden="true" className="relative h-6 min-w-0 flex-1 border-l border-border">
      <span
        className={cn('absolute top-1/2 h-2 -translate-y-1/2', ai >= market ? 'bg-primary' : 'bg-subtle-foreground/50')}
        style={{ left: `${Math.min(a, m)}%`, width: `${Math.abs(a - m)}%` }}
      />
      <span className="absolute inset-y-1 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: `${m}%` }} />
    </span>
  );
}

/** 0.1 ポイント単位の差。 */
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${(Math.abs(value) / 10).toFixed(1)}`;

/** 1 つの券種について、市場の予測から AI の予測までの差を要因ごとに示す。 */
function Factors({
  runner,
  bet,
  short,
  final,
}: {
  runner: EdgeRunner;
  bet: EdgeBet;
  short: boolean;
  final: EntrySummary | null;
}) {
  const { ai, market, odds, ev } = viewOf(runner, bet);
  const { total, items } = factorsOf(runner, bet);
  const value = (
    <p>
      <span className="font-bold">{BET_LABEL[bet]}</span>
      <span className="ml-3 text-muted-foreground">期待値</span>
      <span className="ml-2 font-mono font-bold tabular-nums">{formatRatio(ev)}</span>
      <span className="ml-2 text-muted-foreground">
        AI の予測 {formatPercent(ai, 1)} × {bet === 'win' ? '単勝オッズ' : '払戻の推定'} {formatOdds(odds)}倍
      </span>
      {final && <span className="block text-muted-foreground lg:hidden">確定オッズ {settledOdds(final, bet)}</span>}
      {short && <span className="ml-2">配分が50円未満のため、購入なし</span>}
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
                  'ml-2 font-mono font-bold tabular-nums',
                  f.value > 0 ? 'text-primary' : 'text-destructive'
                )}
              >
                {signed(f.value)}
              </span>
            </dd>
          ))}
        </dl>
      )}
    </div>
  );
}
