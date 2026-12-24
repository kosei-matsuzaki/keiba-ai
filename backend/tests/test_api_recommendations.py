"""Tests for GET /api/recommendations/{race_id}."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ai.core.types import BetCandidate, RecommendationResult
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.model_run import ModelRun
from db.models.payout import Payout
from db.models.race import Race

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _seed_race_and_entries(
    session, race_id: str, n_horses: int = 4, *, with_odds_win: bool = True,
) -> None:
    session.add(Race(
        race_id=race_id,
        date=date.today().isoformat(),
        course="東京",
        surface="芝",
        distance=2000,
        n_runners=n_horses,
    ))
    session.flush()
    for i in range(n_horses):
        hid = f"H_{race_id}_{i}"
        if not session.get(Horse, hid):
            session.add(Horse(horse_id=hid, name=None))
        session.flush()
        session.add(Entry(
            race_id=race_id,
            horse_id=hid,
            post_position=i + 1,
            age=4,
            sex="牡",
            # odds_win に値があると compute_race_odds_with_sources の tansho-implied
            # フォールバックで連系オッズが生成され、odds_source が "live" 扱いになる。
            # 真の "unknown" を再現するテストでは with_odds_win=False を指定する。
            odds_win=(5.0 + i) if with_odds_win else None,
            popularity=i + 1,
            horse_weight=480,
        ))
    session.commit()


def _seed_active_model(session, model_path: str) -> None:
    run = ModelRun(
        created_at="2026-01-01T00:00:00+00:00",
        model_path=model_path,
        is_active=1,
        params_json=None,
        metrics_json=None,
    )
    session.add(run)
    session.commit()


def _fake_predictions_df(race_id: str, n: int = 4) -> pd.DataFrame:
    return pd.DataFrame({
        "horse_id": [f"H_{race_id}_{i}" for i in range(n)],
        "score": [2.0 - i * 0.3 for i in range(n)],
        "win_prob": [0.4 - i * 0.08 for i in range(n)],
        "place_prob": [0.7 - i * 0.1 for i in range(n)],
    })


def _fake_combinations() -> dict:
    """Minimal combination map — all empty lists (recommend_for_race handles empty)."""
    return {bt: [] for bt in ["単勝", "複勝", "馬連", "ワイド", "馬単", "三連複", "三連単"]}


def _fake_recommendation_result(race_id: str, race_budget: int = 5_000) -> RecommendationResult:
    """Return a non-empty RecommendationResult for happy-path assertions."""
    return RecommendationResult(
        race_id=race_id,
        race_budget=race_budget,
        candidates=[
            BetCandidate(
                bet_type="単勝",
                combo="1",
                pattern="box",
                prob=0.4,
                est_odds=10.0,
                ev=4.0,
                stake=500,
                post_positions=(1,),
            ),
            BetCandidate(
                bet_type="馬連",
                combo="1-2",
                pattern="box",
                prob=0.3,
                est_odds=50.0,
                ev=15.0,
                stake=200,
                post_positions=(1, 2),
            ),
        ],
    )


def _fake_recommendation_result_with_null_odds(race_id: str, race_budget: int = 5_000) -> RecommendationResult:
    """Return a RecommendationResult with some null est_odds / ev candidates."""
    return RecommendationResult(
        race_id=race_id,
        race_budget=race_budget,
        candidates=[
            BetCandidate(
                bet_type="単勝",
                combo="3",
                pattern="box",
                prob=0.35,
                est_odds=3.0,
                ev=1.05,
                stake=300,
                post_positions=(3,),
            ),
            BetCandidate(
                bet_type="馬連",
                combo="1-3",
                pattern="box",
                prob=0.2,
                est_odds=None,
                ev=None,
                stake=0,
                post_positions=(1, 3),
            ),
            BetCandidate(
                bet_type="ワイド",
                combo="3-5",
                pattern="box",
                prob=0.4,
                est_odds=None,
                ev=None,
                stake=0,
                post_positions=(3, 5),
            ),
        ],
    )


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

def test_recommendations_no_active_model(api_client: TestClient) -> None:
    """503 when no active model is registered."""
    resp = api_client.get("/api/recommendations/SOMERACE")
    assert resp.status_code == 503


def test_recommendations_race_not_found(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """404 when race_id does not exist in DB."""
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_active_model(session, str(tmp_path / "fake_model"))

    with TestClient(app_with_temp_db) as client:
        resp = client.get("/api/recommendations/NONEXISTENT_RACE")
    assert resp.status_code == 404


def test_recommendations_success(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """Happy path: active model + known race → candidates returned."""
    race_id = "REC_RACE1"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_rec"))

    fake_df = _fake_predictions_df(race_id, n=4)
    fake_result = _fake_recommendation_result(race_id)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=fake_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    assert data["race_id"] == race_id
    assert data["race_budget"] == 5_000
    assert len(data["candidates"]) == 2
    for c in data["candidates"]:
        assert c["stake"] >= 0
        assert isinstance(c["post_positions"], list)


def test_recommendations_stake_cap(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """Total stake across candidates must not exceed the per-race budget.

    Default settings: race_budget=5_000 → 1 レースの合計はこの額以下になる。
    The fake result returns stake=500+200=700, well within cap.
    """
    race_id = "REC_RACE2"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_cap"))

    fake_df = _fake_predictions_df(race_id, n=4)
    fake_result = _fake_recommendation_result(race_id, race_budget=5_000)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=fake_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    # 合計は 1 レース予算を超えない (定額配分のため、予算がそのまま上限になる)
    total_stake = sum(c["stake"] for c in data["candidates"])
    assert total_stake <= data["race_budget"]


def test_recommendations_enabled_bet_types_filter(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """enabled_bet_types setting limits which bet types appear in candidates."""
    race_id = "REC_RACE3"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_filter"))

    fake_df = _fake_predictions_df(race_id, n=4)
    # Result only contains 単勝 (filtered by enabled_bet_types=["単勝"])
    filtered_result = RecommendationResult(
        race_id=race_id,
        race_budget=5_000,
        candidates=[
            BetCandidate(
                bet_type="単勝",
                combo="1",
                pattern="box",
                prob=0.4,
                est_odds=10.0,
                ev=4.0,
                stake=300,
                post_positions=(1,),
            ),
        ],
    )

    captured_enabled: list[list[str]] = []

    def _spy_recommend(**kwargs):  # type: ignore[return]
        captured_enabled.append(kwargs.get("enabled_bet_types") or [])
        return filtered_result

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              side_effect=lambda **kwargs: _spy_recommend(
                  enabled_bet_types=kwargs.get("enabled_bet_types"),
              )),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    bet_types = {c["bet_type"] for c in data["candidates"]}
    # Only 単勝 should be present in this mocked result
    assert bet_types == {"単勝"}


def test_recommendations_use_a_fixed_top_n(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """**狙い方 (上位何頭から組むか) は選択肢にしない。**

    買うかどうかは的中確率の下限で決まるため、頭数を増やしても、下限に満たない
    候補が増えるだけで買い目は変わらない。常に固定値を渡す。
    """
    race_id = "REC_RACE4"
    from ai.betting.strategy import TOP_N_HORSES
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_topn"))

    fake_df = _fake_predictions_df(race_id, n=4)
    captured_args: dict = {}

    def _capture_recommend(**kwargs):
        captured_args.update(kwargs)
        return RecommendationResult(
            race_id=race_id, race_budget=kwargs["race_budget"], candidates=[]
        )

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              side_effect=_capture_recommend),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}?top_n_horses=2")

    assert resp.status_code == 200
    # API が受け取らないクエリは無視され、常に固定値が使用される
    assert captured_args.get("top_n_horses") == TOP_N_HORSES


def test_recommendations_candidates_include_zero_stake(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """candidates array may contain stake=0 entries (keep_zero_stake=True path).

    The API must return these without raising a validation error; stake >= 0
    is the invariant.
    """
    race_id = "REC_RACE_ZS"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_zs"))

    fake_df = _fake_predictions_df(race_id, n=4)
    # Result includes one positive-stake and one zero-stake candidate
    mixed_result = RecommendationResult(
        race_id=race_id,
        race_budget=5_000,
        candidates=[
            BetCandidate(
                bet_type="単勝",
                combo="1",
                pattern="box",
                prob=0.4,
                est_odds=10.0,
                ev=4.0,
                stake=500,
                post_positions=(1,),
            ),
            BetCandidate(
                bet_type="馬連",
                combo="2-3",
                pattern="nagashi",
                prob=0.1,
                est_odds=5.0,
                ev=0.5,
                stake=0,
                post_positions=(2, 3),
            ),
        ],
    )

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=mixed_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    stakes = [c["stake"] for c in data["candidates"]]
    # All stakes are non-negative
    assert all(s >= 0 for s in stakes)
    # At least one zero-stake candidate is present
    assert 0 in stakes


def test_recommendations_top_k_param(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """top_k query param is forwarded to predict_race_with_combinations."""
    race_id = "REC_RACE5"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_topk"))

    fake_df = _fake_predictions_df(race_id, n=4)
    captured_top_k: dict = {}

    def _spy_combinations(
        model, frame, session, top_k_combinations=None,
        race_odds=None, race_odds_sources=None,
    ):
        captured_top_k["top_k"] = top_k_combinations
        return _fake_combinations()

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              side_effect=_spy_combinations),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=RecommendationResult(
                  race_id=race_id, race_budget=5_000, candidates=[]
              )),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}?top_k=10")

    assert resp.status_code == 200
    assert captured_top_k.get("top_k") == 10


def test_recommendations_empty_candidates(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """When recommend_for_race returns no candidates (all EV <= 1.0), response is 200 with empty list."""
    race_id = "REC_RACE6"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_empty"))

    fake_df = _fake_predictions_df(race_id, n=4)
    empty_result = RecommendationResult(
        race_id=race_id,
        race_budget=5_000,
        candidates=[],
    )

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=empty_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    assert data["candidates"] == []


def test_recommendations_odds_source_unknown_when_no_odds(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """odds_source='unknown' when no live or past odds are available (today's race)."""
    race_id = "REC_RACE_ODDS_UNKNOWN"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        # No odds_win on entries → no tansho-implied fallback → 真の unknown
        _seed_race_and_entries(session, race_id, n_horses=4, with_odds_win=False)
        _seed_active_model(session, str(tmp_path / "fake_model_unknown"))

    fake_df = _fake_predictions_df(race_id, n=4)
    fake_result = _fake_recommendation_result(race_id)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=fake_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    # Today's race with no live_odds → unknown (past fallback skipped for today)
    assert data["odds_source"] == "unknown"


def test_recommendations_odds_source_live_for_today_market_odds(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """odds_source='live' for a today race whose market (単勝) odds are known.

    live_odds テーブルの廃止後は、当日レースの市場オッズ(entries.odds_win)が
    confirmed の単勝オッズとして渡され、high-level label は "live" になる。
    """
    race_id = "REC_RACE_ODDS_LIVE"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        # date=today (default) + odds_win あり (default) → confirmed の単勝オッズが入る
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_live"))

    fake_df = _fake_predictions_df(race_id, n=4)

    # predict_race_with_combinations spy: verifies race_odds is passed
    captured_race_odds: dict = {}

    def _spy_combinations(
        model, frame, session, top_k_combinations=None,
        race_odds=None, race_odds_sources=None,
    ):
        captured_race_odds["value"] = race_odds
        return _fake_combinations()

    fake_result = _fake_recommendation_result(race_id)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              side_effect=_spy_combinations),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=fake_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    assert data["odds_source"] == "live"
    # race_odds dict was passed to predict_race_with_combinations, with 単勝 confirmed
    assert captured_race_odds["value"] is not None
    assert "単勝" in captured_race_odds["value"]


def test_recommendations_odds_source_past_for_past_race(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """odds_source='past' when no live odds but past-race payouts are available."""
    from datetime import date, timedelta
    race_id = "REC_RACE_PAST_ODDS"
    past_date = (date.today() - timedelta(days=1)).isoformat()

    from core.paths import db_path
    from db.models.horse import Horse
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        # Seed a past race with payouts
        session.add(Race(
            race_id=race_id,
            date=past_date,
            course="東京",
            surface="芝",
            distance=2000,
            n_runners=4,
        ))
        session.flush()
        for i in range(4):
            hid = f"H_{race_id}_{i}"
            if not session.get(Horse, hid):
                session.add(Horse(horse_id=hid, name=None))
            session.flush()
            session.add(Entry(
                race_id=race_id,
                horse_id=hid,
                post_position=i + 1,
                age=4,
                sex="牡",
                odds_win=5.0 + i,
                popularity=i + 1,
                horse_weight=480,
                finish_position=i + 1,
            ))
        session.flush()
        session.add(Payout(race_id=race_id, bet_type="馬連", combo="1-2", amount=4000))
        session.commit()
        _seed_active_model(session, str(tmp_path / "fake_model_past"))

    fake_df = _fake_predictions_df(race_id, n=4)
    fake_result = _fake_recommendation_result(race_id)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=fake_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    assert data["odds_source"] == "past"


def test_recommendations_null_est_odds_candidates(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """candidates with est_odds=null and ev=null serialize correctly (no validation error)."""
    race_id = "REC_RACE_NULL_ODDS"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_null"))

    fake_df = _fake_predictions_df(race_id, n=4)
    null_result = _fake_recommendation_result_with_null_odds(race_id)

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              return_value=null_result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    candidates = data["candidates"]
    assert len(candidates) == 3

    # The 単勝 candidate has real odds
    tan_cand = next(c for c in candidates if c["bet_type"] == "単勝")
    assert tan_cand["est_odds"] == pytest.approx(3.0)
    assert tan_cand["ev"] == pytest.approx(1.05)

    # The 馬連 and ワイド candidates have null odds
    null_cands = [c for c in candidates if c["est_odds"] is None]
    assert len(null_cands) == 2
    for nc in null_cands:
        assert nc["est_odds"] is None
        assert nc["ev"] is None
        assert nc["stake"] == 0


# ── per-race override tests ───────────────────────────────────────────────────
# 全レース共通の値は Settings で設定し、券種と予算はレースごとに上書きできる。


def _capture_recommend_kwargs(captured: dict):
    """recommend_for_race に渡った引数を記録して固定の結果を返すスパイ。"""
    from ai.betting.strategy import BetCandidate, RecommendationResult

    def _spy(**kwargs):
        captured.update(kwargs)
        return RecommendationResult(
            race_id=kwargs["race_id"],
            race_budget=kwargs["race_budget"],
            candidates=[
                BetCandidate(
                    bet_type="単勝",
                    combo="1",
                    pattern="box",
                    prob=0.4,
                    est_odds=10.0,
                    ev=4.0,
                    stake=300,
                    post_positions=(1,),
                ),
            ],
        )

    return _spy


def _run_with_query(app, tmp_path, race_id: str, query: str, captured: dict):
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / f"fake_model_{race_id}"))

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race",
              return_value=_fake_predictions_df(race_id, n=4)),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race",
              side_effect=_capture_recommend_kwargs(captured)),
        TestClient(app) as client,
    ):
        return client.get(f"/api/recommendations/{race_id}{query}")


def test_recommendations_uses_settings_when_no_override(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """クエリ未指定なら Settings の値がそのまま使用される。"""
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR1", "", captured)

    assert resp.status_code == 200
    assert captured["race_budget"] == 5_000  # settings の既定値
    # 点数は確信度から決まる (確率モデル未設定なら基準の 5 点)
    assert captured["points_by_bet_type"] == {"単勝": 5, "複勝": 5}


def test_recommendations_race_budget_override(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """このレースだけ予算を絞れる。"""
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR2", "?race_budget=20000", captured)

    assert resp.status_code == 200
    assert captured["race_budget"] == 20_000
    assert resp.json()["race_budget"] == 20_000


def test_recommendations_bet_types_override(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """このレースに限り券種を絞り込める (カンマ区切り)。"""
    captured: dict = {}
    resp = _run_with_query(
        app_with_temp_db, tmp_path, "REC_OVR3", "?bet_types=単勝,複勝", captured
    )

    assert resp.status_code == 200
    assert captured["enabled_bet_types"] == ["単勝", "複勝"]


def test_recommendations_no_longer_takes_a_stake_unit(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """**1 点 = 100 円は固定。** 厚みは金額ではなく点数で表す。"""
    captured: dict = {}
    resp = _run_with_query(
        app_with_temp_db, tmp_path, "REC_OVR4", "?stake_unit=500", captured
    )

    assert resp.status_code == 200
    # API が受け取らないクエリのため無視される
    assert "stake_unit" not in captured
    assert resp.json()["stake_unit"] == 100


def test_recommendations_no_longer_takes_an_ev_threshold(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """**EV 閾値は推奨に渡さない** (2026-08-28 に全券種で廃止)。"""
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR8", "", captured)

    assert resp.status_code == 200
    assert "min_ev" not in captured
    assert "min_ev_by_bet_type" not in captured


def test_recommendations_unknown_bet_type_returns_422(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """存在しない券種は 422 にする。通知せずに無視すると、指定しても反映されない状態になる。"""
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR5", "?bet_types=単勝,五連単", captured)

    assert resp.status_code == 422
    assert "五連単" in resp.json()["detail"]


def test_recommendations_empty_bet_types_returns_422(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR6", "?bet_types=", captured)

    assert resp.status_code == 422


def test_recommendations_race_budget_below_minimum_returns_422(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    captured: dict = {}
    resp = _run_with_query(app_with_temp_db, tmp_path, "REC_OVR7", "?race_budget=50", captured)

    assert resp.status_code == 422


def test_recommendations_do_not_use_any_ev_threshold(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """**どの券種にも EV 閾値を渡さない。** 単勝のみオッズ下限を持つ。

    単勝・複勝は、較正済み確率を EV 条件に使用すると大穴を多く買い、回収率が
    それぞれ 0.931→0.698 / 0.887→0.654 に低下するため先に廃止した。連系も
    2026-08-28 に廃止した (閾値 1.1 に根拠が無く、確率順への変更で 0.849 → 0.877)。
    """
    race_id = "REC_RACE_NO_EV"
    from api.deps import get_settings_store
    from core.paths import db_path
    from core.settings_store import SettingsStore
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_no_ev"))

    store = SettingsStore(tmp_path / "settings.json")
    store.save({"win_min_odds": 1.5})

    fake_df = _fake_predictions_df(race_id, n=4)
    captured: dict = {}

    def _spy(**kwargs):
        captured.update(kwargs)
        return RecommendationResult(
            race_id=race_id, race_budget=kwargs["race_budget"], candidates=[]
        )

    app_with_temp_db.dependency_overrides[get_settings_store] = lambda: store
    try:
        with (
            patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
            patch("api.routers.recommendations.predict_race", return_value=fake_df),
            patch("api.routers.recommendations.predict_race_with_combinations",
                  return_value=_fake_combinations()),
            patch("api.routers.recommendations.recommend_for_race", side_effect=_spy),
            TestClient(app_with_temp_db) as client,
        ):
            resp = client.get(f"/api/recommendations/{race_id}")
    finally:
        app_with_temp_db.dependency_overrides.pop(get_settings_store, None)

    assert resp.status_code == 200
    # 渡されるのは単勝のオッズ下限のみ。EV 閾値は全券種で廃止済み。
    assert captured["win_min_odds"] == 1.5
    assert "min_ev" not in captured
    assert "min_ev_by_bet_type" not in captured


def test_recommendations_pass_combo_floor_from_settings(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """連系の点数は固定値ではなく **的中確率の下限** で決まる。

    設定した下限がそのまま recommend_for_race に渡ること (レースごとに
    買う点数が変わる仕組みが機能していること) を確認する。
    """
    race_id = "REC_RACE_FLOOR"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_floor"))

    fake_df = _fake_predictions_df(race_id, n=4)
    captured: dict = {}

    def _capture(**kwargs):
        captured.update(kwargs)
        return RecommendationResult(
            race_id=race_id, race_budget=kwargs["race_budget"], candidates=[]
        )

    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race", return_value=fake_df),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race", side_effect=_capture),
        TestClient(app_with_temp_db) as client,
    ):
        client.put("/api/settings", json={"combo_min_hit_prob": {"馬連": 0.09}})
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    assert captured["min_hit_prob_by_bet_type"] == {"馬連": 0.09}


def test_response_field_names_match_the_screen(
    app_with_temp_db: FastAPI,
    tmp_path: Path,
) -> None:
    """応答のフィールド名を画面の用語に合わせる。

    2026-09-05 まで **名前が入れ違っていた**: 画面「確信度」の列が `prob`、
    画面「確率モデル」の列が `confidence` で、コードのみを読むと必ず取り違える状態だった。
    旧名に戻した場合に検知できるようにする。

    - `confidence`                   → 画面「確信度」(買う順序を決める値)
    - `probability_model_confidence` → 画面「確率モデル」
    """
    race_id = "REC_RACE_NAMES"
    from core.paths import db_path
    from db.session import make_engine, session_scope

    engine = make_engine(db_path())
    with session_scope(engine) as session:
        _seed_race_and_entries(session, race_id, n_horses=4)
        _seed_active_model(session, str(tmp_path / "fake_model_names"))

    result = RecommendationResult(
        race_id=race_id,
        race_budget=5_000,
        candidates=[
            BetCandidate(
                bet_type="単勝", combo="1", pattern="box", prob=0.4,
                est_odds=10.0, ev=4.0, stake=500, post_positions=(1,),
            ),
        ],
    )
    with (
        patch("api.routers.recommendations.load_model_full", return_value=MagicMock()),
        patch("api.routers.recommendations.predict_race",
              return_value=_fake_predictions_df(race_id, n=4)),
        patch("api.routers.recommendations.predict_race_with_combinations",
              return_value=_fake_combinations()),
        patch("api.routers.recommendations.recommend_for_race", return_value=result),
        TestClient(app_with_temp_db) as client,
    ):
        resp = client.get(f"/api/recommendations/{race_id}")

    assert resp.status_code == 200
    data = resp.json()
    c = data["candidates"][0]
    assert "prob" not in c, "旧名が残っている (画面「確信度」は confidence)"
    assert c["confidence"] == 0.4
    assert "probability_model_confidence" in c
    assert "place_confidence" not in data
    assert "place_probability_model_confidence" in data
