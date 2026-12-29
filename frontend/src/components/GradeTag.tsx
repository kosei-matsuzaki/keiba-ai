import { cn } from '@/lib/cn';
import { gradeLabel, isGraded } from '@/lib/races';

/** 格の色。JRA のレース表記と同じく、G1 は青、G2 は赤、G3 は緑にする。 */
function toneOf(grade: string): string {
  const label = gradeLabel(grade);
  if (label.endsWith('G1')) return 'bg-info text-info-foreground';
  if (label.endsWith('G2')) return 'bg-destructive text-destructive-foreground';
  if (label.endsWith('G3')) return 'bg-success text-success-foreground';
  return 'bg-foreground text-background';
}

/** 格とクラスの印。`splitGrade` が返した格を渡す。重賞だけを色で塗り、ほかは枠線で示す。`full` ならクラス名を略さない。 */
export function GradeTag({ grade, full, className }: { grade: string; full?: boolean; className?: string }) {
  if (!grade) return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm border px-1 font-mono text-2xs leading-4',
        isGraded(grade)
          ? cn('min-w-7 border-transparent font-bold', toneOf(grade))
          : 'border-border-strong text-muted-foreground',
        className
      )}
    >
      {full && !isGraded(grade) ? grade : gradeLabel(grade)}
    </span>
  );
}
