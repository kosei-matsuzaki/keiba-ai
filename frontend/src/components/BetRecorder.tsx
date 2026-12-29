import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Minus, Plus, X } from 'lucide-react';

import { RaceDayPopover } from '@/components/RaceDayPopover';
import { RacePicker } from '@/components/RacePicker';
import { Umaban } from '@/components/Umaban';
import { Button } from '@/components/ui/button';
import { Chip, Segmented } from '@/components/ui/chip';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useBetList } from '@/hooks/useBetList';
import { useCreateBetsBulk } from '@/hooks/useCreateBetsBulk';
import { useEdgeDay } from '@/hooks/useEdge';
import { useRaceDetail } from '@/hooks/useRaceDetail';
import { useRacesByDate } from '@/hooks/useRacesByDate';
import { useUpdateBets } from '@/hooks/useUpdateBets';
import {
  addPending,
  changesOf,
  columnsOf,
  combosOf,
  draftOf,
  draftWith,
  emptyDraft,
  hintOf,
  isAxis,
  keyOf,
  limitOf,
  linesOf,
  methodOf,
  nagashiFor,
  pickedOf,
  pointsOf,
  removeItem,
  replaceItem,
  selectionOf,
  SLIP_TYPES,
  toggleHorse,
  totalOf,
  UNIT,
  WAY_LABEL,
  wayOf,
  waysOf,
  withColumn,
  withMethod,
  type Draft,
  type Line,
  type Slip,
  type SlipType,
} from '@/lib/betSlip';
import { cn } from '@/lib/cn';
import { candidatesOf, type Candidate } from '@/lib/edge';
import { formatCount, formatOdds, formatYen } from '@/lib/formatters';
import { formatDayLabel, raceLabel, splitGrade } from '@/lib/races';
import type { BetPoint, BetRecordBulkIn, BetRecordOut, EdgeDay, EntrySummary, RaceSummary } from '@/types/api';

export interface RecordTarget {
  date: string;
  raceId?: string;
  /** 選んだ状態で開く購入候補と、そのレース。 */
  preset?: { race: RaceSummary; candidates: Candidate[] };
  /** `raceId` のレースの、記録済みの馬券を編集する。 */
  edit?: boolean;
}

/** 編集を始めたときの、レースと記録。 */
interface Saved {
  race: RaceSummary;
  bets: BetRecordOut[];
}

type TabKey = 'single' | Exclude<SlipType, '単勝' | '複勝'>;

/** API が 1 レースにつき 1 回で受け付ける点数。 */
const MAX_POINTS = 1000;

const TABS: { key: TabKey; label: string; types: SlipType[] }[] = [
  { key: 'single', label: '単勝・複勝', types: ['単勝', '複勝'] },
  ...SLIP_TYPES.slice(2).map((type) => ({ key: type as TabKey, label: type, types: [type as SlipType] })),
];

/** 一覧から選んだ、変更中の馬券。 */
interface Editing {
  raceId: string;
  line: Line;
  slip: Slip;
  stake: number;
  /** 選んでから、馬か金額を変えたか。 */
  dirty: boolean;
}

/** 購入した馬券の記録と編集。どちらも、同じ画面で馬と金額を選ぶ。 */
export function BetRecorder({ target, onClose }: { target: RecordTarget; onClose: () => void }) {
  if (target.edit && target.raceId) return <BetEditor raceId={target.raceId} onClose={onClose} />;
  return <Recorder target={target} onClose={onClose} />;
}

/** 記録済みの馬券を選んだ状態で開く。 */
function BetEditor({ raceId, onClose }: { raceId: string; onClose: () => void }) {
  const race = useRaceDetail(raceId);
  const bets = useBetList();
  if (race.data && bets.data) {
    const saved = { race: race.data, bets: bets.data.items.filter((b) => b.race_id === raceId) };
    return <Recorder target={{ date: race.data.date, raceId }} saved={saved} onClose={onClose} />;
  }
  return (
    <Frame title={EDIT_TITLE} onClose={onClose}>
      {race.isError || bets.isError ? (
        <p className="p-6 text-sm text-muted-foreground">
          馬券を読み込めませんでした。通信の状態を確認してください。
        </p>
      ) : (
        <Skeleton className="m-6 h-64" />
      )}
      <div className="mt-auto flex justify-end border-t border-border-strong px-4 py-3 sm:px-6">
        <Button variant="outline" onClick={onClose}>
          キャンセル
        </Button>
      </div>
    </Frame>
  );
}

const EDIT_TITLE = '購入した馬券を編集';

function Frame({
  title,
  head,
  onClose,
  children,
}: {
  title: string;
  /** 見出しの右と下に置く、レースの選択。 */
  head?: { day: ReactNode; races: ReactNode };
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // 開いた直後に、日付のボタンへフォーカスの枠を付けない
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="left-0 top-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-0 border-0 p-0 sm:left-1/2 sm:top-1/2 sm:h-[min(56rem,92dvh)] sm:max-w-3xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:border"
      >
        <div className="flex flex-col gap-3 border-b border-border px-4 pb-3 pt-4 sm:px-6">
          <div className="flex min-h-8 items-center justify-between gap-3">
            <DialogTitle className="text-base">{title}</DialogTitle>
            {head?.day}
          </div>
          <DialogDescription className="sr-only">馬と金額を選び、購入した馬券をまとめて保存します。</DialogDescription>
          {head?.races}
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * 馬券の選択。
 *
 * 馬と金額を選んで一覧に追加し、最後に 1 回で記録する。一覧は、券種、レース、競馬場、開催日を切り替えても残る。
 * 一覧の馬券を押すと、その内容を選び直して変更できる。
 * `saved` を渡すと、そのレースの記録を一覧に入れた状態で始め、変えた分だけを保存する。
 */
function Recorder({ target, saved: initial, onClose }: { target: RecordTarget; saved?: Saved; onClose: () => void }) {
  // 編集している間に記録を読み直しても、始めたときの記録と比べる
  const [saved] = useState(initial);
  const [date, setDate] = useState(target.date);
  const [raceId, setRaceId] = useState(target.raceId ?? null);
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    saved
      ? [draftOf(saved.race, saved.bets)]
      : target.preset
        ? [draftWith(target.preset.race, target.preset.candidates)]
        : []
  );
  const [tab, setTab] = useState<TabKey>('single');
  const [editing, setEditing] = useState<Editing | null>(null);
  // 券種ごとの、最後に入力した 1 点の金額。次に選ぶ馬券に引き継ぐ
  const [stakes, setStakes] = useState<Partial<Record<TabKey, number>>>({});
  const [edited, setEdited] = useState(false);
  const [asking, setAsking] = useState<'leave' | 'left' | null>(null);

  const client = useQueryClient();
  const racesQuery = useRacesByDate(date);
  // 記録するときに、購入候補と同じ馬券かどうかを判定するために読んでおく
  useEdgeDay(date);
  const create = useCreateBetsBulk();
  const update = useUpdateBets();
  const busy = create.isPending || update.isPending;
  const races = useMemo(() => racesQuery.data?.races ?? [], [racesQuery.data]);
  const race = saved?.race ?? races.find((r) => r.race_id === raceId) ?? races[0];

  function edit(of: RaceSummary, change: (d: Draft) => Draft) {
    setEdited(true);
    setDrafts((now) =>
      now.some((d) => d.race.race_id === of.race_id)
        ? now.map((d) => (d.race.race_id === of.race_id ? change(d) : d))
        : [...now, change(emptyDraft(of))]
    );
  }

  // その日の予想の読み込みを待たずに、渡された候補を示す
  const candidatesFor = (id: string, days: (EdgeDay | undefined)[]) => {
    const found = days.flatMap((d) => d?.races ?? []).find((r) => r.race_id === id);
    if (found) return candidatesOf(found);
    return target.preset?.race.race_id === id ? target.preset.candidates : [];
  };

  const isCurrent = (d: Draft) => d.race.race_id === race?.race_id;
  const draft = drafts.find(isCurrent) ?? (race && emptyDraft(race));
  const types = editing ? [editing.line.type] : TABS.find((t) => t.key === tab)!.types;
  const slip = editing?.slip ?? draft?.pending ?? {};
  const stake = editing?.stake ?? stakes[tab] ?? UNIT;
  const picked = types.reduce((n, type) => n + combosOf(slip, type).length, 0);

  function setSlip(change: (now: Slip) => Slip) {
    if (editing) setEditing({ ...editing, slip: change(editing.slip), dirty: true });
    else if (race) edit(race, (d) => ({ ...d, pending: change(d.pending) }));
  }

  function setStake(value: number) {
    if (editing) setEditing({ ...editing, stake: value, dirty: editing.dirty || value !== editing.stake });
    else setStakes((now) => ({ ...now, [tab]: value }));
  }

  /** 選んでいる馬券を一覧に追加する。一覧から選んだ馬券なら、その内容を変更する。 */
  function put() {
    if (!race) return;
    if (editing) {
      const { line, slip: next } = editing;
      edit(race, (d) => replaceItem(d, line.id, selectionOf(next, line.type), stake));
      setEditing(null);
    } else edit(race, (d) => addPending(d, types, stake));
  }

  function select(of: RaceSummary, line: Line) {
    if (editing?.raceId === of.race_id && editing.line.id === line.id) return setEditing(null);
    setDate(of.date);
    setRaceId(of.race_id);
    setTab(TABS.find((t) => t.types.includes(line.type))!.key);
    setEditing({ raceId: of.race_id, line, slip: { [line.type]: line.selection }, stake: line.stake, dirty: false });
  }

  function move(to: () => void) {
    setEditing(null);
    to();
  }

  // 選択中のレースを先頭に置く。ほかのレースの分が多くても、いま追加した馬券が見える
  const slips = drafts
    .map((d) => ({ draft: d, lines: linesOf(d) }))
    .filter((x) => x.lines.length > 0)
    .sort((a, b) => Number(isCurrent(b.draft)) - Number(isCurrent(a.draft)));
  const points = slips.reduce((n, x) => n + pointsOf(x.lines), 0);
  const total = slips.reduce((n, x) => n + totalOf(x.lines), 0);
  const over = slips.find((x) => pointsOf(x.lines) > MAX_POINTS);
  const changes = saved && changesOf(saved.bets, slips.flatMap((x) => x.lines));
  // 選んだまま、一覧に追加も変更もしていない馬券があるか
  const left = editing?.dirty || drafts.some((d) => SLIP_TYPES.some((type) => combosOf(d.pending, type).length > 0));
  const unsaved = changes ? changes.added.length + changes.removed.length > 0 : edited && points > 0;

  const close = () => (unsaved || left ? setAsking('leave') : onClose());

  /** 購入候補と同じ馬券か。 */
  function knownOf(id: string) {
    const days = client.getQueriesData<EdgeDay>({ queryKey: ['edge', 'day'] }).map(([, data]) => data);
    return new Set(candidatesFor(id, days).map((c) => keyOf(c.type, c.combo)));
  }

  function save({ race: of, bets }: Saved, { added, removed }: NonNullable<typeof changes>) {
    // 金額だけを変えた馬券は、記録したときの購入元を引き継ぐ
    const before = new Map(bets.map((b) => [keyOf(b.bet_type, b.combo), b.source as BetPoint['source']]));
    const known = knownOf(of.race_id);
    const points = added.map(({ type, combo, stake }): BetPoint => {
      const key = keyOf(type, combo);
      return { bet_type: type, combo, stake, source: before.get(key) ?? (known.has(key) ? 'recommendation' : 'manual') };
    });
    update.mutate({ race_id: of.race_id, points, replace_ids: removed }, { onSuccess: onClose });
  }

  function submit() {
    setAsking(null);
    if (saved && changes) return save(saved, changes);
    const bodies = slips.map(({ draft, lines }): BetRecordBulkIn => {
      const id = draft.race.race_id;
      const known = knownOf(id);
      return {
        race_id: id,
        points: lines.flatMap(({ type, combos, stake }) =>
          combos.map((combo) => ({
            bet_type: type,
            combo,
            stake,
            source: known.has(keyOf(type, combo)) ? ('recommendation' as const) : ('manual' as const),
          }))
        ),
      };
    });
    create.mutate(
      { races: bodies, onSaved: (id) => setDrafts((now) => now.filter((d) => d.race.race_id !== id)) },
      { onSuccess: onClose }
    );
  }

  return (
    <Frame
      title={saved ? EDIT_TITLE : '購入を記録'}
      onClose={close}
      head={
        saved
          ? undefined
          : {
              day: (
                <RaceDayPopover
                  label={
                    <span className="font-mono tabular-nums">
                      <span className="sr-only">開催日 </span>
                      {date.slice(0, 4)}/{formatDayLabel(date)}
                    </span>
                  }
                  value={date}
                  onChange={(d) =>
                    move(() => {
                      setDate(d);
                      setRaceId(null);
                    })
                  }
                />
              ),
              races: <RacePicker date={date} current={race?.race_id} onSelect={(r) => move(() => setRaceId(r.race_id))} />,
            }
      }
    >
      {race ? (
        <RaceForm
          // レースを移ったら、馬の一覧を先頭から表示する
          key={race.race_id}
          race={race}
          slip={slip}
          setSlip={setSlip}
          types={types}
          tab={tab}
          lineId={editing?.line.id}
          setTab={(next) => move(() => setTab(next))}
        />
      ) : racesQuery.isPending ? (
        <Skeleton className="m-6 h-64" />
      ) : (
        <p className="flex-1 p-6 text-sm text-muted-foreground">
          {racesQuery.isError
            ? 'レースを読み込めませんでした。通信の状態を確認してください。'
            : `${formatDayLabel(date)} の出馬表はありません。開催日を選んでください。`}
        </p>
      )}

      <div className="flex flex-col gap-3 border-t border-border-strong bg-background px-4 py-3 sm:px-6">
        {race && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Stake label="1点の金額" value={stake} onChange={setStake} />
            {/* 読み上げは、点数が変わったときだけ */}
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {picked > 0 && `${formatCount(picked)}点`}
            </span>
            <Button
              variant="outline"
              className="ml-auto border-foreground"
              disabled={picked === 0 || (editing != null && !editing.dirty) || busy}
              onClick={put}
            >
              {editing ? '変更する' : '追加する'}
            </Button>
          </div>
        )}
        {slips.length > 0 && (
          <ul
            aria-label="記録する馬券"
            className={cn('flex max-h-48 flex-col gap-3 overflow-y-auto', busy && 'pointer-events-none opacity-50')}
          >
            {slips.map(({ draft: d, lines }) => (
              <SlipGroup
                key={d.race.race_id}
                race={d.race}
                lines={lines}
                otherDay={d.race.date !== date}
                selected={editing?.raceId === d.race.race_id ? editing.line.id : null}
                onSelect={(line) => select(d.race, line)}
                onRemove={(line) => {
                  if (editing?.raceId === d.race.race_id && editing.line.id === line.id) setEditing(null);
                  edit(d.race, (now) => removeItem(now, line.id));
                }}
              />
            ))}
          </ul>
        )}
        {asking ? (
          <div role="alert" className="flex flex-wrap items-center justify-end gap-2">
            <p className="mr-auto text-sm">
              {asking === 'left'
                ? `${editing?.dirty ? '変更' : '追加'}していない馬券があります。`
                : saved
                  ? '変更を保存していません。'
                  : 'まだ記録していない馬券があります。'}
            </p>
            <Button variant="outline" onClick={asking === 'left' ? submit : onClose}>
              {asking === 'left' ? 'このまま' : ''}
              {saved ? '保存' : '記録'}
              {asking === 'left' ? 'する' : 'せずに閉じる'}
            </Button>
            <Button onClick={() => setAsking(null)}>
              {saved ? '編集に戻る' : '入力に戻る'}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <p className={cn('mr-auto text-sm', over && 'text-destructive')} aria-live="polite">
              {over ? (
                `${raceLabel(over.draft.race)} の点数が多すぎます。1 レースに ${formatCount(MAX_POINTS)}点まで記録できます。`
              ) : (
                <>
                  {slips.length > 1 && `${slips.length}レース `}
                  {formatCount(points)}点{' '}
                  <span className="font-mono text-base font-bold tabular-nums">{formatYen(total)}</span>
                </>
              )}
            </p>
            <Button variant="outline" disabled={busy} onClick={close}>
              キャンセル
            </Button>
            {saved && points === 0 ? (
              <Button variant="destructive" disabled={!unsaved || busy} onClick={submit}>
                {changes?.removed.length}点を削除
              </Button>
            ) : (
              <Button disabled={points === 0 || (saved && !unsaved) || over != null || busy} onClick={() => (left ? setAsking('left') : submit())}>
                {saved ? '保存する' : '記録する'}
              </Button>
            )}
          </div>
        )}
      </div>
    </Frame>
  );
}

/** 記録する馬券の、1 レース分。馬券を押すと、その内容を選び直せる。 */
function SlipGroup({
  race,
  lines,
  otherDay,
  selected,
  onSelect,
  onRemove,
}: {
  race: RaceSummary;
  lines: Line[];
  /** 選択中の開催日と違うレースには、日付を添える。 */
  otherDay: boolean;
  /** 変更中の馬券。 */
  selected: number | null;
  onSelect: (line: Line) => void;
  onRemove: (line: Line) => void;
}) {
  const name = raceLabel(race);
  return (
    <li>
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-bold text-foreground">
          {otherDay && `${formatDayLabel(race.date)} `}
          {name}
        </span>
        <span className="font-mono tabular-nums">{formatYen(totalOf(lines))}</span>
      </div>
      <ul className="mt-1 flex flex-col gap-1">
        {lines.map((line) => {
          const { id, type, combos, stake, text } = line;
          const on = selected === id;
          return (
            <li key={id} className="flex gap-1">
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${name} ${keyOf(type, text)} ${combos.length}点 各${stake}円`}
                onClick={() => onSelect(line)}
                className={cn(
                  'focus-ring-inset grid min-h-9 min-w-0 touch:min-h-11 flex-1 grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-sm border px-3 py-1 text-left text-xs transition-colors',
                  on
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border bg-card hover:border-border-strong'
                )}
              >
                <span className="text-sm font-bold">{type}</span>
                <span className="break-words font-mono text-sm">{text}</span>
                <span className={cn('whitespace-nowrap', !on && 'text-muted-foreground')}>
                  {combos.length > 1 && `${formatCount(combos.length)}点 各`}
                  {formatYen(stake)}
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={`${name} ${keyOf(type, text)}を削除`}
                onClick={() => onRemove(line)}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/** 選択中のレースの、券種と馬の選択。 */
function RaceForm({
  race,
  slip,
  setSlip,
  types,
  tab,
  lineId,
  setTab,
}: {
  race: RaceSummary;
  slip: Slip;
  setSlip: (change: (now: Slip) => Slip) => void;
  /** 馬の一覧の列にする券種。 */
  types: SlipType[];
  tab: TabKey;
  /** 変更中の馬券。 */
  lineId?: number;
  setTab: (tab: TabKey) => void;
}) {
  const detail = useRaceDetail(race.race_id);
  const horses = [...(detail.data?.entries ?? [])]
    .filter((e): e is Horse => e.post_position != null)
    .sort((a, b) => a.post_position - b.post_position);
  const { label } = splitGrade(race.name ?? '', race.race_class ?? '');
  const ways = waysOf(types[0]);
  const { method } = selectionOf(slip, types[0]);
  const kinds = wayOf(method) === 'nagashi' ? nagashiFor(types[0]) : [];
  // 一覧から馬券を選んだら、券種と先頭の馬から表示する
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lineId != null && body.current) body.current.scrollTop = 0;
  }, [lineId]);

  return (
    <div ref={body} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 sm:px-6">
      <h3 className="text-sm font-bold">
        {raceLabel(race)} <span className="font-normal text-muted-foreground">{label}</span>
      </h3>
      <div role="group" aria-label="券種" className="-mx-4 flex shrink-0 gap-1 overflow-x-auto scroll-px-4 px-4 py-1 sm:mx-0 sm:px-0">
        {TABS.map((t) => (
          <Chip
            key={t.key}
            on={tab === t.key}
            className="shrink-0 px-3"
            onClick={(e) => {
              setTab(t.key);
              // 狭い画面で端が切れている券種は、全体が見える位置まで送る
              e.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
            }}
          >
            {t.label}
          </Chip>
        ))}
      </div>
      {ways.length > 1 && (
        <Segmented
          label="買い方"
          className="shrink-0 self-start"
          options={ways.map((value) => ({ value, label: WAY_LABEL[value] }))}
          value={wayOf(method)}
          onChange={(way) => way !== wayOf(method) && setSlip((now) => withMethod(now, types[0], methodOf(types[0], way)))}
        />
      )}
      {kinds.length > 1 && (
        <div role="group" aria-label="ながしの種類" className="flex shrink-0 flex-wrap gap-1">
          {kinds.map((k) => (
            <Chip key={k.value} on={k.value === method} className="px-3" onClick={() => setSlip((now) => withMethod(now, types[0], k.value))}>
              {k.label}
            </Chip>
          ))}
        </div>
      )}
      {detail.isPending ? (
        <Skeleton className="h-96 w-full shrink-0" />
      ) : horses.length === 0 ? (
        <p className="text-sm text-muted-foreground">枠順がまだ決まっていないため、馬番を選べません。</p>
      ) : (
        <HorseTable horses={horses} types={types} slip={slip} setSlip={setSlip} />
      )}
      {types.map((t) => hintOf(slip, t)).filter(Boolean).map((hint) => (
        <p key={hint} className="text-xs text-warning">{hint}</p>
      ))}
    </div>
  );
}

type Horse = EntrySummary & { post_position: number };

/** 馬を行、着順などを列にした表。単勝と複勝は、券種を列にする。 */
function HorseTable({
  horses,
  types,
  slip,
  setSlip,
}: {
  horses: Horse[];
  types: SlipType[];
  slip: Slip;
  setSlip: (update: (now: Slip) => Slip) => void;
}) {
  const columns = types.flatMap((type) =>
    columnsOf(type, selectionOf(slip, type).method).map((label, index) => ({
      type,
      index,
      label,
      picked: pickedOf(slip, type)[index],
      limited: limitOf(selectionOf(slip, type).method, index) !== null,
    }))
  );
  const all = horses.map((h) => h.post_position);
  const grid = { gridTemplateColumns: `1.5rem minmax(0,1fr) repeat(${columns.length}, 3rem)` };
  return (
    <div role="table" aria-label="馬の選択" className="shrink-0">
      <div role="row" className="grid items-end gap-x-2 border-b border-border-strong pb-1" style={grid}>
        <span role="columnheader" className="col-span-2 text-2xs text-muted-foreground">
          馬
        </span>
        {columns.map((c) => {
          const full = c.picked.length === all.length;
          return (
            <span key={`${c.type}${c.index}`} role="columnheader" className="text-center text-2xs">
              {c.label}
              {!c.limited && <Button
                variant="outline"
                size="sm"
                aria-label={`${c.label}の馬を${full ? 'すべて外す' : 'すべて選ぶ'}`}
                onClick={() => setSlip((now) => withColumn(now, c.type, c.index, full ? [] : all))}
                className="mt-1 w-full px-0"
              >
                {full ? '解除' : '全頭'}
              </Button>}
            </span>
          );
        })}
      </div>
      {horses.map((h) => {
        const no = h.post_position;
        return (
          <div key={no} role="row" className="grid items-center gap-x-2 border-b border-border py-1" style={grid}>
            <Umaban n={no} runners={horses.length} />
            <span role="rowheader" className="min-w-0">
              <span className="block truncate text-sm">{h.horse_name}</span>
              <span className="block truncate text-2xs text-muted-foreground">
                {h.odds_win != null && `単勝 ${formatOdds(h.odds_win)}倍`}
              </span>
            </span>
            {columns.map((c) => {
              const axis = isAxis(slip, c.type, c.index, no);
              const on = c.picked.includes(no) && !axis;
              return (
                <span key={`${c.type}${c.index}`} role="cell">
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={axis}
                    aria-label={`${no}番 ${h.horse_name ?? ''} ${c.label}`}
                    onClick={() => setSlip((now) => toggleHorse(now, c.type, c.index, no))}
                    className={cn(
                      'focus-ring flex h-10 w-full touch:h-11 items-center justify-center rounded-sm border transition-colors disabled:invisible',
                      on
                        ? 'border-foreground bg-foreground text-background'
                        : 'border-border bg-card hover:border-border-strong'
                    )}
                  >
                    {on && <Check className="h-4 w-4" aria-hidden="true" />}
                  </button>
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** 1 点の金額。入力の途中では値を直さず、欄を離れたときに 100 円単位にそろえる。 */
function Stake({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (x: number) => onChange(Math.max(UNIT, Math.round(x / UNIT) * UNIT));
  return (
    <span className="flex items-center">
      <Button variant="outline" size="icon" className="rounded-r-none" aria-label={`${label}を減らす`} disabled={value <= UNIT} onClick={() => set(value - UNIT)}>
        <Minus className="h-3.5 w-3.5" />
      </Button>
      <Input
        aria-label={label}
        inputMode="numeric"
        value={draft ?? String(value)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={() => {
          if (draft) set(Number(draft));
          setDraft(null);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        // 16px 未満にすると、iPhone で入力時に画面が拡大される
        className="w-16 rounded-none border-x-0 border-border-strong px-1 text-center font-mono text-base tabular-nums"
      />
      <Button variant="outline" size="icon" className="rounded-l-none" aria-label={`${label}を増やす`} onClick={() => set(value + UNIT)}>
        <Plus className="h-3.5 w-3.5" />
      </Button>
      <span className="ml-1 text-xs">円</span>
    </span>
  );
}
