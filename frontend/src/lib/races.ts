/**
 * レースの ID・格・開催場の解釈をまとめる。
 *
 * 画面ごとに書くと、部品によって解釈が食い違う。実際に、race_class を格として
 * 使用するかどうかが、カレンダーと日別ピッカーで逆になっていた。
 */

import type { RaceSummary } from '@/types/api';

/**
 * race_id からレース番号を取り出す。netkeiba の ID は 年+場+回+日+R で、末尾 2 桁が番号。
 *
 * 0 埋めするかは画面ごとに異なるため、数値のみを返す。取り出せない ID は null を返し、
 * 呼び出し側が `01R` や `NaNR` を表示せずに済むようにする。
 */
export function raceNumber(raceId: string): number | null {
  const n = Number(raceId.slice(-2));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 「中山11R」。 */
export const raceLabel = (race: Pick<RaceSummary, 'course' | 'race_id'>) =>
  `${race.course}${raceNumber(race.race_id) ?? ''}R`;

/** 名前の末尾に付く格。「第69回日刊スポ賞中山金杯(GIII)」→ "GIII"。 */
const GRADE_SUFFIX = /[(（](J?G(?:III|II|I))[)）]\s*$/;

/**
 * レース名を表示用に「格」と「名前」へ分ける。
 *
 * **格は race_class ではなく名前の末尾から取る。**race_class は障害の重賞も
 * "G1"/"G2"/"G3" として持っており (JG* という値はデータベースに 1 件も無い)、
 * それだけを表示すると中山グランドジャンプが平地の G1 と区別できなくなる。
 * 名前には netkeiba の JGI/JGIII の表記がそのまま残っているため、そちらが正確。
 *
 * 末尾から格を取れない 12 件 (「重賞」7 件と括弧なし 5 件) は race_class で代替する。
 * 格は名前の隣に表示するため、重複しないように名前からは取り除く。
 */
export function splitGrade(
  name: string,
  raceClass: string
): { grade: string; label: string } {
  const m = name.match(GRADE_SUFFIX);
  if (m) return { grade: m[1], label: name.slice(0, m.index).trim() };
  return { grade: raceClass, label: name };
}

/**
 * 名前から取った JGI/JGII/JGIII と、名前から取れなかったときの race_class の
 * 両方の表記を受け付ける。**`splitGrade` が返した格を渡すこと。** race_class を
 * 直接渡すと、カレンダーとは異なる解釈で「重賞かどうか」を判定することになる。
 */
const GRADED = new Set([
  'GI',
  'GII',
  'GIII',
  'JGI',
  'JGII',
  'JGIII',
  'G1',
  'G2',
  'G3',
  '重賞',
]);

/** G3 以上か。backend の `_GRADED_CLASSES` と同じ判断。 */
export function isGraded(grade: string | null): boolean {
  return grade !== null && GRADED.has(grade);
}

/** G1 級のみアクセント色、残りは淡い色にする。月の表示で G1 級のある日を見つけやすくするため。 */
export function gradeClass(grade: string | null): string {
  return grade === 'GI' || grade === 'JGI' || grade === 'G1'
    ? 'text-primary'
    : 'text-subtle-foreground';
}

export interface CourseSection {
  course: string;
  races: RaceSummary[];
}

/**
 * 開催場ごとにまとめる。**並べ替えはしない。** `/api/races/by_date` は race_id の昇順で
 * 返すと docstring に明記しており、race_id は 年+場+回+日+R なので、場ごとに
 * まとまったうえで番号順になっている。
 */
export function groupByCourse(races: RaceSummary[]): CourseSection[] {
  const map = new Map<string, RaceSummary[]>();
  for (const race of races) {
    const list = map.get(race.course);
    if (list) list.push(race);
    else map.set(race.course, [race]);
  }
  return [...map.entries()].map(([course, rs]) => ({ course, races: rs }));
}

/** "2026-08-23" → "8/23 (日)"。 */
export function formatDayLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dow = ['日', '月', '火', '水', '木', '金', '土'][new Date(y, m - 1, d).getDay()];
  return `${m}/${d} (${dow})`;
}
