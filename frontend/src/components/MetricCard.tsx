import type { ReactNode } from 'react';

import { InfoTip } from '@/components/InfoTip';
import { cn } from '@/lib/cn';
import {
  METRIC_ACCENT_CLASS,
  METRIC_CARD_CLASS,
  METRIC_VALUE_CLASS,
  type MetricTone,
} from '@/lib/metricStyles';

/**
 * 指標 1 つ分のカード。
 *
 * **最も目立たせるのは数値**なので、装飾は次の 3 つに限定する:
 *   - ラベルは小さく淡くする（値のあとに読むものなので）
 *   - 値は等幅 + tabular-nums で大きく表示する。桁が揃うと「計測した値」に見える
 *   - 損益のように正負の向きがある値のみ、左の細い帯に色を付ける
 *
 * 表やグラフは囲まない（それ自体でまとまって見え、囲むと枠が二重になるため）。
 * 囲むのは指標と注意喚起のみ。
 */

interface MetricCardProps {
  label: string;
  /** 整形済みの値。未算出の場合は '未算出' のような文字列を渡す。 */
  value: string;
  /** 値の下の 1 行。基準（1.00 = トントン）や出所を書く。 */
  note?: ReactNode;
  tone?: MetricTone;
  /**
   * ラベル横の「?」に収める補足。読まなくても操作に支障のない内容のみを書く。
   * 基準 (1.00 = トントン) のような**定義**はここに書き、窓は `note` に表示する。
   */
  hint?: string;
  className?: string;
}

export function MetricCard({
  label,
  value,
  note,
  tone = 'default',
  hint,
  className,
}: MetricCardProps) {
  return (
    <div className={cn(METRIC_CARD_CLASS, METRIC_ACCENT_CLASS[tone], className)}>
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        {hint && <InfoTip label={label} text={hint} />}
      </span>
      <span
        className={cn(
          'text-kpi',
          METRIC_VALUE_CLASS[tone]
        )}
      >
        {value}
      </span>
      {note && (
        <span className="text-2xs leading-snug text-subtle-foreground">{note}</span>
      )}
    </div>
  );
}
