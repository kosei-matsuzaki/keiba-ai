"""JRA-VAN だけにある情報 (調教、獲得賞金、着差、血統の系統、馬主、JRA-VAN の予想) の特徴量。

元のデータは ``data/jravan/extra.db`` (``db/jravan_extra.py``)。レースの日付より前の情報と、発走前に
公表される情報だけで作る。馬・馬主・生産者の番号そのものは入れない。

- ``extra_table``: 前日までに決まる分。時間がかかるためキャッシュを使う
- ``mining_features``: JRA-VAN の予想。発走の約 40〜80 分前に公表されるため、予測のたびに読む
"""

from __future__ import annotations

import sqlite3
import time
from collections.abc import Sequence

import numpy as np
import pandas as pd
from sqlalchemy import Engine, text

from ai.edge.data import results_table
from ai.edge.features import KEYS, REUSE_HOURS, _past_mean, _share_strings
from ai.edge.market import cache_dir, first_year, market_table, read_cache, recent_rows, write_cache
from core.dates import today_jst
from core.logging import get_logger
from core.paths import jravan_dir
from core.tracks import CENTRAL_COURSES

log = get_logger(__name__)

EXTRA_VERSION = 1  # 特徴量の定義を変えたら +1 する (キャッシュを作り直すため)
_CHUNK = 300_000
_EAST = ["01", "02", "03", "04", "05", "06"]  # 札幌〜中山。美浦の馬が輸送せずに出走できる側
_WORKOUT_TYPES = {
    "horse": "int64", "date": "int32", "wood": "int8", "place": "int8", "t4": "int16", "t2": "int16", "t1": "int16",
}


def _read(sql: str, params: Sequence[object] = (), dtypes: dict[str, str] | None = None) -> pd.DataFrame:
    con = sqlite3.connect(f"file:{jravan_dir() / 'extra.db'}?mode=ro", uri=True, timeout=60)
    try:
        chunks = pd.read_sql_query(sql, con, params=params, chunksize=_CHUNK)
        return pd.concat([c.astype(dtypes) if dtypes else _share_strings(c) for c in chunks], ignore_index=True)
    finally:
        con.close()


def _workouts(runs: pd.DataFrame, since: str) -> pd.DataFrame:
    """調教。その日の同じ施設の平均との差で表し、レースの前日までのものだけを使う。"""
    # 1,000 万行を超えるので、文字列を数値にして読む
    w = _read(
        "SELECT CAST(horse_id AS INTEGER) AS horse, CAST(date AS INTEGER) AS date, kind = 'ウッド' AS wood,"
        " center * 10 + coalesce(course, 9) AS place, t4, t2, t1 FROM workouts"
        " WHERE t4 > 0 AND t1 > 0 AND t2 > 0 AND date >= ?",
        (f"{int(since) - 1}0101",), _WORKOUT_TYPES,
    )  # fmt: skip
    g = w.groupby(["date", "wood", "place"], sort=False)
    for c in ("t4", "t1"):
        w[f"{c}_rel"] = ((g[c].transform("mean") - w[c]) / 10).clip(-8, 8).astype("float32")  # 正なら速い
    w["finish"] = ((w["t2"] - 2 * w["t1"]).clip(-40, 40) / 10).astype("float32")  # 最後の 1 ハロンでの加速
    w = w[["horse", "date", "wood", "t4_rel", "t1_rel", "finish"]]
    # 1 日に何本も乗ることがあるので、最も速い 1 本にまとめる
    w = w.sort_values("t4_rel").drop_duplicates(["horse", "date"], keep="last")
    w = w.sort_values(["horse", "date"]).reset_index(drop=True)
    g = w.groupby("horse", sort=False)["t4_rel"]
    n = g.cumcount()
    w["n"] = (n + 1).astype("int32")
    w["usual"] = ((g.cumsum() - w["t4_rel"]) / n.where(n > 0)).astype("float32")
    w["best"] = pd.concat([w["t4_rel"], *(g.shift(i) for i in (1, 2, 3))], axis=1).max(axis=1)
    w["day"] = pd.to_datetime(w.pop("date").astype(str), format="%Y%m%d")
    w = w.sort_values("day", kind="stable")
    r = runs[[*KEYS, "day"]].assign(horse=pd.to_numeric(runs["horse_id"], errors="coerce").fillna(-1).astype("int64"))
    r = r.sort_values("day", kind="stable")
    past = w[["horse", "day", "n"]].rename(columns={"n": "n_before"})
    past["day"] += pd.Timedelta(days=28)
    before = pd.merge_asof(r, past, on="day", by="horse")["n_before"].fillna(0)
    del past
    w["work_day"] = w["day"]
    last = pd.merge_asof(r, w, on="day", by="horse", allow_exact_matches=False, tolerance=pd.Timedelta(days=21))
    out = last[KEYS].copy()
    out["work_days"] = (last["day"] - last["work_day"]).dt.days
    out["work_t4"], out["work_t1"], out["work_finish"] = last["t4_rel"], last["t1_rel"], last["finish"]
    out["work_best"], out["work_vs_usual"] = last["best"], last["t4_rel"] - last["usual"]
    out["work_wood"], out["work_n28"] = last["wood"], (last["n"] - before).clip(lower=0)
    return out


def _career(runs: pd.DataFrame, since: str) -> pd.DataFrame:
    """獲得賞金、着差、脚質など、過去のレースの記録。"""
    d = _read(
        "SELECT race_id, horse_id, bracket, belongs, blinker, prize, bonus, time_diff, style FROM entry_details"
        " WHERE race_id >= ?", (since,),
    )  # fmt: skip
    df = runs[[*KEYS, "horse_id", "day"]].merge(d, on=["race_id", "horse_id"], how="left")
    prizes = _read("SELECT race_id, prize1 FROM race_details WHERE race_id >= ?", (since,))
    df = df.merge(prizes, on="race_id", how="left").sort_values(["day", "race_id"], kind="stable")
    # 分けて読むため、値がひとつも無い区切りがあると文字列の型になる
    numbers = ["bracket", "blinker", "prize", "bonus", "time_diff", "style", "prize1"]
    df[numbers] = df[numbers].apply(pd.to_numeric).astype("float64")
    df["earned"] = df["prize"].fillna(0) + df["bonus"].fillna(0)
    df["time_diff"] = df["time_diff"].clip(-20, 50)
    h = df.groupby("horse_id", sort=False)
    out = df[KEYS].copy()
    starts = h.cumcount()
    total = h["earned"].cumsum() - df["earned"]
    out["career_prize"] = np.log1p(total)
    out["career_prize_per_start"] = np.log1p(total / starts.clip(lower=1))
    out["race_prize"] = np.log1p(df["prize1"])
    prev = h["time_diff"].shift(1)
    out["career_last_diff"] = prev
    out["career_avg_diff"] = (
        prev.groupby(df["horse_id"], sort=False).ewm(halflife=2.5, ignore_na=True).mean().reset_index(0, drop=True)
    )
    out["career_style"] = h["style"].shift(1)
    blinker = h["blinker"].shift(1)
    out["blinker"] = df["blinker"]
    out["blinker_changed"] = (df["blinker"] - blinker).where(blinker.notna())
    out["bracket"] = df["bracket"]
    east = df["race_id"].str[4:6].isin(_EAST)
    out["away"] = ((df["belongs"] == "1") != east).astype("float32").where(df["belongs"].isin(["1", "2"]))
    g = out.groupby(df["race_id"])
    for c in ("career_prize", "career_prize_per_start", "career_avg_diff"):
        out[f"rel_{c}"] = out[c] - g[c].transform("mean")
    return out


def _bloodline(runs: pd.DataFrame, since: str) -> pd.DataFrame:
    """母父・父系・馬主・生産者が、市場の見積もりをどれだけ上回ってきたか (その日より前の平均)。"""
    p = _read("SELECT horse_id, a3, a5, breeder_code FROM pedigrees")
    owners = _read("SELECT race_id, horse_id, owner_code AS owner FROM entry_details WHERE race_id >= ?", (since,))
    df = runs.merge(p, on="horse_id", how="left").merge(owners, on=["race_id", "horse_id"], how="left")
    out = df[KEYS].copy()
    for keys, name, prior in (
        (["a5"], "damsire", 200), (["a3"], "sire_line", 200), (["a5", "surface"], "damsire_surf", 150),
        (["owner"], "owner", 100), (["breeder_code"], "breeder", 150),
    ):  # fmt: skip
        for beat in ("beat_win", "beat_top3"):
            out[f"{name}_{beat[5:]}"] = _past_mean(df, keys, beat, prior)["mean"].to_numpy()
    return out


def mining_features(runners: pd.DataFrame, *, everything: bool = False) -> pd.DataFrame:
    """JRA-VAN の予想。``runners`` はレースの全出走馬の ``KEYS``。まだ公表されていなければ欠損になる。

    保存しているのは成績確定後の版だが、発走前の版と一致することを確かめてある (docs/ai-model.md)。
    ``everything`` なら全レース分を 1 度に読む。
    """
    out = runners[KEYS].copy()
    ids = [] if everything else sorted(out["race_id"].unique())
    where = f" WHERE race_id IN ({','.join('?' * len(ids))})" if ids else ""
    for sql in ("SELECT race_id, no, time, error_plus, error_minus FROM mining_time", "SELECT race_id, no, score FROM mining_score"):
        part = _read(sql + where, ids)
        out = out.merge(part, on=KEYS, how="left")
    values = ["time", "error_plus", "error_minus", "score"]
    out[values] = out[values].astype("float64")
    g = out.groupby("race_id")
    out["mining_time_gap"] = (out["time"] - g["time"].transform("min")) / 100
    out["mining_time_rel"] = (out["time"] - g["time"].transform("mean")) / 100
    out["mining_spread"] = (out["error_plus"] + out["error_minus"]) / 100
    out["mining_score"] = out["score"] / 10
    out["mining_score_gap"] = (g["score"].transform("max") - out["score"]) / 10
    cols = [c for c in out.columns if c.startswith("mining_")]
    return out[KEYS].join(out[cols].astype("float32"))


def _runs(engine: Engine, market: pd.DataFrame, since: str) -> pd.DataFrame:
    """全出走馬と、市場の見積もりを上回った分。地方の成績も馬の履歴に入れる。"""
    sql = text(
        "SELECT e.race_id, e.post_position AS no, e.horse_id, r.date, r.surface FROM entries e"
        " JOIN races r USING (race_id) WHERE e.post_position IS NOT NULL AND r.date >= :since"
    )
    with engine.connect() as con:
        chunks = pd.read_sql_query(sql, con, params={"since": since}, chunksize=_CHUNK)
        runs = pd.concat([_share_strings(c) for c in chunks], ignore_index=True)
    done = results_table(engine, market)
    beat = done[KEYS].copy()
    beat["beat_win"], beat["beat_top3"] = done["win"] - done["win_share"], done["top3"] - done["trio_any"]
    runs["day"] = pd.to_datetime(runs["date"])
    return runs.drop_duplicates(KEYS).merge(beat, on=KEYS, how="left")


def compute_extra(engine: Engine, market: pd.DataFrame, since: str) -> pd.DataFrame:
    """中央の全出走馬の、前日までに決まる追加の特徴量。"""
    runs = _runs(engine, market, since)
    out = runs.loc[runs["race_id"].str[4:6].isin(CENTRAL_COURSES), KEYS].reset_index(drop=True)
    for make in (_workouts, _career, _bloodline):
        part = out[KEYS].merge(make(runs, since), on=KEYS, how="left", validate="1:1").drop(columns=KEYS)
        out = pd.concat([out, part.astype("float32")], axis=1)
    return out


def _signature(engine: Engine) -> tuple:
    """元のデータを識別する値。1 日 1 回の更新と、枠順が決まったレースの数で決まる。

    開催中に届く結果や出走取消では変えない。当日のほかのレースの結果は特徴量に使わない。
    """
    updated = jravan_dir() / "updated-at.txt"
    with engine.connect() as con:
        drawn = con.scalar(
            text(
                "SELECT count(DISTINCT race_id) FROM entries WHERE post_position IS NOT NULL"
                " AND race_id IN (SELECT race_id FROM races WHERE date >= :today)"
            ),
            {"today": today_jst().isoformat()},
        )
    return EXTRA_VERSION, updated.read_text(encoding="utf-8").strip() if updated.exists() else "", drawn


def extra_table(engine: Engine, market: pd.DataFrame | None = None, since: str | None = None) -> pd.DataFrame:
    """``compute_extra`` の結果。元のデータが変わっていなければキャッシュを返す。

    ``market`` を省くと、予測に使う最近の年だけを返す。枠順の決まったレースが同じなら ``REUSE_HOURS`` 時間以内の
    表をそのまま使う。
    """
    since = since or first_year()
    path, recent_path = cache_dir(since) / "extra.pkl", cache_dir(since) / "extra-recent.pkl"
    key = _signature(engine)
    if market is None:
        old, recent = read_cache(recent_path)
        fresh = old is not None and time.time() - recent_path.stat().st_mtime < REUSE_HOURS * 3600
        if old == key or (fresh and old[0] == key[0] and old[2] == key[2]):
            return recent
    old, table = read_cache(path)
    if old != key:
        del table
        log.info("Building extra features since %s", since)
        table = compute_extra(engine, market_table(since) if market is None else market, since)
        write_cache(path, key, table)
    recent = recent_rows(table)
    write_cache(recent_path, key, recent)
    return recent if market is None else table
