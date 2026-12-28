"""JRA-VAN のレコードから keiba.db・odds.db を作る処理と、開催日の更新。レコードは仕様書の位置に値を置いて作る。"""

from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
import time
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import select, text

from core.paths import jravan_dir
from db import jravan_extra
from db.base import Base
from db.jravan_db import live_series, make_jravan_engine, series_records
from db.jravan_import import import_announcements, import_kind, import_live
from db.jravan_raw_db import make_raw_engine, save_file
from db.jravan_records import (
    margin,
    parse_entry,
    parse_odds,
    parse_payouts,
    parse_race,
    race_id,
)
from db.models.bet_record import BetRecord
from db.models.entry import Entry
from db.models.payout import Payout
from db.models.race import Race
from db.odds_db import RaceOdds, decompress_odds, init_odds_db, make_odds_engine, odds_session_scope
from db.session import make_engine, session_scope
from jobs import build_jravan_db as build
from jobs import jravan_raceday as raceday
from jobs import jravan_update
from scraper.jvlink import ALL_ODDS, WIN_PLACE, JVLink, race_key
from tests.test_jravan import FakeCom
from tests.test_jravan_history import FakeCom as StoredCom

DAY = "2026-12-20"
RID = "202606050811"
KEY = "2026122006050811"
POST = datetime(2026, 12, 20, 15, 40)


def rec(kind: str, division: str, size: int, fields: dict[int, str], key: str = KEY, made: str = "20261220") -> bytes:
    out = bytearray(b" " * (size - 2) + b"\r\n")
    for pos, value in {1: kind + division + made + key, **fields}.items():
        raw = value.encode("cp932")
        out[pos - 1 : pos - 1 + len(raw)] = raw
    assert len(out) == size
    return bytes(out)


def ra(division: str = "7", key: str = KEY, made: str = "20261220", **fields: str) -> bytes:
    base = {33: "有馬記念", 612: "071", 615: "A", 617: "13", 635: "999", 698: "2500", 706: "17",
            874: "1540", 882: "16", 884: "15", 888: "121"}  # fmt: skip
    return rec("RA", division, 1272, base | {int(k[1:]): v for k, v in fields.items()}, key, made)


def se(horse: str, no: str, finish: str = "00", division: str = "7", key: str = KEY, **fields: str) -> bytes:
    base = {29: no, 31: horse, 41: "テスト", 79: "1", 83: "05", 86: "01073", 91: "調教師", 289: "580",
            297: "00660", 307: "騎手", 325: "480+004", 335: finish, 339: "2321", 343: " 12", 352: "01020304",
            360: "0025", 364: "01", 391: "345"}  # fmt: skip
    return rec("SE", division, 555, base | {int(k[1:]): v for k, v in fields.items()}, key)


def hr(key: str = KEY) -> bytes:
    return rec("HR", "7", 719, {
        103: "03" + "000000250" + "01", 142: "03" + "000000110" + "01", 155: "05" + "000000180" + "03",
        454: "0305" + "000001230" + "004", 604: "030501" + "000009870" + "0021",
    }, key)  # fmt: skip


def o1(division: str = "1", win: str = "0025", stamp: str = "12201230") -> bytes:
    return rec("O1", division, 962, {
        28: stamp, 44: "01" + win + "01" + "02----  " + "03000003", 268: "01" + "00110015" + "01",
        604: "12" + "00350" + "02",
    })  # fmt: skip


@pytest.fixture
def dbs(tmp_path):
    engine, odds = make_engine(tmp_path / "keiba.db"), make_odds_engine(tmp_path / "odds.db")
    Base.metadata.create_all(engine)
    init_odds_db(odds)
    jravan_dir().mkdir(parents=True)
    return engine, odds


def test_race_matches_the_notation_of_the_existing_database():
    r = parse_race(ra())
    assert r == {
        "race_id": RID, "date": DAY, "course": "中山", "surface": "芝", "distance": 2500, "weather": "晴",
        "track_condition": "稍重", "race_class": "G1", "n_runners": 16, "name": "第71回有馬記念(GI)",
        "post_time": "2026-12-20T15:40:00+09:00",
    }  # fmt: skip
    dirt = parse_race(ra(f706="24", f888="012", f615=" ", f635="005", f33="　" * 30))
    assert (dirt["surface"], dirt["weather"], dirt["track_condition"]) == ("ダ", None, "稍重")
    assert (dirt["race_class"], dirt["name"]) == ("1勝クラス", "3歳以上1勝クラス")
    jump = parse_race(ra(f706="54", f615="F", f33="中山大障害" + "　" * 20))
    assert (jump["surface"], jump["race_class"], jump["name"]) == ("障", "G1", "第71回中山大障害(JGI)")


def test_old_condition_races_keep_their_name_but_get_a_class():
    old = parse_race(ra(key="2018122206050811", f615=" ", f635="010", f33="　" * 30))
    assert (old["race_class"], old["name"]) == ("2勝クラス", "3歳以上1000万下")


def test_local_race_id_uses_the_date():
    assert race_id(ra(key="2026122044180811")) == "202644122011"


def test_entry():
    e = parse_entry(se("2021105519", "03", "02"))
    assert (e["race_id"], e["horse_id"], e["post_position"]) == (RID, "2021105519", 3)
    assert (e["jockey_id"], e["trainer_id"], e["weight_carried"], e["age"], e["sex"]) == ("00660", "01073", 58.0, 5, "牡")
    assert (e["horse_weight"], e["horse_weight_diff"], e["odds_win"], e["popularity"]) == (480, 4, 2.5, 1)
    assert (e["finish_position"], e["finish_time"], e["margin"], e["agari_3f"], e["passing"]) == (2, 152.1, "1/2", 34.5, "1-2-3-4")


def test_entry_before_the_race_and_scratched():
    e = parse_entry(se("2021105519", "00", f325="       ", f339="0000", f343="   ", f352="00000000", f360="0000", f364="00", f391="000"))
    blank = ("post_position", "horse_weight", "horse_weight_diff", "odds_win", "popularity", "finish_position",
             "finish_time", "margin", "agari_3f", "passing")  # fmt: skip
    assert all(e[c] is None for c in blank)
    assert parse_entry(se("2021105519", "01", f325="999 999"))["horse_weight"] is None
    assert parse_entry(se("2021105519", "01", f325="470    "))["horse_weight_diff"] == 0  # 初出走
    assert parse_entry(se("2021105519", "01", f325="470-012"))["horse_weight_diff"] == -12


def test_age_before_2001_is_converted():
    assert parse_entry(se("1996105519", "01", key="2000122406050809"))["age"] == 4


@pytest.mark.parametrize(
    ("code", "expected"),
    [("   ", None), (" 34", "3/4"), ("1  ", "1"), ("112", "1.1/2"), ("K  ", "クビ"), ("T  ", "大"), ("Z  ", "10")],
)
def test_margin(code, expected):
    assert margin(code) == expected


def test_payouts_include_ties_and_order():
    rows = {(p["bet_type"], p["combo"]): (p["amount"], p["popularity"]) for p in parse_payouts(hr())}
    assert rows == {
        ("単勝", "3"): (250, 1), ("複勝", "3"): (110, 1), ("複勝", "5"): (180, 3),
        ("馬単", "3→5"): (1230, 4), ("三連単", "3→5→1"): (9870, 21),
    }  # fmt: skip


def test_odds_skip_scratched_and_unsold():
    assert parse_odds(o1()) == {
        "単勝": {"1": [2.5, 0.0, 1]}, "複勝": {"1": [1.1, 1.5, 1]}, "枠連": {"1-2": [35.0, 0.0, 2]},
    }  # fmt: skip


def test_import_results(dbs):
    engine, odds = dbs
    import_kind(engine, odds, "RA", [ra()])
    n = import_kind(engine, odds, "SE", [se("2021105519", "03", "01"), se("2021105520", "05", "02"), se("2021105521", "01", key="2026122006050812")])
    assert n == 2  # レースの無い出走馬は入れない
    import_kind(engine, odds, "HR", [hr()])
    import_kind(engine, odds, "HR", [hr()])  # 2 回渡しても増えない
    with session_scope(engine) as s:
        race = s.get(Race, RID)
        assert (race.payout_win, race.payout_place) == (250, '{"1": 110, "2": 180}')
        assert len(s.scalars(select(Payout)).all()) == 5
        assert s.scalars(select(Entry.finish_position).order_by(Entry.post_position)).all() == [1, 2]


@pytest.mark.parametrize("early", ["3", "4"])
def test_early_results_with_only_the_placed_horses_keep_the_others(dbs, early):
    """レース直後の速報には 3 着か 5 着までの馬しか載らない。載っていない馬を取消とみなさない。"""
    engine, odds = dbs
    import_live(engine, odds, [ra("2"), se("2021105519", "03", division="2"), se("2021105520", "05", division="2")])
    first = se("2021105519", "03", "01", division=early)
    counts = import_live(engine, odds, [ra(early), first])
    counts += import_live(engine, odds, [first, se("2021105520", "05", division="2")])  # 残りの馬は元の区分のまま
    assert counts["removed"] == 0
    with session_scope(engine) as s:
        assert set(s.execute(select(Entry.horse_id, Entry.finish_position)).tuples()) == {("2021105519", 1), ("2021105520", None)}


def test_live_records_do_not_erase_and_drop_withdrawn_horses(dbs):
    engine, odds = dbs
    import_live(engine, odds, [ra("1"), se("2021105519", "00", division="1"), se("2021105520", "00", division="1")])
    counts = import_live(engine, odds, [ra("2", f888="000"), se("2021105519", "03", division="2")])
    assert counts["removed"] == 1
    with session_scope(engine) as s:
        assert s.scalars(select(Entry.horse_id)).all() == ["2021105519"]
        assert s.get(Race, RID).weather == "晴"  # 未発表の値では上書きしない


def test_cancelled_day_is_removed_but_the_rescheduled_one_stays(dbs):
    engine, odds = dbs
    later = "2026122206050811"
    import_kind(engine, odds, "RA", [ra(), ra("9"), ra(key=later)])
    with session_scope(engine) as s:
        assert s.scalars(select(Race.date)).all() == ["2026-12-22"]


def test_overseas_races_are_not_imported(dbs):
    engine, odds = dbs
    assert import_kind(engine, odds, "RA", [ra("B", key="20261220A6000004")]) == 0


def test_live_odds_never_replace_confirmed_ones(dbs):
    engine, odds = dbs

    def stored() -> tuple:
        with odds_session_scope(odds) as s:
            row = s.get(RaceOdds, (RID, "単勝"))
            return row.is_confirmed, row.official_datetime, decompress_odds(row.data)["1"][0]

    import_kind(engine, odds, "O1", [o1()])
    assert stored() == (0, "2026-12-20 12:30:00", 2.5)
    import_kind(engine, odds, "O1", [o1(win="0031", stamp="12201240")])
    assert stored() == (0, "2026-12-20 12:40:00", 3.1)
    import_kind(engine, odds, "O1", [o1("5", win="0028", stamp="00000000")])
    import_kind(engine, odds, "O1", [o1(win="0099")])
    assert stored() == (1, None, 2.8)


def test_weights_and_track_conditions(dbs):
    engine, odds = dbs
    import_live(engine, odds, [ra("2", f888="000"), se("2021105519", "03", division="2", f325="       ")])
    weights = rec("WH", "1", 847, {28: "12201430", 36: "03" + "　" * 18 + "486-002"})
    first = rec("WE", "1", 42, {28: "12200600", 34: "1210"}, key="20261220060508")
    second = rec("WE", "1", 42, {28: "12201200", 34: "3042"}, key="20261220060508")
    import_announcements(engine, [second, weights, first])
    with session_scope(engine) as s:
        e = s.scalars(select(Entry)).one()
        assert (e.horse_weight, e.horse_weight_diff) == (486, -2)
        race = s.get(Race, RID)
        assert (race.weather, race.track_condition) == ("曇", "不良")


def test_build_uses_the_newest_file_and_can_be_repeated(tmp_path):
    raw = make_raw_engine(tmp_path / "raw.db")
    with odds_session_scope(raw) as s:
        # 名前の順では後になるが、作成は先
        save_file(s, "RACE", "RAVM2026129920261221000000.jvd", [ra(f698="2400")])
        save_file(s, "RACE", "RASW2026122020261229000000.jvd", [ra()])
        save_file(s, "RACE", "SEVM2026129920261221000000.jvd", [se("2021105519", "03", "01")])
        save_file(s, "RACE", "HRVM2026129920261221000000.jvd", [hr()])
        save_file(s, "RACE", "O1VM2026129920261221000000.jvd", [o1("5")])
        save_file(s, "RACE", "RAVM2014129920150101000000.jvd", [ra(key="2014122006050811")])
    out = tmp_path / "out"
    kinds = (*build.ROW_KINDS, *build.ODDS_KINDS)
    for _ in range(2):
        build.migrate(out)
        build.build(tmp_path / "raw.db", out, kinds, since=2015, workers=1)
    con = sqlite3.connect(out / "keiba.db")
    assert con.execute("SELECT race_id, distance, payout_win FROM races").fetchall() == [(RID, 2500, 250)]
    assert con.execute("SELECT count(*) FROM payouts").fetchone() == (5,)
    con.close()


def test_update_applies_only_new_files_and_retries_after_a_failure(tmp_path, monkeypatch):
    raw, out = tmp_path / "raw.db", tmp_path / "out"
    monkeypatch.setattr("scraper.jvlink._DOWNLOADING_WAIT", 0)
    monkeypatch.setattr(jravan_update, "SPECS", ("RACE",))
    with odds_session_scope(make_raw_engine(raw)) as s:
        save_file(s, "RACE", "RAVM2026129920261221000000.jvd", [ra(f698="2400")])
        s.execute(text("UPDATE raw_files SET fetched_at = '2026-01-01T00:00:00+00:00'"))
    com = StoredCom([("RASW2026122020261229000000.jvd", [ra()])])

    def courses() -> list:
        with sqlite3.connect(out / "keiba.db") as con:
            return con.execute("SELECT race_id, distance FROM races").fetchall()

    with monkeypatch.context() as m:
        m.setattr(jravan_update, "build", lambda *a, **k: pytest.fail("途中で失敗"))
        with pytest.raises(pytest.fail.Exception):
            jravan_update.update(lambda: JVLink(com), raw, out)
    assert not (out / "updated-at.txt").exists()
    before = datetime.now(UTC) - timedelta(minutes=1)
    (out / "updated-at.txt").write_text(f"{before.isoformat()}\n", encoding="utf-8")  # 手で書いた改行も読める
    assert jravan_update.update(lambda: JVLink(com), raw, out) == 0  # 前回取得した分は取得し直さない
    assert courses() == [(RID, 2500)]  # 反映はする
    first_day = com.opens[-1][1]
    assert first_day == f"{date.today() - timedelta(days=7):%Y%m%d}000000"
    assert datetime.fromisoformat((out / "updated-at.txt").read_text(encoding="utf-8")) > before


def test_copy_user_data_keeps_existing_rows(tmp_path):
    for name in ("old", "new"):
        build.migrate(tmp_path / name)
    old, new = tmp_path / "old/keiba.db", tmp_path / "new/keiba.db"
    race = "INSERT INTO races (race_id, date, course, surface, distance) VALUES (?, '2026-12-20', '中山', '芝', 2500)"
    bet = "INSERT INTO bet_records (id, created_at, race_id, bet_type, combo, stake, source) VALUES (?, '', ?, '単勝', '3', ?, 'manual')"
    with sqlite3.connect(old) as con:
        con.executemany(race, [(RID,), ("202606050812",)])
        con.executemany(bet, [(1, RID, 100), (2, RID, 200), (3, "202606050812", 300)])
    with sqlite3.connect(new) as con:
        con.execute(race, (RID,))
        con.execute(bet, (1, RID, 999))
    assert build.copy_user_data(old, new)["bet_records"] == 1
    rows = sqlite3.connect(new).execute("SELECT id, stake FROM bet_records ORDER BY id").fetchall()
    assert rows == [(1, 999), (2, 200)]  # 新しい DB に無いレースの記録は写さない


def test_extra_tables(tmp_path):
    con = jravan_extra.connect(tmp_path / "extra.db")
    slope = bytearray(b" " * 58 + b"\r\n")
    slope[:58] = b"HC120261220" + b"1" + b"20261216" + b"0612" + b"2021105519" + b"0531138" + b"0393134" + b"0259131" + b"128"
    assert jravan_extra.store(con, [bytes(slope)]) == 1
    row = con.execute("SELECT horse_id, date, kind, t4, t3, t2, t1 FROM workouts").fetchone()
    assert row == ("2021105519", "20261216", "坂路", 531, 393, 259, 128)
    assert jravan_extra.store(con, [ra(f891="123109", f976="345"), ra(key="2026122006050812")]) == 2
    assert con.execute("SELECT laps, last3f, track_code FROM race_details").fetchone() == ("123,109", 345, 17)
    assert jravan_extra.store(con, [se("2021105519", "03", "01", f532="-001", f553="2")]) == 1
    assert con.execute("SELECT time_diff, style, corner4 FROM entry_details").fetchone() == (-1, 2, 4)
    mining = rec("DM", "7", 303, {28: "1500", 32: "03" + "23150" + "0050" + "0060"})
    assert jravan_extra.store(con, [mining]) == 1
    assert con.execute("SELECT no, time, error_plus, error_minus FROM mining_time").fetchone() == (3, 15150, 50, 60)
    # 登録抹消 (9) の馬も血統を残す。削除 (0) は書き込まない
    horses = [rec("UM", d, 1609, {12: h, 251: "母"}) for d, h in (("1", "2021100001"), ("9", "2021100002"), ("0", "2021100003"))]
    assert jravan_extra.store(con, horses) == 2
    assert con.execute("SELECT horse_id FROM pedigrees ORDER BY 1").fetchall() == [("2021100001",), ("2021100002",)]
    con.close()


# ── 開催日の更新 ──────────────────────────────────────────────────────────────


def _live_odds(division: str = "1") -> list[bytes]:
    return [o1(division)]


def test_raceday_updates_lineups_odds_and_settles(dbs, tmp_path):
    engine, odds = dbs
    lineup = [ra("2", f888="000"), se("2021105519", "03", division="2"), se("2021105520", "05", division="2")]
    mining = rec("DM", "3", 303, {28: "1500", 32: "03" + "23150" + "0050" + "0060"})
    com = FakeCom({
        ("0B15", "20261220"): lineup, (ALL_ODDS, race_key(RID, DAY)): _live_odds(), ("0B13", "20261220"): [mining],
        (WIN_PLACE, race_key(RID, DAY)): [o1(stamp="12192230"), o1(stamp="12201520")],
    })  # fmt: skip
    store = make_jravan_engine(tmp_path / "jravan.db")
    run = raceday.RaceDay(lambda: JVLink(com), engine, odds, store, [DAY])

    def odds_calls() -> int:
        return sum(spec == ALL_ODDS for spec, _ in com.calls)

    assert run.tick(POST - timedelta(minutes=60))
    assert run.tick(POST - timedelta(minutes=56))
    assert odds_calls() == 1  # 発走 10 分前までは 5 分おき
    assert run.tick(POST - timedelta(minutes=55))
    assert odds_calls() == 2
    with store.connect() as con:  # 前回と同じオッズは保存しない
        assert con.execute(text("SELECT count(*) FROM odds_live")).scalar() == 1
    assert run.publish_interval(POST - timedelta(minutes=55)) == timedelta(minutes=3)
    assert run.publish_interval(POST - timedelta(minutes=6)) == timedelta(minutes=1)
    assert run.publish_interval(POST + timedelta(minutes=1)) == timedelta(minutes=3)
    assert run.publish_interval(POST - timedelta(hours=3)) == timedelta(minutes=30)
    assert run.tick(POST - timedelta(minutes=10))
    assert run.tick(POST - timedelta(minutes=9))
    assert odds_calls() == 4
    # オッズの推移と、JRA-VAN の予想、賞金などの詳しい情報も揃える
    assert sum(spec == WIN_PLACE for spec, _ in com.calls) == 1
    with odds_session_scope(store) as s:
        assert len(live_series(s, RID, WIN_PLACE)) == 2
        assert series_records(s, RID, WIN_PLACE) == []  # 途中までの値を、検証に使う分に混ぜない
    with sqlite3.connect(jravan_dir() / "extra.db") as con:
        assert con.execute("SELECT count(*) FROM mining_time").fetchone() == (1,)
        assert con.execute("SELECT count(*) FROM entry_details").fetchone() == (2,)
    with session_scope(engine) as s:
        s.add(BetRecord(created_at="2026-12-20T15:00:00", race_id=RID, bet_type="単勝", combo="3", stake=100, source="manual"))
    com.answers[ALL_ODDS, race_key(RID, DAY)] = _live_odds("4")
    assert run.tick(POST + timedelta(minutes=2))
    com.answers["0B15", "20261220"] = [ra(), se("2021105519", "03", "01"), se("2021105520", "05", "02"), hr()]
    assert run.tick(POST + timedelta(minutes=20))
    assert odds_calls() == 5  # 最終オッズのあとは取得しない
    with session_scope(engine) as s:
        assert s.scalars(select(BetRecord.payout)).one() == 250
    assert not run.tick(POST + timedelta(minutes=61))


def test_raceday_reads_odds_the_evening_before(dbs, tmp_path):
    engine, odds = dbs
    import_live(engine, odds, [ra("2", f888="000"), se("2021105519", "03", division="2")])
    com = FakeCom({(ALL_ODDS, race_key(RID, DAY)): _live_odds()})
    run = raceday.RaceDay(lambda: JVLink(com), engine, odds, make_jravan_engine(tmp_path / "jravan.db"), [DAY])
    eve = datetime(2026, 12, 19, 17, 0)
    run.refresh_odds(eve, [])
    assert com.calls == []  # 前日発売の前
    run.refresh_odds(eve.replace(hour=20), ["202606050812"])
    assert com.calls == []  # 指定したレースだけ
    run.refresh_odds(eve.replace(hour=20), [])
    assert com.calls == [(ALL_ODDS, race_key(RID, DAY))]
    with odds_session_scope(odds) as s:
        assert s.scalars(select(RaceOdds.is_confirmed)).first() == 0


def test_raceday_writes_only_changes(dbs, tmp_path, monkeypatch):
    engine, odds = dbs
    com = FakeCom({("0B15", "20261220"): [ra("2"), se("2021105519", "03", division="2")]})
    run = raceday.RaceDay(lambda: JVLink(com), engine, odds, make_jravan_engine(tmp_path / "jravan.db"), [DAY])
    calls = []
    monkeypatch.setattr(raceday, "import_live", lambda *a: calls.append(len(a[2])) or import_live(*a))
    run.refresh([DAY])
    run.refresh([DAY])
    com.answers["0B15", "20261220"] = [ra("2"), se("2021105519", "03", division="2", f297="00666")]
    run.refresh([DAY])
    com.answers["0B15", "20261220"] = [ra("2"), se("2021105519", "03", division="2")]  # 元に戻った
    run.refresh([DAY])
    assert calls == [2, 1, 1]
    with session_scope(engine) as s:
        assert s.scalars(select(Entry.jockey_id)).one() == "00660"


def test_a_changed_race_is_passed_with_all_its_horses(dbs, tmp_path):
    """着順の出た馬だけ区分が変わっても、同じレースの残りの馬も一緒に渡す。"""
    waiting = se("2021105520", "05", division="2")
    com = FakeCom({("0B15", "20261220"): [ra("2"), se("2021105519", "03", division="2"), waiting]})
    run = raceday.RaceDay(lambda: JVLink(com), *dbs, make_jravan_engine(tmp_path / "jravan.db"), [DAY])
    run._changed("0B15", DAY)
    first = se("2021105519", "03", "01", division="4")
    com.answers["0B15", "20261220"] = [ra("2"), first, waiting]
    assert run._changed("0B15", DAY) == [first, waiting]


def test_catch_up_fetches_missing_confirmed_odds(dbs, tmp_path):
    engine, odds = dbs
    com = FakeCom({
        ("0B12", "20261220"): [ra(), se("2021105519", "03", "01"), hr()],
        (ALL_ODDS, race_key(RID, DAY)): _live_odds("5"), (WIN_PLACE, race_key(RID, DAY)): [o1()],
    })  # fmt: skip
    store = make_jravan_engine(tmp_path / "jravan.db")
    run = raceday.RaceDay(lambda: JVLink(com), engine, odds, store, [DAY])
    mined = []
    run.mine = mined.append
    run.catch_up(date(2026, 12, 22))
    assert mined == [DAY]  # 結果のあった日だけ
    with odds_session_scope(store) as s:
        assert len(series_records(s, RID, WIN_PLACE)) == 1
    with odds.connect() as con:
        assert con.execute(text("SELECT count(*) FROM race_odds WHERE is_confirmed = 1")).scalar() == 3


def test_publisher_runs_one_process_at_a_time(monkeypatch):
    class Process:
        done = None

        def poll(self):
            return self.done

    started = []
    monkeypatch.setattr(raceday.subprocess, "Popen", lambda *_, **__: started.append(Process()) or started[-1])
    publisher, now, every = raceday.Publisher(), datetime(2026, 12, 26, 10), timedelta(minutes=3)
    publisher.tick(now, every)
    publisher.tick(now + timedelta(minutes=1), every)
    publisher.tick(now + timedelta(minutes=4), every)  # 前の送信が終わっていない
    assert len(started) == 1
    started[0].done = 0
    publisher.tick(now + timedelta(minutes=5), every)
    assert len(started) == 2
    started[1].done = 0
    publisher.tick(now + timedelta(minutes=6), timedelta(minutes=1))  # 発走が近い
    assert len(started) == 3


def test_publisher_starts_over_after_an_expired_send(monkeypatch):
    class Process:
        done = None

        def poll(self):
            return self.done

    started, limits = [], []

    def popen(args, **_):
        limits.append(int(args[args.index("--limit") + 1]))
        started.append(Process())
        return started[-1]

    monkeypatch.setattr(raceday.subprocess, "Popen", popen)
    publisher, now, every = raceday.Publisher(), datetime(2026, 12, 26, 10), timedelta(minutes=3)
    publisher.tick(now, every)
    for code in (raceday.EXPIRED, raceday.EXPIRED, raceday.EXPIRED):
        started[-1].done = code
        publisher.tick(now, every)  # 打ち切ったら、間隔を待たずに始める
    started[-1].done = 0
    publisher.tick(now, every)  # 終わったので、次の時刻まで待つ
    assert limits == [360, 720, 1440, 1440]
    publisher.tick(now + every, every)
    assert limits[-1] == 360


def test_send_ends_itself_when_it_hangs(tmp_path):
    code = (
        "import sys, time\n"
        "from jobs import publish\n"
        "publish.publish = lambda **_: time.sleep(60)\n"
        "sys.argv = ['publish', '--recent', '--limit', '1']\n"
        "publish.cli_main()\n"
    )
    env = {**os.environ, "KEIBA_DATA_DIR": str(tmp_path)}
    done = subprocess.run([sys.executable, "-c", code], stdin=subprocess.DEVNULL, env=env, timeout=50)
    assert done.returncode == raceday.EXPIRED


def test_restarted_worker_skips_the_slow_preparation(monkeypatch):
    from jobs import record_jravan_odds as recorder

    codes, calls = iter([3, 3, 0]), []

    class Child:
        def __init__(self, args, **_):
            calls.append(args[4:])

        def wait(self):
            return next(codes)

    monkeypatch.setattr(recorder.subprocess, "Popen", Child)
    monkeypatch.setattr(recorder.time, "sleep", lambda _: None)
    assert recorder.supervise("jobs.jravan_raceday", ["--dates", DAY], again=("--resumed",)) == 0
    assert calls == [["--dates", DAY], ["--dates", DAY, "--resumed"], ["--dates", DAY, "--resumed"]]

    done = []
    for name in ("make_odds_engine", "make_engine", "make_jravan_engine", "init_odds_db", "keep_awake"):
        monkeypatch.setattr(raceday, name, lambda *_: None)
    monkeypatch.setattr(raceday, "warm_features", lambda: done.append("warm"))
    monkeypatch.setattr(raceday.RaceDay, "catch_up", lambda *_: done.append("catch_up"))
    monkeypatch.setattr(raceday.RaceDay, "refresh", lambda *_: done.append("refresh"))
    monkeypatch.setattr(raceday.RaceDay, "tick", lambda *_: done.append("tick"))  # None を返して終わる
    raceday.work([DAY], once=False, resumed=True)
    assert done == ["tick"]
    done.clear()
    asked = []
    monkeypatch.setattr(raceday.RaceDay, "has_races", lambda _, days: bool(asked.append(days) or days == [DAY]))
    raceday.work([DAY], once=False)
    assert done == ["catch_up", "refresh", "warm", "tick"]

    # 夜の準備は翌日の開催を見る。無ければ、メモリを使う計算を省く
    done.clear()
    monkeypatch.setattr(raceday.RaceDay, "refresh_odds", lambda *_: done.append("odds"))
    raceday.work([DAY], once=True)
    tomorrow = (raceday.date.today() + raceday.timedelta(days=1)).isoformat()
    assert asked == [[DAY], [tomorrow]]
    assert done == ["catch_up", "refresh", "odds"]


def test_worker_returns_its_code_while_watching_its_parent(tmp_path):
    """標準入力を待つスレッドが残っていても、異常終了にならないこと。異常終了になると、親が何度も起動し直す。"""
    code = "import time\nfrom jobs.record_jravan_odds import run_worker\nrun_worker(lambda: time.sleep(0.5) or {})\n"
    env = {**os.environ, "KEIBA_DATA_DIR": str(tmp_path), "KEIBA_DB_DIR": str(tmp_path)}
    children = {
        want: subprocess.Popen([sys.executable, "-c", code.format(want)], stdin=subprocess.PIPE, env=env)
        for want in (0, 1)
    }
    try:
        for want, child in children.items():
            while child.poll() is None:  # communicate() は標準入力を閉じるため使わない
                time.sleep(0.1)
            assert child.returncode == want
    finally:
        for child in children.values():
            child.kill()
            child.stdin.close()


def test_features_are_warmed_while_the_worker_watches_its_parent(tmp_path):
    """標準入力を読んでいる間に起動した子プロセスが、起動の途中で止まらないこと。"""
    code = (
        "import threading, time\n"
        "from jobs import jravan_raceday as r\n"
        "from jobs.record_jravan_odds import _exit_with_parent\n"
        "threading.Thread(target=_exit_with_parent, daemon=True).start()\n"
        "time.sleep(0.5)\n"
        "r._WARM_SECONDS = 60\n"
        "r.warm_features()\n"  # DB が無いので失敗するが、待たされずに戻る
        "print('returned', flush=True)\n"
    )
    env = {**os.environ, "KEIBA_DATA_DIR": str(tmp_path), "KEIBA_DB_DIR": str(tmp_path)}
    child = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
    try:
        start = time.monotonic()
        assert b"returned" in child.stdout.readline()
        assert time.monotonic() - start < 50
    finally:
        child.stdin.close()
        child.stdout.close()
        child.wait(10)
