import { ExternalLink } from 'lucide-react';

import { Button } from '@/components/ui/button';

/** 即PAT (馬券の購入サイト) を開く。 */
export function IpatLink() {
  return (
    <Button asChild variant="outline" className="px-3 sm:px-4">
      <a href="https://www.ipat.jra.go.jp/" target="_blank" rel="noreferrer" aria-label="即PATを開く">
        即PAT
        <ExternalLink className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
      </a>
    </Button>
  );
}
