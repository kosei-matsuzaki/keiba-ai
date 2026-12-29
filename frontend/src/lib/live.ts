/** 今日以降のレースと予想は、開いている間も自動で読み直す。 */
export const LIVE = { refetchInterval: 60_000, refetchOnWindowFocus: true, staleTime: 0 } as const;
