"""Model management endpoints: list, detail, activate, train."""

from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ai.evaluation.backtest import evaluate
from ai.model.registry import delete_model_files, renumber_model_ids, set_active_by_id
from api.deps import get_job_registry, get_or_404, get_session, get_settings_store
from api.jobs import JobRegistry
from api.schemas import JobAccepted, ModelMeta, TrainRequest, UpdateModelRequest
from core.settings_store import (
    SettingsStore,
    is_probability_model,
    resolve_betting_settings,
)
from db.models.model_run import ModelRun

router = APIRouter()


def _run_to_schema(run: ModelRun, settings: dict | None = None) -> ModelMeta:
    params: dict | None = None
    if run.params_json:
        with contextlib.suppress(json.JSONDecodeError):
            params = json.loads(run.params_json)

    metrics: dict | None = None
    if run.metrics_json:
        with contextlib.suppress(json.JSONDecodeError):
            metrics = json.loads(run.metrics_json)

    return ModelMeta(
        id=run.id,
        created_at=run.created_at,
        model_path=run.model_path,
        name=run.notes,
        train_range=run.train_range,
        valid_range=run.valid_range,
        params=params,
        metrics=metrics,
        is_active=bool(run.is_active),
        is_probability_model=is_probability_model(run.model_path, settings or {}),
    )


@router.get("/models", response_model=list[ModelMeta])
def get_models(
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> list[ModelMeta]:
    runs = session.scalars(
        select(ModelRun).order_by(ModelRun.created_at.desc())
    ).all()
    settings = store.load()
    return [_run_to_schema(r, settings) for r in runs]


@router.get("/models/{model_id}", response_model=ModelMeta)
def get_model(
    model_id: int,
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> ModelMeta:
    run = get_or_404(session, ModelRun, model_id, label="Model")
    return _run_to_schema(run, store.load())


@router.post("/models/{model_id}/activate", response_model=ModelMeta)
def activate_model(
    model_id: int,
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> ModelMeta:
    run = get_or_404(session, ModelRun, model_id, label="Model")

    # id を指定して activate する (パス比較は WSL/Windows の区切り文字の違いで一致しない)
    set_active_by_id(model_id, session)
    # Refresh after flush so is_active reflects the change
    session.refresh(run)
    return _run_to_schema(run, store.load())


@router.patch("/models/{model_id}", response_model=ModelMeta)
def update_model(
    model_id: int,
    body: UpdateModelRequest,
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> ModelMeta:
    """モデルの名称を更新する。空文字を渡すと名称を消去する (NULL にする)。"""
    run = get_or_404(session, ModelRun, model_id, label="Model")
    if body.name is not None:
        run.notes = body.name.strip() or None
    session.flush()
    session.refresh(run)
    return _run_to_schema(run, store.load())


@router.post("/models/compact", status_code=204)
def compact_model_ids(
    session: Annotated[Session, Depends(get_session)],
) -> None:
    """ModelRun.id を created_at 昇順で 1..N に振り直し、欠番を解消する。

    削除時には自動で振り直すが、過去の削除で残った欠番を一括で解消したいときに
    手動で実行する。FK で参照されていないため、安全に実行できる。
    """
    renumber_model_ids(session)


@router.delete("/models/{model_id}", status_code=204)
def delete_model(
    model_id: int,
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
) -> None:
    """モデルを削除する。使用中のモデルは削除できない。

    使用中とみなすのは次の 2 種類:
      * **active** (`model_runs.is_active`) — どの馬・買い目を選ぶかを決める
      * **確率モデル** (`settings.probability_model_path`) — 複勝の確信度と
        連系の確率を計算する

    確率モデルを削除すると、設定は存在しないパスを指したまま残り、推論側は警告ログを
    出力するだけで**確率モデルを使わない旧動作に戻る**。画面では異常に気づけない
    まま、複勝の絞り込みと連系の確率が無効になるため、ここで拒否する。
    """
    run = get_or_404(session, ModelRun, model_id, label="Model")
    if bool(run.is_active):
        raise HTTPException(
            status_code=409,
            detail="Active モデルは削除できません。先に別のモデルを activate してください。",
        )
    if is_probability_model(run.model_path, store.load()):
        raise HTTPException(
            status_code=409,
            detail=(
                "確率モデルとして使用中のため削除できません。"
                "先にモデル画面で別のモデルを選ぶか、未設定にしてください。"
            ),
        )
    delete_model_files(run.model_path)
    session.delete(run)
    session.flush()
    renumber_model_ids(session)


@router.post("/models/{model_id}/evaluate", response_model=JobAccepted)
async def evaluate_model(
    model_id: int,
    session: Annotated[Session, Depends(get_session)],
    store: Annotated[SettingsStore, Depends(get_settings_store)],
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
    start: str | None = None,
    end: str | None = None,
) -> JobAccepted:
    """このモデルを**実運用と同じ賭けルール**で再計測し、metrics_json に保存する。

    学習ループが記録する指標は「top-1 に賭け続けた場合」の値で、アプリの買い方とは
    異なる (複勝的中率は 0.885 と 0.503 で、別の指標になる)。`log_loss` は学習側に
    存在しない。画面に「未算出」と表示される指標は、この評価で算出する。

    確率モデルと確信度のしきい値は **settings から解決する**。CLI と同じ値に
    しないと、画面の数値が実運用と食い違う (複勝の対象レース数が変わる)。

    **窓を渡さないため、evaluate 側の既定 (モデルが見ていない期間) を使用する。**
    以前は DB 全期間が窓になり、学習データを含む in-sample の値がそのまま画面に
    表示されていた (確率モデルの単勝は 0.945 と表示されていたが、正しくは 0.821)。

    5,000 レース規模で 10 分前後かかるため、バックグラウンドジョブとして実行する。
    """
    run = get_or_404(session, ModelRun, model_id, label="Model")
    model_path = Path(run.model_path)

    bet_settings = resolve_betting_settings(store.load())
    prob_model_path = bet_settings.probability_model_path
    place_min_conf = bet_settings.place_min_confidence

    async def _coro() -> None:
        await asyncio.to_thread(
            evaluate,
            model_path=model_path,
            start=start,
            end=end,
            persist=True,
            probability_model_path=prob_model_path,
            place_min_confidence=place_min_conf,
            win_min_odds=bet_settings.win_min_odds,
        )

    info = registry.start("evaluate", _coro)
    return JobAccepted(
        job_id=info.job_id,
        status=info.status,
        started_at=info.started_at,
    )


@router.post("/models/train", response_model=JobAccepted)
async def train_model(
    body: TrainRequest,
    session: Annotated[Session, Depends(get_session)],  # noqa: ARG001
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
) -> JobAccepted:
    async def _coro() -> None:
        # torch は読み込むだけで 1GB 以上使うので、学習を始めるときに読む
        from ai.training.train_nn import train_nn  # noqa: PLC0415

        await asyncio.to_thread(
            train_nn,
            train_end=body.train_end,
            valid_months=body.valid_months or 12,
            test_months=body.test_months or 6,
        )

    info = registry.start("train", _coro)
    return JobAccepted(
        job_id=info.job_id,
        status=info.status,
        started_at=info.started_at,
    )
