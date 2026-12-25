import { Umaban } from '@/components/Umaban';
import { formatCount, formatOdds, formatPercent, formatRatio } from '@/lib/formatters';
import type { EdgeTrio } from '@/types/api';

/** 三連複の組。馬番を枠の色で並べる。 */
export function TrioNumbers({ numbers, runners }: { numbers: number[]; runners: number }) {
  return (
    <span className="flex gap-1">
      {numbers.map((n) => (
        <Umaban key={n} n={n} runners={runners} />
      ))}
    </span>
  );
}

/** 1 レース分の三連複の購入候補。 */
export function TrioList({ trio, runners }: { trio: EdgeTrio[]; runners: number }) {
  return (
    <ul className="divide-y divide-border rounded-sm bg-card">
      {trio.map((t) => (
        <li key={t.numbers.join('-')} className="flex items-center gap-x-4 px-3 py-2">
          <TrioNumbers numbers={t.numbers} runners={runners} />
          <Value label="的中確率" value={formatPercent(t.p)} className="ml-auto" />
          <Value label="オッズ" value={formatOdds(t.odds)} />
          <Value label="期待値" value={formatRatio(t.ev)} />
          {t.paid != null && (
            <Value label="結果" value={t.paid > 0 ? `${formatCount(t.paid)}円` : '不的中'} />
          )}
        </li>
      ))}
    </ul>
  );
}

function Value({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <div className="text-right text-2xs text-muted-foreground">{label}</div>
      <div className="text-right font-mono text-sm font-bold tabular-nums">{value}</div>
    </div>
  );
}
