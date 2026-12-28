"""JRA-VAN だけにある情報の特徴量 (ai/edge/extra) のテスト。"""

from __future__ import annotations

from contextlib import closing

import numpy as np
import pandas as pd
import pytest

from ai.edge import extra
from ai.edge.features import KEYS
from core.paths import jravan_dir
from db import jravan_extra


def _insert(table: str, rows: list[dict]) -> None:
    with closing(jravan_extra.connect(jravan_dir() / "extra.db")) as con, con:
        for r in rows:
            con.execute(f"INSERT OR REPLACE INTO {table} ({','.join(r)}) VALUES ({','.join('?' * len(r))})", [*r.values()])


DATES = ["2026-01-10", "2026-02-07", "2026-03-07"]
IDS = [f"2026060{i + 1}0101" + "01"[i > 9 :] for i in range(3)]


@pytest.fixture
def runs(tmp_path) -> pd.DataFrame:
    jravan_dir().mkdir(parents=True)
    horses = ["2020100001", "2020100002"]
    _insert("race_details", [{"race_id": r, "prize1": 500} for r in IDS])
    _insert("entry_details", [
        {"race_id": r, "horse_id": h, "no": n + 1, "bracket": n + 1, "belongs": "12"[n], "blinker": int(n == 0 and i == 2),
         "prize": 500 if n == i % 2 else 0, "bonus": 0, "time_diff": 5 * n, "style": n + 1, "owner_code": f"W{n}"}
        for i, r in enumerate(IDS) for n, h in enumerate(horses)
    ])  # fmt: skip
    _insert("workouts", [
        {"horse_id": h, "date": d, "time": "0600", "kind": "坂路", "center": 0, "t4": t, "t2": 250, "t1": 125}
        for d, h, t in (("20260107", horses[0], 520), ("20260107", horses[1], 540), ("20260304", horses[0], 530),
                        ("20260304", horses[1], 530), ("20260307", horses[0], 400))
    ])  # fmt: skip
    _insert("pedigrees", [{"horse_id": h, "a3": "S", "a5": f"D{i}", "breeder_code": "B"} for i, h in enumerate(horses)])
    out = pd.DataFrame([
        {"race_id": r, "no": n + 1, "horse_id": h, "date": d, "surface": "芝", "beat_win": float(n == 0) - 0.5, "beat_top3": 0.1}
        for r, d in zip(IDS, DATES, strict=True) for n, h in enumerate(horses)
    ])  # fmt: skip
    return out.assign(day=pd.to_datetime(out["date"]))


def test_workouts_use_only_the_days_before_the_race(runs):
    w = extra._workouts(runs, "2004").set_index(KEYS)
    first, last = w.loc[(IDS[0], 1)], w.loc[(IDS[2], 1)]
    assert (first["work_days"], first["work_t4"]) == (3, 1.0)  # その日の平均より 1 秒速い
    assert (last["work_days"], last["work_t4"]) == (3, 0.0)  # 当日の 40.0 秒は使わない
    assert last["work_vs_usual"] == -1.0
    assert np.isnan(w.loc[(IDS[1], 1), "work_t4"])  # 21 日より前の調教は使わない


def test_career_counts_only_earlier_races(runs):
    c = extra._career(runs, "2004").set_index(KEYS)
    assert c.loc[(IDS[0], 1), "career_prize"] == 0
    assert c.loc[(IDS[1], 1), "career_prize"] == pytest.approx(np.log1p(500))
    assert c.loc[(IDS[2], 2), "career_prize_per_start"] == pytest.approx(np.log1p(250))
    assert (c.loc[(IDS[2], 1), "blinker"], c.loc[(IDS[2], 1), "blinker_changed"]) == (1, 1)
    assert np.isnan(c.loc[(IDS[0], 1), "blinker_changed"])
    assert c.loc[(IDS[1], 2), "career_last_diff"] == 5


def test_a_result_of_the_day_changes_nothing_before_the_next_race(runs):
    def last_day() -> list[pd.DataFrame]:
        return [f(runs, "2004")[lambda x: x["race_id"] == IDS[2]].reset_index(drop=True) for f in (extra._career, extra._bloodline)]

    before = last_day()
    _insert("entry_details", [
        {"race_id": IDS[2], "horse_id": h, "no": n + 1, "bracket": n + 1, "belongs": "12"[n], "blinker": int(n == 0),
         "prize": 9999, "bonus": 1, "time_diff": 40, "style": 4, "owner_code": f"W{n}"}
        for n, h in enumerate(["2020100001", "2020100002"])
    ])  # fmt: skip
    runs.loc[runs["race_id"] == IDS[2], ["beat_win", "beat_top3"]] = 9.0
    for a, b in zip(before, last_day(), strict=True):
        pd.testing.assert_frame_equal(a, b)


def test_bloodline_is_the_average_gap_from_the_market(runs):
    b = extra._bloodline(runs, "2004").set_index(KEYS)
    assert b.loc[(IDS[0], 1), "damsire_win"] == 0
    assert b.loc[(IDS[2], 1), "damsire_win"] > 0 > b.loc[(IDS[2], 2), "damsire_win"]


def test_mining_is_missing_until_it_is_announced(runs):
    race = runs.loc[runs["race_id"] == IDS[2], KEYS].reset_index(drop=True)
    assert extra.mining_features(race).drop(columns=KEYS).isna().all().all()
    _insert("mining_time", [{"race_id": IDS[2], "no": n, "time": 9000 + 50 * n, "error_plus": 30, "error_minus": 20} for n in (1, 2)])
    _insert("mining_score", [{"race_id": IDS[2], "no": n, "score": 600 - 100 * n} for n in (1, 2)])
    m = extra.mining_features(race)
    assert m["mining_time_gap"].tolist() == [0, 0.5]
    assert m["mining_score_gap"].tolist() == [0, 10]
    pd.testing.assert_frame_equal(m, extra.mining_features(race, everything=True))
