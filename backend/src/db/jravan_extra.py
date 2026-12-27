"""netkeiba には無かった JRA-VAN の情報を、集計しやすい表にした ``data/jravan/extra.db``。

予想の特徴量に使う (``ai/edge/extra.py``)。調教、血統の番号、ラップ、賞金、馬主、JRA-VAN の予想 (データマイニング) などを持つ。ここに無い項目
(票数、着度数、WIN5 など) も、受け取ったままの形で ``data/jravan_raw.db`` に残っている。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterable
from itertools import islice
from pathlib import Path

from db.jravan_records import DELETED, _n, _s, division, kind, race_id

_BATCH = 20_000

# 表の名前 → (列の定義, 主キー)
TABLES: dict[str, tuple[str, str]] = {
    # 坂路 (HC) とウッドチップ (WC) の調教。タイムは 0.1 秒単位で、t4 はゴールまでの 4 ハロンの合計
    "workouts": (
        "horse_id TEXT, date TEXT, time TEXT, kind TEXT, center INTEGER, course INTEGER, turn INTEGER,"
        " t10 INTEGER, t9 INTEGER, t8 INTEGER, t7 INTEGER, t6 INTEGER, t5 INTEGER, t4 INTEGER, t3 INTEGER,"
        " t2 INTEGER, t1 INTEGER",
        "date, time, horse_id, kind",  # 取得する順に合わせる。馬を先頭にすると一括の書き込みが遅い
    ),
    "race_details": (
        "race_id TEXT, grade TEXT, age_code TEXT, symbol_code TEXT, weight_code TEXT, condition_code INTEGER,"
        " track_code INTEGER, course_section TEXT, prize1 INTEGER, prize2 INTEGER, prize3 INTEGER,"
        " prize4 INTEGER, prize5 INTEGER, registered INTEGER, started INTEGER, finished INTEGER, laps TEXT,"
        " first3f INTEGER, first4f INTEGER, last3f INTEGER, last4f INTEGER, corners TEXT, record_code TEXT",
        "race_id",
    ),
    "entry_details": (
        "race_id TEXT, horse_id TEXT, no INTEGER, bracket INTEGER, symbol_code TEXT, coat_code TEXT,"
        " belongs TEXT, owner_code TEXT, owner TEXT, blinker INTEGER, apprentice TEXT, abnormal INTEGER,"
        " order_at_line INTEGER, corner1 INTEGER, corner2 INTEGER, corner3 INTEGER, corner4 INTEGER,"
        " prize INTEGER, bonus INTEGER, last4f INTEGER, time_diff INTEGER, style INTEGER",
        "race_id, horse_id",
    ),
    # 3 代血統。番号は繁殖登録番号で、並びは父、母、父父、父母、母父、母母、父父父、… 母母母
    "pedigrees": (
        "horse_id TEXT, " + ", ".join(f"a{i} TEXT, a{i}_name TEXT" for i in range(1, 15))
        + ", breeder_code TEXT, breeder TEXT, region TEXT, owner_code TEXT",
        "horse_id",
    ),
    # 繁殖馬の番号から血統登録番号と父母を辿る
    "breeding": (
        "breeding_id TEXT, horse_id TEXT, name TEXT, born INTEGER, sex TEXT, sire_id TEXT, dam_id TEXT",
        "breeding_id",
    ),
    "sales": (
        "horse_id TEXT, market TEXT, name TEXT, start_date TEXT, age INTEGER, price INTEGER",
        "horse_id, market, start_date",
    ),
    # JRA-VAN の予想。time はタイム型の予想走破タイム (0.01 秒単位)、score は対戦型 (0.1 点単位)
    "mining_time": (
        "race_id TEXT, no INTEGER, division TEXT, time INTEGER, error_plus INTEGER, error_minus INTEGER",
        "race_id, no",
    ),
    "mining_score": ("race_id TEXT, no INTEGER, division TEXT, score INTEGER", "race_id, no"),
}


def _slope(r: bytes) -> list[tuple]:
    return [(
        _s(r, 25, 10), _s(r, 13, 8), _s(r, 21, 4), "坂路", int(_s(r, 12, 1)), None, None,
        *(None,) * 6, _n(r, 35, 4), _n(r, 42, 4), _n(r, 49, 4), _n(r, 56, 3),
    )]  # fmt: skip


def _wood(r: bytes) -> list[tuple]:
    return [(
        _s(r, 25, 10), _s(r, 13, 8), _s(r, 21, 4), "ウッド", int(_s(r, 12, 1)), _digit(r, 35), _digit(r, 36),
        *(_n(r, p, 4) for p in range(38, 95, 7)), _n(r, 101, 3),
    )]  # fmt: skip


def _digit(r: bytes, pos: int) -> int | None:
    v = r[pos - 1 : pos]
    return int(v) if v.isdigit() else None


def _race(r: bytes) -> list[tuple]:
    laps = [_n(r, 891 + i * 3, 3) for i in range(25)]
    corners = "\n".join(x for i in range(4) if (x := _s(r, 982 + i * 72, 72)).strip("0 "))
    return [(
        race_id(r), _s(r, 615, 1), _s(r, 617, 2), _s(r, 619, 3), _s(r, 622, 1), _n(r, 635, 3),
        _n(r, 706, 2), _s(r, 710, 2), *(_n(r, 714 + i * 8, 8) for i in range(5)),
        _n(r, 882, 2), _n(r, 884, 2), _n(r, 886, 2), ",".join(str(x) for x in laps if x) or None,
        _n(r, 970, 3), _n(r, 973, 3), _n(r, 976, 3), _n(r, 979, 3), corners or None, _s(r, 1270, 1),
    )]  # fmt: skip


def _entry(r: bytes) -> list[tuple]:
    diff = r[531:535]
    return [(
        race_id(r), _s(r, 31, 10), _n(r, 29, 2), _n(r, 28, 1), _s(r, 77, 2), _s(r, 81, 2), _s(r, 85, 1),
        _s(r, 99, 6), _s(r, 105, 64), _digit(r, 295), _s(r, 323, 1), _digit(r, 332), _n(r, 333, 2),
        *(_n(r, p, 2) for p in (352, 354, 356, 358)), _n(r, 366, 8), _n(r, 374, 8), _n(r, 388, 3),
        int(diff) if diff[1:].isdigit() and diff[1:] != b"999" and diff[:1] in b"+-" else None,
        _n(r, 553, 1),
    )]  # fmt: skip


def _pedigree(r: bytes) -> list[tuple]:
    line = [x for i in range(14) for x in (_s(r, 205 + i * 46, 10), _s(r, 215 + i * 46, 36))]
    return [(_s(r, 12, 10), *line, _s(r, 883, 8), _s(r, 891, 72), _s(r, 963, 20), _s(r, 983, 6))]


def _breeding(r: bytes) -> list[tuple]:
    return [(
        _s(r, 12, 10), _s(r, 30, 10), _s(r, 41, 36), _n(r, 197, 4), _s(r, 201, 1), _s(r, 230, 10), _s(r, 240, 10),
    )]  # fmt: skip


def _sale(r: bytes) -> list[tuple]:
    return [(_s(r, 12, 10), _s(r, 46, 6), _s(r, 92, 80), _s(r, 172, 8), _n(r, 188, 1), _n(r, 189, 10))]


def _mining_time(r: bytes) -> list[tuple]:
    rows = []
    for i in range(18):
        at = 32 + i * 15
        t = r[at + 1 : at + 6]
        if (no := _n(r, at, 2)) and t.isdigit() and int(t):
            time = int(t[:1]) * 6000 + int(t[1:])
            rows.append((race_id(r), no, division(r), time, _n(r, at + 7, 4), _n(r, at + 11, 4)))
    return rows


def _mining_score(r: bytes) -> list[tuple]:
    rows = []
    for i in range(18):
        at = 32 + i * 6
        score = r[at + 1 : at + 5]
        if (no := _n(r, at, 2)) and score.isdigit():
            rows.append((race_id(r), no, division(r), int(score)))
    return rows


PARSERS: dict[str, tuple[str, Callable[[bytes], list[tuple]]]] = {
    "HC": ("workouts", _slope),
    "WC": ("workouts", _wood),
    "RA": ("race_details", _race),
    "SE": ("entry_details", _entry),
    "UM": ("pedigrees", _pedigree),
    "HN": ("breeding", _breeding),
    "HS": ("sales", _sale),
    "DM": ("mining_time", _mining_time),
    "TM": ("mining_score", _mining_score),
}


def connect(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(path, timeout=60)
    con.execute("PRAGMA journal_mode=TRUNCATE")
    con.execute("PRAGMA synchronous=NORMAL")
    for name, (columns, key) in TABLES.items():
        con.execute(f"CREATE TABLE IF NOT EXISTS {name} ({columns}, PRIMARY KEY ({key})) WITHOUT ROWID")
    return con


def create_indexes(con: sqlite3.Connection) -> None:
    """一括で書き込んだあとに作る。"""
    con.execute("CREATE INDEX IF NOT EXISTS ix_workouts_horse ON workouts (horse_id, date)")
    con.execute("CREATE INDEX IF NOT EXISTS ix_entry_details_horse ON entry_details (horse_id)")


def store(con: sqlite3.Connection, records: Iterable[bytes]) -> int:
    """同じ種別のレコードを書き込み、行数を返す。古いものから渡す。"""
    it, total = iter(records), 0
    while chunk := list(islice(it, _BATCH)):
        table, parse = PARSERS[kind(chunk[0])]
        # 馬の情報の 9 は登録抹消で、削除ではない。捨てると、のちに引退した馬だけが欠けて結果が漏れる
        deleted = {"0"} if kind(chunk[0]) == "UM" else DELETED
        rows = [row for r in chunk if division(r) not in deleted for row in parse(r)]
        if rows:
            with con:
                con.executemany(f"INSERT OR REPLACE INTO {table} VALUES ({','.join('?' * len(rows[0]))})", rows)
        total += len(rows)
    return total
