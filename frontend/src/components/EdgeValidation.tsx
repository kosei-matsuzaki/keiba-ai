import { EdgeExplainer } from '@/components/EdgeExplainer';
import { EdgeSimulation } from '@/components/EdgeSimulation';
import { EmptyState } from '@/components/EmptyState';
import { SectionHeading } from '@/components/SectionHeading';
import { Skeleton } from '@/components/ui/skeleton';
import { useEdgeReport } from '@/hooks/useEdge';
import { formatCount } from '@/lib/formatters';

/** Edge の成績。各年の値は、その年より前のデータのみで学習したモデルで計算している。 */
export function EdgeValidation() {
  const { data, isPending, isError } = useEdgeReport();
  if (isPending) return <Skeleton className="h-80 w-full" />;
  if (isError || !data.calibration) {
    return (
      <EmptyState
        message="Edge はまだ学習されていません"
        description="backend で python -m ai.edge.train を実行すると、検証結果がここに表示されます。"
      />
    );
  }
  return (
    <section className="flex flex-col gap-10">
      <div>
        <SectionHeading>Edge</SectionHeading>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          過去の成績やオッズの推移から、払戻の見込みが購入額を上回る馬を AI が選びます。
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          検証期間 {data.first_year}年〜{data.last_date}（{formatCount(data.races)}レース）
        </p>
        <EdgeExplainer report={data} />
      </div>
      <EdgeSimulation />
    </section>
  );
}
