import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Trash2 } from 'lucide-react';

import { AddBetDialog } from '@/components/AddBetDialog';
import { EmptyState } from '@/components/EmptyState';
import { PageHeader } from '@/components/PageHeader';
import { SectionHeading } from '@/components/SectionHeading';
import { TrioNumbers } from '@/components/TrioList';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toStake, useBuyPlan } from '@/hooks/useBuyPlan';
import { useCreateBet } from '@/hooks/useCreateBet';
import { useDeleteBets } from '@/hooks/useDeleteBets';
import { useHealth, useIsOwner } from '@/hooks/useHealth';
import { useNow } from '@/hooks/useNow';
import {
  fetchBetList,
  fetchEdgeDay,
  fetchRacesByDate,
  fetchUpcomingRaces,
} from '@/lib/api';
import { cn } from '@/lib/cn';
import { BET_LABEL, DECIDE_MINUTES, picksOf, placeRange, type Pick } from '@/lib/edge';
import { formatCount, formatOdds, formatRatio, formatYen } from '@/lib/formatters';
import { clockOf, formatMinutes, minutesSince, timeOf } from '@/lib/raceTime';
import { formatDayLabel, raceNumber, splitGrade } from '@/lib/races';
import type { BetRecordOut, EdgeTrio, RaceSummary } from '@/types/api';

/** 予想と購入記録は、開いている間も自動で読み直す。 */
const LIVE = { refetchInterval: 60_000, refetchOnWindowFocus: true, staleTime: 0 } as const;
/** これより古いオッズと更新は、購入前に確認するよう知らせる。 */
const OLD_MINUTES = 90;
const SOON_MINUTES = 15;
const IPAT = 'https://www.ipat.jra.go.jp/';

function raceLabel(race: RaceSummary): string {
  return `${race.course}${raceNumber(race.race_id) ?? ''}R`;
}

/** 購入 — 当日の購入候補を発走順に並べ、購入した馬券を記録する画面。 */
export function Buy() {
  const now = useNow();
  const owner = useIsOwner();
  const [chosen, setChosen] = useState<string | null>(null);
  const [plan, updatePlan] = useBuyPlan();

  const upcoming = useQuery({
    queryKey: ['races', 'upcoming'],
    queryFn: () => fetchUpcomingRaces(7),
    refetchOnWindowFocus: true,
  });
  // 公開用の応答は PC が送った時点のものなので、過ぎた日をここで除く
  const days = useMemo(() => {
    const today = new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
    return [...new Set((upcoming.data?.races ?? []).map((r) => r.date))]
      .filter((d) => d >= today)
      .sort();
  }, [upcoming.data, now]);
  const date = chosen && days.includes(chosen) ? chosen : (days[0] ?? '');

  const racesQuery = useQuery({
    queryKey: ['races', 'by_date', date],
    queryFn: () => fetchRacesByDate(date),
    enabled: date !== '',
    ...LIVE,
  });
  const edgeQuery = useQuery({
    queryKey: ['edge', 'day', date],
    queryFn: () => fetchEdgeDay(date),
    enabled: date !== '',
    retry: false,
    ...LIVE,
  });
  const races = useMemo(
    () =>
      [...(racesQuery.data?.races ?? [])].sort((a, b) =>
        (a.post_time ?? '9').localeCompare(b.post_time ?? '9') || a.race_id.localeCompare(b.race_id)
      ),
    [racesQuery.data]
  );
  const raceIds = races.map((r) => r.race_id).join(',');
  const betsQuery = useQuery({
    queryKey: ['bets', 'list', { race_ids: raceIds }],
    queryFn: () => fetchBetList({ race_ids: raceIds }),
    enabled: owner && raceIds !== '',
    refetchOnWindowFocus: true,
  });

  if (upcoming.isPending) {
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <PageHeader title="購入" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!date) {
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <PageHeader title="購入" />
        <EmptyState
          message={upcoming.isError ? 'レースを読み込めませんでした' : '7日先までの出馬表はまだありません'}
          description={
            upcoming.isError
              ? '通信の状態を確認して、再度開いてください。'
              : '出馬表を取り込むと、購入候補を発走の早い順に表示します。'
          }
        >
          <Button asChild variant="outline">
            <Link to="/race">過去のレースを確認</Link>
          </Button>
        </EmptyState>
      </div>
    );
  }

  const picks = new Map<string, Pick[]>();
  for (const p of picksOf(edgeQuery.data?.races ?? [])) {
    picks.set(p.raceId, [...(picks.get(p.raceId) ?? []), p]);
  }
  const trios = new Map((edgeQuery.data?.races ?? []).map((r) => [r.race_id, r.trio ?? []]));
  const edges = new Map((edgeQuery.data?.races ?? []).map((r) => [r.race_id, r]));
  const bets = betsQuery.data?.items ?? [];
  const spent = bets.reduce((sum, b) => sum + b.stake, 0);

  const withPicks = races.filter((r) => picks.has(r.race_id) || trios.get(r.race_id)?.length);
  const started = (r: RaceSummary) => r.post_time != null && timeOf(r.post_time) <= now;
  const open = withPicks.filter((r) => !started(r));
  const closed = withPicks.filter(started);
  const ready = edgeQuery.data?.races.length ?? 0;
  const waiting = races.filter((r) => !started(r) && !edges.has(r.race_id)).length;
  const loading = racesQuery.isPending || edgeQuery.isPending;

  const row = (race: RaceSummary) => (
    <RaceRow
      key={race.race_id}
      race={race}
      picks={picks.get(race.race_id) ?? []}
      trio={trios.get(race.race_id) ?? []}
      oddsAt={edges.get(race.race_id)?.odds_at ?? null}
      fixed={edges.get(race.race_id)?.odds === 'fixed'}
      bets={bets.filter((b) => b.race_id === race.race_id)}
      stake={owner ? plan.stake : null}
      now={now}
    />
  );

  return (
    <div className="flex max-w-3xl flex-col gap-8 p-4 sm:p-6">
      <PageHeader title={`${formatDayLabel(date)} の購入候補`} description={<Updated now={now} date={date} />}>
        {days.length > 1 &&
          days.map((d) => (
            <Button
              key={d}
              size="sm"
              variant={d === date ? 'default' : 'outline'}
              aria-pressed={d === date}
              onClick={() => setChosen(d)}
            >
              {formatDayLabel(d)}
            </Button>
          ))}
      </PageHeader>

      {owner && <PlanBar plan={plan} spent={spent} onChange={updatePlan} />}

      <section className="flex flex-col gap-3">
        <SectionHeading
          aside={
            <Button asChild variant="outline" size="sm">
              <a href={IPAT} target="_blank" rel="noreferrer">
                即PATを開く
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </Button>
          }
        >
          発走前のレース
        </SectionHeading>
        {loading ? (
          <Skeleton className="h-64 w-full" />
        ) : open.length > 0 ? (
          <ul className="flex flex-col gap-3">{open.map(row)}</ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {ready === 0
              ? '単勝と複勝のオッズがまだ揃っていません。発売開始後に、購入候補をここに表示します。'
              : '発走前のレースに、期待値が基準以上の馬はいません。'}
          </p>
        )}
        {!loading && waiting > 0 && ready > 0 && (
          <p className="text-2xs text-muted-foreground">
            発走前のレースのうち {waiting} レースは、オッズが揃った時点で計算します。
          </p>
        )}
        <p className="text-2xs text-muted-foreground">
          購入候補は、発走 {DECIDE_MINUTES} 分前のオッズで確定します。それまでの候補は暫定で、オッズの変動により入れ替わります。直近 1 年の検証では、発走の約 6 分前のオッズで購入候補を選ぶと、回収率は単勝
          82%、複勝 88% でした（一部の券種のオッズは推定）。購入しても利益が出るとは言えません。三連複も試験中です。検証では、回収率が
          100% を上回ると言えるだけの結果はまだ得られていません。
        </p>
      </section>

      {closed.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionHeading>発走済みのレース</SectionHeading>
          <ul className="flex flex-col gap-3">{closed.map(row)}</ul>
        </section>
      )}

      {owner && (
        <section className="flex flex-col gap-3">
          <SectionHeading aside={<AddBetDialog />}>購入した馬券</SectionHeading>
          <BetList bets={bets} races={races} />
        </section>
      )}
    </div>
  );
}

/** 公開用の画面で、PC からいつ更新されたかを示す。止まっているときは知らせる。 */
function Updated({ now, date }: { now: number; date: string }) {
  const { data } = useHealth();
  if (!data?.synced_at) return null;
  const minutes = Math.max(minutesSince(data.synced_at, now), 0);
  const today = new Date(now + 9 * 3_600_000);
  const racing = today.toISOString().slice(0, 10) === date && today.getUTCHours() >= 9 && today.getUTCHours() < 17;
  const stopped = racing && minutes >= OLD_MINUTES;
  return (
    <span className={cn(stopped && 'text-warning')}>
      {minutes < 1 ? '1分以内に更新しました' : `${formatMinutes(minutes)}前に更新しました`}
      {stopped && '。PC が起動しているか確認してください'}
    </span>
  );
}

function PlanBar({
  plan,
  spent,
  onChange,
}: {
  plan: { stake: number; budget: number };
  spent: number;
  onChange: (patch: { stake?: number; budget?: number }) => void;
}) {
  const left = plan.budget - spent;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 block-surface sm:grid-cols-4">
      <YenField label="1点の金額" value={plan.stake} onChange={(stake) => onChange({ stake })} />
      <YenField label="1日の予算" value={plan.budget} onChange={(budget) => onChange({ budget })} />
      <div>
        <dt className="text-2xs text-muted-foreground">購入金額</dt>
        <dd className="mt-1 font-mono text-base font-bold leading-10 tabular-nums">{formatYen(spent)}</dd>
      </div>
      <div>
        <dt className="text-2xs text-muted-foreground">{left < 0 ? '予算を超えた金額' : '残り'}</dt>
        <dd
          className={cn(
            'mt-1 font-mono text-base font-bold leading-10 tabular-nums',
            left < 0 && 'text-destructive'
          )}
        >
          {formatYen(Math.abs(left))}
        </dd>
      </div>
    </dl>
  );
}

/** 入力の途中では値を直さず、欄を離れたときに 100 円単位にそろえる。 */
function YenField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft !== null) onChange(toStake(Number(draft), value));
    setDraft(null);
  }
  return (
    <div>
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 flex items-center gap-1.5">
        <Input
          aria-label={label}
          inputMode="numeric"
          value={draft ?? String(value)}
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          // 16px 未満にすると、iPhone で入力時に画面が拡大される
          className="h-10 max-w-28 text-right font-mono text-base tabular-nums"
        />
        <span className="text-sm">円</span>
      </dd>
    </div>
  );
}

function RaceRow({
  race,
  picks,
  trio,
  oddsAt,
  fixed,
  bets,
  stake,
  now,
}: {
  race: RaceSummary;
  picks: Pick[];
  trio: EdgeTrio[];
  oddsAt: string | null;
  /** 判断する時点のオッズで固定した候補か。 */
  fixed: boolean;
  bets: BetRecordOut[];
  /** 1 点の金額。記録できない人には null を渡し、ボタンを出さない。 */
  stake: number | null;
  now: number;
}) {
  const left = race.post_time ? -minutesSince(race.post_time, now) : null;
  const open = left === null || left > 0;
  const boughtOf = (type: string, combo: string) =>
    bets.filter((b) => b.bet_type === type && b.combo === combo).reduce((sum, b) => sum + b.stake, 0);
  const { label } = splitGrade(race.name ?? '', race.race_class ?? '');
  return (
    <li className="rounded-sm bg-card px-3 py-3 sm:px-4">
      <div className="flex items-baseline gap-3">
        <span className="font-mono text-base font-bold tabular-nums">
          {clockOf(race.post_time) ?? '時刻未定'}
        </span>
        <Link
          to={`/race/${race.race_id}?date=${race.date}`}
          className="min-w-0 flex-1 truncate text-sm font-bold underline-offset-2 hover:underline"
        >
          {raceLabel(race)} {label}
        </Link>
        {left !== null && open && (
          <span
            className={cn(
              'shrink-0 text-xs',
              left <= SOON_MINUTES ? 'font-bold text-warning' : 'text-muted-foreground'
            )}
          >
            発走まで{formatMinutes(left)}
          </span>
        )}
      </div>
      <ul className="mt-1 divide-y divide-border">
        {picks.map((p) => (
          <PickRow
            key={`${p.bet}-${p.runner.post_position}`}
            pick={p}
            stake={stake}
            bought={boughtOf(BET_LABEL[p.bet], String(p.runner.post_position))}
          />
        ))}
        {trio.map((t) => (
          <TrioRow
            key={t.numbers.join('-')}
            trio={t}
            race={race}
            stake={stake}
            bought={boughtOf('三連複', t.numbers.join('-'))}
          />
        ))}
      </ul>
      {oddsAt && open && (
        <p
          className={cn(
            'text-2xs',
            minutesSince(oddsAt, now) >= OLD_MINUTES ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {fixed
            ? `${clockOf(oddsAt)} 時点のオッズで確定した候補`
            : `${clockOf(oddsAt)} 時点のオッズで計算した暫定の候補（発走 ${DECIDE_MINUTES} 分前に確定）`}
        </p>
      )}
    </li>
  );
}

function PickRow({ pick, stake, bought }: { pick: Pick; stake: number | null; bought: number }) {
  const { runner } = pick;
  return (
    <CandidateRow
      bet={BET_LABEL[pick.bet] as '単勝' | '複勝'}
      raceId={pick.raceId}
      combo={String(runner.post_position)}
      name={`${runner.post_position}番 ${runner.horse_name}`}
      ev={pick.ev}
      stake={stake}
      bought={bought}
    >
      <Umaban n={runner.post_position} runners={pick.runners} />
      <div className="min-w-0">
        <div className="truncate text-sm font-bold">{runner.horse_name}</div>
        <div className="truncate text-2xs text-muted-foreground">
          オッズ {pick.bet === 'place' ? placeRange(runner) : formatOdds(pick.odds)}倍
        </div>
      </div>
    </CandidateRow>
  );
}

function TrioRow({
  trio,
  race,
  stake,
  bought,
}: {
  trio: EdgeTrio;
  race: RaceSummary;
  stake: number | null;
  bought: number;
}) {
  const combo = trio.numbers.join('-');
  return (
    <CandidateRow
      bet="三連複"
      note="試験中"
      raceId={race.race_id}
      combo={combo}
      name={combo}
      ev={trio.ev}
      stake={stake}
      bought={bought}
    >
      <div>
        <TrioNumbers numbers={trio.numbers} runners={race.n_runners ?? 18} />
        <div className="mt-1 text-2xs text-muted-foreground">オッズ {formatOdds(trio.odds)}倍</div>
      </div>
    </CandidateRow>
  );
}

/** 購入候補 1 点。金額が決まっていれば、購入を記録するボタンを付ける。 */
function CandidateRow({
  bet,
  note,
  raceId,
  combo,
  name,
  ev,
  stake,
  bought,
  children,
}: {
  bet: '単勝' | '複勝' | '三連複';
  note?: string;
  raceId: string;
  combo: string;
  /** 読み上げ用の、購入する対象の名前。 */
  name: string;
  ev: number;
  stake: number | null;
  bought: number;
  children: ReactNode;
}) {
  const create = useCreateBet();
  return (
    <li
      className={cn(
        'grid items-center gap-x-2 py-2',
        stake === null
          ? 'grid-cols-[2.75rem_minmax(0,1fr)_3rem]'
          : 'grid-cols-[2.75rem_minmax(0,1fr)_2.5rem_4rem]'
      )}
    >
      <span className="whitespace-nowrap text-sm font-bold">
        {bet}
        {note && <span className="block text-2xs font-normal text-warning">{note}</span>}
      </span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
      <div className="text-right">
        <div className="text-2xs text-muted-foreground">期待値</div>
        <div className={cn('font-mono text-sm font-bold tabular-nums', !note && 'text-primary')}>
          {formatRatio(ev)}
        </div>
      </div>
      {stake === null ? null : bought > 0 ? (
        <span className="text-right">
          <span className="block font-mono text-sm font-bold tabular-nums">{formatCount(bought)}円</span>
          <span className="block text-2xs text-muted-foreground">記録済み</span>
        </span>
      ) : (
        <Button
          variant="outline"
          className="h-11 px-2"
          aria-label={`${bet} ${name}の購入を記録`}
          disabled={create.isPending}
          onClick={() =>
            create.mutate({ race_id: raceId, bet_type: bet, combo, stake, source: 'recommendation' })
          }
        >
          記録
        </Button>
      )}
    </li>
  );
}

function BetList({ bets, races }: { bets: BetRecordOut[]; races: RaceSummary[] }) {
  const remove = useDeleteBets();
  if (bets.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        まだ記録がありません。即PATなどで馬券を購入した後、ここに記録してください。
      </p>
    );
  }
  const byId = new Map(races.map((r) => [r.race_id, r]));
  const settled = bets.some((b) => b.settled_at);
  return (
    <>
      <ul className="divide-y divide-border rounded-sm bg-card">
        {bets.map((b) => {
          const race = byId.get(b.race_id);
          return (
            <li
              key={b.id}
              className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 py-1 pl-3"
            >
              <span className="text-sm">{race ? raceLabel(race) : ''}</span>
              <span className="truncate text-sm font-bold">
                {b.bet_type} <span className="font-mono tabular-nums">{b.combo}</span>
              </span>
              <span className="text-right font-mono text-sm tabular-nums">
                {formatCount(b.stake)}円
                {b.settled_at && (
                  <span
                    className={cn(
                      'ml-3',
                      (b.payout ?? 0) > 0 ? 'font-bold text-primary' : 'text-muted-foreground'
                    )}
                  >
                    {(b.payout ?? 0) > 0 ? `払戻 ${formatCount(b.payout)}円` : '不的中'}
                  </span>
                )}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-11 w-11"
                aria-label={`${race ? raceLabel(race) : ''} ${b.bet_type} ${b.combo} の記録を削除`}
                disabled={remove.isPending}
                onClick={() => remove.mutate([b.id])}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          );
        })}
      </ul>
      {!settled && (
        <p className="text-2xs text-muted-foreground">払戻は翌朝に結果を取り込んだ後に表示します。</p>
      )}
    </>
  );
}
