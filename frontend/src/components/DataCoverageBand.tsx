import type { ReactNode } from 'react';

import { useDataCoverage } from '@/hooks/useRacesCalendar';
import { Skeleton } from '@/components/ui/skeleton';
import { formatCount, formatDate } from '@/lib/formatters';

/**
 * 取込済みデータの状況を 表示する。
 *
 * 取込期間、レース数、結果まで取得できている件数が分からないと、
 * 予想が古いデータに基づくものかどうかを判断できない。
 */
export function DataCoverageBand() {
  const { data, isPending, isError } = useDataCoverage();

  if (isPending) return <Skeleton className="h-20 w-full" />;
  if (isError || !data) return null;

  const pendingResults = data.race_count - data.result_count;

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
      <Item label="期間">
        {formatDate(data.first_date)} 〜 {formatDate(data.last_date)}
      </Item>
      <Item label="レース">{formatCount(data.race_count)}</Item>
      <Item label="出走馬">{formatCount(data.entry_count)}</Item>
      {pendingResults > 0 && (
        <Item label="結果待ち">
          <span className="text-warning">{formatCount(pendingResults)} レース</span>
        </Item>
      )}
    </dl>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-mono tabular-nums">{children}</dd>
    </>
  );
}
