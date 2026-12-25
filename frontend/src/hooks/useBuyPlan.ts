import { useState } from 'react';

const KEY = 'keiba-ai:buy-plan';

export interface BuyPlan {
  /** 1 点の金額 (円)。 */
  stake: number;
  /** 1 日に使う金額の上限 (円)。 */
  budget: number;
}

const DEFAULT: BuyPlan = { stake: 100, budget: 3_000 };

/** 馬券は 100 円単位で購入するため、100 円未満を切り捨てる。 */
export function toStake(value: number, fallback: number): number {
  const n = Math.floor(value / 100) * 100;
  return n >= 100 && n <= 1_000_000 ? n : fallback;
}

function load(): BuyPlan {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<BuyPlan>;
    return {
      stake: toStake(Number(saved.stake), DEFAULT.stake),
      budget: toStake(Number(saved.budget), DEFAULT.budget),
    };
  } catch {
    return DEFAULT;
  }
}

/** 1 点の金額と 1 日の予算。端末ごとに保存する。 */
export function useBuyPlan() {
  const [plan, setPlan] = useState(load);
  function update(patch: Partial<BuyPlan>) {
    const next = { ...plan, ...patch };
    setPlan(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // 保存できない設定のブラウザでは、開いている間だけ有効にする
    }
  }
  return [plan, update] as const;
}
