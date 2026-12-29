import { describe, it, expect } from 'vitest';

import { gradeLabel, groupByCourse, isGraded, isCentral, raceNumber, splitGrade, turnOf } from '../lib/races';
import type { RaceSummary } from '../types/api';

function race(race_id: string, course: string): RaceSummary {
  return {
    race_id,
    date: '2024-06-01',
    course,
    surface: '芝',
    distance: 2000,
    race_class: null,
    n_runners: 16,
    name: null,
  };
}

describe('turnOf', () => {
  it.each([
    ['中山', '芝', 1600, '2026-12-27', '右'],
    ['東京', 'ダ', 1600, '2026-11-29', '左'],
    ['新潟', '芝', 1000, '2026-08-02', '直線'],
    ['新潟', 'ダ', 1200, '2026-08-02', '左'],
    ['新潟', '芝', 1600, '1999-08-01', '右'],
    ['中山', '障', 4100, '2026-12-26', ''],
    ['大井', 'ダ', 1650, '2025-04-01', ''],
    ['大井', 'ダ', 2000, '2025-12-29', '右'],
    ['41', 'ダ', 1600, '2005-01-01', ''],
  ])('%s%s%im (%s) は「%s」', (course, surface, distance, date, expected) => {
    expect(turnOf({ course, surface, distance, date })).toBe(expected);
  });
});

describe('isCentral', () => {
  it('競馬場コードが 01〜10 のレースだけを中央とする', () => {
    expect(isCentral('202606050812')).toBe(true);
    expect(isCentral('202610010101')).toBe(true);
    expect(isCentral('202645100511')).toBe(false);
  });
});

describe('raceNumber', () => {
  it('末尾 2 桁を数値として返す', () => {
    expect(raceNumber('202406010101')).toBe(1);
    expect(raceNumber('202406010112')).toBe(12);
  });

  it('番号として読み取れない ID は null を返す', () => {
    // 呼び出し側が NaNR / 0R を画面に表示せずに済むようにするため
    expect(raceNumber('RACE-XX')).toBeNull();
    expect(raceNumber('202406010100')).toBeNull();
    // 末尾 2 桁が数字なら受け付ける。テスト用の短い ID (CAL0501) も該当する
    expect(raceNumber('CAL0501')).toBe(1);
  });
});

describe('splitGrade', () => {
  it('格は名前の末尾から取得し、名前からは取り除く', () => {
    expect(splitGrade('第56回アルゼンチン共和国杯(GII)', 'G2')).toEqual({
      grade: 'GII',
      label: '第56回アルゼンチン共和国杯',
    });
  });

  it('障害の重賞の格は race_class ではなく名前の表記が正しい', () => {
    // race_class は平地と同じ "G1"。データベースに JG* という race_class は 1 件も無い
    expect(splitGrade('第22回中山グランドジャンプ(JGI)', 'G1').grade).toBe('JGI');
  });

  it('末尾から格を取得できないときは race_class で代替する', () => {
    // 「重賞」の 7 件は名前の末尾も (重賞) で、格を判別できない
    expect(splitGrade('第3回葵ステークス(重賞)', '重賞')).toEqual({
      grade: '重賞',
      label: '第3回葵ステークス(重賞)',
    });
  });
});

describe('splitGrade のクラス', () => {
  it('隣に表示するクラスと重なる末尾の表記を、名前から取り除く', () => {
    expect(splitGrade('飛翼特別(2勝)', '2勝クラス')).toEqual({ grade: '2勝クラス', label: '飛翼特別' });
    expect(splitGrade('ギャラクシーステークス(OP)', 'OP').label).toBe('ギャラクシーステークス');
  });

  it('クラスが分からなければ、名前の表記を残す', () => {
    expect(splitGrade('飛翼特別(2勝)', '').label).toBe('飛翼特別(2勝)');
  });
});

describe('isGraded', () => {
  it('名前由来と race_class 由来の両方の表記を受け付ける', () => {
    expect(isGraded('JGIII')).toBe(true);
    expect(isGraded('GI')).toBe(true);
    expect(isGraded('G3')).toBe(true);
    expect(isGraded('重賞')).toBe(true);
  });

  it('Listed と OP は重賞ではない', () => {
    expect(isGraded('Listed')).toBe(false);
    expect(isGraded('OP')).toBe(false);
    expect(isGraded(null)).toBe(false);
  });
});

describe('gradeLabel', () => {
  it.each([['GIII', 'G3'], ['G2', 'G2'], ['JGI', 'JG1'], ['Listed', 'L'], ['2勝クラス', '2勝'], ['新馬', '新馬']])(
    '%s は %s と表示する',
    (grade, label) => expect(gradeLabel(grade)).toBe(label)
  );
});

describe('groupByCourse', () => {
  it('並べ替えない（/api/races/by_date が race_id の昇順で返すため）', () => {
    const sections = groupByCourse([
      race('202405010101', '東京'),
      race('202405010111', '東京'),
      race('202408010209', '京都'),
    ]);

    expect(sections.map((s) => s.course)).toEqual(['東京', '京都']);
    expect(sections[0].races.map((r) => r.race_id)).toEqual([
      '202405010101',
      '202405010111',
    ]);
  });
});
