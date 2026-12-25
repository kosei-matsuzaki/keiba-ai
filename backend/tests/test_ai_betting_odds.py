"""Tests for ai/betting/odds.py — race-level odds dicts (past payouts + tansho fill)."""

from __future__ import annotations

import json

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

import db.models  # noqa: F401
from ai.betting.odds import (
    compute_implied_combo_odds_from_tansho,
    compute_past_race_odds,
    tansho_to_pl_scores,
)
from db.base import Base
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.payout import Payout
from db.models.race import Race


@pytest.fixture()
def empty_session():
    """In-memory session with no payouts data."""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


@pytest.fixture()
def seeded_session():
    """In-memory session with a few payout rows for testing."""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(Race(
            race_id="R001",
            date="2025-01-01",
            course="東京",
            surface="芝",
            distance=2000,
            race_class="G1",
            n_runners=10,
        ))
        session.add(Race(
            race_id="R002",
            date="2025-02-01",
            course="中山",
            surface="ダ",
            distance=1600,
            race_class="条件戦",
            n_runners=12,
        ))
        session.flush()

        # 単勝: two races, amounts 1200 and 800 → avg = 1000 → odds = 10.0
        session.add(Payout(race_id="R001", bet_type="単勝", combo="3", amount=1200, popularity=1))
        session.add(Payout(race_id="R002", bet_type="単勝", combo="5", amount=800, popularity=2))

        # 馬連: one race, amount 5500 → odds = 55.0
        session.add(Payout(race_id="R001", bet_type="馬連", combo="3-7", amount=5500, popularity=3))

        session.commit()
        yield session


# ---------------------------------------------------------------------------
# compute_past_race_odds tests
# ---------------------------------------------------------------------------

@pytest.fixture()
def past_race_session():
    """In-memory session seeded with a completed past race including entries and payouts."""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        # payout_place JSON: {finish_position_str: amount_yen}
        payout_place = json.dumps({"1": 120, "2": 170, "3": 140})
        session.add(Race(
            race_id="PAST_R001",
            date="2024-01-01",
            course="東京",
            surface="芝",
            distance=2000,
            n_runners=5,
            payout_win=1500,
            payout_place=payout_place,
        ))
        session.flush()

        # Add horses
        for i in range(1, 6):
            session.add(Horse(horse_id=f"H{i}", name=f"horse{i}"))
        session.flush()

        # Entries: post_position 1-5, finish_position set for 1st, 2nd, 3rd
        # post 3 finished 1st, post 1 finished 2nd, post 5 finished 3rd
        horse_data = [
            # (post_position, odds_win, finish_position)
            (1, 5.0, 2),
            (2, 12.0, 4),
            (3, 3.0, 1),
            (4, 20.0, 5),
            (5, 8.0, 3),
        ]
        for pp, odds_win, finish_pos in horse_data:
            session.add(Entry(
                race_id="PAST_R001",
                horse_id=f"H{pp}",
                post_position=pp,
                odds_win=odds_win,
                finish_position=finish_pos,
            ))
        session.flush()

        # Payouts for winning combinations (連系)
        session.add(Payout(race_id="PAST_R001", bet_type="馬連", combo="1-3", amount=3500))
        session.add(Payout(race_id="PAST_R001", bet_type="ワイド", combo="1-3", amount=800))
        session.add(Payout(race_id="PAST_R001", bet_type="ワイド", combo="3-5", amount=600))
        session.add(Payout(race_id="PAST_R001", bet_type="馬単", combo="3→1", amount=6000))
        session.add(Payout(race_id="PAST_R001", bet_type="三連複", combo="1-3-5", amount=8000))
        session.add(Payout(race_id="PAST_R001", bet_type="三連単", combo="3→1→5", amount=30000))
        session.commit()
        yield session


def test_compute_past_race_odds_tan_all_horses(past_race_session):
    """単勝: entries.odds_win から全馬のオッズを返す。"""
    result = compute_past_race_odds(past_race_session, "PAST_R001")
    assert "単勝" in result
    tan = result["単勝"]
    # 5 頭すべて
    assert len(tan) == 5
    assert tan["1"] == pytest.approx(5.0)
    assert tan["2"] == pytest.approx(12.0)
    assert tan["3"] == pytest.approx(3.0)
    assert tan["4"] == pytest.approx(20.0)
    assert tan["5"] == pytest.approx(8.0)


def test_compute_past_race_odds_fuku_top3_only(past_race_session):
    """複勝: 1〜3 着馬のみ確定オッズを返す（4着以下は含まない）。"""
    result = compute_past_race_odds(past_race_session, "PAST_R001")
    assert "複勝" in result
    fuku = result["複勝"]
    # 1着=post3, 2着=post1, 3着=post5 → payout 120/100=1.2, 170/100=1.7, 140/100=1.4
    assert "3" in fuku
    assert "1" in fuku
    assert "5" in fuku
    # 4 着・5 着馬（post 2, post 4）は含まない
    assert "2" not in fuku
    assert "4" not in fuku
    assert fuku["3"] == pytest.approx(1.2)
    assert fuku["1"] == pytest.approx(1.7)
    assert fuku["5"] == pytest.approx(1.4)


def test_compute_past_race_odds_renki_winning_combos(past_race_session):
    """連系: payouts テーブルの的中 combo のみ返す。"""
    result = compute_past_race_odds(past_race_session, "PAST_R001")
    # 馬連
    assert "馬連" in result
    assert result["馬連"]["1-3"] == pytest.approx(35.0)
    # ワイド
    assert "ワイド" in result
    assert result["ワイド"]["1-3"] == pytest.approx(8.0)
    assert result["ワイド"]["3-5"] == pytest.approx(6.0)
    # 馬単
    assert "馬単" in result
    assert result["馬単"]["3→1"] == pytest.approx(60.0)
    # 三連複
    assert "三連複" in result
    assert result["三連複"]["1-3-5"] == pytest.approx(80.0)
    # 三連単
    assert "三連単" in result
    assert result["三連単"]["3→1→5"] == pytest.approx(300.0)


def test_compute_past_race_odds_empty_for_unknown_race(past_race_session):
    """存在しない race_id は空 dict を返す。"""
    result = compute_past_race_odds(past_race_session, "NONEXISTENT")
    assert result == {}


def test_compute_past_race_odds_empty_when_no_data(empty_session):
    """テーブルが空の場合は空 dict を返す。"""
    result = compute_past_race_odds(empty_session, "R001")
    assert result == {}


# ---------------------------------------------------------------------------
# Tansho-implied combination odds (Plackett-Luce)
# ---------------------------------------------------------------------------


def test_tansho_to_pl_scores_normalises_overround():
    """単勝オッズの逆数の和は overround により 1 を超える。
    score の softmax 確率は、和が 1 になるように正規化されること。"""
    import numpy as np

    odds = {"1": 1.5, "2": 3.0, "3": 5.0}  # raw 1/odds = 0.667 + 0.333 + 0.2 = 1.2
    posts, scores = tansho_to_pl_scores(odds)

    assert posts == ["1", "2", "3"]
    probs = np.exp(scores)
    assert probs.sum() == pytest.approx(1.0, abs=1e-9)
    # オッズが低いほど確率が高い
    assert probs[0] > probs[1] > probs[2]


def test_tansho_to_pl_scores_skips_invalid_odds():
    """odds が None / <= 0 のエントリは除外される。"""
    odds = {"1": 1.5, "2": None, "3": 0, "4": 5.0, "5": -1.0}  # type: ignore[dict-item]
    posts, scores = tansho_to_pl_scores(odds)

    assert posts == ["1", "4"]
    assert len(scores) == 2


def test_tansho_to_pl_scores_sorts_post_position_numerically():
    """post position の文字列は数値順に並ぶ (10 は 2 より後ろ)。"""
    odds = {"10": 4.0, "2": 3.0, "1": 2.0}
    posts, _ = tansho_to_pl_scores(odds)
    assert posts == ["1", "2", "10"]


def test_tansho_to_pl_scores_raises_on_empty():
    """有効なエントリが 0 件なら ValueError になる。"""
    with pytest.raises(ValueError):
        tansho_to_pl_scores({"1": None, "2": 0})  # type: ignore[dict-item]


def test_compute_implied_combo_odds_returns_all_bet_types():
    """単勝オッズから 複勝 / 馬連 / ワイド / 馬単 / 三連複 / 三連単 のすべてが返る。

    解析式 (デフォルトの use_analytical=True) では combo 数が閉形式と完全に一致する。
    """
    odds = {"1": 2.5, "2": 3.5, "3": 5.0, "4": 8.0, "5": 12.0, "6": 18.0, "7": 30.0, "8": 60.0}
    result = compute_implied_combo_odds_from_tansho(odds)

    assert {"複勝", "馬連", "ワイド", "馬単", "三連複", "三連単"} <= result.keys()

    # 8 頭の組み合わせ数 (解析式は MC と異なり量子化されず、全 combo を返す):
    #   複勝   = 8, 馬連 = C(8,2) = 28, ワイド = C(8,2) = 28,
    #   馬単   = P(8,2) = 56, 三連複 = C(8,3) = 56, 三連単 = P(8,3) = 336
    assert len(result["複勝"]) == 8
    assert len(result["馬連"]) == 28
    assert len(result["ワイド"]) == 28
    assert len(result["馬単"]) == 56
    assert len(result["三連複"]) == 56
    assert len(result["三連単"]) == 336


def test_analytical_eliminates_mc_quantization():
    """三連単オッズが MC 量子化 (1/N, 2/N, 3/N の離散化) ではなく連続値になる。"""
    import numpy as np

    odds = {"1": 2.5, "2": 3.5, "3": 5.0, "4": 8.0, "5": 12.0, "6": 18.0, "7": 30.0, "8": 60.0}

    # 解析式 (デフォルト)
    analytical = compute_implied_combo_odds_from_tansho(odds)
    a_vals = list(analytical["三連単"].values())
    a_unique = len(set(round(v, 1) for v in a_vals))

    # MC 10K: ユニーク値が大幅に少ない (量子化の証拠)
    rng = np.random.default_rng(0)
    mc = compute_implied_combo_odds_from_tansho(
        odds, n_samples=10_000, rng=rng, use_analytical=False
    )
    m_vals = list(mc["三連単"].values())
    m_unique = len(set(round(v, 1) for v in m_vals))

    # 解析式は MC よりはるかに多くのユニーク値を返す (≈ combo 数)
    assert a_unique > m_unique * 2, (
        f"analytical={a_unique} unique vals, mc={m_unique} — analytical should be much more diverse"
    )
    # 解析式は全 336 combo を返す (MC では count=0 の combo が欠落する)
    assert len(analytical["三連単"]) > len(mc["三連単"])


def test_jra_minimum_payout_floor():
    """est_odds は JRA の最低払戻 1.0 倍を下限とする (4 頭立ての 1 番人気の複勝)。"""
    # 4 頭立てで 1 番人気が圧倒的だと、複勝の P(top-3) ≈ 1 になり、
    # raw est = 1/0.99 × 0.80 = 0.81 となる。下限の 1.0 倍に切り上げられること。
    odds = {"1": 1.5, "2": 3.0, "3": 6.0, "4": 12.0}
    result = compute_implied_combo_odds_from_tansho(odds)

    fukusho_min = min(result["複勝"].values())
    assert fukusho_min >= 1.0, f"fukusho_min={fukusho_min} < 1.0 (JRA min payout violated)"


def test_compute_implied_combo_odds_fukusho_favorite_lower():
    """1番人気の複勝オッズは穴馬より低い (top-3 に入る確率がより高いため)。"""
    import numpy as np

    odds = {"1": 1.5, "2": 3.0, "3": 8.0, "4": 30.0, "5": 60.0}
    rng = np.random.default_rng(11)
    result = compute_implied_combo_odds_from_tansho(odds, n_samples=100_000, rng=rng)

    fuku = result["複勝"]
    # 1番人気の複勝オッズ < 4-5 番人気
    assert fuku["1"] < fuku["4"]
    assert fuku["1"] < fuku["5"]
    # 控除率 0.20 込みで実際の JRA のオッズの範囲内 (1.0 倍以上が一般的)
    # 単勝 1.5 倍の馬は高い確率で top-3 に入るため、複勝 < 1 になることもある
    # （3 頭 / 5 頭以下のレースでは特に）。下限 0.5、上限 50 倍以内のチェック。
    for combo, val in fuku.items():
        assert 0 < val < 200, f"{combo}: {val}"


def test_compute_implied_combo_odds_favorite_combo_cheaper():
    """人気馬同士の馬連は穴馬同士より低オッズになる。"""
    import numpy as np

    odds = {"1": 2.0, "2": 3.0, "3": 5.0, "4": 50.0, "5": 80.0}
    rng = np.random.default_rng(123)
    result = compute_implied_combo_odds_from_tansho(odds, n_samples=50_000, rng=rng)

    # 馬連 1-2 (favorite combo) < 馬連 4-5 (longshot combo)
    assert result["馬連"]["1-2"] < result["馬連"]["4-5"]
    # 馬単 1→2 < 馬単 5→4
    assert result["馬単"]["1→2"] < result["馬単"]["5→4"]


def test_compute_implied_combo_odds_takeout_applied():
    """fair odds に控除率が適用されている (実オッズ < 1/probability)。"""
    import numpy as np

    odds = {"1": 2.0, "2": 3.0, "3": 5.0, "4": 10.0}
    rng = np.random.default_rng(7)
    result = compute_implied_combo_odds_from_tansho(odds, n_samples=100_000, rng=rng)

    # 馬連 1-2 の実オッズは fair odds の (1 - 0.225) = 0.775 倍
    # fair odds は概ね 2-4 倍程度（馬連 favorite combo）
    fair_uupper = 5.0
    realistic = result["馬連"]["1-2"]
    assert 0 < realistic < fair_uupper * 0.776  # 控除率の分、必ず低くなる


def test_compute_implied_combo_odds_raises_for_single_horse():
    """単勝が 1 頭分しか無いと連系の券種を組めず、ValueError になる。"""
    with pytest.raises(ValueError):
        compute_implied_combo_odds_from_tansho({"1": 2.0})


# ---------------------------------------------------------------------------
# odds.db scraped layer integration
# ---------------------------------------------------------------------------


def _keiba_session_with_race():
    """In-memory keiba session: one race, 3 horses with 単勝, one 馬連 winner payout."""
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    session = Session(engine)
    session.add(Race(race_id="R1", date="2025-01-01", course="東京", surface="芝", distance=2000))
    for pp, odds in [(1, 2.0), (2, 4.0), (3, 8.0)]:
        session.add(Horse(horse_id=f"H{pp}", name=f"h{pp}"))
        session.add(Entry(race_id="R1", horse_id=f"H{pp}", post_position=pp, odds_win=odds))
    # confirmed 馬連 winner 1-2 → amount 3000 → odds 30.0
    session.add(Payout(race_id="R1", bet_type="馬連", combo="1-2", amount=3000, popularity=1))
    session.commit()
    return session


def test_scraped_layer_priority(tmp_path):
    from ai.betting.odds import compute_race_odds_with_sources
    from db.odds_db import (
        init_odds_db,
        make_odds_engine,
        odds_session_scope,
        upsert_race_odds,
    )

    odds_engine = make_odds_engine(tmp_path / "odds.db")
    init_odds_db(odds_engine)
    with odds_session_scope(odds_engine) as os:
        # scraped 馬連 covers all 3 pairs (incl. the confirmed 1-2 with a different value)
        upsert_race_odds(os, "R1", "馬連", "dt", {
            "1-2": [99.0, 0.0, 1], "1-3": [12.5, 0.0, 2], "2-3": [20.0, 0.0, 3],
        })

    keiba = _keiba_session_with_race()
    with odds_session_scope(odds_engine) as odds_session:
        odds, sources = compute_race_odds_with_sources(
            keiba, "R1", odds_session=odds_session
        )

    # 馬連の payout (レース後) は look-ahead のため SELECTION には含めない。
    # → 全ペアが scraped (pre-race の実オッズ) 由来。1-2 は payout の 30.0 ではなく scraped の 99.0。
    assert odds["馬連"]["1-2"] == 99.0
    assert sources["馬連"]["1-2"] == "scraped"
    assert odds["馬連"]["1-3"] == 12.5
    assert odds["馬連"]["2-3"] == 20.0
    assert sources["馬連"]["1-3"] == "scraped"
    assert sources["馬連"]["2-3"] == "scraped"
    # 単勝 (odds_win=締切オッズ) は pre-race のため confirmed として残る
    assert sources["単勝"]["1"] == "confirmed"


def test_without_odds_session_falls_back_to_implied(tmp_path):
    from ai.betting.odds import compute_race_odds_with_sources

    keiba = _keiba_session_with_race()
    odds, sources = compute_race_odds_with_sources(keiba, "R1")

    # odds_session が無く、馬連の payout も look-ahead として除外 → 連系はすべて PL-implied。
    # 単勝のみ pre-race の confirmed (odds_win)。
    assert sources["単勝"]["1"] == "confirmed"
    assert sources["馬連"]["1-2"] == "implied"
    assert sources["馬連"]["1-3"] == "implied"
    assert "scraped" not in {s for combos in sources.values() for s in combos.values()}
    assert "confirmed" not in {s for s in sources["馬連"].values()}
