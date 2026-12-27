"""オッズの推移の特徴量 (ai/edge/path) のテスト。"""

from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest

from ai.edge import path
from db.jravan_db import make_jravan_engine, save_live, save_live_series, save_series
from db.odds_db import odds_session_scope

RACE = "202606050701"
POST = datetime(2026, 12, 26, 10, 0)


def record(minutes: float, odds: tuple[float, float], votes: int = 1000, post: datetime = POST) -> bytes:
    """発走 ``minutes`` 分前に発表された、2 頭立ての単勝・複勝のレコード。"""
    r = bytearray(b" " * 960 + b"\r\n")
    r[:27] = b"O1120261226" + b"2026122606050701"
    r[27:35] = f"{post - timedelta(minutes=minutes):%m%d%H%M}".encode()
    r[35:43] = b"02027777"
    for i, o in enumerate(odds):
        r[43 + 8 * i : 51 + 8 * i] = f"{i + 1:02d}{round(o * 10):04d}{i + 1:02d}".encode()
        r[267 + 12 * i : 279 + 12 * i] = f"{i + 1:02d}{round(o * 5):04d}{round(o * 8):04d}{i + 1:02d}".encode()
    r[927:938] = f"{votes:011d}".encode()
    r[938:949] = f"{votes:011d}".encode()
    return bytes(r)


SERIES = [
    record(690, (2.0, 4.0), 100),  # 前日の 22:30
    record(60, (3.0, 3.0), 500), record(31, (3.0, 2.8), 800), record(12, (3.2, 2.6), 900),
    record(6, (4.0, 2.0), 1000), record(1, (8.0, 1.2), 3000), record(0, (9.0, 1.1), 4000),
]  # fmt: skip


@pytest.fixture
def store(tmp_path):
    (tmp_path / "data").mkdir()
    return make_jravan_engine()


def test_past_paths_stop_at_the_time_of_decision(store):
    with odds_session_scope(store) as s:
        save_series(s, RACE, path.WIN_PLACE, POST, SERIES)
    t = path.past_paths(store, path.WIN_PLACE, workers=1).set_index("no")
    assert t.loc[1, "win_5"] == 4.0  # 発走 5 分前までの最後の発表。締切直前の 8.0 倍は使わない
    assert (t.loc[1, "win_10"], t.loc[1, "win_30"], t.loc[1, "win_0"]) == (pytest.approx(3.2), 3.0, 2.0)
    assert (t.loc[1, "minutes"], t.loc[1, "hour"]) == (6.0, 10.0)
    # 増えたレースだけを変換する
    other = "202606050702"
    with odds_session_scope(store) as s:
        save_series(s, other, path.WIN_PLACE, POST, SERIES)
    again = path.past_paths(store, path.WIN_PLACE, workers=1)
    assert again["race_id"].tolist() == [RACE, RACE, other, other]


def test_old_odds_are_not_treated_as_the_time_of_decision(store):
    with odds_session_scope(store) as s:
        save_series(s, RACE, path.WIN_PLACE, POST, [r for r in SERIES if r[31:35] <= b"0940"])
    assert path.past_paths(store, path.WIN_PLACE, workers=1).empty


def test_live_records_give_the_same_path_as_the_series(store):
    """開催中の記録と、後から提供される時系列オッズで、同じ推移になる。"""
    with odds_session_scope(store) as s:
        save_series(s, "202606050702", path.WIN_PLACE, POST, SERIES)
        for minutes, r in zip((60, 31, 12, 6), SERIES[1:5], strict=True):
            save_live(s, RACE, POST, POST - timedelta(minutes=minutes - 0.5), [r])
        save_live_series(s, RACE, path.WIN_PLACE, POST, SERIES)  # 前日の値はここにしか無い
    until = (POST - timedelta(minutes=5.5)).isoformat()
    live = path.live_paths(store, {RACE: (POST, until)})
    past = path.past_paths(store, path.WIN_PLACE, workers=1)
    pd.testing.assert_frame_equal(
        live.drop(columns="race_id"), past.drop(columns="race_id"), check_like=True
    )
    # 記録をまだ始めていなければ推移は無い
    assert path.live_paths(store, {"202606050703": (POST, until)}).empty


def test_features_describe_where_the_money_went(store):
    with odds_session_scope(store) as s:
        save_series(s, RACE, path.WIN_PLACE, POST, SERIES)
    x = path.path_features(path.past_paths(store, path.WIN_PLACE, workers=1))
    assert np.exp(x["share"]).sum() == pytest.approx(1)
    assert x["rank"].tolist() == [2, 1]
    assert x.loc[0, "move_30"] < 0 < x.loc[1, "move_30"]  # 2 番の支持率が上がっている
    assert x.loc[0, "inflow_30"] < 0 < x.loc[1, "inflow_30"]
    assert x.loc[0, "sold_30"] == pytest.approx(np.log(1000 / 800), rel=1e-5)
    assert x["quinella_gap_5"].isna().all()  # 馬連の推移が無いレース
