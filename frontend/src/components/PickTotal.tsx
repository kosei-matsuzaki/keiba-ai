import { candidatesOf, isEve } from '@/lib/edge';
import { formatYen } from '@/lib/formatters';
import type { EdgeRace, RaceSummary } from '@/types/api';

/** 1 レースの購入候補の点数と購入額を 1 行で示す。オッズが揃うまでは、その旨を示す。 */
export function PickTotal({ edge, race }: { edge: EdgeRace | undefined | null; race: Pick<RaceSummary, 'date'> }) {
  if (!edge || isEve(edge, race.date)) return <>オッズ待ち</>;
  const picks = candidatesOf(edge);
  if (picks.length === 0) return <>なし</>;
  return <>{`${picks.length}点・${formatYen(picks.reduce((sum, p) => sum + p.stake, 0))}`}</>;
}
