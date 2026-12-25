import { useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';

import { DayRacePicker } from '@/components/DayRacePicker';
import { EdgeBoard } from '@/components/EdgeBoard';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { PickList, PickResult } from '@/components/PickList';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useEdgeRace } from '@/hooks/useEdge';
import { useRaceDetail } from '@/hooks/useRaceDetail';
import { useRunShutuba } from '@/hooks/useRunShutuba';
import { formatErrorMessage, isNotFoundError } from '@/lib/api';
import { TrioList } from '@/components/TrioList';
import { KNOWS_RESULT_NOTE, knowsResult, picksOf, viewOf } from '@/lib/edge';
import { formatCount, formatRatio } from '@/lib/formatters';
import { formatDayLabel, raceNumber, splitGrade } from '@/lib/races';
import { clockOf } from '@/lib/raceTime';
import { isRemote } from '@/lib/remote';
import { toast } from '@/lib/toast';
import type { EdgeRace, PayoutEntry } from '@/types/api';

/** 1 レースの画面。購入候補、出馬表、払戻を上から並べる。 */
export function RaceDetail() {
  const { race_id = '' } = useParams<{ race_id: string }>();
  const [searchParams] = useSearchParams();
  const raceQuery = useRaceDetail(race_id);
  const edgeQuery = useEdgeRace(race_id);
  const shutuba = useRunShutuba(race_id);

  const race = raceQuery.data;
  const date = searchParams.get('date') ?? race?.date;
  const back = date ? `/race?date=${date}` : '/race';
  const updating = shutuba.isPending || shutuba.isPolling;

  function updateEntries() {
    shutuba.mutate(
      { race_ids: [race_id] },
      {
        onError: async (err) =>
          toast.error('出馬表を取得できませんでした', {
            description: await formatErrorMessage(err),
            action: { label: '再試行', onClick: updateEntries },
          }),
      }
    );
  }

  if (!race) {
    const missing = raceQuery.isError && isNotFoundError(raceQuery.error);
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <PageHeader title="レース詳細" description={race_id} />
        {raceQuery.isError ? (
          <EmptyState
            message={missing ? 'このレースは取り込まれていません' : 'レースを読み込めませんでした'}
            description={
              isRemote
                ? 'PC で取り込んだレースのみ表示できます。'
                : missing
                  ? 'レース一覧で開催日を選ぶと、その日のレースを取り込めます。'
                  : 'API が起動しているか確認してください。'
            }
          >
            <Button asChild variant="outline">
              <Link to={back}>レース一覧へ戻る</Link>
            </Button>
          </EmptyState>
        ) : (
          <>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-96 w-full" />
          </>
        )}
      </div>
    );
  }

  const no = raceNumber(race.race_id);
  const { grade, label } = splitGrade(race.name ?? '', race.race_class ?? '');
  const hasEntries = race.entries.length > 0;
  const edge = edgeQuery.data ?? null;

  return (
    <div className="flex flex-col gap-8 p-4 sm:p-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <Link
            to={back}
            aria-label="レース一覧へ戻る"
            className="text-sm font-bold hover:underline"
          >
            {formatDayLabel(race.date)}
          </Link>
          <DayRacePicker date={race.date} currentRaceId={race.race_id} />
        </div>

        <PageHeader
          title={
            <>
              {no !== null && <span className="mr-3 font-mono text-primary">{no}R</span>}
              {label || `${race.course} ${race.race_class ?? ''}`.trim()}
              {label && grade && (
                <span className="ml-3 font-mono text-base font-medium text-muted-foreground">
                  {grade}
                </span>
              )}
            </>
          }
          description={
            <ul className="flex flex-wrap gap-x-4">
              {[
                race.post_time && `${clockOf(race.post_time)} 発走`,
                race.course,
                `${race.surface}${race.distance}m`,
                race.track_condition && `馬場 ${race.track_condition}`,
                race.weather,
                `${race.n_runners ?? race.entries.length}頭`,
              ]
                .filter(Boolean)
                .map((x) => (
                  <li key={String(x)}>{x}</li>
                ))}
            </ul>
          }
        >
          {hasEntries && !isRemote && (
            <Button
              variant="outline"
              size="sm"
              disabled={updating}
              onClick={updateEntries}
              title="単勝オッズ・人気・馬体重・馬場状態を最新の値にする"
            >
              <RefreshCw className="h-4 w-4" />
              {updating ? '更新中…' : '出馬表を更新'}
            </Button>
          )}
        </PageHeader>
      </div>

      {!hasEntries ? (
        <EmptyState
          message={updating ? '出馬表を取り込んでいます' : '出馬表がまだありません'}
          description={
            isRemote
              ? '枠順が決まると表示されます。'
              : 'netkeiba から出走馬・騎手・オッズを取得します。'
          }
        >
          {!isRemote && (
            <Button onClick={updateEntries} disabled={updating}>
              出馬表を取り込む
            </Button>
          )}
        </EmptyState>
      ) : (
        <>
          <Verdict edge={edge} isPending={edgeQuery.isPending} />
          <section className="flex flex-col gap-3">
            <SectionHeading>出馬表</SectionHeading>
            <EdgeBoard entries={race.entries} edge={edge} raceDate={race.date} />
          </section>
          {(race.payouts?.length ?? 0) > 0 && <Payouts payouts={race.payouts ?? []} />}
        </>
      )}
    </div>
  );
}

/** 購入候補。無いときは、最も近い馬の期待値を示して「無い」ことが分かるようにする。 */
function Verdict({ edge, isPending }: { edge: EdgeRace | null; isPending: boolean }) {
  const picks = useMemo(() => (edge ? picksOf([edge]) : []), [edge]);
  if (isPending) return <Skeleton className="h-20 w-full" />;
  if (!edge) {
    return (
      <section className="flex flex-col gap-2">
        <SectionHeading>購入候補</SectionHeading>
        <p className="text-sm text-muted-foreground">
          単勝と複勝のオッズが揃っていないため、期待値を計算できません。
        </p>
      </section>
    );
  }
  const best = Math.max(...edge.runners.map((r) => viewOf(r, 'place').ev));
  const trio = edge.trio ?? [];
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading aside={<PickResult picks={picks} />}>購入候補</SectionHeading>
      {picks.length > 0 ? (
        <PickList picks={picks} />
      ) : (
        <p className="text-sm text-muted-foreground">
          このレースに購入候補はありません。複勝の期待値は、最も高い馬で {formatRatio(best)} です。
        </p>
      )}
      {knowsResult(edge) && <p className="text-sm font-bold">{KNOWS_RESULT_NOTE}</p>}
      <p className="text-2xs text-muted-foreground">
        {edge.odds === 'confirmed'
          ? '確定オッズで計算しています。発走前のオッズで計算した場合は、購入候補が異なる可能性があります。'
          : `${edge.odds_at ? `${clockOf(edge.odds_at)} 時点` : '発走前'}のオッズで計算しています。過去の検証では、締切までにオッズが 20% 程度変動すると回収率が 100% を下回りました。`}
      </p>
      {trio.length > 0 && (
        <div className="mt-2 flex flex-col gap-2">
          <h3 className="text-sm font-bold">三連複（試験中）</h3>
          <TrioList trio={trio} runners={edge.runners.length} />
          <p className="text-2xs text-muted-foreground">
            検証では、回収率が 100% を上回ると言えるだけの結果はまだ得られていません。
          </p>
        </div>
      )}
    </section>
  );
}

const BET_ORDER = ['単勝', '複勝', '枠連', '馬連', 'ワイド', '馬単', '三連複', '三連単'];

function Payouts({ payouts }: { payouts: PayoutEntry[] }) {
  const groups = BET_ORDER.map((bet) => ({
    bet,
    rows: payouts.filter((p) => p.bet_type === bet),
  })).filter((g) => g.rows.length > 0);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading>払戻</SectionHeading>
      <dl className="grid grid-cols-1 gap-x-10 gap-y-3 block-surface sm:grid-cols-2 lg:grid-cols-4">
        {groups.map(({ bet, rows }) => (
          <div key={bet} className="flex gap-4">
            <dt className="w-12 shrink-0 text-sm font-bold">{bet}</dt>
            <dd className="flex-1 space-y-0.5">
              {rows.map((p) => (
                <div
                  key={p.combo}
                  className="flex justify-between gap-3 font-mono text-sm tabular-nums"
                >
                  <span className="text-muted-foreground">{p.combo}</span>
                  <span>{formatCount(p.amount)}円</span>
                </div>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
