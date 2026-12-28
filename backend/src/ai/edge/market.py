"""全券種のオッズを、馬ごとの確率の見積もりに変換する。

券種ごとに ``1/オッズ`` を合計 1 に正規化し、その馬を含む組を足し合わせる。たとえば三連単なら
「1 着がその馬の組」の合計が、三連単の買い手が見積もった 1 着確率になる。単勝とほかの券種では
買い手の層が違い、見積もりも食い違う。その食い違いに、単勝オッズだけでは分からない情報がある。
"""

from __future__ import annotations

import os
import re
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from core.dates import today_jst
from core.logging import get_logger
from core.paths import db_dir
from db.odds_db import RaceOdds, decompress_odds, make_odds_engine, odds_session_scope

log = get_logger(__name__)

# 券種 → 列の接頭辞。順序のある券種は 1 着・2 着の内訳も取り出す。
_POOLS = {"馬連": "quinella", "馬単": "exacta", "ワイド": "wide", "三連複": "trio", "三連単": "trifecta"}
_ORDERED = {"馬単", "三連単"}

# 三連複 (試験中) と以前の型が使う最も古い年。単勝・複勝のモデルは ai/edge/value.py の SINCE を使う
FIRST_YEAR = "2015"
# 予測に使う特徴量は、一昨年からの分だけを別に保存する。それより前のレースには、検証時の予測を返す
_RECENT_YEARS = 2

WIN_PLACE_COLUMNS = ["win_share", "place_low", "place_high"]
FULL_COLUMNS = [
    "win_share", "exacta_first", "trifecta_first", "quinella_any", "trio_any", "wide_any",
    "exacta_second", "trifecta_second", "place_low", "place_high",
]
_NUM = re.compile(r"\d+")


def _positive(value: object) -> float:
    try:
        x = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return float("nan")
    return x if x > 0 else float("nan")


def horse_signals(odds: dict[str, dict[str, list[float | int]]]) -> pd.DataFrame:
    """1 レース分の ``{券種: {組: [下限, 上限, 人気]}}`` を、馬番ごとの 1 行に変換する。

    単勝が無ければ空の DataFrame を返す。取得できていない券種の列は NaN になる。
    """
    win = odds.get("単勝") or {}
    rows = {int(k): {"no": int(k), "win_odds": _positive(v[0])} for k, v in win.items()}
    if not rows:
        return pd.DataFrame()
    for key, v in (odds.get("複勝") or {}).items():
        if int(key) in rows:
            rows[int(key)] |= {"place_low": _positive(v[0]), "place_high": _positive(v[1])}
    for bet_type, prefix in _POOLS.items():
        combos, weights = [], []
        for key, v in (odds.get(bet_type) or {}).items():
            low, high = _positive(v[0]), _positive(v[1])
            if low != low:
                continue
            # ワイドは幅で示されるため、支持率の意味では調和平均が近い
            weights.append(1 / low if high != high else (1 / low + 1 / high) / 2)
            combos.append([int(x) for x in _NUM.findall(key)])
        if not combos:
            continue
        grid, share = np.array(combos), np.array(weights)
        share = share / share.sum()
        for no, row in rows.items():
            hit = grid == no
            row[f"{prefix}_any"] = float(share[hit.any(axis=1)].sum())
            if bet_type in _ORDERED:
                row[f"{prefix}_first"] = float(share[hit[:, 0]].sum())
                row[f"{prefix}_second"] = float(share[hit[:, 1]].sum())
    df = pd.DataFrame(list(rows.values())).reindex(columns=["no", "win_odds", *FULL_COLUMNS])
    df = df[df["win_odds"].notna()].reset_index(drop=True)  # 取消・除外はオッズが付かない
    inv = 1 / df["win_odds"]
    df["win_share"] = inv / inv.sum()
    return df


def load_signals(session: Session, race_id: str, *, confirmed: bool | None = None) -> pd.DataFrame:
    """1 レース分の指標を odds.db から読む。``confirmed`` で確定・発走前を絞り込める。"""
    stmt = select(RaceOdds.bet_type, RaceOdds.data).where(
        RaceOdds.race_id == race_id, RaceOdds.n_combos > 0
    )
    if confirmed is not None:
        stmt = stmt.where(RaceOdds.is_confirmed == int(confirmed))
    odds = {bt: decompress_odds(blob) for bt, blob in session.execute(stmt).all()}
    df = horse_signals(odds)
    if not df.empty:
        df.insert(0, "race_id", race_id)
    return df


# ── 全期間分のキャッシュ ──────────────────────────────────────────────────────

_worker_engine = None


def _signals_of(race_ids: list[str]) -> pd.DataFrame:
    global _worker_engine
    if _worker_engine is None:
        _worker_engine = make_odds_engine()
    with odds_session_scope(_worker_engine) as s:
        parts = [load_signals(s, r, confirmed=True) for r in race_ids]
    parts = [p for p in parts if not p.empty]
    return pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()


def first_year() -> str:
    return os.getenv("KEIBA_EDGE_SINCE", FIRST_YEAR)


def cache_dir(since: str | None = None) -> Path:
    since = since or first_year()
    d = db_dir() / "cache" / ("edge" if since == FIRST_YEAR else f"edge-{since}")
    d.mkdir(parents=True, exist_ok=True)
    return d


def read_cache(path: Path) -> tuple[tuple | None, pd.DataFrame | None]:
    """(元のデータを識別する値, 表)。保存していなければどちらも None。"""
    return pd.read_pickle(path) if path.exists() else (None, None)


def write_cache(path: Path, key: tuple, table: pd.DataFrame) -> None:
    tmp = path.with_suffix(".tmp")
    pd.to_pickle((key, table), tmp)
    tmp.replace(path)


def recent_rows(table: pd.DataFrame) -> pd.DataFrame:
    """予測に使う、最近の年の行。全期間の表は大きく、予測のたびに読むとメモリを圧迫する。"""
    first = str(today_jst().year - _RECENT_YEARS)
    return table[table["race_id"].str[:4] >= first].reset_index(drop=True)


def market_table(since: str | None = None, *, workers: int | None = None) -> pd.DataFrame:
    """確定オッズのある全レースの指標。新しく増えたレースだけを変換してキャッシュに足す。"""
    path = cache_dir(since) / "market.pkl"
    cached = pd.read_pickle(path) if path.exists() else pd.DataFrame(columns=["race_id"])
    engine = make_odds_engine()
    with odds_session_scope(engine) as s:
        # 三連単は最後に取得されるため、これがあれば全券種が揃っている
        ids = s.scalars(
            select(RaceOdds.race_id).where(
                RaceOdds.bet_type == "三連単", RaceOdds.is_confirmed == 1, RaceOdds.n_combos > 0,
                RaceOdds.race_id >= (since or first_year()),
            )
        ).all()
    engine.dispose()
    todo = sorted(set(ids) - set(cached["race_id"].unique()))
    if not todo:
        return cached
    log.info("Converting odds of %d race(s) into market signals", len(todo))
    chunks = [todo[i : i + 100] for i in range(0, len(todo), 100)]
    workers = workers or min(4, max(1, (os.cpu_count() or 2) // 2))
    if len(chunks) == 1 or workers == 1:
        fresh = [_signals_of(c) for c in chunks]
    else:
        with ProcessPoolExecutor(workers) as ex:
            fresh = list(ex.map(_signals_of, chunks))
    table = pd.concat([p for p in [cached, *fresh] if not p.empty], ignore_index=True)
    tmp = path.with_suffix(".tmp")
    table.to_pickle(tmp)
    tmp.replace(path)
    return table
