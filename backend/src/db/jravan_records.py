"""JV-Data のレコード (固定長、Shift_JIS) を、``keiba.db`` と ``odds.db`` の行に変換する。

位置は JV-Data 仕様書の表記に合わせて 1 から数える。値の表記は netkeiba から取り込んでいたときと
同じにする。学習・予測・画面を変えずに取得元だけを替えるためである。違いは次の 2 つ。

- 障害レースの ``surface`` は「障」とする (netkeiba の取り込みでは「芝」だった)
- 2018 年までの条件戦にもクラスを付ける (500 万下は 1 勝クラス。netkeiba の取り込みでは空だった)
"""

from __future__ import annotations

import json
import re
import unicodedata
from functools import lru_cache

from core.tracks import CENTRAL_COURSES, COURSE_CODE_MAP

DELETED = {"0", "9"}  # データ区分: 該当レコードの削除、レース中止
OVERSEAS = "B"

_GRADE = {"A": "G1", "B": "G2", "C": "G3", "F": "G1", "G": "G2", "H": "G3", "D": "重賞", "L": "Listed"}
_GRADE_LABEL = {"A": "GI", "B": "GII", "C": "GIII", "F": "GI", "G": "GII", "H": "GIII"}
_LONG_NAME = 12  # これより長い名前は、レコードにある 10 文字の略称を使う
_GOING = {"1": "良", "2": "稍重", "3": "重", "4": "不良"}
_WEATHER = {"1": "晴", "2": "曇", "3": "雨", "4": "小雨", "5": "雪", "6": "小雪"}
_SEX = {"1": "牡", "2": "牝", "3": "セ"}
_MARGIN = {"A": "アタマ", "D": "同着", "H": "ハナ", "K": "クビ", "T": "大", "Z": "10"}
_AGE_GROUP = {"11": "2歳", "12": "3歳", "13": "3歳以上", "14": "4歳以上", "18": "障害3歳以上", "19": "障害4歳以上"}
_WIN_CLASS_SINCE = "2019-06-01"  # 「500 万下」が「1 勝クラス」に変わった日
_LAST_COUNTED_AGE = 2000  # この年までの馬齢は数え年

# 券種, 位置, 繰り返し, 組番の桁数, 人気の桁数, 頭数, 区切り
_PAYOUTS = (
    ("単勝", 103, 3, 2, 2, 1, ""), ("複勝", 142, 5, 2, 2, 1, ""), ("枠連", 207, 3, 2, 2, 2, "-"),
    ("馬連", 246, 3, 4, 3, 2, "-"), ("ワイド", 294, 7, 4, 3, 2, "-"), ("馬単", 454, 6, 4, 3, 2, "→"),
    ("三連複", 550, 3, 6, 3, 3, "-"), ("三連単", 604, 6, 6, 4, 3, "→"),
)  # fmt: skip
# 券種, 位置, 繰り返し, 組番の桁数, オッズの桁数, オッズの数, 人気の桁数, 頭数, 区切り
_ODDS = {
    "O1": (("単勝", 44, 28, 2, 4, 1, 2, 1, ""), ("複勝", 268, 28, 2, 4, 2, 2, 1, ""),
           ("枠連", 604, 36, 2, 5, 1, 2, 2, "-")),
    "O2": (("馬連", 41, 153, 4, 6, 1, 3, 2, "-"),),
    "O3": (("ワイド", 41, 153, 4, 5, 2, 3, 2, "-"),),
    "O4": (("馬単", 41, 306, 4, 6, 1, 3, 2, "→"),),
    "O5": (("三連複", 41, 816, 6, 6, 1, 3, 3, "-"),),
    "O6": (("三連単", 41, 4896, 6, 7, 1, 4, 3, "→"),),
}  # fmt: skip


def _s(r: bytes, pos: int, size: int) -> str:
    return r[pos - 1 : pos - 1 + size].decode("cp932", "replace").strip(" \u3000")


def _n(r: bytes, pos: int, size: int) -> int | None:
    """正の整数。0 と数字以外 (未設定、取消) は None。"""
    v = r[pos - 1 : pos - 1 + size]
    return (int(v) or None) if v.isdigit() else None


def kind(r: bytes) -> str:
    return r[:2].decode("ascii")


def division(r: bytes) -> str:
    """データ区分。"""
    return chr(r[2])


def created(r: bytes) -> bytes:
    """データの作成年月日。同じレースのレコードが複数あれば、新しいものを使う。"""
    return r[3:11]


def race_date(r: bytes) -> str:
    return f"{_s(r, 12, 4)}-{_s(r, 16, 2)}-{_s(r, 18, 2)}"


def race_id(r: bytes) -> str:
    """12 桁の race_id。地方は回・日の代わりに月日を入れる (netkeiba と同じ形)。"""
    course = _s(r, 20, 2)
    middle = _s(r, 22, 4) if course in CENTRAL_COURSES else _s(r, 16, 4)
    return _s(r, 12, 4) + course + middle + _s(r, 26, 2)


def _race_class(r: bytes) -> str | None:
    grade = _GRADE.get(_s(r, 615, 1))
    if grade:
        return grade
    condition = _n(r, 635, 3)
    if condition is None:
        return None
    if condition == 701:
        return "新馬"
    if condition in (702, 703):
        return "未勝利"
    if condition == 999:
        return "OP"
    # 収得賞金の上限 (100 万円単位)。2019 年にクラスの名前だけが変わった
    return "1勝クラス" if condition <= 5 else "2勝クラス" if condition <= 10 else "3勝クラス"


def _surface(track: int) -> str:
    return "障" if track >= 51 else "ダ" if 23 <= track <= 29 else "芝"


def _race_name(r: bytes, race_class: str | None) -> str | None:
    """画面は名前の末尾の括弧から格を読むため、netkeiba と同じ形 (第 91 回東京優駿(GI)) にする。"""
    name = _s(r, 33, 60)
    if not name:
        condition = _n(r, 635, 3) or 0
        label = "オープン" if race_class == "OP" else race_class or ""
        if condition < 100 and race_date(r) < _WIN_CLASS_SINCE and label:
            label = f"{condition * 100}万下"
        return f"{_AGE_GROUP.get(_s(r, 617, 2), '')}{label}" or None
    local = _s(r, 20, 2) not in CENTRAL_COURSES
    if local:
        name = re.sub(r"[（(]中央交流[）)].*$", "", name)
    elif len(name) > _LONG_NAME:
        name = _s(r, 573, 20) or name
    name = unicodedata.normalize("NFKC", name)
    grade = _s(r, 615, 1)
    if grade and grade in _GRADE_LABEL:
        label = ("Jpn" if local else "J" if grade in "FGH" else "") + _GRADE_LABEL[grade]
        label = label.replace("JpnG", "Jpn")
        number = _n(r, 612, 3)
        return f"第{number}回{name}({label})" if number else f"{name}({label})"
    suffix = {"Listed": "L", "OP": "OP", "1勝クラス": "1勝", "2勝クラス": "2勝", "3勝クラス": "3勝"}
    return f"{name}({suffix[race_class]})" if race_class in suffix else name


def parse_race(r: bytes) -> dict:
    """RA。まだ発表されていない項目は None。"""
    track = _n(r, 706, 2) or 0
    surface = _surface(track)
    # 障害は芝とダートの両方を走ることがある。芝の状態を優先する
    codes = [_s(r, 890, 1)] if surface == "ダ" else [_s(r, 889, 1), _s(r, 890, 1)]
    race_class = _race_class(r)
    post, date = _s(r, 874, 4), race_date(r)
    course = _s(r, 20, 2)
    return {
        "race_id": race_id(r),
        "date": date,
        "course": COURSE_CODE_MAP.get(course, course),
        "surface": surface,
        "distance": _n(r, 698, 4) or 0,
        "weather": _WEATHER.get(_s(r, 888, 1)),
        "track_condition": next((_GOING[c] for c in codes if c in _GOING), None),
        "race_class": race_class,
        "n_runners": _n(r, 882, 2),  # 取消・除外を含む
        "name": _race_name(r, race_class),
        "post_time": f"{date}T{post[:2]}:{post[2:]}:00+09:00" if post.strip("0") else None,
    }


def margin(code: str) -> str | None:
    """着差コード (3 文字)。1 バイト目が馬身の整数部、残りが分子と分母。"""
    if not code.strip():
        return None
    if code[0] in _MARGIN:
        return _MARGIN[code[0]]
    whole, fraction = code[0].strip(), code[1:].strip()
    return ".".join(x for x in (whole, f"{fraction[0]}/{fraction[1]}" if len(fraction) == 2 else "") if x)


def _weight_diff(r: bytes, sign: int, value: int) -> int | None:
    v = r[value - 1 : value + 2]
    if v == b"999":
        return None
    if not v.isdigit():
        return 0  # 初出走
    return -int(v) if r[sign - 1 : sign] == b"-" else int(v)


def parse_entry(r: bytes) -> dict:
    """SE。取消・除外と、まだ発表されていない項目は None。"""
    year = int(_s(r, 12, 4))
    age = _n(r, 83, 2)
    time = _s(r, 339, 4)
    body = _n(r, 325, 3)
    last3f = _n(r, 391, 3)
    corners = [n for p in (352, 354, 356, 358) if (n := _n(r, p, 2))]
    raw_margin = r[342:345].decode("ascii", "replace")
    jockey, trainer = _s(r, 297, 5), _s(r, 86, 5)
    return {
        "race_id": race_id(r),
        "horse_id": _s(r, 31, 10),
        "post_position": _n(r, 29, 2),
        "jockey_id": jockey if jockey.strip("0") else None,
        "trainer_id": trainer if trainer.strip("0") else None,
        "weight_carried": (_n(r, 289, 3) or 0) / 10 or None,
        "age": age - 1 if age and year <= _LAST_COUNTED_AGE else age,
        "sex": _SEX.get(_s(r, 79, 1)),
        "horse_weight": None if body == 999 else body,
        "horse_weight_diff": _weight_diff(r, 328, 329) if body not in (None, 999) else None,
        "odds_win": (_n(r, 360, 4) or 0) / 10 or None,
        "popularity": _n(r, 364, 2),
        "finish_position": _n(r, 335, 2),
        "finish_time": round(int(time[0]) * 60 + int(time[1:]) / 10, 1) if time.strip("0") else None,
        "margin": margin(raw_margin),
        "agari_3f": None if last3f in (None, 999) else last3f / 10,
        "passing": "-".join(map(str, corners)) or None,
        "horse_name": _s(r, 41, 36),
        "jockey_name": _s(r, 307, 8),
        "trainer_name": _s(r, 91, 8),
    }


@lru_cache(maxsize=16_384)  # 三連単は 1 レースで 4,896 通りあり、同じ組が何万回も出てくる
def parse_schedule(r: bytes) -> dict | None:
    """開催日程 (YS)。1 件は 1 日 1 場で、重賞を 3 つまで持つ。中止と削除は None。"""
    course = _s(r, 20, 2)
    if division(r) in "09" or course not in CENTRAL_COURSES:
        return None
    graded = []
    for i in range(3):
        at = 27 + 118 * i
        name, grade = unicodedata.normalize("NFKC", _s(r, at + 4, 60)), _s(r, at + 105, 1)
        if name and grade in _GRADE_LABEL:
            graded.append({"name": name, "grade": ("J" if grade in "FGH" else "") + _GRADE_LABEL[grade]})
    return {"date": race_date(r), "course": COURSE_CODE_MAP.get(course, course), "graded": graded}


def _combo(v: bytes, runners: int, separator: str) -> str:
    size = len(v) // runners
    return separator.join(str(int(v[i * size : (i + 1) * size])) for i in range(runners))


def parse_payouts(r: bytes) -> list[dict]:
    """HR。同着の分も含むすべての払戻。"""
    out = []
    rid = race_id(r)
    for bet_type, pos, repeat, width, rank, runners, separator in _PAYOUTS:
        step = width + 9 + rank
        for i in range(repeat):
            at = pos - 1 + i * step
            combo, amount = r[at : at + width], r[at + width : at + width + 9]
            if not combo.isdigit() or not int(combo) or not amount.isdigit() or not int(amount):
                continue
            popularity = r[at + width + 9 : at + step]
            out.append({
                "race_id": rid,
                "bet_type": bet_type,
                "combo": _combo(combo, runners, separator),
                "amount": int(amount),
                "popularity": (int(popularity) or None) if popularity.isdigit() else None,
            })
    return out


def race_payout_columns(payouts: list[dict]) -> dict:
    """``races`` に持たせている単勝と複勝の払戻。"""
    win = [p["amount"] for p in payouts if p["bet_type"] == "単勝"]
    place = [p["amount"] for p in payouts if p["bet_type"] == "複勝"]
    return {
        "payout_win": win[0] if win else None,
        "payout_place": json.dumps({str(i): a for i, a in enumerate(place, 1)}) if place else None,
    }


def parse_odds(r: bytes) -> dict[str, dict[str, list[float | int]]]:
    """O1〜O6 を ``{券種: {組: [下限, 上限, 人気]}}`` にする。取消と無投票の組は含まない。"""
    out = {}
    for bet_type, pos, repeat, width, digits, values, rank, runners, separator in _ODDS[kind(r)]:
        step = width + digits * values + rank
        combos: dict[str, list[float | int]] = {}
        for i in range(repeat):
            at = pos - 1 + i * step
            low = r[at + width : at + width + digits]
            if not low.isdigit() or not int(low):
                continue
            high = r[at + width + digits : at + width + 2 * digits] if values == 2 else b"0"
            popularity = r[at + step - rank : at + step]
            combos[_combo(r[at : at + width], runners, separator)] = [
                int(low) / 10,
                int(high) / 10 if high.isdigit() else 0.0,
                int(popularity) if popularity.isdigit() else 0,
            ]
        if combos:
            out[bet_type] = combos
    return out


def is_confirmed_odds(r: bytes) -> bool:
    return division(r) in "45"


def announced(r: bytes) -> str | None:
    """オッズの発表時刻 (日本時間)。確定オッズには付いていない。"""
    stamp = _s(r, 28, 8)
    if not stamp.isdigit() or not int(stamp):
        return None
    # 年始の開催は、前年末に発売された分を含む
    year = int(_s(r, 12, 4)) - (stamp[:4] > _s(r, 16, 4))
    return f"{year}-{stamp[:2]}-{stamp[2:4]} {stamp[4:6]}:{stamp[6:]}:00"


def parse_horse(r: bytes) -> dict:
    """UM。父と母は名前で持つ。"""
    birth = _s(r, 39, 8)
    return {
        "horse_id": _s(r, 12, 10),
        "name": _s(r, 47, 36) or None,
        "sex": _SEX.get(_s(r, 201, 1)),
        "birth_date": f"{birth[:4]}-{birth[4:6]}-{birth[6:]}" if birth.strip("0") else None,
        "sire": _s(r, 215, 36) or None,
        "dam": _s(r, 261, 36) or None,
    }


def parse_person(r: bytes) -> tuple[str, str]:
    """KS (騎手) と CH (調教師) の (番号, 名前)。"""
    return _s(r, 12, 5), _s(r, 42, 34).replace("\u3000", "")


def parse_weights(r: bytes) -> list[dict]:
    """WH (馬体重の発表)。計量不能は None。"""
    out = []
    for i in range(18):
        at = 36 + i * 45
        no, body = _n(r, at, 2), _n(r, at + 38, 3)
        if no and body not in (None, 999):
            out.append({
                "race_id": race_id(r), "no": no, "body": body, "diff": _weight_diff(r, at + 41, at + 42),
            })  # fmt: skip
    return out


def parse_conditions(r: bytes) -> dict:
    """WE (天候・馬場状態の発表)。その日の競馬場ごとの値で、発表されていない項目は None。"""
    return {
        "date": race_date(r),
        "course": COURSE_CODE_MAP.get(_s(r, 20, 2), ""),
        "at": _s(r, 26, 8),
        "weather": _WEATHER.get(_s(r, 35, 1)),
        "turf": _GOING.get(_s(r, 36, 1)),
        "dirt": _GOING.get(_s(r, 37, 1)),
    }
