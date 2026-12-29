import type { CSSProperties } from 'react';
import { Toaster as SonnerToaster } from 'sonner';

const tone = (kind: 'success' | 'error', color: string) => ({
  [`--${kind}-bg`]: 'hsl(var(--popover))',
  [`--${kind}-border`]: `hsl(var(${color}))`,
  [`--${kind}-text`]: `hsl(var(${color}))`,
});

/** sonner の色と書体を、画面のトークンに合わせる。テーマの切り替えにも、そのまま追従する。 */
const STYLE = {
  '--normal-bg': 'hsl(var(--popover))',
  '--normal-border': 'hsl(var(--border-strong))',
  '--normal-text': 'hsl(var(--popover-foreground))',
  ...tone('success', '--success'),
  ...tone('error', '--destructive'),
  // 閉じるボタン
  '--gray1': 'hsl(var(--popover))',
  '--gray2': 'hsl(var(--card-elevated))',
  '--gray4': 'hsl(var(--border-strong))',
  '--gray5': 'hsl(var(--border-strong))',
  '--gray12': 'hsl(var(--popover-foreground))',
  '--border-radius': 'var(--radius)',
  fontFamily: 'var(--font-sans)',
} as CSSProperties;

/**
 * Mount once in the app root (main.tsx or App.tsx) to enable toast notifications.
 */
export function Toaster() {
  return (
    <SonnerToaster
      position="top-right"
      richColors
      closeButton
      style={STYLE}
      toastOptions={{ className: 'focus-ring shadow-overlay' }}
    />
  );
}
