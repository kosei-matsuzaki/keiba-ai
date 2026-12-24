"""購入記録に、そのとき運用していたモデルを残すこと。

モデルを入れ替えたあとも、どのモデルの候補を買った記録かを見分けるために使う。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from core.paths import db_path
from db.models.race import Race
from db.session import make_engine, session_scope


@pytest.fixture
def race_id(api_client: TestClient, monkeypatch) -> str:
    monkeypatch.setattr("api.routers.bets.current_dir", lambda: Path("models/20261224T134542"))
    with session_scope(make_engine(db_path())) as session:
        if session.get(Race, "COND_RACE") is None:
            session.add(Race(race_id="COND_RACE", date="2026-05-31", course="東京",
                             surface="芝", distance=1600, n_runners=8))
    return "COND_RACE"


def test_bets_record_the_model_in_use(api_client: TestClient, race_id: str) -> None:
    one = api_client.post("/api/bets", json={
        "race_id": race_id, "bet_type": "単勝", "combo": "5", "stake": 500, "source": "recommendation",
    })
    bulk = api_client.post("/api/bets/bulk", json={
        "race_id": race_id, "bet_type": "馬連", "source": "recommendation",
        "combos": [{"combo": "1-2", "stake": 100}, {"combo": "1-3", "stake": 100}],
    })
    for bet in [one.json(), *bulk.json()["items"]]:
        assert bet["conditions"] == {"model": "20261224T134542"}


def test_bets_are_recorded_without_a_model(api_client: TestClient, race_id: str, monkeypatch) -> None:
    monkeypatch.setattr("api.routers.bets.current_dir", lambda: None)
    resp = api_client.post("/api/bets", json={
        "race_id": race_id, "bet_type": "単勝", "combo": "5", "stake": 100, "source": "manual",
    })
    assert resp.status_code == 201
    assert resp.json()["conditions"] is None
