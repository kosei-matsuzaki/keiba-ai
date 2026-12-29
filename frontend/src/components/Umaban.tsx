import { cn } from '@/lib/cn';
import { wakuColor, wakuOf } from '@/lib/waku';

interface UmabanProps {
  /** 馬番。null / undefined なら未確定とみなし、控えめな枠のみ表示する。 */
  n: number | null | undefined;
  /** 出走頭数。枠番の算出に必要 (8 頭以下は馬番 = 枠番)。 */
  runners: number;
  size?: 'sm' | 'md';
  className?: string;
}

/** 的中に含まれない馬番の見た目。 */
export const DIM = 'opacity-30';

const SIZE_CLASS = {
  sm: 'h-5 w-5 text-2xs',
  md: 'h-6 w-6 text-xs',
} as const;

/**
 * 枠色付きの馬番チップ。
 *
 * 枠色は競馬固有の表現で、利用者は枠で馬を識別する。数字のみを並べるより
 * 速く読め、一覧でも詳細でも同じ見え方になる。
 */
export function Umaban({ n, runners, size = 'md', className }: UmabanProps) {
  const base = cn(
    'inline-flex shrink-0 items-center justify-center rounded-sm font-mono font-bold tabular-nums',
    SIZE_CLASS[size],
    className
  );

  if (n == null || !Number.isFinite(n)) {
    return (
      <span className={cn(base, 'border border-border text-subtle-foreground/50')} aria-hidden="true">
        ·
      </span>
    );
  }

  const waku = wakuOf(n, runners);
  const color = wakuColor(waku);
  if (!color) {
    return <span className={cn(base, 'border border-border text-foreground')}>{n}</span>;
  }

  return (
    <span
      // 白 (1 枠) と黒 (2 枠) は背景に溶けるので、細い縁を付ける
      className={cn(base, waku <= 2 && 'shadow-[inset_0_0_0_1px_hsl(var(--border-strong))]')}
      style={{ background: color.bg, color: color.fg }}
      title={`${waku}枠 ${color.name} / ${n}番`}
    >
      {n}
    </span>
  );
}
