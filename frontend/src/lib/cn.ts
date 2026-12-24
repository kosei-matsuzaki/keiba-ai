import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * `globals.css` で定義した「型」クラス。Tailwind のユーティリティではなく、
 * 大きさ・書体・太さ・字間・数字の揃えまで含んだ一つの型 (docs/ui-style.md「字の尺度」)。
 *
 * **tailwind-merge に登録しないと、気づかないうちに消える。** 既定の設定は `text-*` を
 * 「t シャツサイズか数値なら font-size、それ以外は文字色」と解釈するため、
 * `text-kpi` は文字色に分類され、同じ `cn()` に渡した `text-foreground` に
 * 上書きされてクラスごと取り除かれる。エラーは発生せず、26px の KPI が本文サイズで
 * 表示されるだけなので、画面を見るまで気づけない (実際に `MetricCard` / `MetricBand` の
 * KPI ではこの状態が続いていた)。
 *
 * 1 クラス 1 グループにしているのは、これらが互いに排他ではないため
 * (`text-num` と `text-unit` は同時に指定できる)。
 */
const KEIBA_TYPE_CLASSES = ['text-kpi', 'text-label', 'text-label-ja', 'text-num', 'text-unit'];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: Object.fromEntries(
      KEIBA_TYPE_CLASSES.map((name) => [`keiba-${name}`, [name]])
    ),
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
