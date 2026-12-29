import { useEffect, useRef, useState } from 'react';

/**
 * 動きの時間 (ミリ秒) と曲線。CSS のトークンを読むので、同時に動く棒と同じ時間で終わる。
 * 動きを減らす設定の端末では時間が 0 になる。CSS を読み込まない環境でも 0 とみなす。
 */
function motion() {
  const css = getComputedStyle(document.documentElement);
  const time = css.getPropertyValue('--duration-slow').trim();
  return {
    // ビルドで 400ms が .4s に縮められることがある
    duration: (parseFloat(time) || 0) * (time.endsWith('ms') ? 1 : 1000),
    easing: css.getPropertyValue('--ease-in-out').trim(),
  };
}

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
  const [shown, setShown] = useState(() => (motion().duration === 0 ? target : target.map(() => initial)));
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
    const { duration, easing } = motion();
    if (duration === 0) {
      show(to);
      return;
    }
    // 描画には使わず、曲線の計算だけをブラウザーに任せる
    const curve = new Animation(new KeyframeEffect(null, null, { duration, easing, fill: 'both' }));
    const from = resample(current.current, to.length);
    let frame = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      curve.currentTime = Math.min(now - start, duration);
      const t = curve.effect?.getComputedTiming().progress ?? 1;
      const done = now - start >= duration;
      show(done ? to : to.map((v, i) => from[i] + (v - from[i]) * t));
      if (!done) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [key]);
  return shown.length === target.length ? shown : resample(shown, target.length);
}
