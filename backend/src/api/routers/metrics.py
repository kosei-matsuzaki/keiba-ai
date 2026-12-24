"""Metrics endpoints: summary and timeseries."""

from __future__ import annotations

import contextlib
import json
import math
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from api.deps import get_session
from api.schemas import MetricsSummary, MetricsTimeseries, TimeseriesPoint
from db.models.model_run import ModelRun

router = APIRouter()


def _pick_metric(metrics: dict, *keys: str) -> float | None:
    """Return the first non-null / non-NaN float found across the given keys.

    Order matters: callers list keys most-specific-first (e.g. valid_ then test_).
    Used so the dashboard can fall back to test_* metrics when valid is empty
    (Phase 1 で `--valid-months 0` を指定した場合など) and to flatten model/
    baseline persisted layouts.
    """
    for key in keys:
        v = metrics.get(key)
        if v is None:
            continue
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)):
            f = float(v)
            if not math.isnan(f):
                return f
    return None


@router.get("/metrics/summary", response_model=MetricsSummary)
def get_metrics_summary(
    session: Annotated[Session, Depends(get_session)],
    range: str = "30d",  # noqa: A002 — parameter name matches API contract
) -> MetricsSummary:
    # Return metrics from the currently active model run
    active_run = session.scalars(
        select(ModelRun).where(ModelRun.is_active == 1).limit(1)
    ).first()
    if active_run is None:
        # Fall back to the most recent run
        active_run = session.scalars(
            select(ModelRun).order_by(ModelRun.created_at.desc()).limit(1)
        ).first()
    if active_run is None:
        return MetricsSummary(
            ndcg1=None,
            ndcg3=None,
            top1_hit=None,
            place_hit=None,
            payback_win=None,
            payback_place=None,
            log_loss=None,
            market_log_loss=None,
            n_races=None,
            model_id=None,
            source=None,
            eval_start=None,
            eval_end=None,
        )

    metrics: dict = {}
    if active_run.metrics_json:
        with contextlib.suppress(json.JSONDecodeError):
            metrics = json.loads(active_run.metrics_json)

    n_races_raw = metrics.get("n_races")
    n_races = int(n_races_raw) if isinstance(n_races_raw, (int, float)) else None

    # 数値の出所。`backtest --persist` を実行すると payback_win が記録されるため、
    # その有無で判別する。**画面のラベルは出所によって変わる。**複勝的中率は
    # backtest と学習時で別の指標であり、区別せずに表示すると誤りになる。
    source = "backtest" if _pick_metric(metrics, "payback_win") is not None else (
        "training" if metrics else None
    )
    eval_start = metrics.get("eval_start") if isinstance(metrics.get("eval_start"), str) else None
    eval_end = metrics.get("eval_end") if isinstance(metrics.get("eval_end"), str) else None

    return MetricsSummary(
        # `backtest --persist` を実行済みなら、4 指標すべてを **同じ 1 回の評価**
        # (同じレース集合・同じ賭けルール) から取得する。混在させると「valid の NDCG と
        # test の回収率」のように、出所の異なる数値が 1 枚のカードに並んでしまう。
        ndcg1=_pick_metric(metrics, "ndcg1", "valid_ndcg1", "test_ndcg1"),
        ndcg3=_pick_metric(metrics, "ndcg3", "valid_ndcg3", "test_ndcg3"),
        # backtest が未実行のときのみ、学習時の指標に fallback する。
        # **注意: fallback 先は同じ指標ではない。**
        #   top1_hit      ≒ test_tansho_hit  (予想1位が1着。ほぼ同義)
        #   place_hit     ≠ test_fukusho_hit (前者=上位3頭のうち1頭以上が3着以内 /
        #                                     後者=予想1位が3着以内。実測 0.885 vs 0.503)
        #   payback_win   ≒ test_tansho_roi  (backtest の既定が --win-bet-rule top1 に
        #                                     なり、どちらも「予想1位を買う」。差は
        #                                     オッズ下限とレース集合のみ)
        # フロントの的中率・回収率のヒントは backtest 側の定義で書いてあるため、
        # fallback 中の値はラベルと一致しない。正確な値が必要なら --persist を実行すること。
        top1_hit=_pick_metric(metrics, "top1_hit", "test_tansho_hit"),
        place_hit=_pick_metric(metrics, "place_hit", "test_fukusho_hit"),
        payback_win=_pick_metric(metrics, "payback_win", "test_tansho_roi"),
        payback_place=_pick_metric(metrics, "payback_place", "test_fukusho_roi"),
        # log-loss は backtest でしか計算していない (学習ループは PL 損失しか持たない)。
        # fallback すると別の指標になるため、無いときは null を返す。
        log_loss=_pick_metric(metrics, "log_loss"),
        market_log_loss=_pick_metric(metrics, "market_log_loss"),
        n_races=n_races,
        model_id=active_run.id,
        source=source,
        eval_start=eval_start,
        eval_end=eval_end,
    )


@router.get("/metrics/timeseries", response_model=MetricsTimeseries)
def get_metrics_timeseries(
    session: Annotated[Session, Depends(get_session)],
    metric: str = "ndcg3",
    range: str = "180d",  # noqa: A002
) -> MetricsTimeseries:
    # Map public metric name → ordered fallback keys.
    # summary と同じ順序にすること (backtest → valid → test)。ここだけ valid を優先
    # すると、同じモデルの NDCG が KPI カードと推移グラフで異なる値になる。
    _key_chain: dict[str, tuple[str, ...]] = {
        "ndcg1": ("ndcg1", "valid_ndcg1", "test_ndcg1"),
        "ndcg3": ("ndcg3", "valid_ndcg3", "test_ndcg3"),
        "top1_hit": ("top1_hit",),
        "place_hit": ("place_hit",),
        "payback_win": ("payback_win",),
        "payback_place": ("payback_place",),
    }
    keys = _key_chain.get(metric, (metric,))

    runs = session.scalars(
        select(ModelRun).order_by(ModelRun.created_at).limit(100)
    ).all()

    points: list[TimeseriesPoint] = []
    for run in runs:
        value: float | None = None
        if run.metrics_json:
            with contextlib.suppress(json.JSONDecodeError, ValueError):
                m = json.loads(run.metrics_json)
                value = _pick_metric(m, *keys)
        # Use created_at date portion as the x-axis label
        date_str = run.created_at[:10] if run.created_at else ""
        points.append(TimeseriesPoint(date=date_str, value=value))

    return MetricsTimeseries(metric=metric, points=points)
