"""公開用の画面との同期 (services/cloud_sync, jobs/publish)。"""

from __future__ import annotations

import base64
import datetime as dt
import gzip
import json

import httpx
import pytest
from sqlalchemy import select

import db.models  # noqa: F401
from db.base import Base
from db.models.bet_record import BetRecord
from db.models.payout import Payout
from db.models.race import Race
from db.session import make_engine, session_scope
from jobs import publish
from services import cloud_sync

RACE = "202609050407"


@pytest.fixture
def engine(tmp_path):
    e = make_engine(tmp_path / "k.db")
    Base.metadata.create_all(e)
    with session_scope(e) as s:
        s.add(Race(race_id=RACE, date="2026-12-13", course="阪神", surface="芝", distance=1600, race_class="G1"))
        s.flush()
        s.add(Payout(race_id=RACE, bet_type="複勝", combo="17", amount=530))
        s.commit()
    yield e
    e.dispose()


def item(uid="7", **kw):
    return {
        "uid": uid, "rev": 1, "deleted": False, "created_at": "2026-12-13T03:00:00Z", "race_id": RACE,
        "bet_type": "複勝", "combo": "17", "stake": 200, "source": "recommendation", "notes": None, **kw,
    }


def test_phone_record_is_added_once_and_settled(engine):
    with session_scope(engine) as s:
        assert cloud_sync.apply_changes(s, [item()]) == ["7:1"]
        assert cloud_sync.apply_changes(s, [item()]) == ["7:1"]  # 応答が届かず、もう一度来た場合
        bets = s.scalars(select(BetRecord)).all()
        assert [(b.payout, b.profit) for b in bets] == [(1060, 860)]


def test_unknown_race_waits_and_delete_is_applied(engine):
    with session_scope(engine) as s:
        assert cloud_sync.apply_changes(s, [item(race_id="999999999999")]) == []
        cloud_sync.apply_changes(s, [item()])
        assert cloud_sync.apply_changes(s, [item(rev=2, deleted=True)]) == ["7:2"]
        assert s.scalars(select(BetRecord)).all() == []


def test_sync_sends_only_what_changed(engine):
    sent, changes = [], [item()]

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/sync/changes":
            return httpx.Response(200, json={"items": changes})
        sent.append((req.url.path, json.loads(req.content)))
        return httpx.Response(200, json={})

    client = httpx.Client(base_url="https://example.test", transport=httpx.MockTransport(handler))
    state: dict = {}
    first = publish.sync(client, engine, {"a": {"x": 1}, "b": {"x": 2}}, state)
    assert first == {"snapshots": 2, "bets": 1, "received": 1}
    bets = next(body for path, body in sent if path == "/sync/bets")
    assert bets["applied"] == ["7:1"] and bets["bets"][0]["payout"] == 1060
    assert bets["bets"][0]["race_class"] == "G1"
    assert bets["bets"][0]["race"]["date"] == "2026-12-13"

    changes.clear()
    sent.clear()
    assert publish.sync(client, engine, {"a": {"x": 1}}, state) == {"snapshots": 0, "bets": 0, "received": 0}
    assert sent == [("/sync/snapshots", {"items": [], "removed": ["b"]})]


def test_simulation_is_sent_compressed(engine):
    """そのままでは D1 の上限 (2MB) を超えるため、過去のレースと同じ表に入れる。"""
    sent = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path != "/sync/changes":
            sent.append((req.url.path, json.loads(req.content)))
        return httpx.Response(200, json={"items": []})

    client = httpx.Client(base_url="https://example.test", transport=httpx.MockTransport(handler))
    state: dict = {"paths": {"edge/simulation": "以前の送り方"}}
    body = {"rows": [1, 2]}
    assert publish.sync(client, engine, {"edge/simulation": body}, state)["snapshots"] == 1
    assert [path for path, _ in sent] == ["/sync/archive", "/sync/snapshots"]
    packed = sent[0][1]["items"][0]
    assert packed["key"] == "edge/simulation"
    assert json.loads(gzip.decompress(base64.b64decode(packed["body"]))) == body
    assert sent[1][1]["removed"] == ["edge/simulation"]  # 以前の行が残ると、そちらが返る
    assert publish.sync(client, engine, {"edge/simulation": body}, state)["snapshots"] == 0


def test_snapshot_paths_match_what_the_screen_requests(engine):
    asked = []

    def fetch(path):
        asked.append(path)
        if path.startswith("races/by_date"):
            return {"races": [{"race_id": RACE}]}
        if path.startswith("edge/days/"):
            return {"races": [{"race_id": RACE, "runners": []}]}
        return {} if path.startswith("races/") else None

    out = publish.build_snapshots(fetch, engine, dt.date(2026, 12, 14))
    assert {"races/by_date?date=2026-12-13", f"races/{RACE}", f"edge/races/{RACE}"} <= set(out)
    assert "races/calendar?from=2027-01-01&to=2027-01-31" in out
    assert "edge/report" not in out  # 取得できなかったもの
    assert {"edge/report", "edge/simulation"} <= set(asked)  # モデル画面が読むもの
    assert "races/schedule" in out  # 開催の無い日の画面が読むもの


def test_config_rejects_plain_http(tmp_path, monkeypatch):
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path))
    assert publish.config() is None
    (tmp_path / "publish.json").write_text('{"url": "http://example.test", "token": "t"}', encoding="utf-8")
    with pytest.raises(ValueError):
        publish.config()
