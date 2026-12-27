"""判断する時点 (発走の約 6 分前) までの、オッズの推移の特徴量。

- 過去のレース: 時系列オッズ (``odds_series``) から作り、キャッシュに足していく (``past_paths``)
- 開催日のレース: 1〜5 分おきに記録した速報オッズと、当日に取得した時系列オッズから作る (``live_paths``)

JRA-VAN が過去の推移を提供するのは単勝・複勝・枠連・馬連だけなので、ほかの券種は使わない。
"""

from __future__ import annotations

import gzip
from collections.abc import Callable, Iterable
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta
from itertools import batched

import numpy as np
import pandas as pd
from sqlalchemy import Engine, select

from ai.edge.features import KEYS
from ai.edge.market import horse_signals
from core.logging import get_logger
from core.paths import db_dir
from db.jravan_db import (
    OddsLive,
    OddsSeries,
    announced_at,
    live_series,
    parse_win_place,
    series_records,
)
from db.jravan_records import parse_odds
from db.odds_db import odds_session_scope

log = get_logger(__name__)

WIN_PLACE, QUINELLA = "0B41", "0B42"
NOW = 5  # 判断する時点。発走 5 分前までに発表された最後の値で、平均で約 6 分前のもの
EVE = 0  # 前日の最後の発表
BEFORE = (NOW, 10, 15, 20, 30, 60, 120, 180, EVE)
_STALE = timedelta(minutes=15)  # 判断する時点の値が、これより古いレースは使わない
_CHUNK = 150

Timed = list[tuple[datetime, bytes]]


def _votes(record: bytes, start: int) -> float:
    raw = record[start : start + 11]
    return float(raw) if raw.isdigit() and int(raw) else float("nan")


def _at_offsets(post: datetime, timed: Timed, stale: timedelta | None) -> dict[int, bytes]:
    """発走 ``BEFORE`` 分前に最新だったレコード。``EVE`` は前日の最後のもの。"""
    out = {}
    for m in BEFORE:
        limit = post.replace(hour=0, minute=0) if m == EVE else post - timedelta(minutes=m)
        usable = [x for x in timed if x[0] <= limit]
        if usable:
            at, record = max(usable, key=lambda x: x[0])
            if m != NOW or stale is None or limit - at <= stale:
                out[m] = record
    return out


def _win_place(race_id: str, post: datetime, timed: Timed, stale: timedelta | None) -> pd.DataFrame | None:
    records = _at_offsets(post, timed, stale)
    if NOW not in records:
        return None
    cols: dict[str, pd.Series] = {}
    for m, r in records.items():
        parsed = parse_win_place(r, post)
        if parsed is None or not parsed.odds:
            continue
        odds = pd.DataFrame.from_dict(parsed.odds, orient="index", columns=["win", "low", "high"])
        for c in odds:
            cols[f"{c}_{m}"] = odds[c]
        cols[f"votes_{m}"] = pd.Series(_votes(r, 927), index=odds.index)
        cols[f"place_votes_{m}"] = pd.Series(_votes(r, 938), index=odds.index)
    if f"win_{NOW}" not in cols:
        return None
    t = pd.DataFrame(cols).astype("float32")
    t["hour"] = np.float32(post.hour + post.minute / 60)
    t["minutes"] = np.float32((post - announced_at(records[NOW], post)).total_seconds() / 60)
    return t.rename_axis("no").reset_index().assign(race_id=race_id)


def _quinella(race_id: str, post: datetime, timed: Timed, stale: timedelta | None) -> pd.DataFrame | None:
    cols = {}
    for m, r in _at_offsets(post, timed, stale).items():
        odds = parse_odds(r)
        if not odds:
            continue
        runners = {str(int(n)): [1.0, 0.0, 0] for combo in odds["馬連"] for n in combo.split("-")}
        cols[f"quinella_{m}"] = horse_signals({"単勝": runners, **odds}).set_index("no")["quinella_any"] / 2
    if not cols:
        return None
    return pd.DataFrame(cols).astype("float32").rename_axis("no").reset_index().assign(race_id=race_id)


_CONVERT: dict[str, Callable] = {WIN_PLACE: _win_place, QUINELLA: _quinella}


def _timed(records: Iterable[bytes], post: datetime) -> Timed:
    return [(at, r) for r in records if (at := announced_at(r, post)) is not None]


def _convert(spec: str, rows: list[tuple]) -> pd.DataFrame | None:
    parts = []
    for race_id, post_time, n, blob in rows:
        post, raw = datetime.fromisoformat(post_time), gzip.decompress(blob)
        size = len(raw) // n if n else 1
        records = (raw[i * size : (i + 1) * size] for i in range(n))
        parts.append(_CONVERT[spec](race_id, post, _timed(records, post), _STALE))
    parts = [p for p in parts if p is not None]
    return pd.concat(parts, ignore_index=True) if parts else None


def past_paths(store: Engine, spec: str, workers: int = 3) -> pd.DataFrame:
    """過去の全レースの推移。増えたレースだけを変換して足す。

    オッズの取得中に書き込みを待たせないよう、少しずつ読んですぐ閉じる。
    """
    path = db_dir() / "cache" / f"path-{spec}.pkl"
    path.parent.mkdir(parents=True, exist_ok=True)
    seen, table = pd.read_pickle(path) if path.exists() else (set(), None)
    o = OddsSeries
    with odds_session_scope(store) as s:
        todo = sorted(set(s.scalars(select(o.race_id).where(o.dataspec == spec))) - seen)
    if not todo:
        return pd.DataFrame(columns=KEYS) if table is None else table

    def read(part: tuple[str, ...]) -> list[tuple]:
        with odds_session_scope(store) as s:
            stmt = select(o.race_id, o.post_time, o.n_records, o.data)
            return [tuple(r) for r in s.execute(stmt.where(o.dataspec == spec, o.race_id.in_(part)))]

    parts, jobs = [table], []
    with ProcessPoolExecutor(min(workers, len(todo) // _CHUNK + 1)) as ex:
        for part in batched(todo, _CHUNK):
            jobs.append(ex.submit(_convert, spec, read(part)))
            if len(jobs) > 2 * workers:  # 読んだデータをためすぎない
                parts.append(jobs.pop(0).result())
        parts += [j.result() for j in jobs]
    parts = [p for p in parts if p is not None]
    table = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=KEYS)
    tmp = path.with_suffix(".tmp")
    pd.to_pickle((seen | set(todo), table), tmp)
    tmp.replace(path)
    log.info("オッズの推移 %s: %d レースを追加", spec, len(todo))
    return table


def at_decision(series: OddsSeries) -> bytes | None:
    """時系列オッズのうち、判断する時点に使うレコード。"""
    post, raw = datetime.fromisoformat(series.post_time), gzip.decompress(series.data)
    size = len(raw) // series.n_records if series.n_records else 1
    records = (raw[i : i + size] for i in range(0, len(raw), size))
    return _at_offsets(post, _timed(records, post), _STALE).get(NOW)


def live_paths(store: Engine, races: dict[str, tuple[datetime, str]]) -> pd.DataFrame:
    """開催日のレースの推移。``races`` は {race_id: (発走予定時刻, 使ってよい取得時刻の上限)}。

    発走前の途中の時点では、まだ来ていない「発走 N 分前」に、その時点の最新の値が入る。
    """
    parts = []
    with odds_session_scope(store) as s:
        for race_id, (post, until) in races.items():
            tables = []
            for spec, kind in ((WIN_PLACE, "O1"), (QUINELLA, "O2")):
                stmt = select(OddsLive.data).where(
                    OddsLive.race_id == race_id, OddsLive.kind == kind, OddsLive.fetched_at <= until
                )
                records = [gzip.decompress(d) for d in s.scalars(stmt)]
                last = max((at for at, _ in _timed(records, post)), default=None)
                series = [*live_series(s, race_id, spec), *series_records(s, race_id, spec)]
                timed = _timed([*records, *series], post)
                # 時系列オッズは後から届くことがあるので、判断に使った時点より後の値を除く
                t = _CONVERT[spec](race_id, post, [x for x in timed if last is None or x[0] <= last], None)
                if t is not None:
                    tables.append(t)
            if tables and f"win_{NOW}" in tables[0]:
                parts.append(tables[0] if len(tables) == 1 else tables[0].merge(tables[1], on=KEYS, how="left"))
    return pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=KEYS)


def _share(odds: pd.Series, race: pd.Series) -> pd.Series:
    return (1 / odds) / (1 / odds).groupby(race).transform("sum")


def path_features(t: pd.DataFrame) -> pd.DataFrame:
    """推移の特徴量。``t`` は ``past_paths`` か ``live_paths`` の列を持つ、レースの全出走馬。"""
    race = t["race_id"]
    missing = {f"{c}_{m}": np.nan for m in BEFORE for c in ("win", "quinella", "votes") if f"{c}_{m}" not in t}
    t = t.assign(**missing).astype({c: "float64" for c in [*t.columns, *missing] if c not in KEYS})
    win = {m: np.log(_share(t[f"win_{m}"], race)) for m in BEFORE}
    votes = {m: t[f"votes_{m}"] for m in BEFORE}
    now = win[NOW]
    x = {"share": now, "odds": np.log(t[f"win_{NOW}"]), "hour": t["hour"]}
    x["runners"] = race.map(race.value_counts())
    x["rank"] = now.groupby(race).rank(ascending=False)
    x["top_share"] = now.groupby(race).transform("max")
    x["votes"], x["place_votes"] = np.log(votes[NOW]), np.log(t[f"place_votes_{NOW}"])
    for m in BEFORE[1:]:
        x[f"move_{m}"] = now - win[m]
        x[f"sold_{m}"] = np.log(votes[NOW] / votes[m])
        # この間に売れた分の行き先。もとの支持率より高ければ、直近の買いが集まっている
        inflow = np.exp(now) * votes[NOW] - np.exp(win[m]) * votes[m]
        total = (votes[NOW] - votes[m]).where(lambda v: v > 0)
        x[f"inflow_{m}"] = ((inflow / total).clip(lower=0) - np.exp(now)) / np.exp(now)
    for m in (NOW, 10, 30, 60):
        gap = np.log(t[f"quinella_{m}"].clip(lower=1e-5)) - win[m]
        x[f"quinella_gap_{m}"] = gap - gap.groupby(race).transform("mean")
    x["quinella_move"] = x[f"quinella_gap_{NOW}"] - x["quinella_gap_30"]
    for c in ("low", "high"):
        at = {m: np.log(t[f"{c}_{m}"]) if f"{c}_{m}" in t else now * np.nan for m in (NOW, 10, 30, 60)}
        x[f"path_{c}"] = at[NOW]  # 元のオッズの列 (place_*) と区別する
        gap = -at[NOW] - now
        x[f"place_{c}_gap"] = gap - gap.groupby(race).transform("mean")
        for m in (10, 30, 60):
            x[f"place_{c}_move_{m}"] = at[NOW] - at[m]
    return pd.DataFrame(x).replace([np.inf, -np.inf], np.nan).astype("float32")
