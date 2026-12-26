"""JRA-VAN のレコードを、予想と画面が読む ``keiba.db`` と ``odds.db`` に書き込む。

一括で取得したデータと、開催日の速報の両方に使う。渡した順に上書きするため、古いものから渡す。
速報で未発表の項目が、入っている値を消すことはない。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime
from itertools import islice

from sqlalchemy import Connection, Engine, bindparam, text

from db.jravan_records import (
    DELETED,
    OVERSEAS,
    announced,
    division,
    is_confirmed_odds,
    kind,
    parse_conditions,
    parse_entry,
    parse_horse,
    parse_odds,
    parse_payouts,
    parse_person,
    parse_race,
    parse_weights,
    race_date,
    race_id,
    race_payout_columns,
)
from db.odds_db import compress_odds

_BATCH = 5000
_ODDS_BATCH = 200


def _upsert(table: str, keys: tuple[str, ...], columns: tuple[str, ...]) -> str:
    names = (*keys, *columns)
    sets = ", ".join(f"{c} = COALESCE(excluded.{c}, {c})" for c in columns)
    return (
        f"INSERT INTO {table} ({', '.join(names)}) VALUES ({', '.join(':' + n for n in names)})"
        f" ON CONFLICT ({', '.join(keys)}) DO UPDATE SET {sets}"
    )


_RACE = text(_upsert("races", ("race_id",), (
    "date", "course", "surface", "distance", "weather", "track_condition", "race_class",
    "n_runners", "name", "post_time",
)))  # fmt: skip
_ENTRY = text(_upsert("entries", ("race_id", "horse_id"), (
    "post_position", "jockey_id", "trainer_id", "weight_carried", "age", "sex", "horse_weight",
    "horse_weight_diff", "odds_win", "popularity", "finish_position", "finish_time", "margin",
    "agari_3f", "passing",
)))  # fmt: skip
_HORSE = text(_upsert("horses", ("horse_id",), ("name", "sex", "birth_date", "sire", "dam")))
_HORSE_NAME = text(
    "INSERT INTO horses (horse_id, name, sex) VALUES (:horse_id, :horse_name, :sex)"
    " ON CONFLICT (horse_id) DO NOTHING"
)
_PAYOUT = text(
    "INSERT INTO payouts (race_id, bet_type, combo, amount, popularity)"
    " VALUES (:race_id, :bet_type, :combo, :amount, :popularity)"
)
# 確定オッズを、発走前の値で上書きしない
_ODDS = text(
    "INSERT INTO race_odds (race_id, bet_type, official_datetime, n_combos, data, fetched_at, is_confirmed)"
    " VALUES (:race_id, :bet_type, :at, :n, :data, :now, :confirmed)"
    " ON CONFLICT (race_id, bet_type) DO UPDATE SET official_datetime = excluded.official_datetime,"
    " n_combos = excluded.n_combos, data = excluded.data, fetched_at = excluded.fetched_at,"
    " is_confirmed = excluded.is_confirmed WHERE excluded.is_confirmed >= race_odds.is_confirmed"
)


def _chunks(records: Iterable[bytes], size: int) -> Iterator[list[bytes]]:
    it = iter(records)
    while chunk := list(islice(it, size)):
        yield chunk


def _person(table: str, *, full: bool) -> str:
    column = {"jockeys": "jockey_id", "trainers": "trainer_id"}[table]
    action = "UPDATE SET name = excluded.name" if full else "NOTHING"
    return f"INSERT INTO {table} ({column}, name) VALUES (:id, :name) ON CONFLICT ({column}) DO {action}"


def _known_races(con: Connection, ids: set[str]) -> set[str]:
    stmt = text("SELECT race_id FROM races WHERE race_id IN :ids").bindparams(bindparam("ids", expanding=True))
    return set(con.scalars(stmt, {"ids": list(ids)}))


def _import_races(con: Connection, records: list[bytes]) -> int:
    rows = []
    for r in records:
        if division(r) == OVERSEAS:
            continue
        if division(r) in DELETED:
            # 代替開催は同じ race_id で日付だけが変わる。中止になった日の分だけを消す
            key = {"race_id": race_id(r), "date": race_date(r)}
            rows = [x for x in rows if (x["race_id"], x["date"]) != (key["race_id"], key["date"])]
            con.execute(text(
                "DELETE FROM races WHERE race_id = :race_id AND date = :date"
                " AND race_id NOT IN (SELECT race_id FROM bet_records)"
            ), key)  # fmt: skip
            continue
        rows.append(parse_race(r))
    if rows:
        con.execute(_RACE, rows)
    return len(rows)


def _import_entries(con: Connection, records: list[bytes]) -> int:
    rows = [
        parse_entry(r) | {"date": race_date(r)}
        for r in records
        if division(r) not in DELETED and division(r) != OVERSEAS and r[30:40].strip(b"0")
    ]
    if not rows:
        return 0
    known = _known_races(con, {x["race_id"] for x in rows})
    rows = [x for x in rows if x["race_id"] in known]
    if not rows:
        return 0
    con.execute(_HORSE_NAME, rows)
    for table, column in (("jockeys", "jockey"), ("trainers", "trainer")):
        people = {x[f"{column}_id"]: x[f"{column}_name"] for x in rows if x[f"{column}_id"]}
        if people:
            con.execute(text(_person(table, full=False)), [{"id": i, "name": n} for i, n in people.items()])
    con.execute(_ENTRY, rows)
    return len(rows)


def _import_payouts(con: Connection, records: list[bytes]) -> int:
    races = {race_id(r): parse_payouts(r) for r in records if division(r) not in DELETED}
    known = _known_races(con, set(races))
    races = {k: v for k, v in races.items() if k in known and v}
    if not races:
        return 0
    con.execute(text("DELETE FROM payouts WHERE race_id = :id"), [{"id": i} for i in races])
    con.execute(_PAYOUT, [p for v in races.values() for p in v])
    con.execute(
        text("UPDATE races SET payout_win = :payout_win, payout_place = :payout_place WHERE race_id = :id"),
        [race_payout_columns(v) | {"id": i} for i, v in races.items()],
    )
    return len(races)


def _import_masters(con: Connection, kind_: str, records: list[bytes]) -> int:
    live = [r for r in records if division(r) != "0"]
    if not live:
        return 0
    if kind_ == "UM":
        con.execute(_HORSE, [parse_horse(r) for r in live])
    else:
        rows = [{"id": i, "name": n} for i, n in map(parse_person, live) if n]
        con.execute(text(_person("jockeys" if kind_ == "KS" else "trainers", full=True)), rows)
    return len(live)


def odds_rows(records: Iterable[bytes], now: str) -> list[dict]:
    """O1〜O6 を ``race_odds`` の行にする。"""
    rows = []
    for r in records:
        if division(r) in DELETED:
            continue
        for bet_type, combos in parse_odds(r).items():
            rows.append({
                "race_id": race_id(r), "bet_type": bet_type, "at": announced(r), "n": len(combos),
                "data": compress_odds(combos), "now": now, "confirmed": int(is_confirmed_odds(r)),
            })  # fmt: skip
    return rows


def write_odds(odds_engine: Engine, rows: list[dict]) -> None:
    if rows:
        with odds_engine.begin() as con:
            con.execute(_ODDS, rows)


def import_kind(engine: Engine, odds_engine: Engine, kind_: str, records: Iterable[bytes]) -> int:
    """同じ種別のレコードを書き込み、件数を返す。使わない種別は読み飛ばす。

    出走馬と払戻はレースへの参照を持つため、RA を先に渡す。
    """
    if kind_ in ("O1", "O2", "O3", "O4", "O5", "O6"):
        now, n = datetime.now(UTC).isoformat(timespec="seconds"), 0
        for chunk in _chunks(records, _ODDS_BATCH):
            rows = odds_rows(chunk, now)
            write_odds(odds_engine, rows)
            n += len(rows)
        return n
    handlers = {"RA": _import_races, "SE": _import_entries, "HR": _import_payouts}
    n = 0
    for chunk in _chunks(records, _BATCH):
        with engine.begin() as con:
            if kind_ in handlers:
                n += handlers[kind_](con, chunk)
            elif kind_ in ("UM", "KS", "CH"):
                n += _import_masters(con, kind_, chunk)
            else:
                return n
    return n


def import_live(engine: Engine, odds_engine: Engine, records: list[bytes]) -> Counter[str]:
    """速報のレコードをまとめて書き込む。種別が混ざっていてよい。"""
    counts: Counter[str] = Counter()
    for k in ("RA", "SE", "HR", "O1", "O2", "O3", "O4", "O5", "O6"):
        chunk = [r for r in records if kind(r) == k]
        if chunk:
            counts[k] += import_kind(engine, odds_engine, k, chunk)
    # 馬番の発表後に出走馬名表から外れた馬を消す。レース直後の速報 (3・4) は 3 着か 5 着までの馬だけ区分が変わり、
    # 全頭が揃っているとは限らないため、消す判断には使わない
    lineup: dict[str, set[str]] = {}
    early = {race_id(r) for r in records if kind(r) == "SE" and division(r) in "34"}
    for r in records:
        if kind(r) == "SE" and division(r) not in "019B" and race_id(r) not in early:
            lineup.setdefault(race_id(r), set()).add(r[30:40].decode("ascii"))
    with engine.begin() as con:
        for rid, horses in lineup.items():
            stored = set(con.scalars(text("SELECT horse_id FROM entries WHERE race_id = :r"), {"r": rid}))
            for horse in stored - horses:
                con.execute(text("DELETE FROM entries WHERE race_id = :r AND horse_id = :h"), {"r": rid, "h": horse})
                counts["removed"] += 1
    return counts


def import_announcements(engine: Engine, records: list[bytes]) -> None:
    """馬体重 (WH) と天候・馬場状態 (WE) を、結果がまだ出ていないレースに書き込む。"""
    weights = [w for r in records if kind(r) == "WH" for w in parse_weights(r)]
    conditions = sorted((parse_conditions(r) for r in records if kind(r) == "WE"), key=lambda c: c["at"])
    with engine.begin() as con:
        if weights:
            con.execute(
                text(
                    "UPDATE entries SET horse_weight = :body, horse_weight_diff = :diff"
                    " WHERE race_id = :race_id AND post_position = :no"
                ),
                weights,
            )
        if conditions:
            con.execute(
                text(
                    "UPDATE races SET weather = COALESCE(:weather, weather), track_condition ="
                    " COALESCE(CASE WHEN surface = 'ダ' THEN :dirt ELSE :turf END, track_condition)"
                    " WHERE date = :date AND course = :course AND payout_win IS NULL"
                ),
                conditions,
            )
