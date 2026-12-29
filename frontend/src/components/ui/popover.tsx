import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

import { Button, type ButtonProps } from '@/components/ui/button';
import { useAnchoredPosition, type AnchorAlign } from '@/hooks/useAnchoredPosition';
import { cn } from '@/lib/cn';

interface PopoverProps {
  /** ボタンの文字。 */
  label: ReactNode;
  /** 開いた枠の読み上げ名。 */
  title: string;
  align?: AnchorAlign;
  buttonProps?: ButtonProps;
  className?: string;
  /** 枠の中身。`close` を呼ぶと閉じる。 */
  children: (close: () => void) => ReactNode;
}

/** ボタンの下に開く枠。枠の外を押すか Esc で閉じる。 */
export function Popover({ label, title, align, buttonProps, className, children }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPosition(button, panel, open, { align });
  const id = useId();
  // ダイアログは外側の操作を止めるので、その中で開くときは枠もダイアログの中に描画する。
  // ダイアログは transform を持ち、fixed の座標の基準が画面ではなくダイアログの左上になる
  const host = open ? button.current?.closest<HTMLElement>('[role="dialog"]') : null;
  const at = host?.getBoundingClientRect();
  const top = pos.top - (host && at ? at.top + host.clientTop : 0);
  const left = pos.left - (host && at ? at.left + host.clientLeft : 0);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!panel.current?.contains(at) && !button.current?.contains(at)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 枠だけを閉じ、後ろのダイアログは閉じない
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  // 枠はボタンから離れた位置に描画されるので、開いたら中へフォーカスを移す
  useEffect(() => {
    if (!open || !pos.ready) return;
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current;
    first?.focus({ preventScroll: true });
  }, [open, pos.ready]);

  return (
    <>
      <Button
        ref={button}
        variant="outline"
        size="sm"
        {...buttonProps}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
        <ChevronDown
          className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-180')}
          aria-hidden="true"
        />
      </Button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            aria-label={title}
            tabIndex={-1}
            style={{ top, left, visibility: pos.ready ? undefined : 'hidden' }}
            className={cn(
              'fixed z-50 max-w-[calc(100vw-1rem)] rounded-sm border border-border-strong bg-popover p-4',
              'text-popover-foreground shadow-lg focus:outline-none',
              className
            )}
          >
            {children(() => {
              setOpen(false);
              button.current?.focus();
            })}
          </div>,
          host ?? document.body
        )}
    </>
  );
}
