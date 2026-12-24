import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/cn';

const Tabs = TabsPrimitive.Root;

/**
 * 見出し風のタブ。
 *
 * 「ボタンの並び」ではなく「見出しの並び」に見えるようにする:
 * - 幅は文字数に応じて決まる (旧実装の min-w-32 = 128px 固定を廃止。2 文字のタブも
 *   128px を占有し、5 タブではラベルの並びに 640px を使用していた)
 * - 区切りはタブ間の間隔 (gap-6) で示す
 * - ラベルは等幅・字間広め。Topbar・表ヘッダ・KPI ラベルと揃え、
 *   「分類ラベルは等幅」という規則を全画面で統一する
 * - active の指示子は角丸にせず、タブ幅いっぱいの 1px の直線にする
 *
 * 高さは固定せず、中身に応じて決まる (旧 h-10)。下端の罫線は TabsList が持ち、
 * 指示子はその罫線の上にちょうど重なる。
 */
const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      'inline-flex items-stretch gap-6 border-b border-border text-muted-foreground',
      className
    )}
    {...props}
  />
));
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      'relative inline-flex items-center justify-center whitespace-nowrap',
      'px-0.5 pb-3 pt-2 font-mono text-xs tracking-[0.1em] transition-colors',
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
      'disabled:pointer-events-none disabled:opacity-50',
      'text-subtle-foreground hover:text-foreground',
      'data-[state=active]:text-primary',
      // 指示子: TabsList の罫線にちょうど重なる 1px の直線
      'data-[state=active]:after:absolute data-[state=active]:after:inset-x-0',
      'data-[state=active]:after:bottom-[-1px] data-[state=active]:after:h-px',
      'data-[state=active]:after:bg-primary',
      className
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      // 注: 上 margin は既定で 0。親 (Tabs) の flex gap で TabsList との
      // 間隔を制御し、タブごとに余分な余白が入らないようにする。
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary',
      className
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
