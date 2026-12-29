"""Edge (ai/edge) の予測と検証結果。"""

from __future__ import annotations

from datetime import date as date_type
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import Engine

from ai.edge import service
from api.deps import get_engine, get_odds_engine

router = APIRouter(prefix="/edge")

EngineDep = Annotated[Engine, Depends(get_engine)]
OddsEngineDep = Annotated[Engine, Depends(get_odds_engine)]


class EdgeFactor(BaseModel):
    label: str
    # 市場の予測から変えた分 (確率)
    effect: float


class EdgeFactors(BaseModel):
    """AI の予測と市場の予測の差のうち、影響の大きい要因。残りは返さない。"""

    win: list[EdgeFactor]
    place: list[EdgeFactor]


class EdgeRunner(BaseModel):
    post_position: int
    horse_name: str | None
    finish_position: int | None
    # 100 円あたりの払戻。外れは 0、結果が未確定なら None
    return_win: int | None
    return_place: int | None
    win_odds: float
    place_low: float
    place_high: float
    market_win: float
    market_top3: float
    p_win: float
    p_top3: float
    place_payout: float
    ev_win: float
    ev_place: float
    pick_win: bool
    pick_place: bool
    # 購入額 (円)。0 なら購入候補ではない
    stake_win: int
    stake_place: int
    factors: EdgeFactors


class EdgeCombo(BaseModel):
    """連系の購入候補。"""

    bet: Literal["quinella", "wide", "exacta", "trio", "trifecta"]
    # 馬単と三連単は着順どおり
    numbers: list[int]
    ev: float
    # 的中した場合の倍率の見込み。単勝 (ワイドは複勝) の支持率から求めた値で、発表されたオッズではない
    price: float
    stake: int
    # 100 円あたりの払戻。外れは 0、結果が未確定なら None
    paid: int | None


class EdgeRace(BaseModel):
    race_id: str
    # walkforward: そのレースより前の年だけで学習した予測 / model: 運用モデルの予測
    source: Literal["walkforward", "model"]
    # fixed: 判断する時点 (発走の約 6 分前) のオッズで固定した予測 / live: 発走前の最新のオッズ
    odds: Literal["fixed", "live"]
    # 発走前のオッズの時点 ("2026-12-26 09:30:00")。過去のレースなら None
    odds_at: str | None = None
    # fixed のとき、オッズが発表されたのは発走の何分前か
    minutes_before: int | None = None
    runners: list[EdgeRunner]
    combos: list[EdgeCombo] = []


class EdgeDay(BaseModel):
    date: str
    races: list[EdgeRace]


@router.get("/report")
def get_report() -> dict:
    """前進検証の結果。"""
    report = service.load_report()
    if report is None:
        raise HTTPException(status_code=404, detail="Edge がまだ学習されていません")
    return report


@router.get("/simulation")
def get_simulation(engine: EngineDep) -> Response:
    """検証結果を条件ごとに集計するためのデータ。集計は画面で行う (ai/edge/simulation.py)。"""
    data = service.load_simulation(engine)
    if data is None:
        raise HTTPException(status_code=404, detail="Edge がまだ学習されていません")
    return Response(data, media_type="application/json")


@router.get("/races/{race_id}", response_model=EdgeRace)
def get_race(race_id: str, engine: EngineDep, odds_engine: OddsEngineDep) -> EdgeRace:
    found = service.predict_races(engine, odds_engine, [race_id]).get(race_id)
    if found is None:
        raise HTTPException(status_code=404, detail="オッズが揃っていないため、予測を計算できません")
    return EdgeRace(race_id=race_id, **found)


@router.get("/days/{date}", response_model=EdgeDay)
def get_day(date: date_type, engine: EngineDep, odds_engine: OddsEngineDep) -> EdgeDay:
    ids = service.races_on(engine, date.isoformat())
    found = service.predict_races(engine, odds_engine, ids)
    return EdgeDay(
        date=date.isoformat(), races=[EdgeRace(race_id=r, **found[r]) for r in ids if r in found]
    )
