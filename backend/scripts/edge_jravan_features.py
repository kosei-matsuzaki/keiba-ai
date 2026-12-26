"""JRA-VAN で新しく使えるようになったデータが、Edge の成績を改善するかを前進検証で比べる。

比べ方は先に固定してある。結果を見てから変えない。

- 対象: 2018 年以降の各年を、その前年までのデータだけで学習したモデルで予測する (``ai.edge.train`` と同じ)
- 2004 年からの表 (``old``) では 2011 年以降も予測する。三連単が全レースで発売されたのは 2009 年からで、
  2018 年の予測と同じ約 1 万レースを学習できる最初の年が 2011 年である。組どうしの比較には 2018 年以降だけを使う
- 主な指標: 1 着と 3 着内の対数損失。回収率は乱数シードだけで 0.03〜0.05 動くため、参考として併記する
- 採用の目安: 対数損失の差の 95% 区間 (開催日ごとの再抽出) が、1 着と 3 着内の両方で 0 を下回る
- 購入条件 (``RULES``) は変えない

特徴量は、対象レースの日付より前の情報と、発走前に公表される情報だけから作る。馬・騎手・調教師・馬主・
生産者の番号そのものは入れない。

CLI (backend/ で実行。結果は data/jravan/experiments/ に保存する):
    python scripts/edge_jravan_features.py table base               # KEIBA_EDGE_SINCE の年からの学習用の表
    python scripts/edge_jravan_features.py extra                    # 追加の特徴量
    python scripts/edge_jravan_features.py run A --table base
    python scripts/edge_jravan_features.py run W --table base --groups workout
    python scripts/edge_jravan_features.py compare A W
    python scripts/edge_jravan_features.py plan                     # 上をすべて順に行う。途中で止めても続きから始める
"""

from __future__ import annotations

import argparse
import ctypes
import os
import sqlite3
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

from ai.edge.data import training_table
from ai.edge.features import KEYS, _past_mean, _share_strings
from ai.edge.model import EdgeModel
from ai.edge.stats import interval
from ai.edge.train import FIRST_TEST_YEAR, RULES, picks
from core.logging import configure_logging, get_logger
from core.paths import db_path, jravan_dir
from db.session import make_engine

log = get_logger(__name__)

LAST_TEST_YEAR = 2026
FIRST_OLD_TEST_YEAR = 2011

# 比べる組。A が基準で、それ以外は 1 つずつ変える
ARMS = {
    "A": ("base", ""), "old": ("old", ""),
    "workout": ("base", "workout"), "mining": ("base", "mining"), "career": ("base", "career"),
    "bloodline": ("base", "bloodline"), "all": ("base", "workout,mining,career,bloodline"),
    # 個別の効果を見る組。ブリンカーは career にも含まれるため、all との組み合わせは馬場別の成績だけを足す
    "blinker": ("base", "blinker"), "going": ("base", "going"),
    "turn": ("base", "turn"),
    "all_going": ("base", "workout,mining,career,bloodline,going"),
}


def home() -> Path:
    d = jravan_dir() / "experiments"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _read(sql: str, dtypes: dict[str, str] | None = None) -> pd.DataFrame:
    con = sqlite3.connect(f"file:{jravan_dir() / 'extra.db'}?mode=ro", uri=True, timeout=60)
    try:
        chunks = pd.read_sql_query(sql, con, chunksize=300_000)
        return pd.concat([c.astype(dtypes) if dtypes else _share_strings(c) for c in chunks], ignore_index=True)
    finally:
        con.close()


# ── 追加の特徴量 ──────────────────────────────────────────────────────────────


def _workouts(runs: pd.DataFrame) -> pd.DataFrame:
    """調教。その日の同じ施設の平均との差で表し、レースの前日までのものだけを使う。"""
    # 1,200 万行あるので、文字列を数値にして読む
    w = _read(
        "SELECT CAST(horse_id AS INTEGER) AS horse, CAST(date AS INTEGER) AS date, kind = 'ウッド' AS wood,"
        " center * 10 + coalesce(course, 9) AS place, t4, t2, t1 FROM workouts WHERE t4 > 0 AND t1 > 0 AND t2 > 0",
        {"horse": "int64", "date": "int32", "wood": "int8", "place": "int8", "t4": "int16", "t2": "int16", "t1": "int16"},
    )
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


def _mining(runs: pd.DataFrame) -> pd.DataFrame:
    """JRA-VAN の予想。発走前に公表される。"""
    out = runs[KEYS].copy()
    t = _read("SELECT race_id, no, time, error_plus, error_minus FROM mining_time")
    s = _read("SELECT race_id, no, score FROM mining_score")
    out = out.merge(t, on=KEYS, how="left").merge(s, on=KEYS, how="left")
    g = out.groupby("race_id")
    out["mining_time_gap"] = (out["time"] - g["time"].transform("min")) / 100
    out["mining_time_rel"] = (out["time"] - g["time"].transform("mean")) / 100
    out["mining_spread"] = (out["error_plus"] + out["error_minus"]) / 100
    out["mining_score"] = out["score"] / 10
    out["mining_score_gap"] = (g["score"].transform("max") - out["score"]) / 10
    return out[[*KEYS, *(c for c in out.columns if c.startswith("mining_"))]]


def _career(runs: pd.DataFrame) -> pd.DataFrame:
    """獲得賞金、着差、脚質など、過去のレースの記録。"""
    d = _read(
        "SELECT race_id, horse_id, bracket, belongs, blinker, prize, bonus, time_diff, style, last4f FROM entry_details"
    )
    df = runs[[*KEYS, "horse_id", "day"]].merge(d, on=["race_id", "horse_id"], how="left")
    prizes = _read("SELECT race_id, prize1 FROM race_details")
    df = df.merge(prizes, on="race_id", how="left").sort_values(["day", "race_id"], kind="stable")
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
    east = df["race_id"].str[4:6].isin(["01", "02", "03", "04", "05", "06"])  # 札幌〜中山
    out["away"] = ((df["belongs"] == "1") != east).astype("float32").where(df["belongs"].isin(["1", "2"]))
    g = out.groupby(df["race_id"])
    for c in ("career_prize", "career_prize_per_start", "career_avg_diff"):
        out[f"rel_{c}"] = out[c] - g[c].transform("mean")
    return out


def _bloodline(runs: pd.DataFrame) -> pd.DataFrame:
    """母父・父系・馬主・生産者が、市場の見積もりをどれだけ上回ってきたか (その日より前の平均)。"""
    p = _read("SELECT horse_id, a3, a5, a7, breeder_code, owner_code FROM pedigrees")
    owners = _read("SELECT race_id, horse_id, owner_code AS owner FROM entry_details")
    df = runs.merge(p.drop(columns="owner_code"), on="horse_id", how="left")
    df = df.merge(owners, on=["race_id", "horse_id"], how="left")
    df["surf"] = df["race_id"].str[4:6] + df["surface"].astype(str)
    out = df[KEYS].copy()
    for keys, name, prior in (
        (["a5"], "damsire", 200), (["a3"], "sire_line", 200), (["a5", "surface"], "damsire_surf", 150),
        (["owner"], "owner", 100), (["breeder_code"], "breeder", 150),
    ):  # fmt: skip
        for beat in ("beat_win", "beat_top3"):
            out[f"{name}_{beat[5:]}"] = _past_mean(df, keys, beat, prior)["mean"].to_numpy()
    return out


_SETTLED = 25  # 発走からこの分数が過ぎたレースだけを使う。判断する時点 (発走約 6 分前) で結果が確定している


def _today(runs: pd.DataFrame) -> pd.DataFrame:
    """同じ日・同じ競馬場で、すでに確定したレースから分かる馬場の偏りと、騎手の当日の成績。

    特徴量は対象日より前の情報だけで作る決まりの例外で、検証に限ってユーザーの了承を得ている (2026-12-26)。
    偏りは、市場の見積もりを上回った分が枠や位置取りとどれだけ連動したかで測る。前日の同じ競馬場の値も別に持つ。
    """
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True, timeout=60)
    sql = (
        "SELECT e.race_id, e.post_position AS no, e.jockey_id AS jockey, e.passing, r.post_time FROM entries e"
        " JOIN races r USING (race_id) WHERE e.post_position IS NOT NULL AND r.date >= ?"
    )
    chunks = pd.read_sql_query(sql, con, params=(runs["date"].min(),), chunksize=300_000)
    more = pd.concat([_share_strings(c) for c in chunks], ignore_index=True).drop_duplicates(KEYS)
    con.close()
    # 地方のレースは市場の見積もりが無いので使わない
    df = runs[runs["beat_top3"].notna()].merge(more, on=KEYS, how="left")
    field = df.groupby("race_id")["no"].transform("size")
    df["draw_x"] = df.groupby("race_id")["no"].rank() / field - 0.5
    df["early_x"] = pd.to_numeric(df["passing"].str.split("-").str[0], errors="coerce") / field - 0.5
    df["turf"] = df["surface"] == "芝"
    post = pd.to_datetime(df["post_time"].str[:16])
    df["minute"] = post.dt.hour * 60 + post.dt.minute
    df["place"] = df["race_id"].str[4:6]
    for x in ("draw", "early"):
        ok = df[f"{x}_x"].notna()
        df[f"{x}_xy"] = (df[f"{x}_x"] * df["beat_top3"]).where(ok, 0.0)
        df[f"{x}_xx"] = (df[f"{x}_x"] ** 2).where(ok, 0.0)
    sums = ["draw_xy", "draw_xx", "early_xy", "early_xx"]
    races = df.groupby("race_id").agg(
        day=("day", "first"), place=("place", "first"), turf=("turf", "first"), minute=("minute", "first"),
        **{c: (c, "sum") for c in sums},
    )  # fmt: skip
    races["surprise"] = -np.log((df["win_share"].where(df["win"] > 0)).groupby(df["race_id"]).max().clip(lower=1e-3))
    out: dict[str, list] = {}
    for _, g in races.groupby(["day", "place"], sort=False):
        done = g["minute"].to_numpy()[None, :] <= g["minute"].to_numpy()[:, None] - _SETTLED
        same = done & (g["turf"].to_numpy()[None, :] == g["turf"].to_numpy()[:, None])
        for c in sums:
            out.setdefault(c, []).append(same @ g[c].to_numpy())
        seen = done.sum(1)
        out.setdefault("today_races", []).append(seen)
        out.setdefault("today_surprise", []).append(done @ g["surprise"].fillna(2.0).to_numpy() / np.maximum(seen, 1))
        out.setdefault("race_id", []).append(g.index.to_numpy())
    now = pd.DataFrame({k: np.concatenate(v) for k, v in out.items()})
    whole = races.groupby(["place", "turf", "day"])[sums].sum().reset_index()
    before = whole.assign(day=whole["day"] + pd.Timedelta(days=1))  # 翌日のレースから見た前日
    now = now.merge(races[["day", "place", "turf"]], left_on="race_id", right_index=True)
    now = now.merge(before, on=["place", "turf", "day"], how="left", suffixes=("", "_eve"))
    prior = 4.0  # 約 3 レース分
    for x in ("draw", "early"):
        for tail, name in (("", "today"), ("_eve", "eve")):
            now[f"{name}_{x}"] = now[f"{x}_xy{tail}"] / (now[f"{x}_xx{tail}"] + prior)
    names = ["today_draw", "eve_draw", "today_early", "eve_early"]
    df = df.merge(now[["race_id", "today_races", "today_surprise", *names]], on="race_id", how="left")
    # 前に行く馬かどうかは、過去のレースの位置取り (その日より前) で見る
    for name in ("today", "eve"):
        df[f"{name}_draw_fit"] = df[f"{name}_draw"] * df["draw_x"]
        df[f"{name}_early_fit"] = df[f"{name}_early"] * (df["avg_early"] - 0.5)
    # 騎手の、その日の確定したレースでの成績
    df = df.sort_values(["day", "jockey", "minute"], kind="stable").reset_index(drop=True)
    ride = df[["race_id", "no", "day", "jockey", "minute", "beat_top3", "beat_win"]].dropna(subset=["jockey", "minute"])
    g = ride.groupby(["day", "jockey"], sort=False)
    total = pd.DataFrame({"n": g.cumcount() + 1, "t": g["beat_top3"].cumsum(), "w": g["beat_win"].cumsum()})
    past = pd.concat([ride[["day", "jockey", "minute"]], total], axis=1).assign(key=lambda d: d["day"] + pd.to_timedelta(d["minute"], "min"))
    ask = ride[[*KEYS, "day", "jockey"]].assign(key=ride["day"] + pd.to_timedelta(ride["minute"] - _SETTLED, "min"))
    got = pd.merge_asof(ask.sort_values("key"), past.sort_values("key").drop(columns="minute"), on="key", by=["day", "jockey"])
    got["today_jockey_n"] = got["n"].fillna(0)
    got["today_jockey_top3"] = got["t"].fillna(0) / (got["today_jockey_n"] + 8)
    got["today_jockey_win"] = got["w"].fillna(0) / (got["today_jockey_n"] + 8)
    extra = ["today_jockey_n", "today_jockey_top3", "today_jockey_win"]
    df = df.merge(got[[*KEYS, *extra]], on=KEYS, how="left")
    fits = [f"{n}_{x}_fit" for n in ("today", "eve") for x in ("draw", "early")]
    return df[[*KEYS, "today_races", "today_surprise", *names, *fits, *extra]]


def _blinker(runs: pd.DataFrame) -> pd.DataFrame:
    """ブリンカーの有無と、前走からの着脱。出馬表の確定時に公表される。"""
    d = _read("SELECT race_id, horse_id, blinker FROM entry_details")
    df = runs[[*KEYS, "horse_id", "day"]].merge(d, on=["race_id", "horse_id"], how="left")
    df = df.sort_values(["day", "race_id"], kind="stable")
    before = df.groupby("horse_id", sort=False)["blinker"].shift(1)
    return df[[*KEYS, "blinker"]].assign(blinker_changed=(df["blinker"] - before).where(before.notna()))


def _going(runs: pd.DataFrame) -> pd.DataFrame:
    """馬自身の、当日と同じ馬場状態での成績 (その日より前の、市場の見積もりを上回った分の平均)。

    稍重・重・不良は件数が少ないため「道悪」にまとめ、芝とダートは分ける。
    """
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True, timeout=60)
    going = pd.read_sql_query(
        "SELECT race_id, track_condition AS going FROM races WHERE date >= ?", con, params=(runs["date"].min(),)
    )
    con.close()
    df = runs.merge(going, on="race_id", how="left").reset_index(drop=True)
    df["wet"] = (df["going"] != "良").astype("float32").where(df["going"].notna())
    df["footing"] = (df["surface"].astype(str) + df["wet"].astype(str)).where(df["wet"].notna())
    return _own_record(df, "footing", ["surface"], "horse_going")


def _turn(runs: pd.DataFrame) -> pd.DataFrame:
    """馬自身の、当日と同じ回り (右・左) での成績。直線だけの新潟芝 1000m と、地方のレースは含めない。"""
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True, timeout=60)
    distance = pd.read_sql_query("SELECT race_id, distance FROM races WHERE date >= ?", con, params=(runs["date"].min(),))
    con.close()
    df = runs.merge(distance, on="race_id", how="left").reset_index(drop=True)
    place = df["race_id"].str[4:6]
    straight = (place == "04") & (df["surface"] == "芝") & (df["distance"] == 1000)
    left = place.isin(["04", "05", "07"])  # 新潟、東京、中京
    df["turn"] = np.where(left, "左", "右")
    df["turn"] = df["turn"].where((place <= "10") & ~straight)
    return _own_record(df, "turn", [], "horse_turn")


def _own_record(df: pd.DataFrame, condition: str, usual: list[str], name: str) -> pd.DataFrame:
    """``condition`` が当日と同じだった過去のレースの成績と、``usual`` だけをそろえた成績との差 (得意・不得意)。"""
    out = df[KEYS].copy()
    keys = ["horse_id", condition]
    out[f"{name}_win"] = _past_mean(df, keys, "beat_win", 4)["mean"].to_numpy()
    top3 = _past_mean(df, keys, "beat_top3", 4)
    out[f"{name}_top3"], out[f"{name}_n"] = top3["mean"].to_numpy(), top3["n"].to_numpy()
    out[f"{name}_gap"] = out[f"{name}_top3"] - _past_mean(df, ["horse_id", *usual], "beat_top3", 4)["mean"].to_numpy()
    return out


GROUPS = {"today": _today, "blinker": _blinker, "going": _going, "turn": _turn, "workout": _workouts, "mining": _mining, "career": _career, "bloodline": _bloodline}


def build_extra(names: list[str]) -> None:
    """``table`` で作った中で最も古い年からの表に合わせて作る。"""
    tables = [pd.read_pickle(x)[[*KEYS, "date", "win", "win_share", "top3", "trio_any", "avg_early"]] for x in home().glob("table-*.pkl")]
    base = min(tables, key=lambda t: t["date"].min())
    del tables
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True, timeout=60)
    # 地方の成績も馬の履歴に入れる
    sql = (
        "SELECT e.race_id, e.post_position AS no, e.horse_id, r.date, r.surface FROM entries e"
        " JOIN races r USING (race_id) WHERE e.post_position IS NOT NULL AND r.date >= ?"
    )
    chunks = pd.read_sql_query(sql, con, params=(base["date"].min(),), chunksize=300_000)
    runs = pd.concat([_share_strings(c) for c in chunks], ignore_index=True)
    con.close()
    beat = base[[*KEYS, "win", "win_share", "avg_early"]].copy()
    beat["beat_win"], beat["beat_top3"] = base["win"] - base["win_share"], base["top3"] - base["trio_any"]
    keep = base[KEYS]
    del base
    runs["day"] = pd.to_datetime(runs["date"])
    runs = runs.drop_duplicates(KEYS).merge(beat, on=KEYS, how="left")
    for name in names:
        wait_for_memory(1.2)
        part = GROUPS[name](runs).merge(keep, on=KEYS)
        cols = [c for c in part.columns if c not in KEYS]
        part[cols] = part[cols].astype("float32")
        part.to_pickle(home() / f"extra-{name}.pkl")
        log.info("%s: %d 行、欠損 %s", name, len(part), part[cols].isna().mean().round(2).to_dict())


# ── 前進検証 ──────────────────────────────────────────────────────────────────


def _fold(args: tuple[str, tuple[str, ...], int, str, int]) -> pd.DataFrame:
    configure_logging()  # 子プロセスには引き継がれない
    table, groups, year, variant, seeds = args
    df = pd.read_pickle(home() / f"table-{table}.pkl")
    df = df[df["year"] <= year]
    for g in groups:
        df = df.merge(pd.read_pickle(home() / f"extra-{g}.pkl"), on=KEYS, how="left")
    test = df[df["year"] == year].reset_index(drop=True)
    model = EdgeModel.fit(df[df["year"] < year].reset_index(drop=True), variant, threads=6, seeds=seeds)
    del df
    pred = model.predict(test)
    log.info("%d 年: メモリの最大 %.1f GB", year, _peak_gb())
    return pred.assign(**{c: test[c] for c in ("date", "year", "pay_win", "pay_place", "win", "top3")})


def _peak_gb() -> float:
    """このプロセスが使ったメモリの最大値。"""
    counters = (ctypes.c_size_t * 9)()  # PROCESS_MEMORY_COUNTERS。先頭の 8 バイトは構造体の長さとページ フォルト
    counters[0] = ctypes.sizeof(counters)
    ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), counters, ctypes.sizeof(counters))
    return counters[8] / 1e9


def _available_gb() -> float:
    """すぐに使える物理メモリ。"""
    status = (ctypes.c_ulonglong * 8)()  # MEMORYSTATUSEX。先頭の 8 バイトに構造体の長さが入る
    status[0] = ctypes.sizeof(status)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status[2] / 1e9


def wait_for_memory(needed: float = 3.0) -> None:
    """ほかのアプリの邪魔をしないよう、空きが増えるまで待つ。"""
    waited = False
    while _available_gb() < needed:
        if not waited:
            log.info("空きメモリ %.1f GB。%.1f GB になるまで待ちます", _available_gb(), needed)
        waited = True
        time.sleep(30)


def run(arm: str, table: str, groups: tuple[str, ...], variant: str, seeds: int) -> None:
    first = FIRST_OLD_TEST_YEAR if table == "old" else FIRST_TEST_YEAR
    jobs = [(table, groups, y, variant, seeds) for y in range(first, LAST_TEST_YEAR + 1)]
    parts = []
    for job in jobs:  # 1 年ごとに保存し、途中で止めても続きから始める
        path = home() / f"fold-{arm}-{job[2]}.pkl"
        if not path.exists():
            wait_for_memory()
            with ProcessPoolExecutor(1) as ex:
                ex.submit(_fold, job).result().to_pickle(path)
            log.info("%s %d", arm, job[2])
        parts.append(path)
    pd.concat([pd.read_pickle(x) for x in parts], ignore_index=True).to_pickle(home() / f"pred-{arm}.pkl")


def _losses(p: pd.DataFrame) -> pd.DataFrame:
    """開催日ごとの対数損失の合計と件数。"""
    top3 = -(p["top3"] * np.log(p["p_top3"]) + (1 - p["top3"]) * np.log(1 - p["p_top3"]))
    won = p["win"] > 0
    win = -np.log(p.loc[won, "p_win"])
    return pd.DataFrame({
        "win": win.groupby(p.loc[won, "date"]).sum(), "n_win": won.groupby(p["date"]).sum(),
        "top3": top3.groupby(p["date"]).sum(), "n_top3": top3.groupby(p["date"]).size(),
    })  # fmt: skip


def plan() -> None:
    """表、追加の特徴量、``ARMS`` の各組を順に作る。段階ごとに別のプロセスで行い、メモリを解放する。"""

    def step(*args: str, since: str = "2015") -> None:
        subprocess.run([sys.executable, "-u", __file__, *args], check=True, env=os.environ | {"KEIBA_EDGE_SINCE": since})

    arms = dict(ARMS)
    table, groups = arms.pop("A")
    step("run", "A", "--table", table, "--groups", groups)
    if not (home() / "table-old.pkl").exists():
        wait_for_memory(3.0)
        step("table", "old", since="2004")
    if missing := [g for g in GROUPS if not (home() / f"extra-{g}.pkl").exists()]:
        step("extra", *missing)
    for arm, (table, groups) in arms.items():
        step("run", arm, "--table", table, "--groups", groups)
    compare(list(ARMS))
    years("old")


def years(arm: str) -> None:
    """年ごとの成績。購入条件は 2018 年以降で決めたので、それより前の年は条件を決めるときに見ていない。"""
    pred = pd.read_pickle(home() / f"pred-{arm}.pkl")
    before = pred["year"] < FIRST_TEST_YEAR
    parts = [(str(y), g) for y, g in pred.groupby("year")]
    for name, g in [*parts, ("2017 まで", pred[before]), ("2018 から", pred[~before]), ("全体", pred)]:
        if g.empty:
            continue
        line = f"{name:9s} {g['race_id'].nunique()} レース"
        for bet in RULES:
            q = g[picks(g, bet)]
            line += f" | {bet} {len(q)} 点 {q[f'pay_{bet}'].mean():.3f} {interval(q, f'pay_{bet}')}"
        print(line)


def compare(arms: list[str]) -> None:
    preds = {a: pd.read_pickle(home() / f"pred-{a}.pkl") for a in arms}
    common = set.intersection(*(set(p["race_id"]) for p in preds.values()))
    preds = {a: p[p["race_id"].isin(common)] for a, p in preds.items()}
    base = _losses(preds[arms[0]])
    idx = np.random.default_rng(0).integers(0, len(base), (4000, len(base)))
    print(f"{len(common)} レース")
    for a, p in preds.items():
        mine, line = _losses(p), f"{a:12s}"
        for k in ("win", "top3"):
            d, n = (mine[k] - base[k]).to_numpy(), base[f"n_{k}"].to_numpy()
            low, high = np.percentile(d[idx].sum(1) / n[idx].sum(1), [2.5, 97.5]) * 1e5
            line += f" | {k} {mine[k].sum() / n.sum():.5f} 差 {d.sum() / n.sum() * 1e5:+6.1f}e-5 [{low:+.1f}, {high:+.1f}]"
        for bet in RULES:
            q = p[picks(p, bet)]
            line += f" | {bet} {len(q)} 点 {q[f'pay_{bet}'].mean():.3f} {interval(q, f'pay_{bet}')}"
        print(line)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("table").add_argument("name")
    sub.add_parser("extra").add_argument("groups", nargs="*", default=list(GROUPS))
    sub.add_parser("plan")
    r = sub.add_parser("run")
    r.add_argument("arm")
    r.add_argument("--table", default="base")
    r.add_argument("--groups", default="")
    r.add_argument("--variant", default="full")
    r.add_argument("--seeds", type=int, default=2)
    sub.add_parser("years").add_argument("arm")
    sub.add_parser("compare").add_argument("arms", nargs="+")
    args = parser.parse_args()
    configure_logging()
    ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)  # 当日の更新や画面を優先する
    if args.command == "table":
        df = training_table(make_engine(db_path()))
        df = df.astype(dict.fromkeys(df.select_dtypes("float64").columns, "float32"))
        df.to_pickle(home() / f"table-{args.name}.pkl")
        log.info("%s: %d レース、%d 頭、%s から", args.name, df["race_id"].nunique(), len(df), df["date"].min())
    elif args.command == "extra":
        build_extra(args.groups)
    elif args.command == "plan":
        plan()
    elif args.command == "run":
        run(args.arm, args.table, tuple(g for g in args.groups.split(",") if g), args.variant, args.seeds)
    elif args.command == "years":
        years(args.arm)
    else:
        compare(args.arms)


if __name__ == "__main__":
    main()
