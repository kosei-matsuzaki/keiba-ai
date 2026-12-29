import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    // fontSize、borderRadius、boxShadow は extend ではなく全体を差し替える。規定の段
    // (docs/ui-style.md) 以外のクラスが生成されず、中間の値を使えなくなる。
    // 28px の大きな数値は .text-kpi (globals.css) で定義する。
    borderRadius: {
      none: '0',
      DEFAULT: 'var(--radius)',
      sm: 'var(--radius)',
      md: 'var(--radius)',
      full: '9999px',
    },
    fontSize: {
      '2xs': ['0.75rem', { lineHeight: '1.4' }],    // 12px ラベル・単位・バッジ
      xs: ['0.8125rem', { lineHeight: '1.5' }],     // 13px 表のセル
      sm: ['0.875rem', { lineHeight: '1.6' }],      // 14px 本文 (body 既定)
      base: ['1rem', { lineHeight: '1.4' }],        // 16px 節の見出し (h2)
      lg: ['1.5rem', { lineHeight: '1.25' }],       // 24px ページ見出し (h1)
    },
    // 影は、重ねて開くものだけに付ける
    boxShadow: {
      none: 'none',
      overlay: 'var(--shadow-overlay)',
    },
    extend: {
      maxWidth: { page: 'var(--page-max)' },
      zIndex: { sticky: '10', nav: '30', overlay: '50' },
      // DEFAULT は transition-colors などに自動で適用される
      transitionDuration: { DEFAULT: 'var(--duration-fast)', slow: 'var(--duration-slow)' },
      transitionTimingFunction: {
        DEFAULT: 'var(--ease-out)',
        out: 'var(--ease-out)',
        'in-out': 'var(--ease-in-out)',
      },
      colors: {
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        subtle: {
          foreground: 'hsl(var(--subtle-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
          elevated: 'hsl(var(--card-elevated))',
        },
        border: {
          DEFAULT: 'hsl(var(--border))',
          strong: 'hsl(var(--border-strong))',
        },
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        turf: 'hsl(var(--turf))',
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        success: {
          DEFAULT: 'hsl(var(--success))',
          foreground: 'hsl(var(--success-foreground))',
        },
        warning: {
          DEFAULT: 'hsl(var(--warning))',
          foreground: 'hsl(var(--warning-foreground))',
        },
        info: {
          DEFAULT: 'hsl(var(--info))',
          foreground: 'hsl(var(--info-foreground))',
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
      },
      keyframes: {
        // Skeleton 用の控えめなフェード。Tailwind 既定の animate-pulse は不透明度が
        // 0.5 → 1.0 → 0.5 と変化して目立つため、0.6 → 1.0 → 0.6 に範囲を狭めている。
        'skeleton-shimmer': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.6' },
        },
      },
      animation: {
        'skeleton-shimmer': 'skeleton-shimmer var(--duration-loop) ease-in-out infinite',
      },
    },
  },
  plugins: [
    // 指で操作する端末。幅では分けない (docs/ui-style.md「操作の領域」)
    plugin(({ addVariant }) => addVariant('touch', '@media (pointer: coarse)')),
  ],
} satisfies Config;
