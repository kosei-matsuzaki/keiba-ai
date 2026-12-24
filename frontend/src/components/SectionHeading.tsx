import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';

interface SectionHeadingProps {
  /** 2 = 画面直下の節、3 = 節の中の小見出し。 */
  level?: 2 | 3;
  /**
   * 見出しから右へ罫線を伸ばす。**既定では引かない。**
   *
   * 引くのは、どこまでが一つのまとまりかを余白では示せないときに限る。現在は
   * 横に並べた列の分かれ目（モデル画面の運用中 2 列）に使用している。罫線は
   * 縦に並ぶと縞模様になり、内容より先に目に付くため、節ごとには引かない。
   */
  rule?: boolean;
  /** 見出しの文字。アイコンやバッジを添える場合はここに並べる。 */
  children: ReactNode;
  /** 見出しの右端に表示するもの（操作ボタン・件数・開閉の印など）。 */
  aside?: ReactNode;
  className?: string;
}

/**
 * 節の見出し。**節の見出しは、必ずこの部品で書く。**
 *
 * **この部品を作成したのは、見出しの書き方が 3 通りに分かれていたため** (2026-09-06)。
 * `CardTitle` は `text-lg font-semibold` (18px) で、呼び出し側が 11 箇所すべてで
 * `className="text-label-ja"` を追加していた。しかし `.text-label-ja` は
 * `globals.css` の `@layer base` にあり、Tailwind の utilities より**先**に出力される。
 * 後の指定が優先されるため `text-lg` の 18px が残り、`.text-label-ja` からは色 (subtle)
 * のみが適用されていた。**エラーは発生せず、Ledger の小見出しのみが大きく灰色**で表示されていた。
 * 段は `docs/ui-style.md`「字の尺度」の h2 / h3 に従う。
 *
 * **`aside` は見出しタグの外に配置する。**中に入れると、ボタンの文字まで見出しの
 * 読み上げ名に含まれる（以前は「手持ちのモデル ID を詰める 再学習を実行」になっていた）。
 */
export function SectionHeading({
  level = 2,
  rule = false,
  children,
  aside,
  className,
}: SectionHeadingProps) {
  const Tag = level === 3 ? 'h3' : 'h2';
  return (
    // flex-1 は、CardHeader のように親が flex-row のときに幅を確保するため。
    // 親が block なら無視される。
    <div className={cn('flex min-w-0 flex-1 items-center gap-3', className)}>
      <Tag
        className={cn(
          'flex min-w-0 items-center gap-2',
          level === 3 ? 'text-sm font-medium' : 'text-base font-semibold tracking-tight'
        )}
      >
        {children}
      </Tag>
      {/* 罫線を引かないときも同じ隙間を確保する。aside の右端の位置を、
          rule の有無で変えないため。 */}
      <span className={cn('flex-1', rule && 'h-px bg-border')} aria-hidden="true" />
      {aside}
    </div>
  );
}
