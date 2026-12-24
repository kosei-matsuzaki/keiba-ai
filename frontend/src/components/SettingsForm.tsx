import { useEffect, useMemo, type ReactNode } from 'react';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

import { SectionHeading } from '@/components/SectionHeading';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useBetBreakdown } from '@/hooks/useBetBreakdown';
import { cn } from '@/lib/cn';
import { COMBO_BET_TYPES } from '@/lib/betTypes';
import { formatCount, formatPercent, formatRatio } from '@/lib/formatters';
import type { SettingsResponse, SettingsUpdate } from '@/types/api';

// **画面ではしきい値を % で扱う。** 0.075 より 7.5% のほうが読み書きしやすく、
// 何より、一つの列に 0.60 と 7.5 が混在すると、100 倍違う値が同じ大きさに見えるため。
// API の値は 0〜1 なので、toForm で 100 倍、submit で 1/100 にする。
//
// scraper_stopped は持たない。画面に入力欄がないのにスキーマに含めると、保存のたびに
// **読み込み時の値を送り返す** ため、その間に Race 画面から設定した停止フラグが元に戻る。
const schema = z
  .object({
    user_agent: z.string().min(1, 'User-Agent を入力してください'),
    rate_min_seconds: z.coerce.number().min(0, '0 以上の値を入力してください'),
    rate_max_seconds: z.coerce.number().min(0, '0 以上の値を入力してください'),
    night_min_seconds: z.coerce.number().min(0, '0 以上の値を入力してください'),
    win_min_odds: z.coerce.number().min(1.0, '1.0 以上の値を入力してください'),
    place_min_hit_prob: z.coerce
      .number()
      .min(0, '0 以上の値を入力してください')
      .max(100, '100 以下の値を入力してください'),
    // 賭け金の設定は「1 レースにいくらまで」のみ。1 点 = 100 円は固定で、
    // 何点買うかは確信度で決まるため、券種ごとの金額も券種の選択も設定にはない。
    race_budget: z.coerce
      .number()
      .int('整数で入力してください')
      .min(100, '100 以上の値を入力してください'),
    combo_min_hit_prob: z.record(
      z.string(),
      z.coerce
        .number()
        .min(0, '0 以上の値を入力してください')
        .max(100, '100 以下の値を入力してください')
    ),
  })
  .refine((d) => d.rate_max_seconds >= d.rate_min_seconds, {
    message: 'rate_max は rate_min 以上にしてください',
    path: ['rate_max_seconds'],
  });

type FormValues = z.infer<typeof schema>;

interface SettingsFormProps {
  defaults: SettingsResponse;
  onSubmit: (values: SettingsUpdate) => void;
  isPending: boolean;
}

/**
 * 3 つの節で共有する列幅。**入力欄の位置は、この定義のみで揃えている**ため、
 * 一部の節だけ別の幅にしない。
 *
 * 固定幅の合計は 752px で、親要素 (max-w-3xl = 768px) との差 16px は、幅を指定しない
 * spacer 列に割り当てる。spacer がないと `table-fixed` が余りを固定幅の列に比例配分し、
 * 実測の列がある節とない節で入力欄の位置がずれる。
 *
 * 実測の列は、`w-16` (使用できる幅 40px) では「100.0%」が収まらないため 5rem とする。
 */
const COL = {
  subject: 'w-44',
  meaning: 'w-32',
  input: 'w-52',
  measure: 'w-20',
};

/** 単位は数値の後ろに表示する。幅を固定して常に確保するため、入力欄の右端が全行で揃う。 */
const UNIT = 'w-8 shrink-0 text-left text-unit';

/** 設定 1 行分。予算・しきい値・取り込み方が同じ形を共有する。 */
interface SettingRow {
  /** 左端の名前。 */
  subject: string;
  /** 何の値か。ここが説明を兼ねるため、行に説明文は付けない。 */
  meaning: string;
  /** 入力欄の名前。表のヘッダのみでは行を特定できない。 */
  ariaLabel: string;
  /** 数値入力の刻みと範囲。文字列入力では指定しない。 */
  step?: string;
  min?: string;
  max?: string;
  /** 数値の後ろに表示する単位。単位のない行でも枠は確保する。 */
  unit?: string;
  /** 設定の列を spacer まで広げる。値を見比べない文字列入力に限る。 */
  wide?: boolean;
}

interface ThresholdRow extends SettingRow {
  field: 'win_min_odds' | 'place_min_hit_prob' | `combo_min_hit_prob.${string}`;
}

/**
 * 並びは **推奨が予算を使う順** (単勝 → 複勝 → 連系)。
 * `docs/set-transformer.md`「推奨ベットルール」でその順に買うと定めているため、
 * 設定の並びも合わせ、画面がルールをそのまま表すようにする。
 */
const THRESHOLD_ROWS: ThresholdRow[] = [
  {
    subject: '単勝',
    meaning: 'オッズ下限',
    field: 'win_min_odds',
    ariaLabel: '単勝のオッズ下限',
    step: '0.01',
    min: '1',
  },
  {
    subject: '複勝',
    meaning: '3 着内率',
    field: 'place_min_hit_prob',
    ariaLabel: '複勝を買う確信度の下限',
    step: '5',
    min: '0',
    max: '100',
    unit: '%',
  },
  ...COMBO_BET_TYPES.map((betType) => ({
    subject: betType,
    meaning: '的中率',
    field: `combo_min_hit_prob.${betType}` as const,
    ariaLabel: `${betType} を買う確信度の下限`,
    step: '0.5',
    min: '0',
    max: '100',
    unit: '%',
  })),
];

/** netkeiba にアクセスするときの作法。**折りたたまない。** 隠すと、現在のアクセス間隔を確認できなくなる。 */
const INGEST_ROWS: (SettingRow & {
  field: 'user_agent' | 'rate_min_seconds' | 'rate_max_seconds' | 'night_min_seconds';
})[] = [
  {
    subject: 'User-Agent',
    meaning: '名乗る文字列',
    field: 'user_agent',
    ariaLabel: 'User-Agent',
    // 他の行と縦に見比べる値ではないため、右端まで使用する。
    // 幅を揃えると 20 文字ほどしか見えず、書き換える際に端から端までスクロールすることになる。
    wide: true,
  },
  {
    subject: 'rate_min',
    meaning: '間隔の下限',
    field: 'rate_min_seconds',
    ariaLabel: 'リクエスト間隔の下限',
    step: '0.1',
    min: '0',
    unit: '秒',
  },
  {
    subject: 'rate_max',
    meaning: '間隔の上限',
    field: 'rate_max_seconds',
    ariaLabel: 'リクエスト間隔の上限',
    step: '0.1',
    min: '0',
    unit: '秒',
  },
  {
    subject: 'night_min',
    meaning: '夜間の最小',
    field: 'night_min_seconds',
    ariaLabel: '夜間の最小待機',
    step: '0.1',
    min: '0',
    unit: '秒',
  },
];

/**
 * 設定フォーム。**保存した値がそのまま返ってくるかどうかは、画面では分からない。**
 * バックエンドの _dict_to_response でキー名を間違えると、pydantic がエラーを出さずに捨て、
 * 既定値が返る (「保存したのに戻る」ように見える)。項目を追加するときは応答側も確認する。
 */
export function SettingsForm({ defaults, onSubmit, isPending }: SettingsFormProps) {
  // しきい値の隣に表示する実測。**数値は直書きしない。** 再計測するたびに変わるため、
  // 転記すると画面と docs のどちらかが必ず古くなる (docs/ui-style.md「設定値と実測」)。
  const breakdown = useBetBreakdown({ group_by: 'bet_type' });
  const measured = useMemo(
    () => new Map((breakdown.data?.rows ?? []).map((r) => [r.group_key, r])),
    [breakdown.data]
  );
  // 記録が 1 件もなければ列ごと表示しない。初回起動時は必ずこの状態で、
  // 「未計測」が 7 行並んでも、実測がないことを 7 回繰り返すだけになる。
  const hasRecord = measured.size > 0;

  const toForm = (d: SettingsResponse): FormValues => ({
    user_agent: d.user_agent,
    rate_min_seconds: d.rate_min_seconds,
    rate_max_seconds: d.rate_max_seconds,
    night_min_seconds: d.night_min_seconds,
    win_min_odds: d.win_min_odds,
    race_budget: d.race_budget,
    place_min_hit_prob: toPercent(d.place_min_hit_prob),
    combo_min_hit_prob: Object.fromEntries(
      Object.entries(d.combo_min_hit_prob ?? {}).map(([k, v]) => [k, toPercent(v)])
    ),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty, dirtyFields },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: toForm(defaults),
  });

  useEffect(() => {
    reset(toForm(defaults));
  }, [defaults, reset]);

  function submit(values: FormValues) {
    onSubmit({
      ...values,
      place_min_hit_prob: values.place_min_hit_prob / 100,
      combo_min_hit_prob: Object.fromEntries(
        Object.entries(values.combo_min_hit_prob ?? {}).map(([k, v]) => [k, Number(v) / 100])
      ),
    });
  }

  /** 行のフィールド名からエラーを取得する。連系は record のため、キーごとに持つ。 */
  function errorFor(field: string): string | undefined {
    if (field.startsWith('combo_min_hit_prob.')) {
      const key = field.slice('combo_min_hit_prob.'.length);
      return errors.combo_min_hit_prob?.[key]?.message;
    }
    return (errors as Record<string, { message?: string } | undefined>)[field]?.message;
  }

  const dirtyCount = countDirtyFields(dirtyFields);

  return (
    <form onSubmit={handleSubmit(submit)} className="flex flex-col gap-8" noValidate>
      {/* 予算は券種ではないため、しきい値の表には含めない。面にも載せない。予算は枠で
          あって答えではなく、面に載せると 1 行しかない予算が 7 行あるしきい値より
          重く見える。見出しを持つ節にすれば、どちらも起きない。 */}
      <section className="flex flex-col gap-3">
        <SectionHeading>予算</SectionHeading>
        <Table aria-label="予算" className="w-full table-fixed">
          <TableBody>
            <SettingTableRow
              row={{
                subject: '1 レースに使う上限',
                meaning: '使ってよい額',
                ariaLabel: '1 レースに使う上限',
                step: '500',
                min: '100',
                unit: '円',
              }}
              registration={register('race_budget')}
              error={errorFor('race_budget')}
            />
          </TableBody>
        </Table>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading>券種ごとのしきい値</SectionHeading>
        <Table aria-label="券種ごとのしきい値" className="w-full table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className={COL.subject}>券種</TableHead>
              <TableHead className={COL.meaning}>しきい値</TableHead>
              {/* 入力欄はセルの左端から始まり、右に単位の枠が空く。ヘッダを
                  右揃えにすると入力欄の右端とも合わず、位置がずれて見える。 */}
              <TableHead className={COL.input}>設定</TableHead>
              <TableHead />
              {hasRecord && (
                <>
                  <TableHead className={cn(COL.measure, 'text-right')}>記録</TableHead>
                  <TableHead className={cn(COL.measure, 'text-right')}>回収率</TableHead>
                  <TableHead className={cn(COL.measure, 'text-right')}>的中率</TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {THRESHOLD_ROWS.map((row) => {
              const m = measured.get(row.subject);
              return (
                <SettingTableRow
                  key={row.subject}
                  row={row}
                  registration={register(row.field)}
                  error={errorFor(row.field)}
                >
                  {hasRecord && (
                    <>
                      <TableCell className="cell-num">{m ? formatCount(m.bets) : '·'}</TableCell>
                      <TableCell
                        className={cn('cell-num', m && m.payback_rate >= 1 && 'text-success')}
                      >
                        {m ? formatRatio(m.payback_rate) : '·'}
                      </TableCell>
                      <TableCell className="cell-num">
                        {m ? formatPercent(m.hit_rate) : '·'}
                      </TableCell>
                    </>
                  )}
                </SettingTableRow>
              );
            })}
          </TableBody>
        </Table>
        {hasRecord && (
          <p className="text-2xs text-subtle-foreground">
            右 3 列は、台帳にある確定済みの買い目から集計しています。設定を変更する前と後の記録が混在しています。
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading>取り込み方</SectionHeading>
        <Table aria-label="取り込み方" className="w-full table-fixed">
          <TableBody>
            {INGEST_ROWS.map((row) => (
              <SettingTableRow
                key={row.field}
                row={row}
                registration={register(row.field)}
                error={errorFor(row.field)}
              />
            ))}
          </TableBody>
        </Table>
      </section>

      {/* Sticky footer。変更があるときだけ表示する。
          常に表示すると、「未保存かどうか」という情報自体が失われる。 */}
      {(isDirty || isPending) && (
        <div className="sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t border-border bg-background py-3">
          <span className="text-sm text-muted-foreground">{dirtyCount} 件の変更があります</span>
          <Button type="submit" disabled={!isDirty || isPending}>
            {isPending ? '保存中…' : '変更を保存'}
          </Button>
        </div>
      )}
    </form>
  );
}

interface SettingTableRowProps {
  row: SettingRow;
  registration: UseFormRegisterReturn;
  error?: string;
  /** 右に続くセル (実測)。 */
  children?: ReactNode;
}

/**
 * 3 つの節で共有する 1 行。**行の区切り線は引かない。** 設定は 12 行あり、
 * 1 行ずつ罫線で挟むと、全体を見たときに線が縞模様になり、内容より先に目に付く
 * (docs/ui-style.md「領域の作り方」と同じ理由)。
 *
 * 数値入力は幅を固定し、文字列入力は残りの幅いっぱいに広げる。**単位の枠は単位が
 * なくても確保する**ため、どちらも右端が同じ位置で終わる。
 */
function SettingTableRow({ row, registration, error, children }: SettingTableRowProps) {
  const isNumber = row.step !== undefined;
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell className={cn(COL.subject, 'whitespace-nowrap font-medium')}>
        {row.subject}
      </TableCell>
      <TableCell className={cn(COL.meaning, 'whitespace-nowrap text-xs text-subtle-foreground')}>
        {row.meaning}
      </TableCell>
      <TableCell className={row.wide ? undefined : COL.input} colSpan={row.wide ? 2 : undefined}>
        <div className="flex items-baseline gap-1">
          <Input
            type={isNumber ? 'number' : 'text'}
            step={row.step}
            min={row.min}
            max={row.max}
            aria-label={row.ariaLabel}
            className={cn(
              'font-mono tabular-nums',
              isNumber ? 'w-32 text-right' : 'min-w-0 flex-1'
            )}
            {...registration}
          />
          <span className={UNIT}>{row.unit ?? ''}</span>
        </div>
        {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
      </TableCell>
      {!row.wide && <TableCell />}
      {children}
    </TableRow>
  );
}

/** 0〜1 の確率を画面用の % に変換する。0.075 → 7.5 (浮動小数点の誤差を丸める)。 */
function toPercent(value: number | null | undefined): number {
  return +((value ?? 0) * 100).toFixed(2);
}

function countDirtyFields(dirty: object): number {
  let count = 0;
  for (const v of Object.values(dirty)) {
    if (typeof v === 'boolean' && v) count += 1;
    else if (Array.isArray(v) && v.some(Boolean)) count += 1;
    else if (typeof v === 'object' && v !== null) count += countDirtyFields(v);
  }
  return count;
}
