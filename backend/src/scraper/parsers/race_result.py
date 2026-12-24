"""Parse netkeiba race result page into structured dataclasses.

Target URL:
  https://db.netkeiba.com/race/<race_id>/

実 HTML 構造（2026 年時点で確認済み）:
  - 出走馬テーブル: <table class="race_table_01 nk_tb_common">
  - <thead> はなく、最初の <tr> の <th> が列ヘッダ
  - premium 列（タイム指数 / 調教タイム / 厩舎コメント / 備考）が DOM に存在
    （display:none を含む）。固定インデックスではなく、ヘッダ名から列番号を得る辞書で参照
  - <diary_snap_cut> という非標準タグが <td> を囲む箇所があるが、BS4 は
    子孫要素をすべて検索するため、囲まれた <td> もそのまま取得できる
  - jockey/trainer のリンク URL は /jockey/result/recent/<id>/ 形式
  - course は race_id の 5-6 桁目（JRA トラックコード）から導出可能

レースヘッダ（コース・距離・天候・馬場）は class 名が変わりやすいため、
ページ全体のテキストから正規表現で抽出する。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from bs4 import BeautifulSoup, Tag

from core.logging import get_logger
from core.tracks import COURSE_CODE_MAP
from scraper.parsers.common import (
    SURFACE_DIST_RE,
    WEATHER_RE,
    WEIGHT_RE,
    RowCells,
    build_column_index,
    extract_id_from_href,
    name_from_link,
    normalize_race_class,
    parse_entry_rows,
    parse_sex_age,
    to_float,
    to_int,
)
from scraper.parsers.payout import parse_payout

logger = get_logger(__name__)

_TIME_RE = re.compile(r"(\d+):(\d+)\.(\d+)")

# 馬場状態は「馬場 : 良」(旧フィクスチャ形式) または surface に続く形式（新）のどちらか。
# 新形式は芝→「芝 : 良」、ダート→「ダート : 良」、障害→「障 : 良」のように
# surface の表記が異なる（"ダ" の 1 文字ではなく "ダート" と表記する）。
# 順序が重要: 長い "ダート" を "ダ" より先に書かないと、"ダ" のみにマッチして失敗する
_TRACK_OLD_RE = re.compile(r"馬場\s*[:：]\s*([^\s/]+)")
_TRACK_NEW_RE = re.compile(r"(?:ダート|芝|ダ|障)\s*[:：]\s*([^\s/]+)")

# レースクラスの検出用。class="RaceData02" (旧形式) を対象とする。
# 単語境界 (\b) により、"TOP" の "OP" 部分への誤マッチを防ぐ。
# `L` は 1 文字のため、単語境界を付けて "1600L" 等への誤マッチを防ぐ。
# ローマ数字の表記 GIII/GII/GI は長い順に並べ、長いものを優先してマッチさせる。
_GRADE_RE_LEGACY = re.compile(
    r"(GⅢ|GIII|G3|GⅡ|GII|G2|GⅠ|GI(?![IV])|G1|Listed|\bL\b|\bOP\b|重賞)"
)

class ParseError(Exception):
    pass


@dataclass
class ParsedEntry:
    race_id: str
    horse_id: str
    horse_name: str | None = None
    post_position: int | None = None
    jockey_id: str | None = None
    jockey_name: str | None = None
    trainer_id: str | None = None
    trainer_name: str | None = None
    weight_carried: float | None = None
    age: int | None = None
    sex: str | None = None
    horse_weight: int | None = None
    horse_weight_diff: int | None = None
    odds_win: float | None = None
    popularity: int | None = None
    finish_position: int | None = None
    finish_time: float | None = None
    margin: str | None = None
    agari_3f: float | None = None
    passing: str | None = None


@dataclass
class ParsedRaceResult:
    race_id: str
    date: str | None = None
    course: str | None = None
    surface: str | None = None
    distance: int | None = None
    weather: str | None = None
    track_condition: str | None = None
    race_class: str | None = None
    name: str | None = None
    n_runners: int | None = None
    payout_win: int | None = None
    payout_place: str | None = None  # JSON string
    entries: list[ParsedEntry] = field(default_factory=list)


def _parse_time_to_seconds(text: str) -> float | None:
    m = _TIME_RE.search(text)
    if not m:
        return None
    minutes, secs, tenths = int(m.group(1)), int(m.group(2)), int(m.group(3))
    return minutes * 60 + secs + tenths / 10


def _parse_header(soup: BeautifulSoup, result: ParsedRaceResult, race_id: str) -> None:
    """Extract race metadata from race_id and page structure.

    class="data_intro" (db.netkeiba の現行形式) を優先して参照し、
    存在しなければ旧形式の class="RaceData02" / "RaceName" にフォールバックする。
    race_class をページ全体のテキストから探すフォールバックは廃止した（"TOP" への誤マッチ防止）。
    """
    # Course は race_id の 5-6 桁目（競馬場コード）から導出
    if len(race_id) >= 6:
        result.course = COURSE_CODE_MAP.get(race_id[4:6])

    page_text = soup.get_text(" ", strip=True)

    sd_m = SURFACE_DIST_RE.search(page_text)
    if sd_m:
        result.surface = sd_m.group(1)
        result.distance = int(sd_m.group(2))

    weather_m = WEATHER_RE.search(page_text)
    if weather_m:
        result.weather = weather_m.group(1)

    # 旧形式（馬場:良）を優先し、なければ新形式（芝 : 良）
    track_m = _TRACK_OLD_RE.search(page_text) or _TRACK_NEW_RE.search(page_text)
    if track_m:
        result.track_condition = track_m.group(1)

    # ── レース名 & race_class ────────────────────────────────────────────────
    # db.netkeiba の現行形式: class="data_intro" 内の <h1> と class="smalltxt" を使用する。
    # 旧形式 (フィクスチャ等): class="RaceData02" / "RaceName" を使用する。
    data_intro = soup.find(class_="data_intro")
    if data_intro:
        # レース名: <h1> のテキスト（HTML コメントは get_text で自動的に除外される）
        h1 = data_intro.find("h1")
        if h1:
            result.name = h1.get_text(strip=True) or None

        # race_class: h1 テキスト → smalltxt の順で検索
        race_class: str | None = None

        if h1:
            h1_text = h1.get_text(strip=True)
            race_class = normalize_race_class(h1_text)

        if race_class is None:
            smalltxt = data_intro.find(class_="smalltxt")
            if smalltxt:
                st_text = smalltxt.get_text(strip=True)
                race_class = normalize_race_class(st_text)

        result.race_class = race_class
    else:
        # 旧形式へのフォールバック: RaceData02 の span 群 → RaceName
        race_data_02 = soup.find(class_="RaceData02")
        candidates: list[str] = []
        if race_data_02:
            candidates = [s.get_text(strip=True) for s in race_data_02.find_all("span")]
        race_name_el = soup.find(class_="RaceName")
        if race_name_el:
            candidates.append(race_name_el.get_text(" ", strip=True))
            if result.name is None:
                result.name = race_name_el.get_text(strip=True) or None

        for text in candidates:
            m = _GRADE_RE_LEGACY.search(text)
            if m:
                result.race_class = normalize_race_class(m.group(1))
                break


def _parse_entries(soup: BeautifulSoup, race_id: str, *, quiet: bool = False) -> list[ParsedEntry]:
    table = soup.find("table", class_=re.compile(r"race_table_01|RaceTable"))
    if table is None:
        # quiet=True は、結果ページの未掲載（db.netkeiba への未反映等）を想定する場合に指定する。
        # 直近のレース結果は掲載が遅れるため、そのたびに ERROR ログを出力しないようにする。
        if not quiet:
            logger.error("Race result table not found — netkeiba page structure may have changed")
        raise ParseError("Race result table not found")

    col = build_column_index(table, what="race result")

    return parse_entry_rows(
        table, col, lambda tds, c: _parse_entry_row(tds, race_id, c), what="race result"
    )


def _parse_entry_row(
    tds: list[Tag],
    race_id: str,
    col: dict[str, int],
) -> ParsedEntry | None:
    cell = RowCells(tds, col)

    horse_link = cell.link("馬名", 3)
    if horse_link is None:
        return None
    horse_id = extract_id_from_href(horse_link["href"], "horse")
    if horse_id is None:
        return None

    entry = ParsedEntry(race_id=race_id, horse_id=horse_id)
    entry.horse_name = name_from_link(horse_link)

    entry.finish_position = to_int(cell.text("着順", 0))
    entry.post_position = to_int(cell.text("馬番", 2))

    entry.sex, entry.age = parse_sex_age(cell.text("性齢", 4))

    entry.weight_carried = to_float(cell.text("斤量", 5))

    jockey_link = cell.link("騎手", 6)
    if jockey_link:
        entry.jockey_id = extract_id_from_href(jockey_link["href"], "jockey")
        entry.jockey_name = name_from_link(jockey_link)

    entry.finish_time = _parse_time_to_seconds(cell.text("タイム", 7))
    entry.margin = cell.text("着差", 8) or None

    hw_text = cell.text("馬体重")
    m = WEIGHT_RE.search(hw_text)
    if m:
        entry.horse_weight = int(m.group(1))
        entry.horse_weight_diff = int(m.group(2))

    entry.odds_win = to_float(cell.text("単勝"))
    entry.popularity = to_int(cell.text("人気"))

    trainer_link = cell.link("調教師")
    if trainer_link:
        entry.trainer_id = extract_id_from_href(trainer_link["href"], "trainer")
        entry.trainer_name = name_from_link(trainer_link)

    # 上り3F（<span>38.5</span> 等のテキストを float に変換）
    agari_raw = cell.text("上り")
    entry.agari_3f = to_float(agari_raw)

    # 通過（"2-2" 等の文字列をそのまま保存）
    passing_raw = cell.text("通過").strip()
    entry.passing = passing_raw or None

    return entry


def parse_race_result(html: str, race_id: str, *, quiet: bool = False) -> ParsedRaceResult:
    """Parse a race result page into ParsedRaceResult.

    Args:
        quiet: True の場合、結果テーブルがなくても ERROR ログを出力しない（未掲載が
            想定される場合に指定する。例外 ParseError は quiet=True でも送出する）。

    Raises:
        ParseError: If the results table is missing entirely.
    """
    soup = BeautifulSoup(html, "lxml")
    result = ParsedRaceResult(race_id=race_id)

    _parse_header(soup, result, race_id)
    result.entries = _parse_entries(soup, race_id, quiet=quiet)
    result.n_runners = len(result.entries)

    payout_win, payout_place = parse_payout(html)
    result.payout_win = payout_win
    result.payout_place = json.dumps(payout_place, ensure_ascii=False) if payout_place else None

    return result
