import type { Config } from 'tailwindcss';

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    // fontSize は extend ではなく**全体を差し替えている**。規定の 6 段
    // (docs/ui-style.md「字の尺度」) 以外を使用できないようにするためで、
    // text-xl / text-2xl はクラス自体が生成されなくなる。
    // 6 段目の 26px は .text-kpi (globals.css) で定義する。等幅・太さ・字間まで
    // 含む型のため、サイズのみのユーティリティにはしない。
    // base (16px) は**節の見出し専用**。本文 (14) とページ見出し (18) の間に段が
    // 無かったため、Settings は text-sm font-medium、Model は text-label-ja (11px) と、
    // 画面ごとに異なる代用をしていた。段が欠けていると代用が増えるため、段を追加した。
    // borderRadius も extend ではなく差し替えている。角丸は 2px の 1 値のみで、
    // ピル (バッジ) の rounded-full が唯一の例外 (docs/ui-style.md「角丸」)。
    // extend に定義すると Tailwind 既定の rounded-lg (8px) 等が残り、
    // 名前だけが異なる中間の値も使用できてしまう。DEFAULT も 2px にそろえ、
    // 接尾辞の無い `rounded` が別の値になることを防ぐ。
    // shadcn 既定の引き算のスケール (sm = radius - 4px) を使用しないのは、
    // --radius が 2px だと calc(2px - 4px) が負値になり、指定自体が無効になるため。
    borderRadius: {
      none: '0',
      DEFAULT: 'var(--radius)',
      sm: 'var(--radius)',
      md: 'var(--radius)',
      full: '9999px',
    },
    fontSize: {
      '2xs': ['0.6875rem', { lineHeight: '1.35' }], // 11px ラベル・単位・バッジ
      xs: ['0.75rem', { lineHeight: '1.5' }],       // 12px 表のセル
      sm: ['0.875rem', { lineHeight: '1.5' }],      // 14px 本文 (body 既定)
      base: ['1rem', { lineHeight: '1.4' }],        // 16px 節の見出し (h2)
      lg: ['1.125rem', { lineHeight: '1.3' }],      // 18px ページ見出し (h1)
    },
    extend: {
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
        // --subtle-foreground は globals.css に定義済みだったが、Tailwind 側に
        // 登録していなかったため、text-subtle-foreground が無効になっていた。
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
        ring: 'hsl(var(--ring))',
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
        // 0.5 → 1.0 → 0.5 と変化して目立つため、0.6 → 1.0 → 0.6 に範囲を狭め、
        // duration も少し長く (1.8s) している。
        'skeleton-shimmer': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.6' },
        },
      },
      animation: {
        'skeleton-shimmer': 'skeleton-shimmer 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
} satisfies Config;
