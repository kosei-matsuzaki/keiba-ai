import { useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Minus, Plus } from 'lucide-react';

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
  activate,
  changesOf,
  clearLine,
  columnsOf,
  draftOf,
  draftWith,
  emptyDraft,
  hintOf,
  keyOf,
  linesOf,
  METHOD_LABEL,
  methodsOf,
  pickedOf,
  pointsOf,
  selectionOf,
  SLIP_TYPES,
  slipOf,
  splitLine,
  toggleHorse,
  totalOf,
  UNIT,
  withColumn,
  withMethod,
  withSlip,
  withStake,
  type Draft,
  type Line,
  type Slip,
  type SlipType,
  type Stakes,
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
const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary';

const TABS: { key: TabKey; label: string; types: SlipType[] }[] = [
  { key: 'single', label: '単勝・複勝', types: ['単勝', '複勝'] },
  ...SLIP_TYPES.slice(2).map((type) => ({ key: type as TabKey, label: type, types: [type as SlipType] })),
];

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
        <Button variant="outline" className="h-10" onClick={onClose}>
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
 * 選んだ馬券は、券種、レース、競馬場、開催日を切り替えても下の一覧に残り、最後に 1 回で記録する。
 * `saved` を渡すと、そのレースの記録を選んだ状態で始め、変えた分だけを保存する。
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
  const [tab, setTab] = useState<TabKey>(() => {
    const types = saved ? drafts.flatMap(linesOf).map((l) => l.type) : [];
    return TABS.find((t) => t.types.some((type) => types.includes(type)))?.key ?? 'single';
  });
  // 最後に入力した 1 点の金額。次に選ぶレースに引き継ぐ
  const [stakes, setStakes] = useState<Stakes>({});
  const [edited, setEdited] = useState(false);
  const [leaving, setLeaving] = useState(false);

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
        : [...now, change(emptyDraft(of, stakes))]
    );
  }

  // その日の予想の読み込みを待たずに、渡された候補を示す
  const candidatesFor = (id: string, days: (EdgeDay | undefined)[]) => {
    const found = days.flatMap((d) => d?.races ?? []).find((r) => r.race_id === id);
    if (found) return candidatesOf(found);
    return target.preset?.race.race_id === id ? target.preset.candidates : [];
  };

  const isCurrent = (d: Draft) => d.race.race_id === race?.race_id;
  // 選択中のレースを先頭に置く。ほかのレースの分が多くても、いま選んだ馬券が見える
  const slips = drafts
    .map((draft) => ({ draft, lines: linesOf(draft) }))
    .filter((x) => x.lines.length > 0)
    .sort((a, b) => Number(isCurrent(b.draft)) - Number(isCurrent(a.draft)));
  const points = slips.reduce((n, x) => n + pointsOf(x.lines), 0);
  const total = slips.reduce((n, x) => n + totalOf(x.lines), 0);
  const over = slips.find((x) => pointsOf(x.lines) > MAX_POINTS);
  const changes = saved && changesOf(saved.bets, slips.flatMap((x) => x.lines));
  const unsaved = changes ? changes.added.length + changes.removed.length > 0 : edited && points > 0;

  const close = () => (unsaved ? setLeaving(true) : onClose());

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
                  onChange={(d) => {
                    setDate(d);
                    setRaceId(null);
                  }}
                />
              ),
              races: <RacePicker date={date} current={race?.race_id} onSelect={(r) => setRaceId(r.race_id)} />,
            }
      }
    >
      {race ? (
        <RaceForm
          // レースを移ったら、馬の一覧を先頭から表示する
          key={race.race_id}
          draft={drafts.find((d) => d.race.race_id === race.race_id) ?? emptyDraft(race)}
          edit={(change) => edit(race, change)}
          tab={tab}
          setTab={setTab}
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
        {slips.length > 0 && (
          <ul
            aria-label="記録する馬券"
            className={cn('flex max-h-56 flex-col gap-3 overflow-y-auto', busy && 'pointer-events-none opacity-50')}
          >
            {slips.map(({ draft, lines }) => (
              <SlipGroup
                key={draft.race.race_id}
                race={draft.race}
                lines={lines}
                current={isCurrent(draft)}
                otherDay={draft.race.date !== date}
                onOpen={() => {
                  setDate(draft.race.date);
                  setRaceId(draft.race.race_id);
                }}
                onStake={(line, value) => {
                  edit(draft.race, (d) => withStake(d, line, value));
                  if (!line.own) setStakes((now) => ({ ...now, [line.type]: value }));
                }}
                onClear={(line) => edit(draft.race, (d) => clearLine(d, line))}
                onSplit={(line) => edit(draft.race, (d) => splitLine(d, line))}
                onSelect={({ type, group }) => {
                  setTab(TABS.find((t) => t.types.includes(type))!.key);
                  if (group != null) edit(draft.race, (d) => activate(d, type, group));
                }}
                selected={(line) => isCurrent(draft) && tab === line.type && draft.active[line.type] === line.group}
                onAdd={(type) => edit(draft.race, (d) => activate(d, type))}
              />
            ))}
          </ul>
        )}
        {leaving ? (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-sm">
              {saved ? '変更を保存していません。' : `まだ記録していない馬券が ${formatCount(points)}点あります。`}
            </p>
            <Button variant="outline" className="h-10" onClick={onClose}>
              {saved ? '保存せずに閉じる' : '記録せずに閉じる'}
            </Button>
            <Button className="h-10" onClick={() => setLeaving(false)}>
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
            <Button variant="outline" className="h-10" disabled={busy} onClick={close}>
              キャンセル
            </Button>
            {saved && points === 0 ? (
              <Button variant="destructive" className="h-10" disabled={!unsaved || busy} onClick={submit}>
                {changes?.removed.length}点を削除
              </Button>
            ) : (
              <Button className="h-10" disabled={points === 0 || (saved && !unsaved) || over != null || busy} onClick={submit}>
                {saved ? '保存する' : '記録する'}
              </Button>
            )}
          </div>
        )}
      </div>
    </Frame>
  );
}

/** 記録する馬券の、1 レース分。レース名を押すと、そのレースに戻って選び直せる。 */
function SlipGroup({
  race,
  lines,
  current,
  otherDay,
  onOpen,
  onStake,
  onClear,
  onSplit,
  onSelect,
  selected,
  onAdd,
}: {
  race: RaceSummary;
  lines: Line[];
  current: boolean;
  /** 選択中の開催日と違うレースには、日付を添える。 */
  otherDay: boolean;
  onOpen: () => void;
  onStake: (line: Line, value: number) => void;
  onClear: (line: Line) => void;
  onSplit: (line: Line) => void;
  /** 馬の一覧に戻して選び直す。 */
  onSelect: (line: Line) => void;
  selected: (line: Line) => boolean;
  /** 同じ券種で、別の買い目を選び始める。 */
  onAdd: (type: SlipType) => void;
}) {
  const name = raceLabel(race);
  const active = lines.find(selected);
  return (
    <li>
      <div className="flex min-h-8 items-center gap-2 text-xs text-muted-foreground">
        {current ? (
          <span className="font-bold text-foreground">{name}</span>
        ) : (
          <button
            type="button"
            aria-label={`${name} の選択に戻る`}
            onClick={onOpen}
            className={cn('rounded-sm underline underline-offset-2 hover:text-foreground', FOCUS)}
          >
            {otherDay && `${formatDayLabel(race.date)} `}
            {name}
          </button>
        )}
        {active && (
          <Button variant="outline" size="sm" className="ml-2 px-2" onClick={() => onAdd(active.type)}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            別の{active.type}を追加
          </Button>
        )}
        <span className="ml-auto font-mono tabular-nums">{formatYen(totalOf(lines))}</span>
      </div>
      <ul className="mt-1 flex flex-col gap-1">
        {lines.map((line) => {
          const { type, combos, stake, text, group, own } = line;
          const label = `${name} ${own || group != null ? keyOf(type, text) : type}`;
          return (
            <li
              key={group ?? (own ? keyOf(type, text) : type)}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2"
            >
              <span className="flex min-w-0 items-baseline gap-2">
                <button
                  type="button"
                  aria-label={`${label}を選び直す`}
                  aria-pressed={selected(line)}
                  onClick={() => onSelect(line)}
                  className={cn('grid min-w-0 grid-cols-[3rem_minmax(0,1fr)] items-baseline rounded-sm text-left hover:underline', FOCUS)}
                >
                  <span className="text-sm font-bold">{type}</span>
                  <span className={cn('break-words text-xs', selected(line) ? 'font-bold' : 'text-muted-foreground')}>
                    {text}
                    {combos.length > 1 && <>{'\u2002'}<span className="whitespace-nowrap">{formatCount(combos.length)}点</span></>}
                  </span>
                </button>
                {group == null && combos.length > 1 && (
                  <button
                    type="button"
                    aria-label={`${label}の金額を馬ごとに決める`}
                    onClick={() => onSplit(line)}
                    className={cn('shrink-0 rounded-sm text-2xs text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}
                  >
                    馬ごと
                  </button>
                )}
              </span>
              <Stake label={`${label}の1点の金額`} value={stake} onChange={(value) => onStake(line, value)} />
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                aria-label={`${label}を取り消す`}
                onClick={() => onClear(line)}
              >
                取消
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
  draft,
  edit,
  tab,
  setTab,
}: {
  draft: Draft;
  edit: (change: (d: Draft) => Draft) => void;
  tab: TabKey;
  setTab: (tab: TabKey) => void;
}) {
  const { race } = draft;
  const slip = slipOf(draft);
  const detail = useRaceDetail(race.race_id);
  const lines = linesOf(draft);
  const setSlip = (change: (now: Slip) => Slip) => edit((d) => withSlip(d, change));
  const { types } = TABS.find((t) => t.key === tab)!;
  const horses = [...(detail.data?.entries ?? [])]
    .filter((e): e is Horse => e.post_position != null)
    .sort((a, b) => a.post_position - b.post_position);
  const { label } = splitGrade(race.name ?? '', race.race_class ?? '');

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 sm:px-6">
      <h3 className="text-sm font-bold">
        {raceLabel(race)} <span className="font-normal text-muted-foreground">{label}</span>
      </h3>
      <div role="group" aria-label="券種" className="-mx-4 flex shrink-0 gap-1 overflow-x-auto px-4 py-1 sm:mx-0 sm:px-0">
        {TABS.map((t) => {
          const n = pointsOf(lines.filter((l) => t.types.includes(l.type)));
          return (
            <Chip key={t.key} on={tab === t.key} className="shrink-0 px-3" onClick={() => setTab(t.key)}>
              {t.label}
              {n > 0 && <span className="ml-1 font-mono">{n}点</span>}
            </Chip>
          );
        })}
      </div>
      {types.length === 1 && (
        <Segmented
          label="買い方"
          className="shrink-0 self-start"
          options={methodsOf(types[0]).map((value) => ({ value, label: METHOD_LABEL[value] }))}
          value={selectionOf(slip, types[0]).method}
          onChange={(m) => setSlip((now) => withMethod(now, types[0], m))}
        />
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
              <button
                type="button"
                aria-label={`${c.label}の馬を${full ? 'すべて外す' : 'すべて選ぶ'}`}
                onClick={() => setSlip((now) => withColumn(now, c.type, c.index, full ? [] : all))}
                className={cn('mx-auto mt-1 block rounded-sm px-2 text-muted-foreground underline underline-offset-2 hover:text-foreground', FOCUS)}
              >
                {full ? '解除' : '全頭'}
              </button>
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
              const on = c.picked.includes(no);
              return (
                <span key={`${c.type}${c.index}`} role="cell">
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${no}番 ${h.horse_name ?? ''} ${c.label}`}
                    onClick={() => setSlip((now) => toggleHorse(now, c.type, c.index, no))}
                    className={cn(
                      'flex h-10 w-full items-center justify-center rounded-sm border transition-colors',
                      FOCUS,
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
