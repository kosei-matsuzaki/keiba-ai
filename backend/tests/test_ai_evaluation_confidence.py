"""backtest が実運用と同じ複勝ルールで計測することを確認する。

Dashboard の KPI は `backtest --persist` が書き込んだ値を読む。評価側のみが確率モデルを
使用しないと、**画面の数値が「利用者が実際に得る数値」と一致しなくなる**。
2026-08-24 に同種のずれ（EV 条件の有無）を一度修正しており、確率モデルの導入で
再発しないように固定する。
"""

from __future__ import annotations

import inspect

from ai.evaluation import backtest
from core import settings_store


def test_evaluate_accepts_the_probability_model():
    sig = inspect.signature(backtest.evaluate)
    assert "probability_model_path" in sig.parameters
    assert "place_min_confidence" in sig.parameters


def test_place_confidence_defaults_match_deployment():
    """既定値が実運用の既定と一致すること。

    リテラルではなく settings の既定値そのものと比較する。旧実装は 0.30 を
    書き写しており、キーが place_min_hit_prob (3 着内率・0.60) に変わったあとも
    テストごと旧尺度に固定されていた。3 着内率の 0.30 はほぼ全レースが満たす
    ため、既定のまま evaluate() を直接呼ぶと、気づかないうちにフィルタが無効になる。
    """
    sig = inspect.signature(backtest.evaluate)
    deployed = settings_store._DEFAULTS["place_min_hit_prob"]
    assert sig.parameters["place_min_confidence"].default == deployed


def test_backtest_uses_the_shared_confidence_helpers():
    """判定ロジックを二重に実装しないこと (実運用とのずれの原因になる)。"""
    src = inspect.getsource(backtest)
    assert "is_place_worth_buying" in src
    assert "pick_confidence" in src


def test_metrics_record_which_confidence_setting_was_used():
    """どの条件で計測した数値かを metrics に記録する。"""
    src = inspect.getsource(backtest.evaluate)
    assert '"probability_model"' in src
    assert '"place_min_confidence"' in src
    assert '"n_place_skipped"' in src


def test_win_min_odds_default_matches_deployment():
    """単勝のオッズ下限の既定も実運用と一致すること。

    place_min_confidence と同じようにずれる可能性がある。ずれても着順精度は変わらず、
    回収率のみが変わるため、テストからも結果からも気づけない。
    """
    sig = inspect.signature(backtest.evaluate)
    deployed = settings_store._DEFAULTS["win_min_odds"]
    assert sig.parameters["win_min_odds"].default == deployed


def test_evaluate_callers_pass_the_settings_value():
    """`evaluate()` を呼ぶ本番経路は win_min_odds を settings から渡すこと。

    2026-09-05 まで Dashboard の「計測」と CLI は既定の 1.1 で実行されており、
    Settings で単勝のオッズ下限を変えても KPI のみ反映されなかった。
    """
    from api.routers import models as models_router

    src = inspect.getsource(models_router.evaluate_model)
    assert "win_min_odds=bet_settings.win_min_odds" in src

    cli = inspect.getsource(backtest._cli)
    assert "else _bet_settings.win_min_odds" in cli
    assert "win_min_odds=win_min_odds," in cli
