"""parsers モジュールで共有する正規表現・定数・ヘルパ関数。

race_result.py と shutuba.py で同じパターンを重複して実装しないよう、ここに集約する。
"""

from __future__ import annotations

import contextlib
import re

from bs4 import Tag

from core.logging import get_logger

logger = get_logger(__name__)

# ── 共通正規表現 ──────────────────────────────────────────────────────────────

# 馬体重 "484 (0)" / "478 (+2)" / "494(-2)" — race.netkeiba は括弧の前にスペースが
# あり、db.netkeiba にはないため、\s* で両方に対応する。
WEIGHT_RE = re.compile(r"(\d+)\s*\(([+-]?\d+)\)")

# レースヘッダ "ダ右1200m / 天候:晴 / 馬場:良" — surface 直後にコース形状が
# 続く。コース略号は db: "芝/ダ/障", race: 同等。
#
# コース形状は 1 文字とは限らない。実データにある表記:
#   "ダ右1200m"        通常のコース
#   "芝直線1000m"      新潟の直線 (「直線」は 2 文字)
#   "障芝 外-内2850m"  障害の襷コース (外回り → 内回り)
#   "障芝 ダート3000m" 障害で芝とダートの両方を走るコース
#   "芝右 内2周3600m"  中山のステイヤーズS (コースを 2 周する)
# 以前は `[右左]?[内外]?` の 2 文字までしか許容せず、この 2 つは**解析に失敗し、
# surface='' / distance=0 のまま保存されていた** (964 レース)。
# 現在は形状に使われる文字を列挙し、間の空白や区切りも含めて読み飛ばす。
#
# 障害は "障芝" のように surface が後ろに付くため、`障` では距離まで届かず、
# 続く `芝` / `ダ` から改めてマッチする (障害でも芝 / ダートが記録される)。
# 芝とダートの両方を走る障害コース ("障芝 ダート3000m") は、先に現れる芝を採用する。
# DB に「芝とダート」の区分がなく、他の障害レースも 障芝 → 芝 で登録しているため。
# `障` の後ろに 芝 / ダ が続くときは、後ろの語を surface として抽出する (負の先読み)。
# 「障芝 ダート3000m」を 障 として抽出すると、既存の障害レース (障芝 → 芝) と
# 区分が食い違い、特徴量の surface に未知の水準が増えてしまう。
SURFACE_DIST_RE = re.compile(
    r"(芝|ダ|障(?!\s*[芝ダ]))"
    r"(?:\s*[右左直線内外襷回りコース・\-−ー]|\s*ダート|\s*芝|\s*\d+周)*"
    r"\s*(\d{3,4})\s*m"
)

# 天候表記 "天候:晴" / "天候 ： 雨"
WEATHER_RE = re.compile(r"天候\s*[:：]\s*([^\s/]+)")

# 馬場状態 "馬場:良" / "馬場 ： 稍重" — 開催当日に公表される（開催前はない場合もある）。
# 長い表記 (稍重/不良) を短い表記 (良/重) より先に並べ、誤マッチを防ぐ。
TRACK_CONDITION_RE = re.compile(r"馬場\s*[:：]\s*(稍重|不良|良|重)")

# JRA トラックコード（race_id の 5-6 桁目）→ コース名
COURSE_CODE_MAP: dict[str, str] = {
    "01": "札幌", "02": "函館", "03": "福島", "04": "新潟", "05": "東京",
    "06": "中山", "07": "中京", "08": "京都", "09": "阪神", "10": "小倉",
}

# ── レースクラス正規化 ────────────────────────────────────────────────────────

# 英字表記のローマ数字 (GIII) / Unicode のローマ数字 (GⅢ) / 半角数字 (G3) に対応する。
# 順序が重要: GⅢ/GIII/G3 → GⅡ/GII/G2 → GⅠ/G1 と、長い接頭辞から評価する。
# GI(?![IV]) は、"GII"/"GIII" の先頭部分に誤マッチしないための否定先読み。
_CLASS_NORM_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"GⅢ|GIII|G3"), "G3"),
    (re.compile(r"GⅡ|GII|G2"), "G2"),
    (re.compile(r"GⅠ|G1|GI(?![IV])"), "G1"),
    (re.compile(r"Listed|\(L\)"), "Listed"),
    (re.compile(r"重賞"), "重賞"),
    (re.compile(r"未勝利"), "未勝利"),
    (re.compile(r"新馬"), "新馬"),
    (re.compile(r"1勝クラス"), "1勝クラス"),
    (re.compile(r"2勝クラス"), "2勝クラス"),
    (re.compile(r"3勝クラス"), "3勝クラス"),
    (re.compile(r"オープン|\bOP\b"), "OP"),
]


def normalize_race_class(raw: str) -> str | None:
    """生のテキストから、正規化したレースクラスのラベルを返す。

    優先順位の高いルールから評価するため、たとえば "G1" は "重賞" より優先される。
    いずれのルールにもマッチしなければ None を返す。
    """
    for pattern, label in _CLASS_NORM_RULES:
        if pattern.search(raw):
            return label
    return None


# ── netkeiba 内部リンクからの ID 抽出 ──────────────────────────────────────────

def extract_id_from_href(href: str, kind: str) -> str | None:
    """netkeiba 内部リンクの URL から、馬・騎手・調教師の ID を取り出す。

    対応形式:
      - /horse/<id>/                     (馬)
      - /jockey/result/recent/<id>/      (騎手)
      - /trainer/result/recent/<id>/     (調教師)

    `/<kind>/` の後ろにある最初の英数字 ID を返す（途中に result/recent/ 等の
    パスがあれば読み飛ばす）。マッチしなければ None。
    """
    m = re.search(rf"/{kind}/(?:[a-z_]+/)*([0-9a-zA-Z]+)", href)
    return m.group(1) if m else None


# ── 出走表の 1 行の解析 ────────────────────────────────────────────────────────
#
# 結果ページ (race_result.py) と出馬表 (shutuba.py) は、テーブルの列名も行の構造も
# ほぼ同じである。以前は同じヘルパを 2 つの関数の中に重複して実装していた (34 行が
# 完全に一致)。netkeiba の表構造が変われば両方を同時に直すことになるため、
# ここに一本化する。

def build_column_index(table: Tag, *, what: str) -> dict[str, int]:
    """ヘッダ行から {列名: 列番号} を作成する。

    <thead> がなく、最初の <tr> の <th> が列名になっているページが多いため、両方を確認する。
    列名を一つも取得できなければ空 dict を返す。その場合、呼び出し側は位置
    (fallback_idx) でセルを取得するため、警告ログのみ出力して処理を続ける。
    """
    headers: list[str] = []
    thead = table.find("thead")
    if thead:
        headers = [th.get_text(strip=True) for th in thead.find_all("th")]
    if not headers:
        first_tr = table.find("tr")
        if first_tr:
            headers = [th.get_text(strip=True) for th in first_tr.find_all("th")]

    col = {name: idx for idx, name in enumerate(headers)}
    if not col:
        logger.warning("No %s table headers found; falling back to fixed column positions", what)
    return col


class RowCells:
    """1 行の <td> を列名で取得する。列名がなければ位置で取得する。

    netkeiba はページによって列名が異なり、合成フィクスチャでは列名がないことも
    ある。そのため、列名と位置の両方で取得できるようにしている。
    """

    def __init__(self, tds: list[Tag], col: dict[str, int]) -> None:
        self._tds = tds
        self._col = col

    def _index(self, name: str, fallback_idx: int | None) -> int | None:
        idx = self._col.get(name, fallback_idx)
        if idx is None or idx >= len(self._tds):
            return None
        return idx

    def text(self, name: str, fallback_idx: int | None = None) -> str:
        idx = self._index(name, fallback_idx)
        return "" if idx is None else self._tds[idx].get_text(strip=True)

    def link(self, name: str, fallback_idx: int | None = None) -> Tag | None:
        idx = self._index(name, fallback_idx)
        return None if idx is None else self._tds[idx].find("a", href=True)


def to_int(text: str) -> int | None:
    """数字なら int を返す。空欄や "**" (発走前の人気) などは None。"""
    try:
        return int(text)
    except (ValueError, TypeError):
        return None


def to_float(text: str) -> float | None:
    """数字なら float を返す。空欄や "---.-" (発走前のオッズ) などは None。"""
    try:
        return float(text)
    except (ValueError, TypeError):
        return None


def name_from_link(tag: Tag | None) -> str | None:
    """<a> の title 属性か表示文字列から名前を取得する。全角/半角スペースは取り除く。"""
    if tag is None:
        return None
    raw = tag.get("title") or tag.get_text(strip=True)
    if not raw:
        return None
    cleaned = raw.strip().replace("　", "").replace(" ", "")
    return cleaned or None


def parse_sex_age(text: str) -> tuple[str | None, int | None]:
    """"牡3" のような性齢を (性, 齢) に分ける。解析できない部分は None。"""
    if not text:
        return None, None
    sex = text[0] if text[0] in ("牡", "牝", "セ") else None
    age: int | None = None
    with contextlib.suppress(ValueError, IndexError):
        age = int(text[1:])
    return sex, age


def parse_entry_rows(table: Tag, col: dict[str, int], parse_row, *, what: str) -> list:
    """テーブルのデータ行を 1 行ずつ `parse_row(tds, col)` で解析し、結果をリストで返す。

    ヘッダ行 (<th> を含む) と、<td> が 5 個未満の装飾用の行は読み飛ばす。netkeiba の
    表には、取消馬や注記など構造の異なる行がしばしば含まれる。1 行の解析に失敗しても
    レース全体を破棄しないよう、例外は捕捉して警告ログに記録する。

    結果ページと出馬表の走査処理が同じだったため、一つにまとめた。異なるのは
    行の解析方法 (parse_row) のみ。
    """
    entries = []
    for tr in table.find_all("tr"):
        if tr.find("th"):  # ヘッダ行
            continue
        tds = tr.find_all("td")
        if len(tds) < 5:
            continue
        try:
            entry = parse_row(tds, col)
        except Exception as exc:  # noqa: BLE001 — 1 行の失敗でレースを捨てない
            logger.warning("Failed to parse %s entry row: %s", what, exc)
            continue
        if entry is not None:
            entries.append(entry)
    return entries
