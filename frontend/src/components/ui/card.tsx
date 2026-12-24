import * as React from 'react';
import { cn } from '@/lib/cn';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * 罫線と背景を持つ「箱」にする。既定は false。
   *
   * この UI は面ではなく **罫線と余白** で領域を区切るのが基本。ただし
   * **1 画面に別種の情報が 5〜6 個並ぶところ (Ledger / シミュレーション) は、
   * 画面直下のまとまりにのみ箱を付ける**。罫線と余白だけでは、どこまでが
   * 一つの話題か読み取れなかったため。
   *
   * 箱は入れ子にしない。箱の中は従来どおり罫線と余白で区切る (箱の中に箱が
   * あると、外側の箱の意味が失われる)。表の 1 行・KPI の 1 項目のような小さい
   * 単位にも付けない。
   */
  boxed?: boolean;
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, boxed = false, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'text-card-foreground',
        boxed && 'rounded-sm border border-border bg-card',
        className
      )}
      {...props}
    />
  )
);
Card.displayName = 'Card';

const CardHeader = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    // p-6 は箱を前提とした余白だった。区切りは罫線で示し、上下の余白はセクション間で確保する。
    <div ref={ref} className={cn('flex flex-col space-y-2 pb-4', className)} {...props} />
  )
);
CardHeader.displayName = 'CardHeader';

const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn('text-sm text-muted-foreground', className)} {...props} />
));
CardDescription.displayName = 'CardDescription';

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn(className)} {...props} />
);
CardContent.displayName = 'CardContent';

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('flex items-center pt-4', className)} {...props} />
  )
);
CardFooter.displayName = 'CardFooter';

export { Card, CardHeader, CardDescription, CardContent, CardFooter };
