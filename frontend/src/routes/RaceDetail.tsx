import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';

import { BetLog, SumColumns } from '@/components/BetLog';
import { BetRecorder, type RecordTarget } from '@/components/BetRecorder';
import { Combo } from '@/components/Combo';
import { EdgeBoard } from '@/components/EdgeBoard';
import { EmptyState } from '@/components/EmptyState';
import { Fold, FoldList } from '@/components/Fold';
import { GradeTag } from '@/components/GradeTag';
import { IpatLink } from '@/components/IpatLink';
import { PageHeader } from '@/components/PageHeader';
import { PickList, PickResult } from '@/components/PickList';
import { PickTotal } from '@/components/PickTotal';
import { RacePicker } from '@/components/RacePicker';
import { RecordButton } from '@/components/RecordButton';
import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useEdgeRace } from '@/hooks/useEdge';
import { useIsOwner } from '@/hooks/useHealth';
import { useNow } from '@/hooks/useNow';
import { useRaceDetail } from '@/hooks/useRaceDetail';
import { isNotFoundError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { candidatesOf, comboPicksOf, isEve, oddsNote, picksOf, viewOf } from '@/lib/edge';
import { formatCount, formatRatio } from '@/lib/formatters';
import { groupByRace, sumOf } from '@/lib/ledger';
import { formatDayLabel, raceNumber, splitGrade, trackLabel } from '@/lib/races';
import { clockOf, formatMinutes, hasStarted, jstDate, minutesSince, OLD_MINUTES, SOON_MINUTES } from '@/lib/raceTime';
import { isRemote } from '@/lib/remote';
import type { EdgeRace, PayoutEntry } from '@/types/api';

/** 1 レースの画面。出馬表を中心に置き、おすすめの買い方と購入した馬券は畳んで上に添える。 */
export function RaceDetail() {
  const { race_id = '' } = useParams<{ race_id: string }>();
  const [searchParams] = useSearchParams();
  const now = useNow();
  const today = jstDate(now);
  const live = (searchParams.get('date') ?? '') >= today;
  const raceQuery = useRaceDetail(race_id, live);
  const edgeQuery = useEdgeRace(race_id, live);
  const betsQuery = useBetList();
  const owner = useIsOwner();
  const [target, setTarget] = useState<RecordTarget | null>(null);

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
  const started = hasStarted(race, now);
  const left = !started && race.post_time && race.date === today ? -minutesSince(race.post_time, now) : null;
  const bets = (betsQuery.data?.items ?? []).filter((b) => b.race_id === race.race_id);

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <Button asChild variant="ghost" size="sm" className="-ml-2 pl-2 pr-0">
            <Link to={back} aria-label="レース一覧へ戻る">
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {formatDayLabel(race.date)}
                <span className="hidden min-[380px]:inline"> のレース一覧</span>
              </span>
            </Link>
          </Button>
          <span className="flex items-center gap-2">
            {hasEntries && !started && <IpatLink />}
            {hasEntries && owner && (
              <RecordButton
                disabled={edgeQuery.isPending || betsQuery.isPending}
                onClick={() =>
                  setTarget({
                    date: race.date,
                    raceId: race.race_id,
                    // まだ記録が無ければ、購入候補を選んだ状態で開く
                    preset: { race, candidates: bets.length === 0 ? candidatesOf(edge ?? undefined) : [] },
                  })
                }
              />
            )}
          </span>
        </div>
        <RacePicker date={race.date} current={race.race_id} className="xl:grid-cols-2 xl:gap-x-8" />

        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-x-3">
              {no !== null && <span className="font-mono">{no}R</span>}
              {label || `${race.course} ${race.race_class ?? ''}`.trim()}
              {label && !label.includes(grade) && <GradeTag grade={grade} full className="text-sm leading-5" />}
            </span>
          }
          description={
            <ul className="flex flex-wrap gap-x-4">
              {race.post_time && (
                <li className={cn(left !== null && 'font-bold text-foreground')}>
                  {clockOf(race.post_time)} 発走
                  {left !== null && (
                    <span className={cn('ml-2', left <= SOON_MINUTES && 'text-warning')}>あと{formatMinutes(left)}</span>
                  )}
                </li>
              )}
              {[
                race.course,
                trackLabel(race),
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
        <EmptyState message="出馬表はまだありません" description="枠順が決まると、自動で表示します。" />
      ) : (
        <>
          <FoldList>
            <Advice edge={edge} date={race.date} started={started} now={now} isPending={edgeQuery.isPending} />
            {bets.length > 0 && (
              <Fold title="購入した馬券" meta={`${bets.length}点`} aside={<SumColumns sum={sumOf(bets)} />}>
                <BetLog
                  races={groupByRace(bets)}
                  onEdit={() => setTarget({ date: race.date, raceId: race.race_id, edit: true })}
                />
              </Fold>
            )}
          </FoldList>
          <EdgeBoard entries={race.entries} edge={edge} raceDate={race.date} />
          {(race.payouts?.length ?? 0) > 0 && <Payouts payouts={race.payouts ?? []} runners={race.entries.length} />}
        </>
      )}
      {target && <BetRecorder target={target} onClose={() => setTarget(null)} />}
    </div>
  );
}

/** おすすめの買い方。畳んだ行に点数と購入額を示し、押すと 1 点ずつ見せる。無いときは、最も近い馬の期待値を示す。 */
function Advice({
  edge,
  date,
  started,
  now,
  isPending,
}: {
  edge: EdgeRace | null;
  date: string;
  started: boolean;
  now: number;
  isPending: boolean;
}) {
  const title = 'おすすめの買い方';
  if (isPending) return <Fold title={title} meta="計算中" />;
  if (!edge) return <Fold title={title} meta="オッズが揃っていないため、計算できません。" />;
  const picks = picksOf([edge]);
  const combos = comboPicksOf(edge);
  if (isEve(edge, date)) return <Fold title={title} meta="当日のオッズ待ち" />;
  if (picks.length + combos.length === 0) {
    const best = Math.max(...edge.runners.map((r) => viewOf(r, 'win').ev));
    return <Fold title={title} meta={`なし（単勝の期待値は最高 ${formatRatio(best)}）`} />;
  }
  const note = oddsNote(edge);
  const at = clockOf(edge.odds_at ?? null);
  const old = !started && edge.odds_at != null && minutesSince(edge.odds_at, now) >= OLD_MINUTES;
  return (
    <Fold title={title} meta={<PickTotal edge={edge} race={{ date }} />} aside={<PickResult races={[edge]} />}>
      <div className="flex flex-col">
        <PickList picks={picks} combos={combos} runners={edge.runners.length} />
        {note && (
          <p className={cn('border-t border-border py-3 text-2xs', old ? 'text-warning' : 'text-muted-foreground')}>
            {at && !started && `${at} 時点の`}
            {note}
          </p>
        )}
      </div>
    </Fold>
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
