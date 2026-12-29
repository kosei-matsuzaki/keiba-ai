"""購入記録の登録・一覧・削除 (/api/bets)。集計は画面で行う (frontend/src/lib/ledger.ts)。"""

from __future__ import annotations

import datetime
import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, select
from sqlalchemy import func as sa_func
from sqlalchemy.orm import Session

from ai.edge.train import current_dir
from api.deps import get_or_404, get_session
from api.schemas import (
    BetBulkDeleteIn,
    BetRecordBulkIn,
    BetRecordIn,
    BetRecordList,
    BetRecordOut,
    BetRecordUpdate,
)
from core.logging import get_logger
from db.models.bet_record import BetRecord
from db.models.race import Race
from services.bet_race import race_info
from services.bet_settlement import settle_bet

router = APIRouter()
logger = get_logger(__name__)


def _now_iso() -> str:
    return datetime.datetime.now(datetime.UTC).isoformat()


def _to_out(record: BetRecord, race: Race | None) -> BetRecordOut:
    return BetRecordOut(
        id=record.id,
        created_at=record.created_at,
        race_id=record.race_id,
        bet_type=record.bet_type,
        combo=record.combo,
        stake=record.stake,
        source=record.source,
        recommendation_id=record.recommendation_id,
        settled_at=record.settled_at,
        payout=record.payout,
        profit=record.profit,
        notes=record.notes,
        conditions=(
            json.loads(record.conditions_json) if record.conditions_json else None
        ),
        race=race_info(race) if race else None,
    )


def _capture_conditions() -> str | None:
    """登録時点で運用していたモデル。あとからモデルごとに成績を分けられるようにする。"""
    folder = current_dir()
    return json.dumps({"model": folder.name}) if folder else None


@router.post("/bets", response_model=BetRecordOut, status_code=201)
def create_bet(
    body: BetRecordIn,
    session: Annotated[Session, Depends(get_session)],
) -> BetRecordOut:
    """bet_record を登録し、その場で結果との照合を試みる。

    races テーブルに該当 race_id が存在しない場合は 404 を返す。
    payouts または fallback フィールドがそろっていれば、登録と同時に確定する。
    """
    race = get_or_404(session, Race, body.race_id, label="Race")

    record = BetRecord(
        created_at=_now_iso(),
        race_id=body.race_id,
        bet_type=body.bet_type,
        combo=body.combo,
        stake=body.stake,
        source=body.source,
        recommendation_id=body.recommendation_id,
        notes=body.notes,
        conditions_json=_capture_conditions(),
    )
    session.add(record)
    session.flush()  # id を確定させてから照合する

    # その場で結果との照合を試みる (結果データが既にあれば確定する)
    settle_bet(session, record)
    session.commit()
    session.refresh(record)
    return _to_out(record, race)


@router.post("/bets/bulk", response_model=BetRecordList, status_code=201)
def create_bets_bulk(
    body: BetRecordBulkIn,
    session: Annotated[Session, Depends(get_session)],
) -> BetRecordList:
    """1 レースで購入した馬券を、券種が違っていてもまとめて登録する。

    各点を独立した bet_record として保存し、それぞれ結果との照合を試みる。1 トランザクションで
    処理するため、途中で失敗した場合は 1 点も登録しない。レースが無ければ 404 を返す。
    `replace_ids` を渡すと、同じレースのその記録を削除してから登録する。
    """
    race = get_or_404(session, Race, body.race_id, label="Race")
    if body.replace_ids:
        session.execute(
            delete(BetRecord).where(
                BetRecord.race_id == body.race_id, BetRecord.id.in_(body.replace_ids)
            )
        )

    now = _now_iso()
    conditions = _capture_conditions()
    records = [
        BetRecord(
            created_at=now,
            race_id=body.race_id,
            conditions_json=conditions,
            notes=body.notes,
            **point.model_dump(),
        )
        for point in body.points
    ]
    session.add_all(records)
    session.flush()  # id を確定させてから照合する

    for record in records:
        settle_bet(session, record)
    session.commit()

    for record in records:
        session.refresh(record)
    return BetRecordList(total=len(records), items=[_to_out(r, race) for r in records])


@router.post("/bets/bulk_delete")
def bulk_delete_bets(
    body: BetBulkDeleteIn,
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, int]:
    """指定した id 群の bet_record をまとめて削除する。

    個人の購入台帳のため、確定済みの記録も削除できる。存在しない id は無視する。
    """
    res = session.execute(delete(BetRecord).where(BetRecord.id.in_(body.ids)))
    session.commit()
    return {"deleted": int(res.rowcount or 0)}


@router.get("/bets", response_model=BetRecordList)
def list_bets(
    session: Annotated[Session, Depends(get_session)],
    race_id: str | None = Query(default=None),
    race_ids: str | None = Query(default=None, description="カンマ区切りの race_id"),
    from_: str | None = Query(default=None, alias="from"),
    to: str | None = Query(default=None),
    source: str | None = Query(default=None),
    settled: bool | None = Query(default=None),
) -> BetRecordList:
    """bet_records の一覧を取得する。各種フィルタに対応する。"""
    stmt = select(BetRecord, Race).outerjoin(Race, Race.race_id == BetRecord.race_id)

    if race_id is not None:
        stmt = stmt.where(BetRecord.race_id == race_id)
    if race_ids is not None:
        stmt = stmt.where(BetRecord.race_id.in_(race_ids.split(",")))
    # 期間は確定日で絞り込む。未確定の買い目は settled_at を持たないため、記録した日で絞り込む。
    when = sa_func.coalesce(BetRecord.settled_at, BetRecord.created_at)
    if from_ is not None:
        stmt = stmt.where(when >= from_)
    if to is not None:
        # `to` は日付のみで渡される。`2026-09-07T04:21` は文字列比較で `2026-09-07`
        # より大きいため、時刻を補わないと**その日の記録が必ず除外される**。
        stmt = stmt.where(when <= f"{to}T23:59:59")
    if source is not None:
        stmt = stmt.where(BetRecord.source == source)
    if settled is True:
        stmt = stmt.where(BetRecord.settled_at.is_not(None))
    elif settled is False:
        stmt = stmt.where(BetRecord.settled_at.is_(None))

    stmt = stmt.order_by(BetRecord.created_at.desc())
    rows = session.execute(stmt).all()
    return BetRecordList(total=len(rows), items=[_to_out(bet, race) for bet, race in rows])


@router.get("/bets/{bet_id}", response_model=BetRecordOut)
def get_bet(
    bet_id: int,
    session: Annotated[Session, Depends(get_session)],
) -> BetRecordOut:
    record = get_or_404(session, BetRecord, bet_id, label="BetRecord")
    return _to_out(record, session.get(Race, record.race_id))


@router.put("/bets/{bet_id}", response_model=BetRecordOut)
def update_bet(
    bet_id: int,
    body: BetRecordUpdate,
    session: Annotated[Session, Depends(get_session)],
) -> BetRecordOut:
    """notes のみ更新できる。確定済みの bet を更新しようとすると 409 を返す。"""
    record = get_or_404(session, BetRecord, bet_id, label="BetRecord")
    if record.settled_at is not None:
        raise HTTPException(
            status_code=409,
            detail=f"BetRecord {bet_id} is already settled and cannot be modified",
        )
    record.notes = body.notes
    session.commit()
    session.refresh(record)
    return _to_out(record, session.get(Race, record.race_id))


@router.delete("/bets/{bet_id}", status_code=204)
def delete_bet(
    bet_id: int,
    session: Annotated[Session, Depends(get_session)],
) -> None:
    """bet_record を削除する。

    個人の購入台帳のため、誤登録を訂正できるよう、確定済み (settled) の記録も削除できる。
    過去レースの手動登録では登録と同時に自動で確定するため、確定済みの記録を削除できないと
    訂正する手段が無くなる。
    """
    record = get_or_404(session, BetRecord, bet_id, label="BetRecord")
    session.delete(record)
    session.commit()
