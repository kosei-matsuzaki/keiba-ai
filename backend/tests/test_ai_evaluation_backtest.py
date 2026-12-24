"""Tests for ai/evaluation/backtest.py — backtest metrics."""

from __future__ import annotations

import datetime
import json
import math
import os

import numpy as np
import pandas as pd
import pytest
from sqlalchemy import create_engine

import db.models  # noqa: F401
from ai.evaluation.backtest import _binary_nll, evaluate
from tests.synthetic import make_synthetic_db, train_synthetic_nn


@pytest.fixture(scope="module")
def trained_scenario(tmp_path_factory):
    tmp_path = tmp_path_factory.mktemp("evaluate")
    db_file = tmp_path / "test.db"
    engine = create_engine(f"sqlite:///{db_file}", future=True)
    make_synthetic_db(engine, n_races=30, n_horses_per_race=10, days_back=180, seed=99)

    # Set KEIBA_DATA_DIR only while training so the model lands under tmp;
    # restore afterwards to avoid leaking into other test modules.
    prev = os.environ.get("KEIBA_DATA_DIR")
    os.environ["KEIBA_DATA_DIR"] = str(tmp_path / "data")
    try:
        model_dir = train_synthetic_nn(db_file)
    finally:
        if prev is None:
            os.environ.pop("KEIBA_DATA_DIR", None)
        else:
            os.environ["KEIBA_DATA_DIR"] = prev
    return db_file, model_dir


def test_evaluate_returns_all_metric_keys(trained_scenario):
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)

    required_keys = {
        "ndcg1", "ndcg3", "top1_hit", "place_hit",
        "win_bets", "win_invested", "win_gross_payout", "payback_win", "n_races",
    }
    assert required_keys.issubset(metrics.keys()), (
        f"Missing keys: {required_keys - metrics.keys()}"
    )


def test_evaluate_reports_log_loss_against_market(trained_scenario):
    """本命の log-loss と、同じレース集合での市場 (1/オッズ) の log-loss を返す。

    確率モデルの採否はこの比較で決めるため、片方のみでは判断できない。
    """
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)

    assert "log_loss" in metrics
    assert "market_log_loss" in metrics
    # 二値 NLL は非負。クリップしているため発散しない。
    for key in ("log_loss", "market_log_loss"):
        value = metrics[key]
        assert value >= 0.0, f"{key} が負: {value}"
        assert value < 20.0, f"{key} が発散している: {value}"


def test_binary_nll_matches_definition():
    """-log(p) / -log(1-p)。確率が 0 や 1 でも発散しない。"""
    assert _binary_nll(0.5, 1) == pytest.approx(math.log(2))
    assert _binary_nll(0.5, 0) == pytest.approx(math.log(2))
    # 当たったのに確率 0 と予測した場合は大きな罰を与えるが、有限に収まる
    assert _binary_nll(0.0, 1) > 10.0
    assert math.isfinite(_binary_nll(0.0, 1))
    assert math.isfinite(_binary_nll(1.0, 0))


def test_evaluate_records_eval_window(trained_scenario):
    """どの期間で計測した数値かを metrics に記録する (窓が異なる値を並べないため)。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)
    assert metrics["eval_start"] is not None
    assert metrics["eval_end"] is not None
    assert metrics["eval_start"] <= metrics["eval_end"]


def test_evaluate_payback_semantics(trained_scenario):
    """payback_win = gross_payout / invested。1.0 が損益分岐点。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)

    if metrics["win_bets"] == 0:
        return  # synthetic データでベットが発生しない場合はスキップ

    expected = metrics["win_gross_payout"] / metrics["win_invested"]
    assert abs(metrics["payback_win"] - expected) < 1e-9
    assert metrics["payback_win"] >= 0.0  # 払戻金は非負


def test_evaluate_n_races_positive(trained_scenario):
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)
    assert metrics["n_races"] > 0


def test_evaluate_hit_rates_in_range(trained_scenario):
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)

    import math
    if not math.isnan(metrics["top1_hit"]):
        assert 0.0 <= metrics["top1_hit"] <= 1.0
    if not math.isnan(metrics["place_hit"]):
        assert 0.0 <= metrics["place_hit"] <= 1.0


def test_evaluate_with_baseline_returns_nested(trained_scenario):
    """baseline=='favorite' でネスト dict {model, baseline_favorite, delta} を返す。"""
    db_file, model_dir = trained_scenario
    out = evaluate(model_path=model_dir, db=db_file, baseline="favorite")

    assert set(out.keys()) == {"model", "baseline_favorite", "delta"}

    flat_keys = {
        "ndcg1", "ndcg3", "top1_hit", "place_hit",
        "win_bets", "win_invested", "win_gross_payout", "payback_win",
        "place_bets", "place_invested", "place_gross_payout", "payback_place",
        "n_races",
    }
    assert flat_keys.issubset(out["model"].keys())
    assert flat_keys.issubset(out["baseline_favorite"].keys())

    # baseline は毎レース 1 番人気に win/place を 1 ベットずつ賭ける。
    # 評価対象に有効なレースが存在する場合は win_bets > 0 になる
    if out["baseline_favorite"]["n_races"] > 0:
        assert out["baseline_favorite"]["win_bets"] == out["baseline_favorite"]["n_races"]


def test_evaluate_baseline_unchanged_default(trained_scenario):
    """baseline を渡さなければ既存どおり flat dict を返す（後方互換）。"""
    db_file, model_dir = trained_scenario
    out = evaluate(model_path=model_dir, db=db_file)
    # ネスト dict の最上位キーが含まれていないことを確認
    assert "model" not in out
    assert "baseline_favorite" not in out
    assert "delta" not in out
    assert "ndcg1" in out  # flat 構造


def test_evaluate_baseline_delta_consistency(trained_scenario):
    """delta = model − baseline の関係が成立する（NaN 以外）。"""
    db_file, model_dir = trained_scenario
    out = evaluate(model_path=model_dir, db=db_file, baseline="favorite")

    import math
    for key in ["ndcg1", "ndcg3", "top1_hit", "place_hit", "payback_win", "payback_place"]:
        d = out["delta"][key]
        m = out["model"][key]
        b = out["baseline_favorite"][key]
        if math.isnan(m) or math.isnan(b):
            assert math.isnan(d), f"{key}: expected NaN delta when input is NaN"
        else:
            assert abs(d - (m - b)) < 1e-9, f"{key}: delta should be model − baseline"


def test_evaluate_betting_filter_params_recorded(trained_scenario):
    """`exclude_top_rank` 等のフィルタ値は metrics dict に記録される
    (再現性を確保し、persisted metrics_json から戦略を復元できるようにするため)。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(
        model_path=model_dir,
        db=db_file,
        win_min_odds=1.2,
        legacy_place_ev_threshold=1.15,
        exclude_top_rank=2,
        min_popularity=4,
        max_popularity=12,
    )

    assert metrics["win_min_odds"] == 1.2
    assert metrics["exclude_top_rank"] == 2
    assert metrics["min_popularity"] == 4
    assert metrics["max_popularity"] == 12


def test_evaluate_default_filter_params_match_constants(trained_scenario):
    """フィルタ未指定時は既定値になる。

    既定の "top1" ルールが使用するのは**オッズの下限**であり、EV 閾値ではない
    (実運用で EV を全券種とも廃止したのに合わせて名前を分けた)。
    """
    from ai.evaluation.backtest import WIN_MIN_ODDS

    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)

    assert metrics["win_min_odds"] == WIN_MIN_ODDS
    assert metrics["exclude_top_rank"] == 0
    assert metrics["min_popularity"] is None
    assert metrics["max_popularity"] is None


def test_evaluate_exclude_top_rank_reduces_bets(trained_scenario):
    """`exclude_top_rank=N` を上げるほど bets 数は単調に減る (または同数)。
    モデル予測上位 N 頭を bet 候補から外すフィルタが実際に機能している
    ことを確認する (analyze_place_bets で本命=rank 1 の損失が大きいと判明した
    ことへの CLI 側の対応が正常に動作するかの確認)。"""
    db_file, model_dir = trained_scenario

    base = evaluate(model_path=model_dir, db=db_file)
    excl = evaluate(model_path=model_dir, db=db_file, exclude_top_rank=3)

    assert excl["win_bets"] <= base["win_bets"]
    assert excl["place_bets"] <= base["place_bets"]


def test_evaluate_popularity_filter_bounds_pop_of_bets(trained_scenario):
    """`min_popularity` / `max_popularity` を指定すると bet 数が減る (または同数)。
    popularity が NaN の馬もフィルタ有効時は除外する、という設計を検証する。"""
    db_file, model_dir = trained_scenario

    base = evaluate(model_path=model_dir, db=db_file)
    bounded = evaluate(
        model_path=model_dir,
        db=db_file,
        min_popularity=4,
        max_popularity=12,
    )

    assert bounded["win_bets"] <= base["win_bets"]
    assert bounded["place_bets"] <= base["place_bets"]


def test_evaluate_baseline_metrics_unaffected_by_filters(trained_scenario):
    """Betting filter は model 側のみに適用される。Baseline (favorite) は
    常に 1 番人気に賭けるため、フィルタの影響を受けない。フィルタの有無で
    baseline metrics が変わらないことを検証する。"""
    db_file, model_dir = trained_scenario

    out_no_filter = evaluate(model_path=model_dir, db=db_file, baseline="favorite")
    out_filtered = evaluate(
        model_path=model_dir,
        db=db_file,
        baseline="favorite",
        exclude_top_rank=2,
        min_popularity=4,
    )

    for key in ("win_bets", "place_bets", "payback_win", "payback_place"):
        b1 = out_no_filter["baseline_favorite"][key]
        b2 = out_filtered["baseline_favorite"][key]
        # NaN 対 NaN は許容
        if pd.isna(b1) and pd.isna(b2):
            continue
        assert b1 == b2, f"baseline {key} changed by filters: {b1} → {b2}"


def test_evaluate_persist_merges_into_model_run(trained_scenario):
    """`evaluate(..., persist=True)` で対応する model_runs.metrics_json に
    top1_hit / payback_win 等が merge され、Dashboard から読み取れる状態になる。
    """
    import json

    from sqlalchemy import select
    from sqlalchemy.orm import Session

    from db.models.model_run import ModelRun

    db_file, model_dir = trained_scenario

    # 学習直後の metrics_json は valid_*/test_* のみ
    engine = __import__('sqlalchemy', fromlist=['create_engine']).create_engine(
        f"sqlite:///{db_file}", future=True
    )
    with Session(engine) as session:
        run_before = session.scalar(select(ModelRun).order_by(ModelRun.id.desc()))
        before = json.loads(run_before.metrics_json)
        assert "top1_hit" not in before  # まだ無い

    # 既定の窓はモデルが見ていない期間になるため、そのまま persist できる
    evaluate(model_path=model_dir, db=db_file, persist=True)

    # metrics_json に top1_hit / payback_win 等が merge されている
    with Session(engine) as session:
        run_after = session.scalar(select(ModelRun).order_by(ModelRun.id.desc()))
        after = json.loads(run_after.metrics_json)
        # 既存のキーは保持されている
        assert "test_ndcg3" in after
        # 新しい evaluation キーが merge されている
        for key in ("top1_hit", "place_hit", "payback_win", "payback_place", "n_races"):
            assert key in after, f"{key} should be persisted"


# ---------------------------------------------------------------------------
# Bet sizing — 定額のみ (Kelly は賭け金決定から廃止済み)
# ---------------------------------------------------------------------------


def test_evaluate_flat_bet_sizing_recorded(trained_scenario):
    """賭け金は 1 点定額のみ。Kelly 系のキーは metrics に含まれない。

    デプロイ側 (ai.betting.strategy.assign_flat_stakes) が定額配分に変わったため、
    評価器に Kelly を残すと「アプリが実行できない戦略」を計測できてしまう。そのため撤去した。
    """
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)
    assert metrics["bet_sizing"] == "flat"
    assert "kelly_kappa" not in metrics
    assert "bankroll" not in metrics


def test_kelly_bet_sizing_is_gone(trained_scenario):
    """Kelly の賭け金 API が復活していないことを確認する。"""
    import ai.evaluation.backtest as bt

    assert not hasattr(bt, "kelly_bet_size")
    db_file, model_dir = trained_scenario
    with pytest.raises(TypeError):
        evaluate(model_path=model_dir, db=db_file, bet_sizing="kelly")


# ---------------------------------------------------------------------------
# Place odds mode (leak-free estimated vs legacy min_payout)
# ---------------------------------------------------------------------------


def test_evaluate_place_odds_mode_recorded(trained_scenario):
    """place_odds_mode が metrics に記録され、default は 'estimated' (leak-free)。"""
    db_file, model_dir = trained_scenario
    default = evaluate(model_path=model_dir, db=db_file)
    assert default["place_odds_mode"] == "estimated"

    legacy = evaluate(model_path=model_dir, db=db_file, place_odds_mode="min_payout")
    assert legacy["place_odds_mode"] == "min_payout"
    assert legacy["place_takeout"] is None  # only set in estimated mode


def test_estimate_place_odds_favorite_lower_than_longshot():
    """_estimate_place_odds: 人気馬 (低オッズ) の複勝オッズ < 穴馬 (高オッズ) の複勝オッズ。"""
    from ai.evaluation.backtest import _estimate_place_odds

    # 10 頭立て (k=3 のため、頭数 > 3 なら P(top3) に馬ごとの差が出る)
    rf = pd.DataFrame({
        "horse_id": [f"h{i}" for i in range(10)],
        "odds_win": [1.5, 6.0, 60.0, 8.0, 12.0, 20.0, 30.0, 45.0, 80.0, 100.0],
    })
    est = _estimate_place_odds(rf)
    assert len(est) == 10
    assert all(v > 0 for v in est.values())
    # 人気馬ほど複勝のオッズも低い (decimal odds が小さい)
    assert est["h0"] < est["h1"] < est["h2"]  # fav < mid < longshot


def test_estimate_place_odds_handles_missing_odds():
    """odds_win が欠損または不正でも例外が発生せず、有効頭数 < 2 なら空 dict を返す。"""
    from ai.evaluation.backtest import _estimate_place_odds

    rf = pd.DataFrame({"horse_id": ["a", "b"], "odds_win": [None, float("nan")]})
    assert _estimate_place_odds(rf) == {}


def test_evaluate_place_odds_modes_differ(trained_scenario):
    """estimated と min_payout で place の結果が変わりうる (いずれも完走する)。"""
    db_file, model_dir = trained_scenario
    est = evaluate(model_path=model_dir, db=db_file, place_odds_mode="estimated")
    leg = evaluate(model_path=model_dir, db=db_file, place_odds_mode="min_payout")
    for m in (est, leg):
        assert "payback_place" in m and "place_bets" in m


# ---------------------------------------------------------------------------
# Bootstrap CI tests
# ---------------------------------------------------------------------------


def test_evaluate_bootstrap_disabled_by_default(trained_scenario):
    """bootstrap_iters がデフォルトの 0 なら CI フィールドは付かない (後方互換)。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file)
    assert "ndcg1_ci_low" not in metrics
    assert "payback_win_ci_low" not in metrics
    assert "bootstrap_iters" not in metrics


def test_evaluate_bootstrap_adds_ci_fields(trained_scenario):
    """bootstrap_iters > 0 で _ci_low / _ci_high が全主要メトリクスに付く。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file, bootstrap_iters=200)

    for key in ("ndcg1", "ndcg3", "top1_hit", "place_hit", "payback_win", "payback_place"):
        assert f"{key}_ci_low" in metrics, f"missing {key}_ci_low"
        assert f"{key}_ci_high" in metrics, f"missing {key}_ci_high"

    assert metrics["bootstrap_iters"] == 200
    assert metrics["bootstrap_seed"] == 42


def test_evaluate_bootstrap_ci_brackets_point_estimate(trained_scenario):
    """点推定が概ね CI 内に収まる (NaN 以外のメトリクスについて)。"""
    import math

    db_file, model_dir = trained_scenario
    metrics = evaluate(model_path=model_dir, db=db_file, bootstrap_iters=500)

    for key in ("ndcg1", "ndcg3", "top1_hit", "place_hit"):
        point = metrics[key]
        lo = metrics[f"{key}_ci_low"]
        hi = metrics[f"{key}_ci_high"]
        if math.isnan(point) or math.isnan(lo) or math.isnan(hi):
            continue
        # 同一データに対する bootstrap CI は概ね点推定を含む。
        # 端で外れるまれな場合を考慮し、1e-6 のマージンを取る。
        assert lo - 1e-6 <= point <= hi + 1e-6, (
            f"{key}: point={point} not in [{lo}, {hi}]"
        )


def test_evaluate_bootstrap_seed_reproducibility(trained_scenario):
    """同じ seed で bootstrap を 2 回実行すると同じ CI が返る。"""
    db_file, model_dir = trained_scenario
    m1 = evaluate(model_path=model_dir, db=db_file, bootstrap_iters=200, bootstrap_seed=7)
    m2 = evaluate(model_path=model_dir, db=db_file, bootstrap_iters=200, bootstrap_seed=7)
    for key in ("ndcg1", "top1_hit", "place_hit"):
        assert m1[f"{key}_ci_low"] == m2[f"{key}_ci_low"]
        assert m1[f"{key}_ci_high"] == m2[f"{key}_ci_high"]


def test_evaluate_bootstrap_with_baseline_attaches_ci_to_both_sides(trained_scenario):
    """baseline='favorite' + bootstrap で model / baseline_favorite の両方に CI が付く。"""
    db_file, model_dir = trained_scenario
    out = evaluate(
        model_path=model_dir,
        db=db_file,
        baseline="favorite",
        bootstrap_iters=100,
    )
    for side in ("model", "baseline_favorite"):
        assert "ndcg1_ci_low" in out[side], f"{side} missing CI"
        assert "payback_win_ci_low" in out[side]
        assert out[side]["bootstrap_iters"] == 100


def test_bootstrap_ci_helper_handles_zero_invested():
    """payback CI: bet が一切発生しないレースのみを resample すると NaN になる。"""
    from ai.evaluation.backtest import _bootstrap_ci

    per_race = {
        "ndcg1": np.array([0.5, 0.7]),
        "ndcg3": np.array([0.6, 0.6]),
        "top1_hit": np.array([1.0, 0.0]),
        "place_hit": np.array([1.0, 1.0]),
        "win_invested": np.array([0.0, 0.0]),
        "win_payout": np.array([0.0, 0.0]),
        "place_invested": np.array([0.0, 0.0]),
        "place_payout": np.array([0.0, 0.0]),
    }
    ci = _bootstrap_ci(per_race, iters=50, seed=1)
    import math
    assert math.isnan(ci["payback_win"][0]) and math.isnan(ci["payback_win"][1])
    assert math.isnan(ci["payback_place"][0]) and math.isnan(ci["payback_place"][1])
    # ndcg1 CI should still be finite
    assert not math.isnan(ci["ndcg1"][0])
    assert not math.isnan(ci["ndcg1"][1])


def test_bootstrap_ci_helper_zero_iters_returns_nan():
    from ai.evaluation.backtest import _bootstrap_ci

    per_race = {
        "ndcg1": np.array([0.5]),
        "ndcg3": np.array([0.5]),
        "top1_hit": np.array([1.0]),
        "place_hit": np.array([1.0]),
        "win_invested": np.array([100.0]),
        "win_payout": np.array([200.0]),
        "place_invested": np.array([100.0]),
        "place_payout": np.array([150.0]),
    }
    ci = _bootstrap_ci(per_race, iters=0, seed=1)
    import math
    for key in ("ndcg1", "ndcg3", "top1_hit", "place_hit", "payback_win", "payback_place"):
        assert math.isnan(ci[key][0]) and math.isnan(ci[key][1])


def test_bootstrap_ci_helper_empty_arrays_returns_nan():
    """N=0 でも例外が発生せず NaN を返す。"""
    from ai.evaluation.backtest import _bootstrap_ci

    per_race = {k: np.array([]) for k in (
        "ndcg1", "ndcg3", "top1_hit", "place_hit",
        "win_invested", "win_payout", "place_invested", "place_payout",
    )}
    ci = _bootstrap_ci(per_race, iters=100, seed=1)
    import math
    for key in ("ndcg1", "ndcg3", "top1_hit", "place_hit", "payback_win", "payback_place"):
        assert math.isnan(ci[key][0]) and math.isnan(ci[key][1])


# ---------------------------------------------------------------------------
# 評価窓が学習期間と重なっていないか
# ---------------------------------------------------------------------------


def test_evaluate_flags_in_sample_window(trained_scenario):
    """--start/--end を省くと DB 全期間が窓になるため、重なりを検出して記録する。

    実害があった。確率モデル 20260827T140017-nn は eval_start=2015-01-04
    (= 学習開始日) で計測され、38,691 レース中 33,000 が学習データだった。それが
    画面に out-of-sample の「実測」として表示されていた (単勝 0.945、正しくは 0.821)。
    既定の窓は修正済みのため、ここでは重なる窓を明示的に渡して検出を確認する。
    """
    db_file, model_dir = trained_scenario
    meta = json.loads((model_dir / "meta.json").read_text(encoding="utf-8"))
    train_start = str(meta["train_range"]).split("/")[0]

    # 学習開始日を窓の起点に指定すれば、必ず重なる
    metrics = evaluate(model_path=model_dir, db=db_file, start=train_start)

    assert metrics["eval_overlaps_train"] is True
    assert metrics["model_train_end"] is not None
    assert metrics["eval_start"] <= metrics["model_train_end"]


def test_evaluate_refuses_to_persist_in_sample(trained_scenario):
    """in-sample の数値は保存しない。保存すると、横並びで比較できない値が気づかれずに混ざる。

    既定の窓は「モデルが見ていない期間」のため、ここでは学習開始日を明示的に渡す。
    """
    db_file, model_dir = trained_scenario
    meta = json.loads((model_dir / "meta.json").read_text(encoding="utf-8"))
    train_start = str(meta["train_range"]).split("/")[0]

    with pytest.raises(ValueError, match="学習期間"):
        evaluate(model_path=model_dir, db=db_file, start=train_start, persist=True)

    # 意図的な場合は保存を許可できる
    metrics = evaluate(
        model_path=model_dir, db=db_file, start=train_start,
        persist=True, allow_in_sample=True,
    )
    assert metrics["eval_overlaps_train"] is True


def test_evaluate_out_of_sample_window_not_flagged(trained_scenario):
    """学習終了より後のみを評価すれば、重なりは検出されない。"""
    db_file, model_dir = trained_scenario
    meta = json.loads((model_dir / "meta.json").read_text(encoding="utf-8"))
    train_end = str(meta["train_range"]).split("/")[-1]
    after = (datetime.date.fromisoformat(train_end) + datetime.timedelta(days=1)).isoformat()

    metrics = evaluate(model_path=model_dir, db=db_file, start=after)
    assert metrics["eval_overlaps_train"] is False


def test_bootstrap_ci_rejects_misaligned_arrays():
    """per-race 配列の長さが揃っていなければエラーにする。

    複勝の確信度フィルタでスキップしたレースで place のみを追加して continue して
    いたため、win 側が 271 レース分短くなっていた。点推定は別集計のため影響しないが、
    CI は誤った値になる。範囲外にならない限り気づけないため、明示的に検査する。
    """
    from ai.evaluation.backtest import _bootstrap_ci

    per_race = {
        "ndcg1": np.ones(5), "ndcg3": np.ones(5),
        "top1_hit": np.ones(5), "place_hit": np.ones(5),
        "win_invested": np.full(3, 100.0), "win_payout": np.zeros(3),
        "place_invested": np.full(5, 100.0), "place_payout": np.zeros(5),
    }
    with pytest.raises(ValueError, match="揃っていない"):
        _bootstrap_ci(per_race, iters=10, seed=0)


def test_evaluate_bootstrap_ci_with_confidence_filter(trained_scenario):
    """確信度フィルタが有効な状態でも CI を計算できる (配列の長さがずれない)。"""
    db_file, model_dir = trained_scenario
    metrics = evaluate(
        model_path=model_dir, db=db_file,
        probability_model_path=model_dir, place_min_confidence=0.9,
        bootstrap_iters=50,
    )
    assert "payback_win_ci_low" in metrics
    assert metrics["payback_win_ci_low"] <= metrics["payback_win_ci_high"]


def test_evaluate_defaults_window_to_unseen_period(trained_scenario):
    """窓を省略した場合は「モデルが見ていない期間」を既定にする。

    画面の「計測」ボタンは窓を渡さない。以前は DB 全期間になり、学習データを含む
    in-sample の値が気づかれずに書き込まれていた。
    """
    db_file, model_dir = trained_scenario
    meta = json.loads((model_dir / "meta.json").read_text(encoding="utf-8"))
    seen_until = str(meta.get("valid_range") or meta["train_range"]).split("/")[-1]

    metrics = evaluate(model_path=model_dir, db=db_file)
    assert metrics["eval_start"] > seen_until
    assert metrics["eval_overlaps_train"] is False
