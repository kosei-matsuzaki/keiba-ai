import { create } from 'zustand';

interface ScraperStore {
  /** True while a manual scrape job is running — controls polling interval */
  isRunning: boolean;
  setRunning: (running: boolean) => void;

  /** Most recently launched scraper job id, tracked for the JobProgressCard. */
  trackedJobId: string | null;
  setTrackedJobId: (id: string | null) => void;
}

export const useScraperStore = create<ScraperStore>((set) => ({
  isRunning: false,
  setRunning: (running) => set({ isRunning: running }),

  trackedJobId: null,
  setTrackedJobId: (id) => set({ trackedJobId: id }),
}));
