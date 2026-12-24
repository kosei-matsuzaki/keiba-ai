import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useAnchoredPosition } from '@/hooks/useAnchoredPosition';
import { cn } from '@/lib/cn';

interface InfoTipProps {
  /** 何の説明かを表す名前。「◯◯ の説明」と読み上げられる。 */
  label: string;
  /** 吹き出しの本文。読まなくても操作に支障のない内容のみを書く。 */
  text: string;
  className?: string;
}

/**
 * ラベルの右に置く「?」。ホバーとキーボードフォーカスで説明を表示する。
 *
 * **数値の定義はここに収める。**「予想1位が1着」「上位3頭のうち1頭以上が3着以内」
 * のような定義は、読まないと誤解するが、常時表示すると値より先に目に入る。
 * 一方、**窓 (出所・期間・レース数) はここに収めず、常に表示する。** 回収率は
 * 再計測のたびに変わるため、窓が見えないと数値の意味を読み取れなくなる。
 *
 * `title` 属性を使わず独自に実装しているのは、次の 3 つの理由による:
 *   - ネイティブの吹き出しは**キーボードでは表示されない** (ホバー時のみ表示される)
 *   - 表示までの遅延が OS によって決まり、和文が折り返されない
 *   - 配色がテーマに追従しない
 *
 * portal を使い `position: fixed` で表示するのは、`MetricCard` が `overflow-hidden` で、
 * その中に描画すると**吹き出しが下辺で切れる**ため。画面の下寄りでは上側に表示する
 * (`useAnchoredPosition`)。
 */
export function InfoTip({ label, text, className }: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const pos = useAnchoredPosition(anchorRef, tipRef, open);
  const id = useId();

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-label={`${label} の説明`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        // クリックでも開閉できないと、操作しても反応が無いように見える
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full',
          'border border-border font-mono text-2xs leading-none text-subtle-foreground',
          'transition-colors hover:border-border-strong hover:text-muted-foreground',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          className
        )}
      >
        ?
      </button>
      {open &&
        createPortal(
          // 寸法を計測してから位置を決めるため、決まるまでは非表示のまま描画する。
          <span
            ref={tipRef}
            id={id}
            role="tooltip"
            style={{ top: pos.top, left: pos.left, visibility: pos.ready ? undefined : 'hidden' }}
            className={cn(
              'pointer-events-none fixed z-50 max-w-[18rem] rounded-sm border border-border',
              'bg-popover px-3 py-2 text-2xs leading-relaxed text-popover-foreground shadow-lg'
            )}
          >
            {text}
          </span>,
          document.body
        )}
    </>
  );
}
