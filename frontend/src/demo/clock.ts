/**
 * デモの時計。画面を開いた瞬間を `DEMO_NOW` に合わせ、以後は実際の時間と同じ速さで進める。
 *
 * 画面は「今日」「次のレース」「発走まで」を `Date.now()` と `new Date()` から決めるため、
 * 時計を固定しないと、撮影する日時によって別の画面になる。
 */

/** 2026-12-27 (日) 13:32 (日本時間)。午前のレースは確定し、午後のレースが残っている時刻。 */
export const DEMO_NOW = Date.parse('2026-12-27T13:32:00+09:00');

export function installDemoClock(now = DEMO_NOW) {
  const Real = Date;
  const offset = now - Real.now();
  const shifted = () => Real.now() + offset;
  // 引数なしの `new Date()` と `Date.now()` だけをずらす。日付を渡した `new Date(...)` はそのまま
  globalThis.Date = new Proxy(Real, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [shifted()], newTarget),
    get: (target, key, receiver) => (key === 'now' ? shifted : Reflect.get(target, key, receiver)),
  });
}
