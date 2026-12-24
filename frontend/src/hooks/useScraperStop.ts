import { useMutation, useQueryClient } from '@tanstack/react-query';
import { resumeScraper, stopScraper } from '@/lib/api';

function useScraperSwitch<T>(mutationFn: () => Promise<T>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['scraper', 'status'] });
    },
  });
}

export const useScraperStop = () => useScraperSwitch(stopScraper);
export const useScraperResume = () => useScraperSwitch(resumeScraper);
