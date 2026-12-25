import { ChevronDown, RotateCcw, SearchX } from 'lucide-react';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { EmptyState } from '@/components/EmptyState';
import { InfoTip } from '@/components/InfoTip';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useEdgeSimulation } from '@/hooks/useEdge';
import { useTween } from '@/hooks/useTween';
import { cn } from '@/lib/cn';
import { formatCount, formatPercent, formatRatio } from '@/lib/formatters';
import {
  BET_NAME,
  BETS,
  DIM_LABEL,
  FEW_HITS,
  niceTicks,
  simulate,
  type Dim,
  type Query,
  type Result,
  type Simulation,
  type Stat,
} from '@/lib/simulation';
import type { SimulationMethod } from '@/types/api';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary';
const MOVE = 'duration-500 ease-out motion-reduce:transition-none';

const METHODS: { value: SimulationMethod; label: string }[] = [
  { value: 'edge', label: 'Edge の購入候補' },
  { value: 'top_pick', label: 'AI の本命' },
  { value: 'favorite', label: '1番人気' },
];
/** 条件の欄に並べる順。券種は別に、いちばん上へ表示する。 */
const FILTERS: Dim[] = [
  'year', 'course', 'class', 'surface', 'distance', 'going', 'field', 'rank', 'odds', 'month',
];
const GROUPINGS: Dim[] = [
  'year', 'course', 'class', 'surface', 'distance', 'going', 'field', 'rank', 'odds', 'month', 'bet',
];
const MAX_LEVEL = 150;

type Metric = 'roi' | 'profit' | 'hitRate' | 'bets';
const METRICS: { value: Metric; label: string }[] = [
  { value: 'roi', label: '回収率' },
  { value: 'profit', label: '収支' },
  { value: 'hitRate', label: '的中率' },
  { value: 'bets', label: '点数' },
];

const START: Query = { method: 'edge', level: null, filters: { bet: [0] } };

const signedYen = (x: number) =>
  `${x > 0 ? '+' : x < 0 ? '−' : ''}${formatCount(Math.abs(Math.round(x)))}円`;
const tone = (up: boolean | null) =>
  up === null ? '' : up ? 'text-primary' : 'text-destructive';
const show = (s: Stat, metric: Metric) =>
  metric === 'roi'
    ? formatPercent(s.roi)
    : metric === 'profit'
      ? signedYen(s.profit)
      : metric === 'hitRate'
        ? formatPercent(s.hitRate)
        : formatCount(s.bets);

/** 検証結果を、券種や競馬場などの条件を変えながら集計する。 */
export function EdgeSimulation() {
  const { data, isPending, isError, refetch } = useEdgeSimulation();
  return (
    <section>
      <SectionHeading>シミュレーション</SectionHeading>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        検証期間に、選んだ条件で 1点 100円ずつ購入した場合の成績です。条件を変えると、グラフと数値がすぐに変わります。
      </p>
      {isPending ? (
        <Skeleton className="mt-4 h-[560px] w-full" />
      ) : isError ? (
        <EmptyState
          message="シミュレーションのデータを読み込めませんでした"
          description="API が起動しているか確認してください。"
        >
          <Button onClick={() => refetch()}>再試行</Button>
        </EmptyState>
      ) : (
        <Simulator sim={data} />
      )}
    </section>
  );
}

function Simulator({ sim }: { sim: Simulation }) {
  const [query, setQuery] = useState<Query>(START);
  const [by, setBy] = useState<Dim>('year');
  const [open, setOpen] = useState(false);
  const panel = useId();
  const results = useRef<HTMLDivElement>(null);
  const result = useMemo(() => simulate(sim, query, by), [sim, query, by]);

  const toggle = (dim: Dim, code: number) =>
    setQuery((q) => {
      const now = q.filters[dim] ?? [];
      const next = now.includes(code) ? now.filter((c) => c !== code) : [...now, code];
      return { ...q, filters: { ...q.filters, [dim]: next } };
    });
  const narrowed = FILTERS.filter((d) => query.filters[d]?.length);
  const changed = query !== START;

  return (
    <div className="mt-4 grid gap-x-10 gap-y-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="min-w-0">
        <Basics sim={sim} query={query} setQuery={setQuery} toggle={toggle} />
        <Button
          variant="outline"
          className="mt-5 w-full justify-between lg:hidden"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
        >
          絞り込み{narrowed.length > 0 && `（${narrowed.length}項目）`}
          <ChevronDown
            className={cn('h-4 w-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')}
            aria-hidden="true"
          />
        </Button>
        <div id={panel} className={cn('mt-5 flex-col gap-4 lg:flex', open ? 'flex' : 'hidden')}>
          {FILTERS.map((dim) => (
            <Choices key={dim} label={DIM_LABEL[dim]} onClear={
              query.filters[dim]?.length
                ? () => setQuery((q) => ({ ...q, filters: { ...q.filters, [dim]: [] } }))
                : undefined
            }>
              {sim.labels[dim].map((label, code) => (
                <Chip key={label} on={query.filters[dim]?.includes(code)} onClick={() => toggle(dim, code)}>
                  {dim === 'year' ? label.replace('年', '') : label}
                </Chip>
              ))}
            </Choices>
          ))}
          {/* 狭い画面では結果が下に隠れるため、絞り込みながら見られるようにする */}
          <div className="sticky bottom-0 -mx-4 flex items-center justify-between gap-4 border-t border-border-strong bg-background px-4 py-2 lg:hidden">
            <span className="text-xs">
              回収率{' '}
              <strong className={cn('font-mono text-sm tabular-nums', tone(result.total.roi === null ? null : result.total.roi >= 1))}>
                {formatPercent(result.total.roi)}
              </strong>
              <span className="ml-3 text-muted-foreground">{formatCount(result.total.bets)}点</span>
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => results.current?.scrollIntoView({ block: 'start' })}
            >
              結果を表示
            </Button>
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-8">
        <div ref={results} className="flex min-h-8 scroll-mt-4 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="min-w-0 flex-1 text-sm" aria-live="polite">
            <span className="text-muted-foreground">条件: </span>
            {summaryOf(sim, query, narrowed)}
          </p>
          {changed && (
            <Button variant="outline" size="sm" onClick={() => setQuery(START)}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              条件をリセット
            </Button>
          )}
        </div>
        {result.total.bets === 0 ? (
          <EmptyState
            icon={SearchX}
            message="条件に合う馬券がありません"
            description="絞り込みを減らすか、期待値の下限を下げてください。"
          />
        ) : (
          <>
            <Totals total={result.total} />
            <Profit series={result.series} />
          </>
        )}
        <Breakdown
          labels={sim.labels[by]}
          groups={result.groups}
          by={by}
          setBy={setBy}
          selected={query.filters[by] ?? []}
          onSelect={(code) => toggle(by, code)}
        />
        <p className="max-w-3xl text-xs text-muted-foreground">
          条件を細かく絞るほど点数が減り、偶然による差が大きくなります。多くの条件を試せば、実力がなくても成績の良い条件は見つかるため、ここで回収率が高い条件が今後も続くとは限りません。この画面で条件を変えても、購入候補を選ぶ基準は変わりません。
        </p>
      </div>
    </div>
  );
}

function summaryOf(sim: Simulation, { method, level, filters }: Query, narrowed: Dim[]): string {
  const bets = filters.bet?.length ? [...filters.bet].sort() : BETS.map((_, i) => i);
  const list = (dim: Dim) => [...(filters[dim] ?? [])].sort((a, b) => a - b).map((c) => sim.labels[dim][c]);
  return [
    bets.map((c) => sim.labels.bet[c]).join('・'),
    METHODS.find((m) => m.value === method)?.label,
    ...(method === 'edge' ? [level === null ? '期待値は採用中の基準' : `期待値 ${(level / 100).toFixed(2)} 以上`] : []),
    ...narrowed.map((dim) => list(dim).join('・')),
  ].join(' / ');
}

/** 券種、購入方法、期待値の下限。 */
function Basics({
  sim,
  query,
  setQuery,
  toggle,
}: {
  sim: Simulation;
  query: Query;
  setQuery: (update: (q: Query) => Query) => void;
  toggle: (dim: Dim, code: number) => void;
}) {
  const id = useId();
  const { method, level, filters } = query;
  const used = BETS.filter((b, i) => sim.rules[b] && (!filters.bet?.length || filters.bet.includes(i)));
  const rules = used.map((b) => Math.round((sim.rules[b] ?? 0) * 100));
  const trioOff = method !== 'edge';
  return (
    <div className="flex flex-col gap-4 rounded-sm bg-card p-4">
      <Choices label="券種">
        {BETS.map((bet, i) =>
          sim.rules[bet] === undefined ? null : (
            <Chip
              key={bet}
              on={filters.bet?.includes(i)}
              disabled={bet === 'trio' && trioOff}
              onClick={() => toggle('bet', i)}
            >
              {BET_NAME[bet]}
              {bet === 'trio' && <span className="ml-1 text-2xs text-warning">試験中</span>}
            </Chip>
          )
        )}
      </Choices>
      <Choices label="購入方法">
        {METHODS.map((m) => (
          <Chip
            key={m.value}
            on={method === m.value}
            onClick={() =>
              setQuery((q) => ({
                ...q,
                method: m.value,
                // 三連複には、期待値で選んだ候補しか無い
                filters: m.value === 'edge' ? q.filters : { ...q.filters, bet: q.filters.bet?.filter((b) => BETS[b] !== 'trio') },
              }))
            }
          >
            {m.label}
          </Chip>
        ))}
      </Choices>
      <div className={cn(method !== 'edge' && 'opacity-50')}>
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={id} className="text-2xs text-muted-foreground">
            期待値の下限
          </label>
          <span className="font-mono text-sm font-bold tabular-nums">
            {level === null ? '採用中の基準' : (level / 100).toFixed(2)}
          </span>
        </div>
        <input
          id={id}
          type="range"
          min={Math.round(sim.minLevel * 100)}
          max={MAX_LEVEL}
          value={level ?? Math.min(...rules, MAX_LEVEL)}
          disabled={method !== 'edge'}
          aria-valuetext={level === null ? '採用中の基準' : (level / 100).toFixed(2)}
          onChange={(e) => setQuery((q) => ({ ...q, level: Number(e.target.value) }))}
          className={cn('mt-2 h-4 w-full cursor-pointer accent-foreground disabled:cursor-default', FOCUS)}
        />
        <p className="mt-1 text-2xs text-muted-foreground">
          採用中: {used.map((b) => `${BET_NAME[b]} ${sim.rules[b]?.toFixed(2)}`).join('、')}
          {level !== null && (
            <button
              type="button"
              onClick={() => setQuery((q) => ({ ...q, level: null }))}
              className={cn('ml-2 rounded-sm underline underline-offset-2 hover:text-foreground', FOCUS)}
            >
              基準に戻す
            </button>
          )}
        </p>
        {level !== null && used.includes('trio') && level < (sim.rules.trio ?? 0) * 100 && (
          <p className="mt-1 text-2xs text-warning">
            三連複は、期待値 {sim.rules.trio?.toFixed(2)} 以上の候補のみを集計しています。
          </p>
        )}
      </div>
    </div>
  );
}

function Choices({ label, onClear, children }: { label: string; onClear?: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="mb-1 flex h-5 items-center justify-between text-2xs text-muted-foreground">
        {label}
        {onClear && (
          <button
            type="button"
            aria-label={`${label}の絞り込みを解除`}
            onClick={onClear}
            className={cn('rounded-sm underline underline-offset-2 hover:text-foreground', FOCUS)}
          >
            解除
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

function Chip({
  on = false,
  disabled,
  onClick,
  children,
}: {
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'min-h-8 rounded-sm border px-2 text-xs transition-colors disabled:cursor-default disabled:opacity-50',
        FOCUS,
        on
          ? 'border-foreground bg-foreground font-bold text-background'
          : 'border-border text-muted-foreground enabled:hover:border-border-strong enabled:hover:text-foreground'
      )}
    >
      {children}
    </button>
  );
}

function Totals({ total }: { total: Result['total'] }) {
  const [roi, profit, hitRate, bets] = useTween([total.roi ?? 0, total.profit, total.hitRate ?? 0, total.bets]);
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <Figure
          label="回収率"
          value={formatPercent(roi)}
          className={tone((total.roi ?? 0) >= 1)}
          note={total.ci && `95% 区間 ${formatPercent(total.ci[0], 0)}〜${formatPercent(total.ci[1], 0)}`}
          hint="払戻の合計を購入額の合計で割った値です。95% 区間は、開催日ごとのばらつきから計算した目安です。区間が 100% をまたぐ場合は、黒字か赤字かを判断できません。"
        />
        <Figure
          label="収支"
          value={signedYen(profit)}
          className={tone(total.profit === 0 ? null : total.profit > 0)}
          note={`最大の下落 ${formatCount(total.drawdown)}円`}
          hint="最大の下落は、累計収支がそれまでの最高額から最も下がったときの金額です。"
        />
        <Figure
          label="的中率"
          value={formatPercent(hitRate)}
          note={`連続不的中 最長 ${formatCount(total.streak)}点`}
        />
        <Figure
          label="点数"
          value={formatCount(Math.round(bets))}
          note={`的中 ${formatCount(total.hits)}点・平均 ${formatRatio(total.average, 1)}倍`}
        />
      </dl>
      {total.hits < FEW_HITS && (
        <p className="mt-3 text-xs text-warning">
          的中が {total.hits}点と少ないため、参考値です。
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

const CHART = { height: 240, top: 8, axis: 28 };

function ProfitTooltip({ active, payload }: { active?: boolean; payload?: { payload: Result['series'][number] }[] }) {
  if (!active || !payload?.length) return null;
  const { month, profit } = payload[0].payload;
  return (
    <div className="rounded-sm border border-border bg-popover px-3 py-2 text-2xs">
      <div className="text-muted-foreground">{month.replace('-', '年')}月まで</div>
      <div className={cn('font-mono text-sm font-bold', tone(profit >= 0))}>{signedYen(profit)}</div>
    </div>
  );
}

/** 累計収支。0 円より上を緑、下を赤で示す。 */
function Profit({ series }: { series: Result['series'] }) {
  const gradient = useId();
  const ticks = niceTicks(series.map((s) => s.profit));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  // 目盛りが変わっても線が飛ばないように、枠の中での高さ (0〜1) を動かす
  const heights = useTween(series.map((s) => (s.profit - lo) / (hi - lo)), -lo / (hi - lo));
  const points = series.map((s, i) => ({ ...s, shown: lo + heights[i] * (hi - lo) }));
  const zero = hi / (hi - lo);
  const years = new Set(series.map((s) => s.month.slice(0, 4)));
  const starts = series.filter((s, i) => i === 0 || s.month.slice(0, 4) !== series[i - 1].month.slice(0, 4));
  const axis = { fontSize: 12, fill: 'hsl(var(--muted-foreground))', fontFamily: 'var(--font-mono)' };
  return (
    <figure>
      <figcaption className="mb-2 text-sm font-medium">累計収支</figcaption>
      <ResponsiveContainer width="100%" height={CHART.height}>
        <AreaChart data={points} margin={{ top: CHART.top, right: 8, left: 0, bottom: 0 }}>
          <defs>
            {(['stroke', 'fill'] as const).map((kind) => (
              <linearGradient
                key={kind}
                id={`${gradient}${kind}`}
                gradientUnits="userSpaceOnUse"
                x1="0"
                x2="0"
                y1={CHART.top}
                y2={CHART.height - CHART.axis}
              >
                <stop offset={zero} stopColor="hsl(var(--primary))" stopOpacity={kind === 'fill' ? 0.2 : 1} />
                <stop offset={zero} stopColor="hsl(var(--destructive))" stopOpacity={kind === 'fill' ? 0.2 : 1} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis
            dataKey="month"
            height={CHART.axis}
            tick={axis}
            axisLine={false}
            tickLine={false}
            ticks={years.size > 1 ? starts.map((s) => s.month) : undefined}
            tickFormatter={(m: string) => (years.size > 1 ? m.slice(0, 4) : `${Number(m.slice(5))}月`)}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={axis}
            width={72}
            axisLine={false}
            tickLine={false}
            domain={[lo, hi]}
            ticks={ticks}
            tickFormatter={signedYen}
          />
          <ReferenceLine y={0} stroke="hsl(var(--foreground))" />
          <Tooltip content={<ProfitTooltip />} cursor={{ stroke: 'hsl(var(--border-strong))' }} />
          <Area
            dataKey="shown"
            baseValue={0}
            stroke={`url(#${gradient}stroke)`}
            fill={`url(#${gradient}fill)`}
            fillOpacity={1}
            strokeWidth={2}
            activeDot={{ r: 4, fill: 'hsl(var(--foreground))', stroke: 'hsl(var(--background))', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </figure>
  );
}

const ROW = 36;

/** 区分ごとの成績。行を押すと、その区分に絞り込む。 */
function Breakdown({
  labels,
  groups,
  by,
  setBy,
  selected,
  onSelect,
}: {
  labels: string[];
  groups: Stat[];
  by: Dim;
  setBy: (dim: Dim) => void;
  selected: number[];
  onSelect: (code: number) => void;
}) {
  const [metric, setMetric] = useState<Metric>('roi');
  const [ranked, setRanked] = useState(false);
  const value = (s: Stat) => s[metric] ?? 0;
  const codes = groups.map((_, i) => i).filter((i) => groups[i].bets > 0 || selected.includes(i));
  const order = ranked ? [...codes].sort((a, b) => value(groups[b]) - value(groups[a])) : codes;
  const solid = codes.filter((i) => groups[i].hits >= FEW_HITS);
  // 回収率と的中率は、点数の少ない区分の極端な値で目盛りが広がらないようにする。収支と点数は全区分を収める
  const scaled = solid.length && (metric === 'roi' || metric === 'hitRate') ? solid : codes;
  const values = scaled.map((i) => value(groups[i]));
  const [lo, hi, base] =
    metric === 'roi'
      ? [Math.max(0, Math.min(0.8, ...values) - 0.2), Math.min(3, Math.max(1.2, ...values) + 0.2), 1]
      : metric === 'profit'
        ? [Math.min(0, ...values), Math.max(1, ...values), 0]
        : [0, Math.max(0.01, ...values), 0];
  const at = (v: number) => Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));
  const directed = metric === 'roi' || metric === 'profit';
  const clipped = codes.some((i) => groups[i].bets > 0 && (value(groups[i]) > hi || value(groups[i]) < lo));
  const few = codes.some((i) => groups[i].bets > 0 && groups[i].hits < FEW_HITS);

  return (
    <section>
      <h3 className="text-sm font-medium">{DIM_LABEL[by]}ごとの成績</h3>
      <div role="group" aria-label="集計の単位" className="mt-2 flex flex-wrap gap-1">
        {GROUPINGS.map((dim) => (
          <Chip key={dim} on={by === dim} onClick={() => setBy(dim)}>
            {DIM_LABEL[dim]}
          </Chip>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div role="group" aria-label="指標" className="inline-flex rounded-sm bg-card-elevated p-0.5">
          {METRICS.map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={metric === m.value}
              onClick={() => setMetric(m.value)}
              className={cn(
                'rounded-sm px-3 py-1 text-sm transition-colors',
                FOCUS,
                metric === m.value ? 'bg-card font-bold' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={ranked}
            onChange={(e) => setRanked(e.target.checked)}
            className={cn('h-4 w-4 accent-foreground', FOCUS)}
          />
          値の高い順
        </label>
      </div>

      <ul
        aria-label={`${DIM_LABEL[by]}ごとの成績`}
        className={cn('relative mt-3 transition-[height]', MOVE)}
        style={{ height: codes.length * ROW }}
      >
        {codes.map((code) => {
          const s = groups[code];
          const v = value(s);
          const on = selected.includes(code);
          const weak = s.hits < FEW_HITS;
          return (
            <li
              key={`${by}${code}`}
              className={cn('absolute inset-x-0 top-0 transition-transform', MOVE)}
              style={{ height: ROW, transform: `translateY(${order.indexOf(code) * ROW}px)` }}
            >
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${labels[code]} ${METRICS.find((m) => m.value === metric)?.label} ${show(s, metric)}、${formatCount(s.bets)}点${weak ? '、参考値' : ''}`}
                onClick={() => onSelect(code)}
                className={cn(
                  'grid h-full w-full grid-cols-[6.5rem_minmax(0,1fr)_5rem] items-center gap-x-3 rounded-sm px-1 text-left text-xs transition-colors hover:bg-card-elevated sm:grid-cols-[7rem_minmax(0,1fr)_5.5rem_6rem_4rem]',
                  FOCUS,
                  selected.length > 0 && !on && 'opacity-50'
                )}
              >
                <span className={cn('truncate', on && 'font-bold')}>{labels[code]}</span>
                <span className={cn('relative h-full', weak && 'opacity-50')} aria-hidden="true">
                  <span
                    className={cn('absolute inset-y-0 w-px bg-border-strong transition-[left]', MOVE)}
                    style={{ left: `${at(base)}%` }}
                  />
                  <span
                    className={cn(
                      'absolute top-1/2 h-4 -translate-y-1/2 transition-[left,width,background-color]',
                      MOVE,
                      v >= base ? 'rounded-r-sm' : 'rounded-l-sm',
                      directed ? (v >= base ? 'bg-primary' : 'bg-destructive') : 'bg-muted-foreground'
                    )}
                    style={{
                      left: `${Math.min(at(v), at(base))}%`,
                      width: s.bets ? `${Math.abs(at(v) - at(base))}%` : 0,
                    }}
                  />
                  {metric === 'roi' && s.ci && (
                    <span
                      className={cn('absolute top-1/2 h-px bg-foreground transition-[left,width]', MOVE)}
                      style={{ left: `${at(s.ci[0])}%`, width: `${at(s.ci[1]) - at(s.ci[0])}%` }}
                    />
                  )}
                </span>
                <span
                  className={cn(
                    'cell-num font-bold',
                    weak ? 'text-muted-foreground' : directed && tone(v >= base)
                  )}
                >
                  {show(s, metric)}
                </span>
                <span className="cell-num hidden text-2xs text-muted-foreground sm:block">
                  {s.ci ? `${formatPercent(s.ci[0], 0)}〜${formatPercent(s.ci[1], 0)}` : '—'}
                </span>
                <span className="cell-num hidden text-2xs text-muted-foreground sm:block">
                  {formatCount(s.bets)}点
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-2xs text-muted-foreground">
        行を押すと、その区分に絞り込みます。
        {metric === 'roi' && '縦線は 100%、横の細い線は 95% 区間です。'}
        {clipped && 'グラフの範囲を超える棒は、端までの表示です。'}
        {few && `的中が ${FEW_HITS}点未満の区分は、参考値として薄く表示しています。`}
        {by === 'rank' && '三連複は、人気ごとの集計には含みません。'}
        {by === 'odds' && '単勝・複勝は単勝オッズ、三連複は三連複のオッズで分けています。'}
      </p>
    </section>
  );
}
