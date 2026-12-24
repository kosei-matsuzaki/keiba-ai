import type { ReactNode } from 'react';

interface PageHeaderProps {
  title: ReactNode;
  /** 見出しの下に添える 1 行。 */
  description?: ReactNode;
  /** 右端の操作。狭い画面では見出しの下に折り返す。 */
  children?: ReactNode;
}

/** 全画面共通のページ見出し。 */
export function PageHeader({ title, description, children }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-lg font-bold">{title}</h1>
        {description && <div className="mt-1 text-sm text-muted-foreground">{description}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}
