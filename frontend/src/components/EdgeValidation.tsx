import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { EdgeExplainer } from '@/components/EdgeExplainer';
import { EmptyState } from '@/components/EmptyState';
import { SectionHeading } from '@/components/SectionHeading';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useEdgeReport } from '@/hooks/useEdge';
import { cn } from '@/lib/cn';
import { BET_LABEL } from '@/lib/edge';
import { formatCount, formatPercent } from '@/lib/formatters';
import type { EdgeBet, EdgeBetReport, EdgeTrioReport } from '@/types/api';

const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${formatCount(Math.abs(Math.round(x)))}`;
const tone = (roi: number | null) =>
  roi == null ? '' : roi >= 1 ? 'text-primary' : 'text-destructive';

/** 割安度モデルの成績。どの年も、その年より前のデータだけで学習したモデルで計算した値。 */
export function EdgeValidation() {
  const { data, isPending, isError } = useEdgeReport();
  if (isPending) return <Skeleton className="h-80 w-full" />;
  if (isError) {
    return (
      <EmptyState
        message="割安度モデルはまだ学習されていません"
        description="backend で python -m ai.edge.train を実行すると、検証結果がここに表示されます。"
      />
    );
  }
  const v = data.variants.full;
  return (
    <section className="flex flex-col gap-6">
      <div>
        <SectionHeading>割安度モデル</SectionHeading>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          各馬が1着や3着以内に入る確率をオッズから求め、過去走・騎手・血統などをもとに AI が見直します。その確率に対してオッズが高い、割安な馬を探すモデルです。
          下の成績は {data.first_year}年から {data.last_date} までの {formatCount(v.races)}{' '}
          レースのもので、各年の予測にはその年より前のデータしか使っていません。
        </p>
        <p className="mt-2 max-w-3xl text-sm">
          この成績は確定オッズを見てから買えたと仮定した値です。実際には締切前に買うため、その後のオッズの動きが大きいほど回収率は下がります（下の表）。
        </p>
        <EdgeExplainer report={data} />
      </div>
      <div className="grid gap-x-10 gap-y-10 lg:grid-cols-2">
        {(['place', 'win'] as const).map((bet) => (
          <BetReport key={bet} bet={bet} report={v.bets[bet]} />
        ))}
      </div>
      {data.trio && <TrioReport report={data.trio} />}
    </section>
  );
}

/** 三連複の成績。条件を選んだ後の年の値を並べ、まだ優位と言えないことが分かるようにする。 */
function TrioReport({ report }: { report: EdgeTrioReport }) {
  const rows = [
    { label: `${report.first_year}年以降`, ...report.chosen },
    { label: `${report.later_from}年以降のみ`, ...report.later },
    ...report.drift
      .filter((d) => d.sigma >= 0.1)
      .map((d) => ({ label: `オッズが ±${Math.round(d.sigma * 100)}% ほど動く`, ...d })),
  ];
  return (
    <section className="min-w-0 max-w-3xl">
      <h3 className="text-base font-bold">三連複（試験中）</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        AI の見立てを 3 頭の組み合わせに広げ、オッズ {report.max_odds} 倍未満で期待値が {report.rule.toFixed(2)}{' '}
        以上の組を候補にします。条件は {report.later_from - 1}年までの成績で選びました。{report.later_from}
        年以降の成績でも回収率が 100% を上回るとは言い切れないため、単勝・複勝の買い候補とは分けています。
      </p>
      <Table aria-label="三連複の成績" className="mt-3">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">期間・条件</TableHead>
            <TableHead className="text-right">点数</TableHead>
            <TableHead className="hidden text-right sm:table-cell">的中率</TableHead>
            <TableHead className="text-right">回収率</TableHead>
            <TableHead className="pr-0 text-right">95% 区間</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.label}>
              <TableCell className="pl-0">{r.label}</TableCell>
              <TableCell className="cell-num">{formatCount(r.bets)}</TableCell>
              <TableCell className="cell-num hidden sm:table-cell">{formatPercent(r.hit_rate)}</TableCell>
              <TableCell className={cn('cell-num font-bold', tone(r.roi))}>{formatPercent(r.roi)}</TableCell>
              <TableCell className="cell-num pr-0 text-muted-foreground">
                {r.ci ? `${formatPercent(r.ci[0], 0)}〜${formatPercent(r.ci[1], 0)}` : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="mt-2 text-xs text-muted-foreground">
        馬連・ワイド・馬単・三連単も同じ方法で検証しましたが、{report.later_from}
        年以降の回収率が 100% に届かなかったため、候補にしていません。
      </p>
    </section>
  );
}

function BetReport({ bet, report }: { bet: EdgeBet; report: EdgeBetReport }) {
  const { chosen } = report;
  return (
    <section className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <h3 className="text-base font-bold">{BET_LABEL[bet]}</h3>
        <p>
          <span className="mr-2 text-2xs text-muted-foreground">回収率</span>
          <span className={cn('text-kpi', tone(chosen.roi))}>{formatPercent(chosen.roi)}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {chosen.ci && (
            <>
              95% 区間 {formatPercent(chosen.ci[0], 0)}〜{formatPercent(chosen.ci[1], 0)}
              <br />
            </>
          )}
          期待値 {report.rule.toFixed(2)} 以上の {formatCount(chosen.bets)} 点、的中{' '}
          {formatPercent(chosen.hit_rate, 0)}
        </p>
      </div>
      <Years years={report.years} />
      <Profit points={report.profit} />
      <Drift rows={report.drift} />
    </section>
  );
}

/** 年ごとの回収率。100% を基準線にして、上回った分を上へ、下回った分を下へ伸ばす。 */
function Years({ years }: { years: EdgeBetReport['years'] }) {
  const above = Math.max(0.02, ...years.map((y) => y.roi - 1));
  const below = Math.max(0.02, ...years.map((y) => 1 - y.roi));
  const scale = 96 / (above + below); // 1 あたりの高さ (px)
  return (
    <figure>
      <figcaption className="mb-2 text-2xs text-muted-foreground">
        年ごとの回収率（横線が 100%）
      </figcaption>
      <ol className="flex">
        {years.map((y) => {
          const up = y.roi >= 1;
          const height = Math.abs(y.roi - 1) * scale;
          return (
            <li
              key={y.year}
              title={`${y.year}年 ${formatPercent(y.roi)}（${formatCount(y.bets)}点）`}
              className="min-w-0 flex-1 text-center font-mono text-2xs tabular-nums hover:bg-card-elevated"
            >
              <div className={cn('font-bold', tone(y.roi))}>{Math.round(y.roi * 100)}</div>
              <div className="flex items-end justify-center" style={{ height: above * scale }}>
                {up && <span className="w-3/5 max-w-7 rounded-t-sm bg-primary" style={{ height }} />}
              </div>
              <div
                className="flex items-start justify-center border-t border-foreground"
                style={{ height: below * scale }}
              >
                {!up && (
                  <span className="w-3/5 max-w-7 rounded-b-sm bg-destructive" style={{ height }} />
                )}
              </div>
              <div className="text-muted-foreground">{y.year}</div>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

function ProfitTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: { month: string; units: number } }[];
}) {
  if (!active || !payload?.length) return null;
  const { month, units } = payload[0].payload;
  return (
    <div className="rounded-sm border border-border bg-popover px-3 py-2 text-2xs">
      <div className="text-muted-foreground">{month.replace('-', '年')}月まで</div>
      <div className={cn('font-mono text-sm font-bold', units >= 0 ? 'text-primary' : 'text-destructive')}>
        {signed(units * 100)}円
      </div>
    </div>
  );
}

function Profit({ points }: { points: EdgeBetReport['profit'] }) {
  const tick = { fontSize: 12, fill: 'hsl(var(--muted-foreground))', fontFamily: 'var(--font-mono)' };
  return (
    <figure>
      <figcaption className="mb-2 text-2xs text-muted-foreground">
        1点 100円で買い続けたときの累計収支（円）
      </figcaption>
      <ResponsiveContainer width="100%" height={180}>
        <LineChart data={points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis
            dataKey="month"
            tick={tick}
            axisLine={false}
            tickLine={false}
            ticks={points.map((p) => p.month).filter((m) => m.endsWith('-01'))}
            tickFormatter={(m: string) => m.slice(0, 4)}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={tick}
            width={64}
            axisLine={false}
            tickLine={false}
            tickFormatter={(u: number) => signed(u * 100)}
          />
          <ReferenceLine y={0} stroke="hsl(var(--foreground))" />
          <Tooltip content={<ProfitTooltip />} />
          <Line
            dataKey="units"
            stroke="hsl(var(--primary))"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </figure>
  );
}

/** 判断したときのオッズが確定値からずれていた場合の回収率。 */
function Drift({ rows }: { rows: EdgeBetReport['drift'] }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Table aria-label="オッズのずれと回収率">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0">買った後のオッズの動き</TableHead>
            <TableHead className="text-right">点数</TableHead>
            <TableHead className="text-right">回収率</TableHead>
            <TableHead className="pr-0 text-right">95% 区間</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.sigma}>
              <TableCell className="pl-0">
                {r.sigma === 0 ? '動かない（確定オッズ）' : `±${Math.round(r.sigma * 100)}% ほど動く`}
              </TableCell>
              <TableCell className="cell-num">{formatCount(r.bets)}</TableCell>
              <TableCell className={cn('cell-num font-bold', tone(r.roi))}>
                {formatPercent(r.roi)}
              </TableCell>
              <TableCell className="cell-num pr-0 text-muted-foreground">
                {r.ci ? `${formatPercent(r.ci[0], 0)}〜${formatPercent(r.ci[1], 0)}` : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mt-2 rounded-sm text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      >
        ずれの表の見方
      </button>
      {open && (
        <p className="mt-1 text-xs text-muted-foreground">
          上の成績では、締切後の確定オッズを見て買うかどうかを決めています。実際には締切前のオッズで決めるため、
          選ぶときのオッズを馬ごとに無作為にずらして再計算し、この表にまとめました。実際の値動きは特定の馬に偏ることもあり、
          どの行に近い成績になるかは、発走前のオッズを記録して確認する必要があります。
        </p>
      )}
    </div>
  );
}
