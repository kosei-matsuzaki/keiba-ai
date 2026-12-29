import { useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, SearchX } from 'lucide-react';

import { EmptyState } from '@/components/EmptyState';
import { GradeTag } from '@/components/GradeTag';
import { InfoTip } from '@/components/InfoTip';
import { PageHeader } from '@/components/PageHeader';
import { SectionHeading } from '@/components/SectionHeading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, Segmented } from '@/components/ui/chip';
import { MultiSelect } from '@/components/ui/multi-select';
import { Popover } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

/**
 * `/style` — 規定と実装が一致しているかを目視で確認する画面。
 *
 * **値を転記しない。**ここに表示する数値はすべて、実際に描画した要素を
 * `getComputedStyle` で計測したもの。そのため `docs/ui-style.md` のように
 * 古くなることがない。文書と食い違ったら、実装が変わったということ。
 *
 * この画面を用意したのは、**画面を見ないと気づけない不具合が 3 回続いた**ため
 * (2026-09-06〜07):
 *   - `.text-kpi` が `cn()` の tailwind-merge でクラスごと削除されていた
 *   - `.text-label-ja` がレイヤ順により `text-lg` で上書きされていた
 *   - 太さ 600 を使用しているのに 600 を読み込んでいなかった
 * いずれもエラーは発生せず、テストも通る。並べて表示すれば一目で分かるものだった。
 *
 * Topbar には表示しない (毎日使用する画面ではない)。`docs/ui-style.md` から参照する。
 */

// ── 計測 ──────────────────────────────────────────────────────────────────

/** rgb(74, 189, 207) → #4ABDCF。ブラウザは rgb 形式で返すため変換する。 */
function toHex(rgb: string): string {
  const m = rgb.match(/\d+/g);
  if (!m || m.length < 3) return rgb;
  return (
    '#' +
    m
      .slice(0, 3)
      .map((n) => Number(n).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

interface TokenRow {
  name: string;
  hsl: string;
  hex: string;
}

/**
 * :root に定義された CSS 変数の値と、**実際に描画される色**を取得する。
 *
 * probe は hook 自体が生成して body に追加する。呼び出し側の ref に依存すると、
 * 最初の layout effect の時点ではまだ null で、値を取得できないまま終わる
 * (最初の実装では実際にこれが起き、すべて「測定中」と表示された)。
 */
function useTokens(names: string[]): TokenRow[] {
  const [rows, setRows] = useState<TokenRow[]>([]);

  useLayoutEffect(() => {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
    document.body.appendChild(probe);

    function read() {
      const root = getComputedStyle(document.documentElement);
      setRows(
        names.map((name) => {
          probe.style.backgroundColor = `hsl(var(${name}))`;
          return {
            name,
            hsl: root.getPropertyValue(name).trim(),
            hex: toHex(getComputedStyle(probe).backgroundColor),
          };
        })
      );
    }
    read();
    // テーマを切り替えたら再計測する。
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      obs.disconnect();
      probe.remove();
    };
  }, [names]);

  return rows;
}

// ── 色 ────────────────────────────────────────────────────────────────────

const LAYERS: { layer: string; note: string; tokens: string[] }[] = [
  {
    layer: 'chrome',
    note: '地・面・罫線・文字。色は --primary と --warning の 2 つのみとし、増やさない',
    tokens: [
      '--background',
      '--card',
      '--card-elevated',
      '--foreground',
      '--muted-foreground',
      '--subtle-foreground',
      '--border',
      '--border-strong',
      '--primary',
    ],
  },
  {
    layer: '値の向き',
    note: '損益・的中・成否。面積が小さくても常に色を付ける',
    tokens: ['--success', '--destructive', '--warning'],
  },
  {
    layer: 'データ',
    note: '暦の慣習。--info は土曜日のみ (日曜は --destructive)',
    tokens: ['--info'],
  },
];

/** hook の依存に渡すため**モジュール定数**にする。レンダーごとに生成すると
 *  effect が毎回実行され、setState → 再レンダーの無限ループになる (実際に発生した)。 */
const ALL_TOKENS = LAYERS.flatMap((l) => l.tokens);

function Colors() {
  const rows = useTokens(ALL_TOKENS);
  const byName = new Map(rows.map((r) => [r.name, r]));

  return (
    <section className="flex flex-col gap-6">
      {LAYERS.map(({ layer, note, tokens }) => (
        <div key={layer} className="flex flex-col gap-3">
          <SectionHeading level={3}>{layer}</SectionHeading>
          <p className="text-2xs text-muted-foreground">{note}</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {tokens.map((name) => {
              const t = byName.get(name);
              return (
                <div key={name} className="flex items-center gap-3">
                  <span
                    className="h-8 w-8 shrink-0 rounded-sm border border-border"
                    style={{ backgroundColor: `hsl(var(${name}))` }}
                  />
                  <div className="flex min-w-0 flex-col">
                    <dt className="truncate font-mono text-2xs text-foreground">{name}</dt>
                    <dd className="text-num font-mono text-2xs text-subtle-foreground">
                      {t ? `${t.hex} · ${t.hsl}` : '測定中'}
                    </dd>
                  </div>
                </div>
              );
            })}
          </dl>
        </div>
      ))}
    </section>
  );
}

// ── 字 ────────────────────────────────────────────────────────────────────

const STEPS = [
  { cls: 'text-2xs', use: 'ラベル・単位・バッジ・補足' },
  { cls: 'text-xs', use: '表のセル、小さい本文' },
  { cls: 'text-sm', use: '本文 (body の既定)' },
  { cls: 'text-base', use: '節の見出し (h2)' },
  { cls: 'text-lg', use: 'ページ見出し (h1)' },
  { cls: 'text-kpi', use: '大きな数値' },
];

function TypeScale() {
  const refs = useRef<(HTMLSpanElement | null)[]>([]);
  const [sizes, setSizes] = useState<string[]>([]);

  useLayoutEffect(() => {
    setSizes(
      STEPS.map((_, i) => {
        const el = refs.current[i];
        if (!el) return '';
        const c = getComputedStyle(el);
        return `${parseFloat(c.fontSize)}px / ${c.fontWeight}`;
      })
    );
  }, []);

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-28">クラス</TableHead>
          <TableHead className="w-32">実測</TableHead>
          <TableHead>見え方</TableHead>
          <TableHead className="w-56">用途</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {STEPS.map(({ cls, use }, i) => (
          <TableRow key={cls}>
            <TableCell className="font-mono text-2xs">{cls}</TableCell>
            <TableCell className="cell-num text-2xs">{sizes[i] ?? '—'}</TableCell>
            <TableCell>
              <span ref={(el) => (refs.current[i] = el)} className={cls}>
                回収率 0.907
              </span>
            </TableCell>
            <TableCell className="text-2xs text-muted-foreground">{use}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** 読み込み済みのウェイトを FontFaceSet から直接取得する。 */
function LoadedFonts() {
  const [faces, setFaces] = useState<{ family: string; weights: string[] }[]>([]);
  const [missing, setMissing] = useState<string[]>([]);

  useLayoutEffect(() => {
    void document.fonts.ready.then(() => {
      const map = new Map<string, Set<string>>();
      document.fonts.forEach((f) => {
        const fam = f.family.replace(/['"]/g, '');
        if (!map.has(fam)) map.set(fam, new Set());
        map.get(fam)!.add(String(f.weight));
      });
      setFaces(
        [...map.entries()]
          .map(([family, w]) => ({ family, weights: [...w].sort() }))
          .sort((a, b) => a.family.localeCompare(b.family))
      );
      // 画面で使用しているウェイトのうち、読み込めていないもの
      const used = ['400', '500', '700'];
      setMissing(
        used.filter((w) => !document.fonts.check(`${w} 16px Barlow`))
      );
    });
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {faces.map(({ family, weights }) => (
          <div key={family} className="flex min-w-0 flex-col gap-1">
            <dt className="text-label-ja">{family}</dt>
            <dd className="text-num font-mono text-xs text-foreground">{weights.join(' / ')}</dd>
          </div>
        ))}
      </dl>
      {missing.length > 0 && (
        <div className="flex items-start gap-3 border border-warning/30 bg-warning/5 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="text-2xs leading-relaxed">
            <span className="font-bold">Barlow の {missing.join(' / ')} を読み込んでいない。</span>
            使用しているのにここに表示されないウェイトは、ブラウザが近い太さで代用するか合成する。
          </p>
        </div>
      )}
    </div>
  );
}

// ── 余白・角丸 ────────────────────────────────────────────────────────────

const GAPS = [
  { cls: 'w-0.5', px: '2px', use: '隣接を示すだけの詰め' },
  { cls: 'w-1', px: '4px', use: '表のセル内のアイコンとラベル' },
  { cls: 'w-2', px: '8px', use: '既定の詰め' },
  { cls: 'w-3', px: '12px', use: '' },
  { cls: 'w-4', px: '16px', use: '' },
  { cls: 'w-5', px: '20px', use: '' },
  { cls: 'w-6', px: '24px', use: '面の内側 (.block-surface)' },
  { cls: 'w-8', px: '32px', use: '節と節' },
  { cls: 'w-10', px: '40px', use: '横に並べた列のあいだ (別の内容)' },
  { cls: 'w-12', px: '48px', use: '' },
  { cls: 'w-16', px: '64px', use: '空の状態の上下' },
];

function Spacing() {
  const refs = useRef<(HTMLSpanElement | null)[]>([]);
  const [widths, setWidths] = useState<string[]>([]);
  useLayoutEffect(() => {
    setWidths(GAPS.map((_, i) => `${refs.current[i]?.getBoundingClientRect().width ?? 0}px`));
  }, []);

  return (
    <dl className="flex flex-col gap-2">
      {GAPS.map(({ cls, px, use }, i) => (
        <div key={cls} className="flex items-center gap-4">
          <dt className="w-16 font-mono text-2xs text-subtle-foreground">{cls}</dt>
          <dd className="flex items-center gap-3">
            <span ref={(el) => (refs.current[i] = el)} className={`${cls} h-3 bg-primary`} />
            <span className="cell-num text-2xs text-muted-foreground">
              {widths[i] ?? px}
            </span>
            {use && <span className="text-2xs text-subtle-foreground">{use}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ── 影・動き ──────────────────────────────────────────────────────────────

const MOTION = [
  { name: '--duration-fast', use: 'ホバー、選択、開閉の印' },
  { name: '--duration-slow', use: '条件を変える前後の差を見せる場面' },
  { name: '--duration-loop', use: '読み込み中' },
  { name: '--ease-out', use: '--duration-fast と組にする' },
  { name: '--ease-in-out', use: '--duration-slow と組にする' },
];
const MOTION_TOKENS = MOTION.map((m) => m.name);

function Motion() {
  const rows = useTokens(MOTION_TOKENS);
  return (
    <div className="flex flex-col gap-6">
      <dl className="flex flex-col gap-2">
        {MOTION.map(({ name, use }, i) => (
          <div key={name} className="flex flex-wrap items-center gap-x-4">
            <dt className="w-32 font-mono text-2xs text-subtle-foreground">{name}</dt>
            <dd className="flex flex-wrap gap-x-3 text-2xs text-muted-foreground">
              <span className="font-mono text-foreground">{rows[i]?.hsl ?? '測定中'}</span>
              {use}
            </dd>
          </div>
        ))}
      </dl>
      <p className="self-start rounded-sm border border-border-strong bg-popover px-4 py-3 text-sm shadow-overlay">
        重ねて開くものだけに、影と枠線を付ける
      </p>
    </div>
  );
}

// ── 部品 ──────────────────────────────────────────────────────────────────

function Components() {
  const [courses, setCourses] = useState<number[]>([]);
  const [on, setOn] = useState(true);
  const [view, setView] = useState('roi');
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>Badge — 形 × 意味</SectionHeading>
        <div className="flex flex-col gap-2">
          {(['solid', 'soft', 'outline'] as const).map((variant) => (
            <div key={variant} className="flex flex-wrap items-center gap-2">
              <span className="w-16 font-mono text-2xs text-subtle-foreground">{variant}</span>
              {(['default', 'success', 'destructive', 'warning'] as const).map((tone) => (
                <Badge key={tone} variant={variant} tone={tone}>
                  {tone}
                </Badge>
              ))}
            </div>
          ))}
        </div>
        <p className="text-2xs text-muted-foreground">
          outline は常に無彩色 (tone は適用されない)。solid は「結論」を示すもので、1 画面 1 種類まで。
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>GradeTag — 格とクラス</SectionHeading>
        <div className="flex flex-wrap items-center gap-2">
          {['GI', 'GII', 'GIII', 'JGI', 'Listed', 'OP', '3勝クラス', '未勝利'].map((grade) => (
            <GradeTag key={grade} grade={grade} />
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>Button</SectionHeading>
        <div className="flex flex-wrap items-center gap-2">
          {(['default', 'destructive', 'outline', 'secondary', 'ghost'] as const).map((v) => (
            <Button key={v} variant={v} size="sm">
              {v}
            </Button>
          ))}
        </div>
        <p className="text-2xs text-muted-foreground">
          既定は無彩色の反転。アクセント (--primary) は「計測できているか」を示す色なので、CTA には使用しない。
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>Chip・Segmented・MultiSelect・Popover — 区分の選択</SectionHeading>
        <div className="flex flex-wrap items-center gap-6">
          <Chip on={on} onClick={() => setOn(!on)}>
            複数選べる
          </Chip>
          <Segmented
            label="指標"
            options={[
              { value: 'roi', label: '1 つだけ' },
              { value: 'profit', label: '選べる' },
            ]}
            value={view}
            onChange={setView}
          />
          <MultiSelect
            label="競馬場"
            options={['東京', '中山', '京都']}
            selected={courses}
            onToggle={(i) => setCourses(courses.includes(i) ? courses.filter((x) => x !== i) : [...courses, i])}
            onClear={() => setCourses([])}
          />
          <Popover label="枠を開く" title="枠の見本">
            {() => <p className="text-sm">枠の外を押すか、Esc で閉じる。</p>}
          </Popover>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>SectionHeading — 罫線は既定で引かない</SectionHeading>
        <div className="flex flex-col gap-4">
          <SectionHeading>罫線なし (既定)</SectionHeading>
          <SectionHeading rule>罫線あり — 横に並べた列の分かれ目だけ</SectionHeading>
          <SectionHeading level={3}>level 3 の小見出し</SectionHeading>
          <SectionHeading aside={<Button size="sm" variant="outline">操作</Button>}>
            aside は見出しタグの外
          </SectionHeading>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeading level={3}>InfoTip</SectionHeading>
        <div className="flex flex-wrap items-center gap-6">
          <span className="flex items-center gap-1 text-label-ja">
            複勝的中率
            <InfoTip
              label="複勝的中率"
              text="上位3頭のうち1頭以上が3着以内だった割合。実測と学習時で数え方が異なるため、出所とあわせて確認する。"
            />
          </span>
        </div>
        <p className="text-2xs text-muted-foreground">
          画面の下端で開くと上向きに反転する (useAnchoredPosition)。
        </p>
      </div>
    </div>
  );
}

// ── 状態 ──────────────────────────────────────────────────────────────────

function States() {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="flex flex-col gap-2">
        <span className="text-label-ja">空 — 既定の状態</span>
        <EmptyState
          message="学習済みモデルはありません"
          description="「再学習を実行」から最初のモデルを学習してください。"
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-label-ja">読み込み中</span>
        <div className="flex flex-col gap-2 py-4">
          <Skeleton className="h-8 w-full rounded-sm" />
          <Skeleton className="h-8 w-full rounded-sm" />
          <Skeleton className="h-8 w-2/3 rounded-sm" />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-label-ja">エラー</span>
        <EmptyState
          icon={SearchX}
          message="メトリクス取得に失敗しました"
          description="バックエンドが起動しているか確認してください。"
        />
      </div>
    </div>
  );
}

// ── 画面 ──────────────────────────────────────────────────────────────────

export function StyleGuide() {
  return (
    <div className="flex flex-col gap-10 p-4 sm:p-6">
      <PageHeader
        title="見た目の規定"
        description="ここに表示される数値は、実際に描画した要素を計測したもの。docs/ui-style.md と食い違ったら、実装が変わったということ"
      />

      <section aria-label="色" className="flex flex-col gap-4">
        <SectionHeading>色の 3 層</SectionHeading>
        <Colors />
      </section>

      <section aria-label="字" className="flex flex-col gap-4">
        <SectionHeading>字の尺度</SectionHeading>
        <TypeScale />
        <LoadedFonts />
      </section>

      <section aria-label="余白と角丸" className="flex flex-col gap-4">
        <SectionHeading>余白の尺度</SectionHeading>
        <Spacing />
        <p className="text-2xs text-muted-foreground">
          角丸は 4px の 1 値のみ。ピル (バッジ) の rounded-full が唯一の例外。
        </p>
      </section>

      <section aria-label="影と動き" className="flex flex-col gap-4">
        <SectionHeading>影と動き</SectionHeading>
        <Motion />
      </section>

      <section aria-label="部品" className="flex flex-col gap-4">
        <SectionHeading>部品</SectionHeading>
        <Components />
      </section>

      <section aria-label="状態" className="flex flex-col gap-4">
        <SectionHeading>状態の扱い</SectionHeading>
        <States />
      </section>
    </div>
  );
}
