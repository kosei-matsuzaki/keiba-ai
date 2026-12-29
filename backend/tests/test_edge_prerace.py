"""判断する時点のオッズで、購入候補を固定する。"""

from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest
from sqlalchemy import select

from ai.edge import prerace, service
from ai.edge.path import WIN_PLACE
from ai.edge.value import BETS, Reasons
from db.jravan_db import make_jravan_engine, save_live, save_series
from db.odds_db import RaceOdds, make_odds_engine, odds_session_scope

RACE = "202606050701"
POST = datetime(2026, 12, 26, 10, 0)


def _record(at: datetime, odds: float) -> bytes:
    """2 頭立ての単勝・複勝のレコード。オッズは同じ値にする。"""
    r = bytearray(b" " * 960 + b"\r\n")
    r[:11] = b"O1120261226"
    r[11:27] = b"2026122606050701"
    r[27:35] = f"{at:%m%d%H%M}".encode()
    r[35:43] = b"02027777"
    for i in range(2):
        r[43 + 8 * i : 51 + 8 * i] = f"{i + 1:02d}{int(odds * 10):04d}{i + 1:02d}".encode()
        r[267 + 12 * i : 279 + 12 * i] = f"{i + 1:02d}{int(odds * 10):04d}{int(odds * 10):04d}{i + 1:02d}".encode()
    return bytes(r)


def _save(minutes: float, odds: float, post: datetime = POST) -> None:
    at = post - timedelta(minutes=minutes)
    with odds_session_scope(make_jravan_engine()) as s:
        save_live(s, RACE, post, at, [_record(at - timedelta(minutes=1), odds)])


@pytest.fixture(autouse=True)
def _folder(tmp_path):
    (tmp_path / "data").mkdir()


def _odds(now: datetime) -> str | None:
    """固定に使ったオッズの発表時刻。"""
    found = prerace.fixed_odds([RACE, "202606050702"], now)
    if found is None:
        return None
    engine, posts = found
    assert set(posts) == {RACE}
    with odds_session_scope(engine) as s:
        return s.scalar(select(RaceOdds.official_datetime).where(RaceOdds.bet_type == "単勝"))[11:16]


def test_odds_are_fixed_six_minutes_before_the_start():
    assert _odds(POST) is None  # 記録するファイルが無い
    for minutes, odds in ((10, 3.0), (7, 4.0), (5.97, 5.0), (4.97, 5.5), (1, 6.0), (-2, 7.0)):
        _save(minutes, odds)
    # 発走後に見ても、6 分前に取得したオッズのまま。取得は予定の時刻から数秒遅れる
    assert _odds(POST + timedelta(hours=3)) == "09:53"
    assert _odds(POST - timedelta(minutes=5)) == "09:53"
    assert _odds(POST - timedelta(minutes=7)) is None  # まだ最新のオッズを使う


def test_a_postponed_race_uses_the_new_start_time():
    _save(8, 3.0)
    _save(7, 4.0, POST + timedelta(minutes=20))
    assert _odds(POST + timedelta(hours=1)) == "10:12"


def test_old_odds_are_not_used():
    _save(40, 3.0)
    assert _odds(POST + timedelta(hours=1)) is None


def test_series_are_used_when_the_day_was_not_recorded():
    """開催中の記録が無いレースは、後から取得した時系列オッズの、同じ時点の値を使う。"""
    records = [_record(POST - timedelta(minutes=m), o) for m, o in ((12, 3.0), (6, 4.0), (1, 9.0))]
    with odds_session_scope(make_jravan_engine()) as s:
        save_series(s, RACE, WIN_PLACE, POST, records)
    assert _odds(POST + timedelta(hours=3)) == "09:54"
    _, posts = prerace.fixed_odds([RACE], POST + timedelta(hours=3))
    assert posts[RACE] == (POST, "")


class Model:
    """使われたオッズを、AI の予測の代わりに返す。"""

    def predict(self, frame):  # noqa: ANN001, ANN201
        assert frame["share"].notna().all()  # オッズの推移の記録が無くても、いまのオッズは入る
        pred = frame.assign(
            market_win=0.5, market_top3=0.9, p_win=0.5, p_top3=0.9, place_payout=1.0,
            ev_win=frame["win_odds"] * 0.5, ev_place=0.9,
        )
        zeros = {b: np.zeros((len(frame), 1)) for b in BETS}
        return pred, Reasons(["騎手"], {b: z.astype("uint8") for b, z in zeros.items()}, {b: z + 0.1 for b, z in zeros.items()})


class AllOddsModel:
    """三連複の計算に使う型。"""

    def predict(self, frame):  # noqa: ANN001, ANN201
        return frame.assign(model="all")


@pytest.fixture()
def predict(in_memory_engine, tmp_path, monkeypatch):
    """確定オッズ 9.0 倍のレースを予測する関数。``missing`` は、検証の期間にあるのに時系列オッズが無いレース。"""
    from sqlalchemy.orm import Session

    from db.jravan_import import odds_rows, write_odds
    from db.models.race import Race
    from db.odds_db import init_odds_db

    with Session(in_memory_engine) as s:
        s.add(Race(race_id=RACE, date="2026-12-26", course="中山", surface="芝", distance=1600,
                   post_time="2026-12-26T10:00:00+09:00"))
        s.commit()
    odds_engine = make_odds_engine(tmp_path / "odds.db")
    init_odds_db(odds_engine)
    write_odds(odds_engine, odds_rows([_record(POST, 9.0)], "x"))  # 締切後のオッズ
    empty = pd.DataFrame(columns=["race_id", "minutes"])
    keys = pd.DataFrame({"race_id": [RACE] * 2, "no": [1, 2]})
    monkeypatch.setattr(service, "_folder", lambda: tmp_path)
    monkeypatch.setattr(service, "_trio", lambda folder: None)
    monkeypatch.setattr(service, "_model", lambda folder: Model())
    monkeypatch.setattr(service, "_all_odds_model", lambda folder: AllOddsModel())
    monkeypatch.setattr(service, "feature_table", lambda engine, since: None)
    monkeypatch.setattr(service, "extra_table", lambda engine, since: keys)
    monkeypatch.setattr(service, "mining_features", lambda frame: keys)
    monkeypatch.setattr(service, "with_race_day_values", lambda engine, f, ids: keys)

    def run(missing: tuple[str, ...] = ()) -> dict | None:
        monkeypatch.setattr(service, "_walkforward", lambda folder: (empty, {}, None, set(missing)))
        return service.predict_races(in_memory_engine, odds_engine, [RACE]).get(RACE)

    return run


def test_finished_race_keeps_the_candidates_chosen_before_the_start(predict):
    # 発走前のオッズを記録していなければ、最新のオッズで計算し、固定した候補とは区別する
    race = predict()
    assert (race["odds"], race["runners"][0]["win_odds"]) == ("live", 9.0)
    _save(6, 4.0)
    race = predict()
    assert (race["odds"], race["minutes_before"], race["runners"][0]["win_odds"]) == ("fixed", 7, 4.0)
    assert race["runners"][0]["factors"]["win"] == [{"label": "騎手", "effect": 0.1}]


def test_model_that_knows_the_result_is_never_used(predict):
    # 運用モデルは検証の期間の結果を学習している。発走前のオッズが無いレースを、その予測で埋めない
    _save(6, 4.0)
    assert predict(missing=(RACE,)) is None


def test_no_candidates_from_the_odds_of_the_day_before(predict, monkeypatch, tmp_path):
    from db.jravan_import import odds_rows, write_odds

    def candidates() -> tuple[bool, bool, int]:
        race = predict()
        return race["runners"][0]["pick_win"], race["runners"][0]["pick_place"], len(race["trio"])

    monkeypatch.setattr(service, "usable_variant", lambda signals: None if signals.empty else "full")
    monkeypatch.setattr(service, "_trio", lambda folder: {"model": None})
    monkeypatch.setattr(service.trio, "load_odds", lambda s, race_id, *, confirmed: {"三連複": {}})
    monkeypatch.setattr(service.trio, "trio_picks", lambda model, odds, rows: [{"numbers": [1, 2, 3]}])
    assert candidates() == (True, False, 1)
    write_odds(make_odds_engine(tmp_path / "odds.db"), odds_rows([_record(POST - timedelta(hours=14), 9.0)], "x"))
    assert candidates() == (False, False, 0)
    assert predict()["runners"][0]["ev_win"] == 4.5  # 予想は前日から見られる


def test_trio_uses_the_model_with_all_odds(predict, monkeypatch):
    monkeypatch.setattr(service, "usable_variant", lambda signals: None if signals.empty else "full")
    monkeypatch.setattr(service, "_trio", lambda folder: {"model": None})
    monkeypatch.setattr(service.trio, "load_odds", lambda s, race_id, *, confirmed: {"三連複": {}})
    monkeypatch.setattr(
        service.trio, "trio_picks",
        lambda model, odds, rows: [{"numbers": [1, 2, 3], "model": rows["model"].iloc[0]}],
    )
    assert predict()["trio"][0]["model"] == "all"
