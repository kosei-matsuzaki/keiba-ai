import { SearchX } from 'lucide-react';
import { Fragment, useId, useMemo, useState } from 'react';

import { Breakdown } from '@/components/analysis/Breakdown';
import { FilterBar } from '@/components/analysis/FilterBar';
import { ProfitArea } from '@/components/analysis/ProfitArea';
import { Totals } from '@/components/analysis/Totals';
import { EmptyState } from '@/components/EmptyState';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { useEdgeSimulation } from '@/hooks/useEdge';
import { toggled } from '@/lib/analysis';
import { formatCount, formatRatio, formatYen } from '@/lib/formatters';
import {
  BET_NAME,
  BETS,
  DIM_LABEL,
  simulate,
  SINGLE_DIMS,
  SINGLES,
  type Dim,
  type Query,
  type Simulation,
} from '@/lib/simulation';

const dimsOf = (keys: Dim[]) => keys.map((key) => ({ key, label: DIM_LABEL[key] }));
/** 絞り込みの欄に並べる順。券種は、購入の条件として別に表示する。 */
const FILTERS = dimsOf([
  'year', 'course', 'class', 'surface', 'distance', 'going', 'field', 'rank', 'odds', 'month',
]);
const GROUPINGS = [...FILTERS, ...dimsOf(['bet'])];
const MAX_LEVEL = 150;
/** 選べる基準額の下限と刻み (円)。 */
const MIN_BANK = 5000;
const BANK_STEP = 1000;

/** 連系だけを選んでいるか。連系には、単勝オッズと人気の分類が無い。 */
const onlyCombos = (bets: number[] | undefined) => !!bets?.length && bets.every((b) => b >= SINGLES);

const START: Query = { bank: null, level: null, filters: { bet: [0] } };

/** 検証結果を、券種や競馬場などの条件を変えながら集計する。 */
export function EdgeSimulation() {
  const { data, isPending, isError, refetch } = useEdgeSimulation();
  return (
    <section>
      <SectionHeading>シミュレーション</SectionHeading>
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
  const result = useMemo(() => simulate(sim, query, by), [sim, query, by]);
  const { total } = result;
  const usable = onlyCombos(query.filters.bet) ? (d: { key: Dim }) => !SINGLE_DIMS.includes(d.key) : () => true;

  const setFilters = (filters: Query['filters']) => setQuery((q) => ({ ...q, filters }));

  // 連系だけにしたら、使えなくなる分類を外す
  const update = (change: (q: Query) => Query) => {
    const next = change(query);
    if (!onlyCombos(next.filters.bet)) return setQuery(next);
    if (SINGLE_DIMS.includes(by)) setBy('year');
    setQuery({ ...next, filters: { ...next.filters, rank: [], odds: [] } });
  };

  return (
    <div className="mt-1 flex min-w-0 flex-col gap-8">
      <p className="-mb-4 max-w-3xl text-sm text-muted-foreground">
        発走の約 6 分前のオッズで選び、期待値と倍率に応じた金額で購入した場合の成績です。
      </p>
      <div className="flex min-w-0 flex-col gap-3">
        <Conditions sim={sim} query={query} setQuery={update} />
        <FilterBar
          dims={FILTERS.filter(usable)}
          labels={sim.labels}
          filters={query.filters}
          onChange={setFilters}
          onReset={query === START ? undefined : () => setQuery(START)}
        />
      </div>
      {total.bets === 0 ? (
        <EmptyState
          icon={SearchX}
          message="条件に合う馬券がありません"
          description="絞り込みを減らすか、期待値の下限を下げるか、基準額を上げてください。"
        />
      ) : (
        <Totals
          total={total}
          notes={{
            profit: `最大の下落 ${formatCount(total.drawdown)}円`,
            hitRate: `連続不的中 最長 ${formatCount(total.streak)}点`,
            bets: `的中 ${formatCount(total.hits)}点・平均 ${formatRatio(total.average, 1)}倍`,
          }}
          profitHint="最大の下落は、累計収支がそれまでの最高額から最も下がったときの金額です。"
        />
      )}
      <div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
        {total.bets > 0 && <ProfitArea series={result.series} />}
        <Breakdown
          dims={GROUPINGS.filter(usable)}
          labels={sim.labels[by]}
          groups={result.groups}
          by={by}
          onBy={setBy}
          selected={query.filters[by] ?? []}
          onSelect={(code) => setFilters(toggled(query.filters, by, code))}
        />
      </div>
    </div>
  );
}

/** 何をいくら購入するか。券種、基準額、期待値の下限。 */
function Conditions({
  sim,
  query,
  setQuery,
}: {
  sim: Simulation;
  query: Query;
  setQuery: (change: (q: Query) => Query) => void;
}) {
  const { bank, level, filters } = query;
  const used = BETS.filter((b, i) => sim.rules[b] && (!filters.bet?.length || filters.bet.includes(i)));
  const rules = used.map((b) => Math.round((sim.rules[b] ?? 0) * 100));
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-4 rounded-sm bg-card p-4">
      <div role="group" aria-label="券種">
        <div className="mb-1 text-2xs text-muted-foreground">券種</div>
        <div className="flex flex-wrap items-center gap-1">
          {BETS.map((bet, i) =>
            sim.rules[bet] === undefined ? null : (
              <Fragment key={bet}>
                {i === SINGLES && <span className="ml-2 text-2xs text-warning">試験中</span>}
                <Chip
                  on={filters.bet?.includes(i)}
                  onClick={() => setQuery((q) => ({ ...q, filters: toggled(q.filters, 'bet', i) }))}
                >
                  {BET_NAME[bet]}
                </Chip>
              </Fragment>
            )
          )}
        </div>
      </div>
      <Slider
        label="基準額"
        min={MIN_BANK}
        max={sim.maxBank}
        step={BANK_STEP}
        value={bank ?? sim.bank}
        shown={formatYen(bank ?? sim.bank)}
        adopted={formatYen(sim.bank)}
        onChange={(v) => setQuery((q) => ({ ...q, bank: v }))}
        onReset={bank === null ? undefined : () => setQuery((q) => ({ ...q, bank: null }))}
      />
      <Slider
        label="期待値の下限"
        min={Math.round(sim.minLevel * 100)}
        max={MAX_LEVEL}
        value={level ?? Math.min(...rules, MAX_LEVEL)}
        shown={level === null ? '採用中の基準' : (level / 100).toFixed(2)}
        adopted={
          new Set(rules).size === 1
            ? (rules[0] / 100).toFixed(2)
            : used.map((b) => `${BET_NAME[b]} ${sim.rules[b]?.toFixed(2)}`).join('、')
        }
        onChange={(v) => setQuery((q) => ({ ...q, level: v }))}
        onReset={level === null ? undefined : () => setQuery((q) => ({ ...q, level: null }))}
      />
    </div>
  );
}

/** 採用中の値と、そこに戻す操作を添えたスライダー。 */
function Slider({
  label,
  shown,
  adopted,
  onChange,
  onReset,
  ...range
}: {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  /** 選んでいる値の表示。 */
  shown: string;
  adopted: string;
  onChange: (value: number) => void;
  /** 採用中の値のままなら渡さない。 */
  onReset?: () => void;
}) {
  const id = useId();
  return (
    <div className="min-w-64 max-w-md flex-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-2xs text-muted-foreground">
          {label}
        </label>
        <span className="font-mono text-sm font-bold tabular-nums">{shown}</span>
      </div>
      <input
        id={id}
        type="range"
        {...range}
        aria-valuetext={shown}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 h-4 w-full cursor-pointer accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      />
      <p className="text-2xs text-muted-foreground">
        採用中: {adopted}
        {onReset && (
          <button
            type="button"
            aria-label={`基準に戻す（${label}）`}
            onClick={onReset}
            className="ml-2 rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            基準に戻す
          </button>
        )}
      </p>
    </div>
  );
}
