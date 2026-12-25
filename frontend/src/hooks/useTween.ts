import { useEffect, useRef, useState } from 'react';

const DURATION = 600;

/** 動きを減らす設定の端末と、判定できない環境では動かさない。 */
const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;

/** `from` を `length` 個に引き伸ばす。点の数が変わっても、線の形を保ったまま動かすため。 */
function resample(from: number[], length: number): number[] {
  if (from.length === length) return from;
  return Array.from({ length }, (_, i) => {
    if (!from.length) return 0;
    const at = length > 1 ? (i / (length - 1)) * (from.length - 1) : 0;
    const k = Math.floor(at);
    return from[k] + ((from[k + 1] ?? from[k]) - from[k]) * (at - k);
  });
}

/** `target` が変わると、今の表示から `target` へ滑らかに変化する値。初回は `initial` から始める。 */
export function useTween(target: number[], initial = 0): number[] {
  const [shown, setShown] = useState(() => (still() ? target : target.map(() => initial)));
  const current = useRef(shown);
  const goal = useRef(target);
  goal.current = target;
  const key = target.join();
  useEffect(() => {
    const to = goal.current;
    const show = (values: number[]) => {
      current.current = values;
      setShown(values);
    };
    if (still()) {
      show(to);
      return;
    }
    const from = resample(current.current, to.length);
    let frame = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min((now - start) / DURATION, 1);
      const eased = 1 - (1 - t) ** 3;
      show(t < 1 ? to.map((v, i) => from[i] + (v - from[i]) * eased) : to);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [key]);
  return shown.length === target.length ? shown : resample(shown, target.length);
}
