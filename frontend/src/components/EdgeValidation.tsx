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
  if (isError) {
    return (
      <EmptyState
        message="Edge はまだ学習されていません"
        description="backend で python -m ai.edge.train を実行すると、検証結果がここに表示されます。"
      />
    );
  }
  const v = data.variants.full;
  return (
    <section className="flex flex-col gap-10">
      <div>
        <SectionHeading>Edge</SectionHeading>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Edge は、オッズに対して好走する確率が高い馬を選ぶ予想モデルです。オッズから各馬の確率を求め、過去走・騎手・血統などの情報を基に AI が補正します。補正後の確率とオッズから期待値を計算し、基準以上の馬を購入候補とします。
        </p>
        <p className="mt-2 max-w-3xl text-sm">
          以下は、{data.first_year}年から {data.last_date} までの {formatCount(v.races)}{' '}
          レースでの検証結果です。各年のレースは、前年までのデータのみで学習したモデルで予測しています。回収率は締切後の確定オッズで計算しているため、締切前のオッズで判断する実際の購入では、この値より低くなります。オッズの変動による影響と、試験中の三連複の成績は「Edge の仕組み」に示しています。
        </p>
        <EdgeExplainer report={data} />
      </div>
      <EdgeSimulation />
    </section>
  );
}
