import { useId } from 'react';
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

import { useTween } from '@/hooks/useTween';
import { niceTicks, toneOf, type Point } from '@/lib/analysis';
import { cn } from '@/lib/cn';
import { formatSignedYen } from '@/lib/formatters';
import { formatDayLabel } from '@/lib/races';

const CHART = { height: 240, top: 8, axis: 28 };

/** `2026-12` → `2026年12月`、`2026-12-26` → `12/26 (土)`。 */
const nameOf = (at: string) =>
  at.length > 7 ? formatDayLabel(at) : `${at.slice(0, 4)}年${Number(at.slice(5))}月`;

function PointTooltip({ active, payload }: { active?: boolean; payload?: { payload: Point }[] }) {
  if (!active || !payload?.length) return null;
  const { at, profit, delta } = payload[0].payload;
  return (
    <div className="rounded-sm border border-border-strong bg-popover px-3 py-2 text-2xs shadow-overlay">
      <div className="text-muted-foreground">{nameOf(at)}までの累計</div>
      <div className={cn('font-mono text-sm font-bold', toneOf(profit >= 0))}>{formatSignedYen(profit)}</div>
      <div className="mt-1 text-muted-foreground">
        この{at.length > 7 ? '日' : '月'}の収支 <span className="font-mono">{formatSignedYen(delta)}</span>
      </div>
    </div>
  );
}

/** 累計収支。0 円より上を緑、下を赤で示す。 */
export function ProfitArea({ series }: { series: Point[] }) {
  const gradient = useId();
  const ticks = niceTicks(series.map((s) => s.profit));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  // 目盛りが変わっても線が飛ばないように、枠の中での高さ (0〜1) を動かす
  const heights = useTween(series.map((s) => (s.profit - lo) / (hi - lo)), -lo / (hi - lo));
  const points = series.map((s, i) => ({ ...s, shown: lo + heights[i] * (hi - lo) }));
  const zero = hi / (hi - lo);
  const byYear = new Set(series.map((s) => s.at.slice(0, 4))).size > 1 && series[0].at.length === 7;
  const starts = series.filter((s, i) => i === 0 || s.at.slice(0, 4) !== series[i - 1].at.slice(0, 4));
  const axis = { fontSize: 12, fill: 'hsl(var(--muted-foreground))', fontFamily: 'var(--font-mono)' };
  const short = (at: string) =>
    byYear ? at.slice(0, 4) : at.length > 7 ? `${Number(at.slice(5, 7))}/${Number(at.slice(8))}` : `${Number(at.slice(5))}月`;
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 flex min-h-9 touch:min-h-11 items-center text-sm font-bold">累計収支</figcaption>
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
                <stop offset={zero} stopColor="hsl(var(--success))" stopOpacity={kind === 'fill' ? 0.2 : 1} />
                <stop offset={zero} stopColor="hsl(var(--destructive))" stopOpacity={kind === 'fill' ? 0.2 : 1} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis
            dataKey="at"
            height={CHART.axis}
            tick={axis}
            axisLine={false}
            tickLine={false}
            ticks={byYear ? starts.map((s) => s.at) : undefined}
            tickFormatter={short}
            interval={byYear ? 'equidistantPreserveStart' : 'preserveStartEnd'}
          />
          <YAxis
            tick={axis}
            width={72}
            axisLine={false}
            tickLine={false}
            domain={[lo, hi]}
            ticks={ticks}
            tickFormatter={formatSignedYen}
          />
          <ReferenceLine y={0} stroke="hsl(var(--foreground))" />
          <Tooltip content={<PointTooltip />} cursor={{ stroke: 'hsl(var(--border-strong))' }} />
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
