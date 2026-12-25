"""GET /api/horses/{horse_id}/history — 指定日より前の過去走。

出走馬一覧から、各馬の前走などの成績をその場で確認するための API。
AI の予想の根拠 (履歴 GRU の入力) と同じ範囲を利用者も確認できるようにする。

**必ず `before` より厳密に過去の走りだけを返す。** 特徴量側と同じ制約であり、当日以降の
情報が混ざると予想の根拠として扱えなくなる (`features/builder.py` と同じ考え方)。
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from api.deps import get_session
from db.models.entry import Entry
from db.models.jockey import Jockey
from db.models.race import Race

router = APIRouter()


class HorsePastRun(BaseModel):
    """過去走 1 走分。出走馬一覧の行を開いたときに表示する。"""

    race_id: str
    date: str
    course: str
    race_name: str | None
    race_class: str | None
    surface: str
    distance: int
    track_condition: str | None
    n_runners: int | None
    post_position: int | None
    finish_position: int | None
    #: 単勝オッズと人気 (当時)
    odds_win: float | None
    popularity: int | None
    jockey_name: str | None
    weight_carried: float | None
    horse_weight: int | None
    finish_time: float | None
    agari_3f: float | None
    #: そのレースでの上がり 3F の速い順の順位 (1 が最速)。
    #: netkeiba の馬柱と同じく、上位 3 位に色を付けるために使用する。
    #: **同タイムは同順位**。そのレースの上がりを 1 件も取得できていなければ None。
    agari_rank: int | None
    passing: str | None
    margin: str | None


class HorseHistoryResponse(BaseModel):
    horse_id: str
    #: この日より**厳密に前**の走りだけを返す。
    before: str | None
    runs: list[HorsePastRun]


@router.get("/horses/{horse_id}/history", response_model=HorseHistoryResponse)
def get_horse_history(
    horse_id: str,
    session: Annotated[Session, Depends(get_session)],
    before: Annotated[
        str | None,
        Query(description="この日より前の走りのみ返す (YYYY-MM-DD)。未指定なら全期間が対象"),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=30, description="返す過去走の最大数")] = 6,
) -> HorseHistoryResponse:
    """馬の過去走を新しい順に返す。

    レース詳細の出走馬一覧で、その**レース当日より前**の成績を取得するために使用する。
    """
    runs = past_runs(session, [horse_id], before=before, limit=limit)[horse_id]
    return HorseHistoryResponse(horse_id=horse_id, before=before, runs=runs)


def past_runs(
    session: Session, horse_ids: list[str], *, before: str | None = None, limit: int | None = None
) -> dict[str, list[HorsePastRun]]:
    """``{馬の ID: 新しい順の過去走}``。``limit`` は全頭の合計に掛かるため、1 頭のときだけ指定する。"""
    stmt = (
        select(Entry, Race, Jockey.name)
        .join(Race, Entry.race_id == Race.race_id)
        .join(Jockey, Entry.jockey_id == Jockey.jockey_id, isouter=True)
        .where(Entry.horse_id.in_(horse_ids))
    )
    if before is not None:
        # **厳密に過去のみ**。同日のレースも含めない (当日の結果は予想の根拠にできない)
        stmt = stmt.where(Race.date < before)
    stmt = stmt.order_by(Race.date.desc()).limit(limit)

    rows = session.execute(stmt).all()
    agari_ranks = _agari_ranks(session, [race.race_id for _entry, race, _j in rows])

    runs: dict[str, list[HorsePastRun]] = {h: [] for h in horse_ids}
    for entry, race, jockey_name in rows:
        runs[entry.horse_id].append(HorsePastRun(
            race_id=race.race_id,
            date=race.date,
            course=race.course,
            race_name=race.name,
            race_class=race.race_class,
            surface=race.surface,
            distance=race.distance,
            track_condition=race.track_condition,
            n_runners=race.n_runners,
            post_position=entry.post_position,
            finish_position=entry.finish_position,
            odds_win=entry.odds_win,
            popularity=entry.popularity,
            jockey_name=jockey_name,
            weight_carried=entry.weight_carried,
            horse_weight=entry.horse_weight,
            finish_time=entry.finish_time,
            agari_3f=entry.agari_3f,
            agari_rank=agari_ranks.get((race.race_id, entry.horse_id)),
            passing=entry.passing,
            margin=entry.margin,
        ))
    return runs


def _agari_ranks(
    session: Session, race_ids: list[str]
) -> dict[tuple[str, str], int]:
    """``(race_id, horse_id) -> 上がり 3F の順位`` を返す。

    上がりの速さはそのレース内の順位で評価するため、値だけでは色を付けられない
    (同じ 33.8 でも、高速馬場なら平凡、時計のかかる馬場なら最速になる)。
    過去走に含まれるレースのみを対象とし、1 クエリにまとめて取得する。

    **同タイムは同順位**（33.5 が 2 頭なら両方 1 位、次は 3 位）。上がりが欠けている
    馬には順位を付けない (競走中止などで計測値が無い)。
    """
    if not race_ids:
        return {}
    stmt = select(Entry.race_id, Entry.horse_id, Entry.agari_3f).where(
        Entry.race_id.in_(set(race_ids)), Entry.agari_3f.is_not(None)
    )
    by_race: dict[str, list[tuple[str, float]]] = {}
    for rid, hid, agari in session.execute(stmt).all():
        by_race.setdefault(rid, []).append((hid, agari))

    ranks: dict[tuple[str, str], int] = {}
    for rid, items in by_race.items():
        items.sort(key=lambda x: x[1])
        prev_agari: float | None = None
        prev_rank = 0
        for i, (hid, agari) in enumerate(items, start=1):
            rank = prev_rank if agari == prev_agari else i
            ranks[(rid, hid)] = rank
            prev_agari, prev_rank = agari, rank
    return ranks
