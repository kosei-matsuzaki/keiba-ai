/** 発走時刻とオッズの時点。どちらも日本時間の文字列で届く。 */

/** `2026-12-26T15:40:00+09:00` → `15:40`。端末の時間帯によらず日本時間を返す。 */
export function clockOf(iso: string | null | undefined): string | null {
  return iso?.slice(11, 16) || null;
}

/** 時間帯の付いていない日時は日本時間とみなす。 */
export function timeOf(iso: string): number {
  const text = iso.replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text}+09:00`);
}

/** `now` までに経過した分。未来なら負になる。 */
export function minutesSince(iso: string, now: number): number {
  return Math.floor((now - timeOf(iso)) / 60_000);
}

/** 残り時間。1 時間以上は「2時間5分」と書く。 */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

/** UTC で保存された日時を、日本時間の `2026-12-26 16:47` に直す。 */
export function jstDateTime(iso: string): string {
  return new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
}

/** 日本時間での日付 (`YYYY-MM-DD`)。 */
export function jstDate(now: number): string {
  return new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** 発走したか。発走時刻が分からないレースは、開催日が過ぎるまで発走前とみなす。 */
export const hasStarted = (race: { date: string; post_time?: string | null }, now: number) =>
  race.date < jstDate(now) || (race.post_time != null && timeOf(race.post_time) <= now);

/** 発走がこれより近ければ目立たせる。 */
export const SOON_MINUTES = 15;
/** これより古いオッズと更新は、購入前に確認するよう知らせる。 */
export const OLD_MINUTES = 90;
