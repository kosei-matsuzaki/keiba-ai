import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft, Plus } from 'lucide-react';

import { BetLog } from '@/components/BetLog';
import { BetRecorder } from '@/components/BetRecorder';
import { Combo } from '@/components/Combo';
import { EdgeBoard } from '@/components/EdgeBoard';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { PickList, PickResult } from '@/components/PickList';
import { RacePicker } from '@/components/RacePicker';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeRace } from '@/hooks/useEdge';
import { useIsOwner } from '@/hooks/useHealth';
import { useRaceDetail } from '@/hooks/useRaceDetail';
import { isNotFoundError } from '@/lib/api';
import { TrioList } from '@/components/TrioList';
import { candidatesOf, KNOWS_RESULT_NOTE, knowsResult, oddsNote, picksOf, viewOf } from '@/lib/edge';
import { formatCount, formatRatio } from '@/lib/formatters';
import { groupByRace } from '@/lib/ledger';
import { formatDayLabel, raceNumber, splitGrade } from '@/lib/races';
import { clockOf } from '@/lib/raceTime';
import { isRemote } from '@/lib/remote';
import type { EdgeRace, PayoutEntry, RaceDetail as Race } from '@/types/api';

/** 1 レースの画面。購入候補、出馬表、払戻を上から並べる。 */
export function RaceDetail() {
  const { race_id = '' } = useParams<{ race_id: string }>();
  const [searchParams] = useSearchParams();
  const raceQuery = useRaceDetail(race_id);
  const edgeQuery = useEdgeRace(race_id);
  const owner = useIsOwner();

  const race = raceQuery.data;
  const date = searchParams.get('date') ?? race?.date;
  const back = date ? `/race?date=${date}` : '/race';

  if (!race) {
    const missing = raceQuery.isError && isNotFoundError(raceQuery.error);
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <PageHeader title="レース詳細" description={race_id} />
        {raceQuery.isError ? (
          <EmptyState
            message={missing ? 'このレースの情報はありません' : 'レースを読み込めませんでした'}
            description={
              missing
                ? '出馬表がまだ決まっていないか、収録していないレースです。'
                : isRemote
                  ? '通信の状態を確認してください。'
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
        <Button asChild variant="ghost" size="sm" className="-ml-2 self-start px-2">
          <Link to={back} aria-label="レース一覧へ戻る">
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {formatDayLabel(race.date)} のレース一覧
          </Link>
        </Button>
        <RacePicker
          date={race.date}
          current={race.race_id}
          className="xl:auto-cols-[minmax(0,36rem)] xl:grid-flow-col xl:gap-x-8"
        />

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
        />
      </div>

      {!hasEntries ? (
        <EmptyState
          message="出馬表はまだありません"
          description="枠順が決まると、自動で表示します。"
        />
      ) : (
        <>
          <Verdict edge={edge} isPending={edgeQuery.isPending} />
          {owner && <Bought race={race} edge={edge} isPending={edgeQuery.isPending} />}
          <section className="flex flex-col gap-3">
            <SectionHeading>出馬表</SectionHeading>
            <EdgeBoard entries={race.entries} edge={edge} raceDate={race.date} />
          </section>
          {(race.payouts?.length ?? 0) > 0 && <Payouts payouts={race.payouts ?? []} runners={race.entries.length} />}
        </>
      )}
    </div>
  );
}

/** このレースで購入した馬券と、その記録。まだ記録が無ければ、購入候補を選んだ状態で開く。 */
function Bought({ race, edge, isPending }: { race: Race; edge: EdgeRace | null; isPending: boolean }) {
  const [recording, setRecording] = useState(false);
  const { data, isPending: loading } = useBetList();
  const bets = (data?.items ?? []).filter((b) => b.race_id === race.race_id);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        aside={
          <Button variant="outline" size="sm" disabled={isPending || loading} onClick={() => setRecording(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            購入を記録
          </Button>
        }
      >
        購入した馬券
      </SectionHeading>
      {bets.length > 0 ? (
        <BetLog races={groupByRace(bets)} onAdd={() => setRecording(true)} />
      ) : (
        <p className="text-sm text-muted-foreground">このレースの記録はありません。</p>
      )}
      {recording && (
        <BetRecorder
          target={{
            date: race.date,
            raceId: race.race_id,
            preset: { race, candidates: bets.length === 0 ? candidatesOf(edge ?? undefined) : [] },
          }}
          onClose={() => setRecording(false)}
        />
      )}
    </section>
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
  const best = Math.max(...edge.runners.map((r) => viewOf(r, 'win').ev));
  const trio = edge.trio ?? [];
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading aside={<PickResult picks={picks} />}>購入候補</SectionHeading>
      {picks.length > 0 ? (
        <PickList picks={picks} />
      ) : (
        <p className="text-sm text-muted-foreground">
          このレースに購入候補はありません。単勝の期待値は、最も高い馬で {formatRatio(best)} です。
        </p>
      )}
      {knowsResult(edge) && <p className="text-sm font-bold">{KNOWS_RESULT_NOTE}</p>}
      <p className="text-2xs text-muted-foreground">
        {oddsNote(edge)}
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

function Payouts({ payouts, runners }: { payouts: PayoutEntry[]; runners: number }) {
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
            <dt className="w-12 shrink-0 text-sm font-bold leading-6">{bet}</dt>
            <dd className="flex-1 space-y-1">
              {rows.map((p) => (
                <div
                  key={p.combo}
                  className="flex items-center justify-between gap-3 font-mono text-sm tabular-nums"
                >
                  <Combo type={bet} combo={p.combo} runners={runners} />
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
