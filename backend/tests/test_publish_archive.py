"""過去のレースの送信。送り直すのは、結果かモデルが変わった分だけであること。"""

from __future__ import annotations

import datetime as dt
import gzip
import json

import httpx
import pytest

import db.models  # noqa: F401
from db.base import Base
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.race import Race
from db.session import make_engine, session_scope
from jobs import publish_archive

RACE, HORSE = "202609050407", "2021100001"
TODAY = dt.date(2026, 12, 14)


@pytest.fixture
def engine(tmp_path):
    e = make_engine(tmp_path / "k.db")
    Base.metadata.create_all(e)
    with session_scope(e) as s:
        s.add(Horse(horse_id=HORSE, name="A"))
        for rid, date in ((RACE, "2026-12-13"), ("202609050507", "2026-12-14")):
            s.add(Race(race_id=rid, date=date, course="阪神", surface="芝", distance=1600))
            s.flush()
            s.add(Entry(race_id=rid, horse_id=HORSE, post_position=1))
        s.commit()
    yield e
    e.dispose()


def fetch(path):
    if path.startswith("edge/days/"):
        return {"races": [{"race_id": RACE, "runners": [{"post_position": 1, "factors": {"win": []}}]}]}
    if path.startswith("races/by_date"):
        return {"races": [{"race_id": RACE}]}
    return {"path": path}


def run(engine, state, status=200):
    sent = {}

    def handler(req):
        for row in json.loads(req.content)["items"]:
            key = row.pop("key")
            sent[key] = {k: json.loads(gzip.decompress(bytes.fromhex(v))) for k, v in row.items()}
        return httpx.Response(status, json={})

    client = httpx.Client(base_url="https://example.test", transport=httpx.MockTransport(handler))
    publish_archive.sync_archive(client, fetch, engine, state, TODAY, lambda: None)
    return sent


def test_sends_only_what_changed(engine, monkeypatch, tmp_path):
    monkeypatch.setattr(publish_archive, "current_dir", lambda: tmp_path / "m1")
    state: dict = {}
    sent = run(engine, state)
    assert set(sent) == {
        "races/by_date?date=2026-12-13", f"races/{RACE}", "races/calendar?from=2026-12-01&to=2026-12-31",
        "horses/202110000",
    }
    assert set(sent[f"races/{RACE}"]) == {"body", "edge"}
    # 補正の要因は、レースごとの予想にだけ付ける
    assert sent[f"races/{RACE}"]["edge"]["runners"] == [{"post_position": 1, "factors": {"win": []}}]
    assert sent["races/by_date?date=2026-12-13"]["edge"]["races"][0]["runners"] == [{"post_position": 1}]
    # 当日のレースは結果が出てから送る
    assert [r["race_id"] for r in sent["horses/202110000"]["body"][HORSE]] == [RACE]
    assert run(engine, state) == {}

    monkeypatch.setattr(publish_archive, "current_dir", lambda: tmp_path / "m2")
    sent = run(engine, state)
    assert {k: set(v) for k, v in sent.items()} == {
        "races/by_date?date=2026-12-13": {"edge"}, f"races/{RACE}": {"edge"},
    }

    with session_scope(engine) as s:
        s.query(Entry).filter_by(race_id=RACE).update({"finish_position": 1})
        s.commit()
    sent = run(engine, state)
    assert sent["horses/202110000"]["body"][HORSE][0]["finish_position"] == 1
    assert "body" in sent[f"races/{RACE}"]


def test_long_archives_are_sent_over_several_runs(engine, monkeypatch):
    monkeypatch.setattr(publish_archive, "current_dir", lambda: None)
    monkeypatch.setattr(publish_archive, "MAX_ROWS", 1)
    state: dict = {}
    assert set(run(engine, state)) == {
        "races/by_date?date=2026-12-13", f"races/{RACE}", "races/calendar?from=2026-12-01&to=2026-12-31",
    }
    assert set(run(engine, state)) == {"horses/202110000"}
    assert run(engine, state) == {}


def test_races_before_the_predictions_are_not_sent(engine, monkeypatch):
    monkeypatch.setattr(publish_archive, "current_dir", lambda: None)
    monkeypatch.setattr(publish_archive, "SINCE", "2026-12-14")
    assert run(engine, {}) == {}


def test_failed_rows_are_sent_again(engine, monkeypatch):
    monkeypatch.setattr(publish_archive, "current_dir", lambda: None)
    state: dict = {}
    with pytest.raises(httpx.HTTPStatusError):
        run(engine, state, status=500)
    assert not state["days"] and not state["horses"]
    assert len(run(engine, state)) == 4

    monkeypatch.setattr(publish_archive, "_FORMAT", 99)
    assert len(run(engine, state)) == 4  # 応答の形を変えたら、全件を送り直す
