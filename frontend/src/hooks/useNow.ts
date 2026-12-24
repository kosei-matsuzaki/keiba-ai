import { useEffect, useState } from 'react';

/** 現在時刻。`interval` ミリ秒ごとと、画面を開き直したときに更新する。 */
export function useNow(interval = 20_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, interval);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [interval]);
  return now;
}
