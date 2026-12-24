import type { ModelMeta } from '@/types/api';

/**
 * モデルの指標の読み取りを、このモジュールに一元化する。
 *
 * `metrics_json` には **出所の異なる 2 系統**の値が混在している。
 *
 *   - `backtest --persist` が書いた実測 (`payback_win` / `place_hit` / `log_loss` …)
 *     … 実運用と同じ賭けルール (本命 1 点) で計測した、利用者が実際に得る数値
 *   - 学習ループが書いた値 (`test_tansho_roi` / `test_fukusho_hit` …)
 *     … top-1 に賭け続けた場合の値。**同じ名前でも別の量になる**
 *
 * 複勝的中率がその代表で、backtest は「上位 3 頭のうち 1 頭以上が 3 着以内」、
 * 学習時は「予想 1 位が 3 着以内」。実測で 0.885 と 0.503 になる。**ラベルを
 * 出所と切り離すと誤った表示になる**ため、値とあわせて出所を返す。
 */
export type MetricSource = 'backtest' | 'training' | null;

export interface ModelMetrics {
  source: MetricSource;
  /** 評価に使った期間。モデルごとに異なるため、並べるときは必ず添える。 */
  evalRange: string | null;
  nRaces: number | null;
  paybackWin: number | null;
  paybackPlace: number | null;
  /** 回収率の 95% 区間 (レース単位ブートストラップ)。幅を示さないと読み手が誤解する。 */
  paybackWinCi: [number, number] | null;
  paybackPlaceCi: [number, number] | null;
  /**
   * 評価窓が学習期間と重なっているか。**true の値は out-of-sample ではない。**
   * backtest は --start/--end を省くと DB 全期間を窓にするため、気づかないうちに
   * in-sample になりうる (確率モデルで実際に起きていた)。
   */
  inSample: boolean;
  top1Hit: number | null;
  placeHit: number | null;
  /** 本命の二値 log-loss。小さいほど良い。backtest でのみ算出する。 */
  logLoss: number | null;
  /** 同じレース集合での市場 (1/オッズ) の log-loss。モデルの比較対象。 */
  marketLogLoss: number | null;
  ndcg3: number | null;
}

function num(metrics: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (!metrics) return null;
  for (const key of keys) {
    const v = metrics[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

function str(metrics: Record<string, unknown> | null, key: string): string | null {
  const v = metrics?.[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** `<key>_ci_low` / `_ci_high` の対。片方でも欠けていれば null。 */
function ci(metrics: Record<string, unknown> | null, key: string): [number, number] | null {
  const lo = num(metrics, `${key}_ci_low`);
  const hi = num(metrics, `${key}_ci_high`);
  return lo != null && hi != null ? [lo, hi] : null;
}

export function readModelMetrics(metrics: Record<string, unknown> | null): ModelMetrics {
  const backtested = num(metrics, 'payback_win') !== null;
  const source: MetricSource = backtested ? 'backtest' : metrics ? 'training' : null;

  const start = str(metrics, 'eval_start');
  const end = str(metrics, 'eval_end');

  return {
    source,
    evalRange: start && end ? `${start} 〜 ${end}` : null,
    nRaces: num(metrics, 'n_races'),
    paybackWin: num(metrics, 'payback_win', 'test_tansho_roi'),
    paybackPlace: num(metrics, 'payback_place', 'test_fukusho_roi'),
    paybackWinCi: ci(metrics, 'payback_win'),
    paybackPlaceCi: ci(metrics, 'payback_place'),
    inSample: metrics?.['eval_overlaps_train'] === true,
    top1Hit: num(metrics, 'top1_hit', 'test_tansho_hit'),
    placeHit: num(metrics, 'place_hit', 'test_fukusho_hit'),
    // log-loss は backtest でのみ計算している。学習ループにあるのは PL 損失で
    // 別の量のため、fallback させない (させると桁違いの数値が並ぶ)。
    logLoss: num(metrics, 'log_loss'),
    marketLogLoss: num(metrics, 'market_log_loss'),
    ndcg3: num(metrics, 'ndcg3', 'valid_ndcg3', 'test_ndcg3'),
  };
}

export function readModelMeta(model: ModelMeta): ModelMetrics {
  return readModelMetrics(model.metrics);
}

/** 出所の短いラベル。表のチップに表示する。 */
export function sourceLabel(source: MetricSource): string {
  switch (source) {
    case 'backtest':
      return '実測';
    case 'training':
      return '学習時';
    default:
      return '未評価';
  }
}

/** 出所の説明。ラベルのみでは「何の実測か」が伝わらない。 */
export function sourceDescription(source: MetricSource): string {
  switch (source) {
    case 'backtest':
      return '実運用と同じ賭けルール（本命 1 点）で再計測した値';
    case 'training':
      return '学習時に test 期間で計測した値。top-1 に賭け続けた場合の値で、実運用のルールとは異なる';
    default:
      return 'まだ評価を実行していません';
  }
}

/** 複勝的中率の定義は出所によって異なる。ラベルを固定すると誤った表示になる。 */
export function placeHitLabel(source: MetricSource): string {
  return source === 'backtest' ? '上位3頭のうち1頭以上が3着以内' : '予想1位が3着以内';
}

/**
 * その数値を算出したときの買い方。**同じモデルでもルールが違えば回収率は変わる**
 * ため、実測値の隣に必ず表示する（EV 条件だった頃の 0.698 と本命買いの 0.931 は
 * 同じモデルの同じ期間の数値）。
 */
export function betRuleSummary(metrics: Record<string, unknown> | null): string | null {
  if (!metrics) return null;
  const parts: string[] = [];
  const winRule = metrics['win_bet_rule'];
  const minOdds = metrics['win_min_odds'];
  if (winRule === 'top1') {
    parts.push(
      typeof minOdds === 'number' ? `単勝: 本命1点（オッズ ${minOdds} 超）` : '単勝: 本命1点'
    );
  } else if (typeof winRule === 'string') {
    parts.push(`単勝: ${winRule}`);
  }
  const placeRule = metrics['place_bet_rule'];
  const topK = metrics['place_top_k'];
  if (placeRule === 'topk') {
    parts.push(typeof topK === 'number' ? `複勝: 上位${topK}頭` : '複勝: 上位k頭');
  } else if (typeof placeRule === 'string') {
    parts.push(`複勝: ${placeRule}`);
  }
  const probModel = metrics['probability_model'];
  const minConf = metrics['place_min_confidence'];
  if (typeof probModel === 'string' && probModel.length > 0) {
    parts.push(
      typeof minConf === 'number'
        ? `確信度フィルタ ${minConf}（${probModel}）`
        : `確率モデル ${probModel}`
    );
  }
  return parts.length > 0 ? parts.join(' / ') : null;
}

/**
 * log-loss と市場の差。**負なら市場より正確**。
 *
 * 市場より正確に予測できないモデルが市場より一貫して利益を上げることは
 * 原理的にできないため、これが確率モデルを選ぶときの必要条件になる。
 */
export function logLossEdge(m: ModelMetrics): number | null {
  if (m.logLoss === null || m.marketLogLoss === null) return null;
  return m.logLoss - m.marketLogLoss;
}


/**
 * 回収率の下に表示する 1 行。**区間の幅を必ず添える。**
 *
 * 回収率は的中が稀で配当の分布の裾が重いため、点推定のみを示すと読み手が誤解する。
 * 実測では 1.8 年 (6,000 レース) でも単勝の標準誤差が 0.016、連系は 0.04〜0.05 ある。
 * 区間が 1.00 をまたいでいる間は「勝っている」と言えない。
 */
export function roiNote(ci: [number, number] | null, nRaces: number | null): string {
  const parts = ['1.00 = 収支トントン'];
  if (ci) parts.push(`95% ${ci[0].toFixed(2)}–${ci[1].toFixed(2)}`);
  if (nRaces != null) parts.push(`${nRaces.toLocaleString()} レース`);
  return parts.join(' · ');
}

/** in-sample の値に付ける警告。null なら問題なし。 */
export function inSampleWarning(m: ModelMetrics): string | null {
  return m.inSample
    ? '評価窓が学習期間と重なっています。この数字は out-of-sample ではありません'
    : null;
}
