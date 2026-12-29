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

const LEFT = new Set(['新潟', '東京', '中京', '盛岡', '浦和', '船橋', '川崎']);
const RIGHT = new Set([
  '札幌', '函館', '福島', '中山', '京都', '阪神', '小倉',
  '門別', '水沢', '大井', '金沢', '笠松', '名古屋', '園田', '姫路', '高知', '佐賀',
]);

/**
 * コースの回り。データベースに列が無いため、競馬場から決める。
 *
 * 決められないものは空文字を返す。障害は 1 周の中で向きが変わるコースがあり、
 * 大井の 1650m は 2021 年に左回りになった。新潟は 2001 年の改修まで右回りだった。
 */
export function turnOf(race: Pick<RaceSummary, 'course' | 'surface' | 'distance' | 'date'>): string {
  const { course, surface, distance, date } = race;
  if (surface === '障' || (course === '大井' && distance === 1650)) return '';
  if (course === '新潟' && date < '2001-07-01') return '右';
  if (course === '新潟' && surface === '芝' && distance === 1000) return '直線';
  if (LEFT.has(course)) return '左';
  return RIGHT.has(course) ? '右' : '';
}

/** 「芝右1600m」。 */
export const trackLabel = (race: Parameters<typeof turnOf>[0]) =>
  `${race.surface}${turnOf(race)}${race.distance ? `${race.distance}m` : ''}`;

/** 競馬場コード (race_id の 5〜6 桁目) が中央 (01〜10) か。レースの画面があるのは中央だけ。 */
export const isCentral = (raceId: string) => /^\d{4}(0[1-9]|10)\d{6}$/.test(raceId);

/** 名前の末尾に付く格。「第69回日刊スポ賞中山金杯(GIII)」→ "GIII"。 */
const GRADE_SUFFIX = /[(（](J?G(?:III|II|I))[)）]\s*$/;
/** 名前の末尾に付く重賞以外のクラス。「飛翼特別(2勝)」。 */
const CLASS_SUFFIX = /[(（](?:[1-3]勝|OP|L)[)）]\s*$/;

/**
 * レース名を表示用に「格」と「名前」へ分ける。
 *
 * **格は race_class ではなく名前の末尾から取る。**race_class は障害の重賞も
 * "G1"/"G2"/"G3" として持っており (JG* という値はデータベースに 1 件も無い)、
 * それだけを表示すると中山グランドジャンプが平地の G1 と区別できなくなる。
 * 名前には netkeiba の JGI/JGIII の表記がそのまま残っているため、そちらが正確。
 *
 * 末尾から格を取れない 12 件 (「重賞」7 件と括弧なし 5 件) は race_class で代替する。
 * 格とクラスは名前の隣に表示するため、重複しないように名前からは取り除く。
 */
export function splitGrade(
  name: string,
  raceClass: string
): { grade: string; label: string } {
  const m = name.match(GRADE_SUFFIX);
  if (m) return { grade: m[1], label: name.slice(0, m.index).trim() };
  return { grade: raceClass, label: raceClass ? name.replace(CLASS_SUFFIX, '').trim() : name };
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

/** 格とクラスの短い表示。「GIII」「G3」→「G3」、「JGI」→「JG1」、「2勝クラス」→「2勝」、「Listed」→「L」。 */
export const gradeLabel = (grade: string) =>
  grade === 'Listed' ? 'L' : grade.replace(/I+$/, (x) => String(x.length)).replace(/クラス$/, '');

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
