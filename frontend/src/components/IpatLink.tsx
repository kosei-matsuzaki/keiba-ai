import { ExternalLink } from 'lucide-react';

import { Button } from '@/components/ui/button';

/** 即PAT (馬券の購入サイト) を開く。 */
export function IpatLink() {
  return (
    <Button asChild variant="outline">
      <a href="https://www.ipat.jra.go.jp/" target="_blank" rel="noreferrer" aria-label="即PATを開く">
        即PAT
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </Button>
  );
}
