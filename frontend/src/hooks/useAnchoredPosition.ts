import { useLayoutEffect, useState, type RefObject } from 'react';

export type AnchorAlign = 'start' | 'end';

export interface AnchoredPosition {
  top: number;
  left: number;
  /** 下に収まらなければ上に表示する。呼び出し側が矢印などを反転させるときに使用する。 */
  placement: 'bottom' | 'top';
  /** 座標が決まったか。決まるまでは非表示のまま描画して寸法を計測する。 */
  ready: boolean;
}

const HIDDEN: AnchoredPosition = { top: 0, left: 0, placement: 'bottom', ready: false };

/**
 * 開いている間だけ、基準要素に追従する浮遊要素の座標 (viewport 座標) を返す。
 *
 * **`position: fixed` + portal で表示するために使用する。**通常の `absolute` では、
 * `MetricCard` (`overflow-hidden`) や表の横スクロール枠の中で**途切れる**。
 *
 * **収まらなければ上に表示する。**画面下寄りの行で「⋯」を開くと、下に描画したメニューが
 * 画面外にはみ出して見切れていた。横も同様に、viewport の内側に収まるよう左右の位置を調整する。
 *
 * 寸法は描画後でないと計測できないため、2 段階で処理する。`ready:false` の間は
 * 呼び出し側が `visibility: hidden` で描画し、`ResizeObserver` が実寸を返した時点で
 * 位置を決めて表示する。スクロールとリサイズでも再計測する (`capture: true` は、
 * 内側のスクロール枠で発生した scroll も検知するため)。
 */
export function useAnchoredPosition(
  anchorRef: RefObject<HTMLElement>,
  floatingRef: RefObject<HTMLElement>,
  open: boolean,
  { align = 'start', gap = 6, margin = 8 }: { align?: AnchorAlign; gap?: number; margin?: number } = {}
): AnchoredPosition {
  const [pos, setPos] = useState<AnchoredPosition>(HIDDEN);

  useLayoutEffect(() => {
    if (!open) {
      setPos(HIDDEN);
      return;
    }
    function update() {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const a = anchor.getBoundingClientRect();
      const floating = floatingRef.current;
      const h = floating?.offsetHeight ?? 0;
      const w = floating?.offsetWidth ?? 0;

      // 下に収まらず、上には収まるときだけ反転する。どちらにも収まらないなら下のまま
      // 収まる位置まで押し上げる (下辺で切れるより、上端が隠れるほうが読める)。
      const below = window.innerHeight - a.bottom - gap - margin;
      const above = a.top - gap - margin;
      const flip = h > 0 && below < h && above >= h;
      let top = flip ? a.top - gap - h : a.bottom + gap;
      if (h > 0) top = Math.min(top, Math.max(margin, window.innerHeight - h - margin));
      top = Math.max(margin, top);

      let left = align === 'end' ? a.right - w : a.left;
      if (w > 0) left = Math.min(left, Math.max(margin, window.innerWidth - w - margin));
      left = Math.max(margin, left);

      setPos({ top, left, placement: flip ? 'top' : 'bottom', ready: true });
    }

    update();
    // observe した瞬間にも 1 回発火するため、これが実寸での再計測になる。
    const ro =
      typeof ResizeObserver !== 'undefined' && floatingRef.current
        ? new ResizeObserver(update)
        : null;
    if (ro && floatingRef.current) ro.observe(floatingRef.current);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [anchorRef, floatingRef, open, align, gap, margin]);

  return pos;
}
