import { Link } from 'react-router-dom';

import { Figures, type Figure } from '@/components/Figures';
import { MetricCard } from '@/components/MetricCard';
import { SectionHeading } from '@/components/SectionHeading';
import { Badge } from '@/components/ui/badge';
import { formatDate, formatPercent, formatRatio, formatScore } from '@/lib/formatters';
import { placeHitLabel, readModelMeta, sourceLabel } from '@/lib/modelMetrics';
import type { MetricsSummary, ModelMeta } from '@/types/api';

const PLACEHOLDER = '—';

/**
 * 運用中の 2 モデルを、**それぞれの数値とあわせて**表示する。
 *
 * 数値をモデルから切り離すと「どのモデルの何の数値か」が読み取れなくなるため、
 * 役割ごとに数値をまとめる。
 *
 * **2 つの役割は基準との差で読む。**この領域で確認するのは値の大きさではなく
 * **「基準を越えているか」**で、基準は役割ごとに異なる:
 *
 *   - 買う馬を決める (active)     … 単勝回収率 対 **1.00**（控除率込みの収支トントン）
 *   - 確からしさを答える (確率モデル) … log-loss 対 **同じレース集合の市場**
 *
 * どちらも「基準に対してどちら側にいるか」を言葉で書き、生の値と基準をその下に
 * 並べる。**目盛りや帯は描かない。** 回収率は 0〜1.2 の実尺で描くと 0.093 の差が
 * 幅の 8% にしかならず、log-loss には自然な上下限が無い。軸を途中で切ると差を
 * 誇張することになるため、基準との差は文で示す。
 *
 * 左右を同じ構成にしているのは、**2 つのモデルが揃って一つの仕組みになる**ため。以前は
 * active にのみカードを 7 枚表示していて、確率モデルが付属品のように見えていた。現在は
 * **役割ごとに 1 枚ずつ、計 2 枚** (規定の「1 画面 1〜3 個」以内) で、
 * 中身も左右で同じく、値・判定・窓の 3 段とする。
 */
interface OperatingModelsProps {
  models: ModelMeta[] | undefined;
  /** active モデルを実運用の賭けルールで計測した結果 (`/api/metrics/summary`)。 */
  summary: MetricsSummary | undefined;
}

/** "2015-01-04/2024-04-28" → "2015-01-04 〜 2024-04-28" */
function trainRange(model: ModelMeta | null): string {
  const raw = model?.train_range;
  if (!raw) return PLACEHOLDER;
  const [from, to] = raw.split('/');
  return to ? `${formatDate(from)} 〜 ${formatDate(to)}` : formatDate(raw);
}

/** 未算出の値の表示をここに集約する。'未算出' の文字列を各所に書かないため。 */
function shown(value: number | null | undefined, format: (n: number) => string): string {
  return value == null ? '未算出' : format(value);
}

/**
 * 基準を越えているか。**文では表示しない。** 「トントン (1.00) に 9.3% 届かない」の
 * ような言い換えは、値のすぐ下にあると値より先に読まれてしまう。基準の上か下かは
 * `MetricCard` の色 (左の帯と数字) で示し、基準そのものは「?」に収める。
 */
function beatsBreakEven(payback: number | null | undefined): boolean | null {
  return payback == null ? null : payback >= 1;
}

/** log-loss は**小さいほど正確**。市場より小さければ市場より正確。 */
function beatsMarket(
  logLoss: number | null | undefined,
  market: number | null | undefined
): boolean | null {
  if (logLoss == null || market == null) return null;
  return logLoss < market;
}

/** 比較対象は「?」に収めず、値の右に括弧書きで表示する。 */
function marketNote(market: number | null | undefined): string | undefined {
  return market == null ? undefined : `市場 ${formatScore(market)}`;
}

/**
 * 1 つの役割を 1 列で表示する。左右で同じ構成にする。
 *
 * 読む順は上から: 役割の内容 → どのモデルか → **基準を越えているか** →
 * 生の値と窓 → 補助の数値。判定を値より上に置くのは、基準を覚えていないと
 * 値だけを見ても判断できないため。
 */
function Role({
  role,
  what,
  model,
  metric,
  value,
  good,
  metricHint,
  window: windowText,
  figures,
  emptyHint,
}: {
  role: string;
  what: string;
  model: ModelMeta | null;
  metric: string;
  value: string;
  /** 基準を越えているか。null は比較できない場合。色でのみ示す。 */
  good: boolean | null;
  /** 基準の説明。「?」に収める。 */
  metricHint: string;
  window: string;
  figures: Figure[];
  emptyHint: string;
}) {
  return (
    <section aria-label={role} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1">
        {/* 罫線はここにのみ引く。列の幅で止まるため、2 列の間に縦罫を
            引かなくても、どこまでが一つの役割か分かる。 */}
        <SectionHeading level={3} rule>
          {role}
        </SectionHeading>
        {/* 役割の説明はホバーに収めず、本文に書く。**なぜモデルが 2 つ必要なのか**が、
            この領域で最も読まれにくい情報だったため。 */}
        <p className="text-2xs leading-snug text-muted-foreground">{what}</p>
      </div>

      {model ? (
        <>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <Link
              to={`/models/${model.id}`}
              className="truncate text-xs text-foreground underline-offset-2 hover:underline"
            >
              {model.name?.trim() || `モデル ${model.id}`}
            </Link>
            <span className="font-mono text-2xs text-muted-foreground">ID {model.id}</span>
            <span className="font-mono text-2xs text-subtle-foreground">
              学習 {trainRange(model)}
            </span>
          </div>

          {/* 値と窓を 1 枚のカードにまとめる。**基準は「?」、基準の上か下かは色**で示す。
              以前は基準を文で言い換える行があったが、値のすぐ下にあると値より
              先に読まれてしまうため廃止した。囲むのは**その画面の答えになる指標**
              のみという規定 (docs/ui-style.md「領域の作り方」) にも合う。 */}
          <MetricCard
            className="w-full"
            label={metric}
            value={value}
            tone={good == null ? 'default' : good ? 'positive' : 'negative'}
            hint={metricHint}
            note={<span className="font-mono">{windowText}</span>}
          />

          <Figures items={figures} />
        </>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Badge variant="outline">未設定</Badge>
          <span className="text-xs text-subtle-foreground">{emptyHint}</span>
        </div>
      )}
    </section>
  );
}

/**
 * 「実測 / 2024-11-02 〜 2026-05-31 / 5,404 レース」。
 *
 * 回収率は再計測のたびに変わり、複勝的中率は出所 (実測 / 学習時) で定義まで変わる。
 * **窓が分からない数値は解釈できない**ため、値の真下に表示する。
 */
function windowNote(
  source: 'backtest' | 'training' | null,
  range: string | null,
  nRaces: number | null
): string {
  const parts = [sourceLabel(source)];
  if (range) parts.push(range);
  if (nRaces != null) parts.push(`${nRaces.toLocaleString()} レース`);
  return parts.join(' / ');
}

export function OperatingModels({ models, summary }: OperatingModelsProps) {
  const active = models?.find((m) => m.is_active) ?? null;
  const probability = models?.find((m) => m.is_probability_model) ?? null;
  const prob = probability ? readModelMeta(probability) : null;

  // KPI は summary (active の backtest) から取得する。モデル一覧の metrics_json と
  // 同じ出所だが、summary なら「現在 active のモデル」の値であることが保証される。
  const s = summary;

  return (
    // 左右対称の 2 列。**2 つのモデルが揃って一つの仕組みになる**ため、片方だけを大きくしない。
    // 列の境目は縦罫ではなく、**見出しから右へ伸びる罫線**で示す
    // (`SectionHeading`)。縦罫は左右の高さが揃わないと途中で切れて見え、
    // 面 (`.block-surface`) は中の MetricCard と入れ子になる。
    <section
      aria-label="主要指標"
      className="grid grid-cols-1 gap-8 lg:grid-cols-2 lg:gap-12"
    >
      <Role
        role="買う馬を決める"
        what="どの馬・どの組を買うかを決める。回収率で学習しているため順序は良いが、出力する確率の大きさには意味がない。"
        model={active}
        metric="単勝回収率"
        value={shown(s?.payback_win, formatRatio)}
        good={beatsBreakEven(s?.payback_win)}
        metricHint="本命に単勝を買い続けたときの払戻 ÷ 投資。1.00 = 収支トントンで、控除率 20% があるので 1.0 未満は平均で負け越し。"
        window={windowNote(
          s?.source ?? null,
          s?.eval_start && s?.eval_end
            ? `${formatDate(s.eval_start)} 〜 ${formatDate(s.eval_end)}`
            : null,
          s?.n_races ?? null
        )}
        figures={[
          {
            label: '複勝回収率',
            value: shown(s?.payback_place, formatRatio),
            hint: '本命に複勝を買い続けたときの払戻 ÷ 投資。1.00 = 収支トントン。',
          },
          {
            label: '本命の的中率',
            value: shown(s?.top1_hit, formatPercent),
            hint: '予想 1 位の馬が 1 着になった割合。的中率が高いほど儲かるとは限らない。人気馬を選べば当たるが配当が小さい。',
          },
          {
            label: '複勝的中率',
            value: shown(s?.place_hit, formatPercent),
            // **出所によって別の指標になる。**「?」に収める場合も、定義は必ず書く。
            hint: `${placeHitLabel(s?.source ?? null)}だった割合。実測と学習時で数え方が異なるため、出所とあわせて確認する。`,
          },
          {
            label: 'log-loss',
            value: shown(s?.log_loss, formatScore),
            paren: marketNote(s?.market_log_loss),
            hint: '本命についての二値 log-loss。小さいほど確率として正確。回収率で勝っていても確率の正確さでは市場を下回ることがある。確率が必要な判断に別のモデルを使用するのはこのため。',
          },
        ]}
        emptyHint="下の一覧から Activate すると、この列に数値が表示されます"
      />

      <Role
        role="確からしさを答える"
        what="複勝を買うかの判定と、連系の確率に使用する。proper scoring rule で学習しているため、確率の大きさに意味がある。"
        model={probability}
        metric="log-loss"
        value={shown(prob?.logLoss, formatScore)}
        good={beatsMarket(prob?.logLoss, prob?.marketLogLoss)}
        metricHint="本命についての二値 log-loss。小さいほど確率として正確で、同じレース集合の市場 (1/オッズ) より小さければ市場に勝っている。"
        window={windowNote(prob?.source ?? null, prob?.evalRange ?? null, prob?.nRaces ?? null)}
        figures={[
          {
            label: '市場の log-loss',
            value: shown(prob?.marketLogLoss, formatScore),
            hint: '同じレース集合をオッズ (1/オッズ) だけで予測したときの log-loss。左の値がこれより小さければ市場より正確。',
          },
          {
            label: '順位精度',
            value: shown(prob?.ndcg3, formatScore),
            hint: 'NDCG@3。上位 3 頭の並びの正確さ。回収率とは別の指標なので参考値。',
          },
        ]}
        emptyHint="下の一覧の「確率に設定」で選ぶと、複勝の絞り込みと連系の確率が変わります"
      />
    </section>
  );
}
