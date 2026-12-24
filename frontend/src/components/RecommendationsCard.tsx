import { useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { Wallet } from 'lucide-react';

import { SectionHeading } from '@/components/SectionHeading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { BettingRuleDetails } from '@/components/BettingRuleDetails';
import { isComboBetType } from '@/lib/betTypes';
import { ResultReviewTab } from '@/components/ResultReviewTab';
import { EmptyState } from '@/components/EmptyState';
import { PurchaseTable } from '@/components/PurchaseTable';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Umaban } from '@/components/Umaban';
import {
  RecommendationParamsBar,
  type RecommendationOverrides,
} from '@/components/RecommendationParamsBar';
import { formatErrorMessageSync, isNotFoundError, isServiceUnavailableError } from '@/lib/api';
import { formatPercent, formatRatio, formatYen } from '@/lib/formatters';
import { useCreateBet } from '@/hooks/useCreateBet';
import type {
  BetType,
  PayoutEntry,
  RecommendationCandidate,
  RecommendationsResponse,
} from '@/types/api';

// ── Odds source badge ─────────────────────────────────────────────────────────

/**
 * est_odds の出所を視覚的に区別するためのバッジ。
 *
 * 出所は「外部から取得した事実」のメタ情報なので、色相を使用しない
 * (緑は「買い」、赤は「マイナス」、青は「AI の出力」に割り当てている)。
 * 確定 / 実 は無彩色の実体バッジとし、推定のみ枠線バッジにして目立たせない。
 */
function OddsSourceBadge({ source }: { source: 'confirmed' | 'scraped' | 'implied' | 'unknown' }) {
  if (source === 'confirmed') {
    return (
      <Badge
        variant="outline"
        className="ml-1 px-1"
        title="確定オッズ（payouts / entries.odds_win 由来）"
      >
        確定
      </Badge>
    );
  }
  if (source === 'scraped') {
    return (
      <Badge
        variant="outline"
        className="ml-1 px-1"
        title="実市場オッズ（odds.db に取り込んだ全組合せの確定オッズ）"
      >
        実
      </Badge>
    );
  }
  if (source === 'implied') {
    return (
      <Badge
        variant="outline"
        className="ml-1 px-1 text-subtle-foreground"
        title="単勝オッズから Plackett-Luce で推定したオッズ"
      >
        推定
      </Badge>
    );
  }
  return null;
}

/**
 * 買い目 (`3-7` `1-5-8` `4` など) を枠色の馬番チップで並べる。
 * 区切り記号はそのまま残し、数字のみをチップにする。
 */
function ComboMarks({ combo, runners }: { combo: string; runners: number }) {
  const parts = combo.split(/([^0-9]+)/).filter((t) => t !== '');
  return (
    <span className="inline-flex items-center gap-0.5" title={combo}>
      {parts.map((part, i) =>
        /^[0-9]+$/.test(part) ? (
          <Umaban key={i} n={Number(part)} runners={runners} size="sm" />
        ) : (
          <span key={i} className="px-0.5 font-mono text-2xs text-subtle-foreground">
            {part.trim() === '' ? '\u00a0' : part}
          </span>
        )
      )}
    </span>
  );
}

// ── StakeInputAndBuy ──────────────────────────────────────────────────────────

interface StakeInputAndBuyProps {
  candidate: RecommendationCandidate;
  raceId: string;
}

/**
 * 賭け金の入力フィールドと「買う」ボタンを横並びで表示する。
 *
 * - 既定値は AI が推奨する賭け金 (`candidate.stake`)
 * - ユーザは 100 円単位で自由に変更できる (例: 推奨が 0 円でも 100 円だけ買う)
 * - 0 円 / 空欄 / 100 円未満のときは「買う」を無効にする
 * - 入力は 100 円単位に自動で切り捨てる
 */
function StakeInputAndBuy({ candidate, raceId }: StakeInputAndBuyProps) {
  const [stake, setStake] = useState<number>(candidate.stake);
  const { mutate, isPending } = useCreateBet();

  function handleStakeChange(e: ChangeEvent<HTMLInputElement>) {
    const raw = Number(e.target.value);
    if (Number.isNaN(raw) || raw < 0) {
      setStake(0);
      return;
    }
    // 100 円単位に切り捨てる
    setStake(Math.floor(raw / 100) * 100);
  }

  function handleBuy() {
    if (stake < 100) return;
    mutate({
      race_id: raceId,
      bet_type: candidate.bet_type as BetType,
      combo: candidate.combo,
      stake,
      source: 'recommendation',
    });
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <Input
        type="number"
        min={0}
        step={100}
        value={stake}
        onChange={handleStakeChange}
        className="h-8 w-24 text-right text-sm"
        aria-label="賭け金 (円, 100 円単位)"
      />
      <Button
        size="sm"
        variant="outline"
        disabled={isPending || stake < 100}
        onClick={handleBuy}
      >
        買う
      </Button>
    </div>
  );
}

// ── Candidate sorting ─────────────────────────────────────────────────────────

/** 券種の優先度。エンジン (assign_flat_stakes) と同じ順序。 */
const BET_TYPE_PRIORITY: Record<string, number> = { 単勝: 0, 複勝: 1 };

/**
 * **エンジンが賭ける順序のまま表示する**: 買う → 単勝 → 複勝 → 連系 → 確信度の高い順。
 *
 * 以前は EV の降順で並べていたが、エンジンは EV を使用していない。表の順序が実際の
 * 買い方と異なると「上から順に買えばよい」という読み方ができなくなる。EV 順は
 * 特に問題があり、較正済みの確率では単勝の EV が連系より低くなるため、
 * 回収率の推定が最も確かな単複が下位に並ぶ。
 */
function sortCandidates(candidates: RecommendationCandidate[]): RecommendationCandidate[] {
  return [...candidates].sort((a, b) => {
    if ((b.stake > 0 ? 1 : 0) !== (a.stake > 0 ? 1 : 0)) return b.stake > 0 ? 1 : -1;
    const pa = BET_TYPE_PRIORITY[a.bet_type] ?? 2;
    const pb = BET_TYPE_PRIORITY[b.bet_type] ?? 2;
    if (pa !== pb) return pa - pb;
    return b.confidence - a.confidence;
  });
}

// ── Main component ────────────────────────────────────────────────────────────

interface RecommendationsCardProps {
  raceId: string;
  data: RecommendationsResponse | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  /** 枠色の導出に使用する出走頭数。0 なら枠色の無いチップになる。 */
  runners?: number;
  /** このレースのみに適用する上書き条件 (券種・予算)。 */
  overrides?: RecommendationOverrides;
  onOverridesChange?: (next: RecommendationOverrides) => void;
  /** 全券種の確定払戻。あれば「答え合わせ」タブを表示する。 */
  payouts?: PayoutEntry[];
  /**
   * 出走馬一覧。渡すと 1 つ目のタブになる。
   *
   * **タブを表示するのは買い目を取得できたときのみ** なので、取得できないときは
   * 呼び出し側が出走馬一覧を単独で描画すること (ここに渡しても表示されない)。
   */
  entriesTab?: ReactNode;
}

export function RecommendationsCard({
  raceId,
  data,
  isPending,
  isError,
  error,
  runners = 0,
  overrides,
  onOverridesChange,
  payouts = [],
  entriesTab,
}: RecommendationsCardProps) {
  // 1 点あたりの金額。賭け金は必ずこの倍数なので、点数は stake / unit で求められる。
  const unit = data?.stake_unit || 100;
  return (
    // 罫線は引かない。RaceDetail ではこの節がレース概要の面の直後に来るため、
    // 線を引くと面の下端と罫線が二重になる。区切りは余白と見出しで示す。
    <Card className="pt-6">
      <CardHeader>
        <SectionHeading>推奨買目</SectionHeading>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {overrides != null && onOverridesChange != null && (
          <>
            <RecommendationParamsBar value={overrides} onChange={onOverridesChange} />
            {/* 買い方は「買う馬券」の直下に置く。何を買うかを決めた直後に、
                「どういう条件で買うのか」を読めるようにするため。 */}
            <BettingRuleDetails />
          </>
        )}
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : isError ? (
          <EmptyState
            message="推奨買目を取得できません"
            description={
              isServiceUnavailableError(error)
                ? 'active モデルが見つかりません。Models 画面で再学習を実行してください。'
                : isNotFoundError(error)
                  ? 'このレースの推奨買目はありません。'
                  : formatErrorMessageSync(error)
            }
          />
        ) : !data || data.candidates.length === 0 ? (
          <EmptyState
            icon={Wallet}
            message="このレースの買い目がありません"
            description="オッズを取得できないか、買う馬券の設定で候補が除外されています。"
          />
        ) : (
          <>
            {/* 出馬表を先頭に置き、既定のタブにする。まず出走馬を確認し、それから
                買い目に進むのが読む順序のため。 */}
            <Tabs defaultValue={entriesTab != null ? 'entries' : 'detail'}>
              <TabsList>
                {entriesTab != null && <TabsTrigger value="entries">出馬表</TabsTrigger>}
                <TabsTrigger value="detail">1 点ずつ</TabsTrigger>
                <TabsTrigger value="purchase">購入用</TabsTrigger>
                {/* 結果が出ているレースでのみ表示する。買い目と同じ場所で振り返れるようにする */}
                {payouts.length > 0 && <TabsTrigger value="review">答え合わせ</TabsTrigger>}
              </TabsList>

              {entriesTab != null && (
                <TabsContent value="entries" className="pt-3">
                  {entriesTab}
                </TabsContent>
              )}

              <TabsContent value="review" className="pt-3">
                <ResultReviewTab candidates={data.candidates} payouts={payouts} />
              </TabsContent>

              <TabsContent value="purchase" className="pt-3">
                <PurchaseTable
                  candidates={data.candidates}
                  raceId={raceId}
                  runners={runners}
                  renderBuy={(c) => <StakeInputAndBuy candidate={c} raceId={raceId} />}
                />
              </TabsContent>

              <TabsContent value="detail" className="pt-3">
            <Table aria-label="推奨買目の一覧">
              <TableHeader>
                <TableRow>
                  <TableHead>券種</TableHead>
                  <TableHead>組合せ</TableHead>
                  <TableHead
                    className="text-right"
                    title="その買い目が当たる確率。単勝=1着 / 複勝=3着以内 / 連系=その組合せ。買う順序はこの値で決まる"
                  >
                    確信度
                  </TableHead>
                  <TableHead
                    className="text-right"
                    title="同じ確信度を、確率専用モデルで算出した値。複勝を買うかどうかと点数はこの値で決まる。連系の確信度はもともと確率モデルが算出しているため、「同じ」と表示する"
                  >
                    確率モデル
                  </TableHead>
                  <TableHead className="text-right">推定オッズ</TableHead>
                  <TableHead
                    className="text-right"
                    title="この買い目に賭ける金額。1 点あたりの金額 × 点数。単勝・複勝は基準 5 点で、複勝だけ確信度に応じて 1〜15 点に増減する。連系は 1 点ずつ"
                  >
                    賭け金
                  </TableHead>
                  <TableHead
                    className="text-right text-subtle-foreground"
                    title="参考値。確信度 × オッズ。買う / 買わないの判定には使用していない (使用すると大穴に偏り、実測で回収率が低下する)"
                  >
                    参考 EV
                  </TableHead>
                  <TableHead className="text-right">購入</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortCandidates(data.candidates).map((c, idx) => {
                  const isZeroStake = c.stake === 0;
                  const rowClass = isZeroStake ? 'opacity-60' : '';
                  return (
                    <TableRow key={`${c.bet_type}-${c.combo}-${idx}`} className={rowClass}>
                      <TableCell className="font-medium">{c.bet_type}</TableCell>
                      <TableCell>
                        <ComboMarks combo={c.combo} runners={runners} />
                      </TableCell>
                      <TableCell className="text-right">{formatPercent(c.confidence)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {isComboBetType(c.bet_type) ? (
                          // 連系の確信度は確率モデルが直接算出したもので、左の列と同じ値
                          <span
                            className="text-subtle-foreground"
                            title="連系の確信度は確率モデルが直接算出しているため、左の列と同じ値です"
                          >
                            同じ
                          </span>
                        ) : c.probability_model_confidence == null ? (
                          <span className="text-subtle-foreground">—</span>
                        ) : (
                          formatPercent(c.probability_model_confidence)
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {c.est_odds === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="inline-flex items-center justify-end">
                            {formatRatio(c.est_odds)}
                            <OddsSourceBadge source={c.est_odds_source ?? 'unknown'} />
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {isZeroStake ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="inline-flex items-baseline gap-1 tabular-nums">
                            <span className="font-medium">{formatYen(c.stake)}</span>
                            <span className="text-xs text-subtle-foreground">
                              {Math.round(c.stake / unit)} 点
                            </span>
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right text-subtle-foreground">
                        {c.ev === null ? '—' : formatRatio(c.ev)}
                      </TableCell>
                      <TableCell className="text-right">
                        <StakeInputAndBuy candidate={c} raceId={raceId} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
              </TabsContent>
            </Tabs>
          </>
        )}
      </CardContent>
    </Card>
  );
}
