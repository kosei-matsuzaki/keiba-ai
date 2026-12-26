import { useMemo, useState } from 'react';
import { ChevronDown, Download, Plus, SearchX } from 'lucide-react';

import { Breakdown } from '@/components/analysis/Breakdown';
import { FilterBar } from '@/components/analysis/FilterBar';
import { ProfitArea } from '@/components/analysis/ProfitArea';
import { Totals } from '@/components/analysis/Totals';
import { BetLog, SumColumns } from '@/components/BetLog';
import { BetRecorder, type RecordTarget } from '@/components/BetRecorder';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useRaceDays } from '@/hooks/useRaceDays';
import { aggregate, toggled, type Filters } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formatCount, formatYen } from '@/lib/formatters';
import {
  buildLedger,
  groupByDay,
  LEDGER_DIMS,
  matching,
  sumOf,
  toCsv,
  type LedgerDim,
} from '@/lib/ledger';
import { formatDayLabel } from '@/lib/races';
import type { BetRecordOut } from '@/types/api';

/** はじめに並べる開催日の数。 */
const DAYS = 10;
/** 開催日がこれより多ければ、推移を月ごとに示す。 */
const MANY_DAYS = 60;

function download(bets: BetRecordOut[]) {
  const url = URL.createObjectURL(new Blob([toCsv(bets)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'keiba-bets.csv';
  a.click();
  URL.revokeObjectURL(url);
}

/** 収支 — 購入した馬券の成績と明細を見る画面。 */
export function Ledger() {
  const { data, isPending, isError, refetch } = useBetList();
  const { initial, today } = useRaceDays();
  const [target, setTarget] = useState<RecordTarget | null>(null);
  const bets = data?.items ?? [];

  return (
    <div className="flex min-w-0 flex-col gap-8 p-4 sm:p-6">
      <PageHeader title="収支">
        <Button onClick={() => setTarget({ date: initial ?? today })}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          購入を記録
        </Button>
      </PageHeader>
      {isError ? (
        <EmptyState message="購入記録を読み込めませんでした" description="通信の状態を確認してください。">
          <Button onClick={() => refetch()}>再試行</Button>
        </EmptyState>
      ) : isPending ? (
        <>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-64 w-full" />
        </>
      ) : bets.length === 0 ? (
        <EmptyState
          message="購入の記録はまだありません"
          description="「購入を記録」から、購入した馬券を登録してください。払戻は、レースの確定後に自動で反映します。"
        />
      ) : (
        <Results bets={bets} onRecord={setTarget} />
      )}
      {target && <BetRecorder target={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

function Results({ bets, onRecord }: { bets: BetRecordOut[]; onRecord: (target: RecordTarget) => void }) {
  const [filters, setFilters] = useState<Filters<LedgerDim>>({});
  const [by, setBy] = useState<LedgerDim>('bet');
  const ledger = useMemo(() => buildLedger(bets), [bets]);
  const { total, series, groups } = useMemo(
    () => aggregate(ledger.table, filters, by, ledger.table.days.length > MANY_DAYS ? 'month' : 'day'),
    [ledger, filters, by]
  );
  const shown = useMemo(() => matching(ledger, filters), [ledger, filters]);
  const { pending } = sumOf(shown);
  const narrowed = Object.values(filters).some((codes) => codes?.length);
  // 区分が 1 つしか無い項目は、絞り込んでも変わらない
  const dims = LEDGER_DIMS.filter(({ key }) => ledger.labels[key].length > 1 || filters[key]?.length);

  return (
    <>
      {dims.length > 0 && (
        <FilterBar
          dims={dims}
          labels={ledger.labels}
          filters={filters}
          onChange={setFilters}
          onReset={narrowed ? () => setFilters({}) : undefined}
        />
      )}
      {total.bets > 0 ? (
        <Totals
          total={total}
          notes={{
            profit: `購入 ${formatYen(total.stake)}・払戻 ${formatYen(total.paid)}`,
            hitRate: `的中 ${formatCount(total.hits)}点`,
            bets: pending > 0 ? `ほかに結果待ち ${formatCount(pending)}点` : '結果待ちなし',
          }}
        />
      ) : shown.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          {formatCount(pending)}点が結果待ちです。払戻は、レースの確定後に自動で反映します。
        </p>
      ) : (
        <EmptyState icon={SearchX} message="条件に合う記録がありません" description="絞り込みを減らしてください。" />
      )}
      {ledger.table.days.length > 0 && (
        <div className={cn('grid gap-x-10 gap-y-8', series.length > 1 ? 'xl:grid-cols-2' : 'max-w-3xl')}>
          {series.length > 1 && <ProfitArea series={series} />}
          <Breakdown
            dims={LEDGER_DIMS}
            labels={ledger.labels[by]}
            groups={groups}
            by={by}
            onBy={setBy}
            selected={filters[by] ?? []}
            onSelect={(code) => setFilters(toggled(filters, by, code))}
          />
        </div>
      )}
      {shown.length > 0 && (
        <section className="flex min-w-0 flex-col gap-3">
          <SectionHeading
            aside={
              <Button variant="outline" size="sm" onClick={() => download(shown)}>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                CSV
              </Button>
            }
          >
            購入明細
          </SectionHeading>
          <Days bets={shown} onRecord={onRecord} />
        </section>
      )}
    </>
  );
}

/** 開催日ごとの明細。最も新しい日だけを開いておく。 */
function Days({ bets, onRecord }: { bets: BetRecordOut[]; onRecord: (target: RecordTarget) => void }) {
  const [limit, setLimit] = useState(DAYS);
  const [toggledDays, setToggledDays] = useState<Set<string>>(new Set());
  const days = useMemo(() => groupByDay(bets), [bets]);
  const toggle = (date: string) =>
    setToggledDays((now) => {
      const next = new Set(now);
      if (!next.delete(date)) next.add(date);
      return next;
    });

  return (
    <>
      <ul className="flex flex-col border-t border-border">
        {days.slice(0, limit).map(({ date, sum, races }, i) => {
          const open = (i === 0) !== toggledDays.has(date);
          return (
            <li key={date} className="border-b border-border">
              <h3>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(date)}
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-sm px-4 py-3 text-left transition-colors hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <ChevronDown
                      className={cn('h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none', !open && '-rotate-90')}
                      aria-hidden="true"
                    />
                    <span className="font-bold">
                      <span className="font-normal text-muted-foreground">{date.slice(0, 4)}年 </span>
                      {formatDayLabel(date)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {races.length}レース・{sum.points}点
                    </span>
                  </span>
                  <SumColumns sum={sum} />
                </button>
              </h3>
              {open && (
                <div className="pb-4 sm:pl-6">
                  <BetLog races={races} onAdd={(race) => onRecord({ date, raceId: race.raceId })} className="lg:grid-cols-2" />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {days.length > limit && (
        <Button variant="outline" className="self-center" onClick={() => setLimit(limit + DAYS)}>
          以前の {Math.min(DAYS, days.length - limit)}日分を表示
        </Button>
      )}
    </>
  );
}
