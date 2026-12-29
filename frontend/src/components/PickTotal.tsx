import { isEve, pickTotals } from '@/lib/edge';
import { formatYen } from '@/lib/formatters';
import type { EdgeRace, RaceSummary } from '@/types/api';

const text = ({ points, stake }: { points: number; stake: number }) => `${points}点・${formatYen(stake)}`;

/** 1 レースの購入候補の点数と購入額を 1 行で示す。オッズが揃うまでは、その旨を示す。 */
export function PickTotal({ edge, race }: { edge: EdgeRace | undefined | null; race: Pick<RaceSummary, 'date'> }) {
  if (!edge || isEve(edge, race.date)) return <>オッズ待ち</>;
  const { main, trial } = pickTotals(edge);
  if (main.points + trial.points === 0) return <>なし</>;
  return (
    <span className="inline-flex flex-wrap gap-x-3">
      {main.points > 0 && <span>{text(main)}</span>}
      {trial.points > 0 && <span>試験中 {text(trial)}</span>}
    </span>
  );
}
