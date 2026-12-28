"""過去の情報だけで作る特徴量。全レースを 1 度にまとめて計算する。

考え方は「市場の見積もりをどれだけ上回ってきたか」である。勝率そのものはオッズに織り込まれて
いるため、騎手・調教師・血統・コースは **実際の結果 − 市場の見積もり** の過去平均で表す。
これが正なら、市場がその人や血統を過小評価してきたことになる。

リーク防止: 馬の履歴は 1 走前以前だけ、人・血統の集計はその日より前の日付だけを使う。
同じ日の別レースの結果も使わない。地方の交流重賞は馬の履歴にだけ使う (core/tracks.py)。
"""

from __future__ import annotations

import hashlib
import time

import numpy as np
import pandas as pd
from sqlalchemy import Engine, text

from ai.edge.market import (
    cache_dir,
    first_year,
    market_table,
    read_cache,
    recent_rows,
    write_cache,
)
from core.dates import today_jst
from core.logging import get_logger
from core.tracks import CENTRAL_COURSES

log = get_logger(__name__)

FEATURE_VERSION = 1  # 特徴量の定義を変えたら +1 する (キャッシュを作り直すため)
REUSE_HOURS = 12  # 予測するとき、確定オッズが増えても作り直さずに使う時間
KEYS = ["race_id", "no"]

_CLASS_RANK = {
    "新馬": 1, "未勝利": 1, "1勝クラス": 2, "2勝クラス": 3, "3勝クラス": 4,
    "OP": 5, "Listed": 5, "重賞": 6, "G3": 6, "G2": 7, "G1": 8,
}
_CLASS_UNKNOWN = 2.5
_GOING = {"良": 0, "稍重": 1, "稍": 1, "重": 2, "不良": 3, "不": 3}

_ENTRY_SQL = """
SELECT e.race_id, e.post_position AS no, e.horse_id, e.jockey_id, e.trainer_id,
       e.weight_carried AS carried, e.age, e.sex, e.horse_weight AS body,
       e.horse_weight_diff AS body_diff, e.odds_win AS odds, e.finish_position AS finish,
       e.finish_time AS time, e.agari_3f AS last3f, e.passing,
       r.date, r.course, r.surface, r.distance, r.track_condition AS going,
       r.race_class, h.sire, h.dam
FROM entries e
JOIN races r USING (race_id)
LEFT JOIN horses h USING (horse_id)
WHERE e.post_position IS NOT NULL AND r.date >= :since
"""
_CHUNK = 200_000

# (集計の単位, 列の接頭辞, 縮小の強さ)。件数が少ないうちは 0 (= 市場どおり) に寄せる。
_GROUPS: list[tuple[list[str], str, int]] = [
    (["jockey_id"], "jockey", 150),
    (["trainer_id"], "trainer", 150),
    (["pair"], "pair", 40),
    (["sire"], "sire", 200),
    (["sire", "surf_dist"], "sire_dist", 100),
    (["jockey_id", "course_surf"], "jockey_course", 80),
    (["trainer_id", "course_surf"], "trainer_course", 80),
    (["track", "draw"], "draw", 200),
    (["horse_id", "surface"], "horse_surf", 5),
    (["horse_id", "surf_dist"], "horse_dist", 4),
    (["horse_id", "course"], "horse_course", 4),
    (["sire", "going"], "sire_going", 150),
    (["dam"], "dam", 30),
]
_LAGGED = ["market", "beat_win", "beat_top3", "finish_pct", "beat_rank", "speed", "last3f_rel",
           "early", "late", "class_rank", "distance", "body", "carried", "field"]
_TREND = ["market", "beat_rank", "speed", "last3f_rel", "finish_pct", "early", "beat_top3"]
# 中央のレースに絞ったあとの計算に使う列 (_GROUPS の単位を除く)
_USED_LATER = ["race_id", "date", "day", "beat_win", "beat_top3", "jockey_id", "trainer_id", "sex", "surface", "going"]
_RELATIVE = ["avg_speed", "best_speed", "avg_market", "last_market", "avg_last3f_rel",
             "avg_beat_rank", "avg_finish_pct", "jockey_top3", "trainer_top3", "carried",
             "avg_early", "last_speed"]


def _speed(df: pd.DataFrame) -> pd.Series:
    """同じコース・距離の過去の標準と、当日の馬場差を引いた速さ (高いほど速い)。"""
    pace = df["time"] / df["distance"] * 1000
    ref = df.assign(pace=pace)[df["finish"] <= 3]
    daily = ref.groupby(["track", "date"])["pace"].agg(["sum", "count"]).reset_index()
    daily = daily.sort_values("date")
    g = daily.groupby("track")
    n = g["count"].cumsum() - daily["count"]
    daily["par"] = (g["sum"].cumsum() - daily["sum"]) / n.where(n > 0)
    par = df[["track", "date"]].merge(daily[["track", "date", "par"]], how="left")["par"]
    raw = pd.Series(par.to_numpy() - pace.to_numpy(), index=df.index)
    top = df.assign(raw=raw)[df["finish"] <= 5]
    variant = top.groupby(["course_surf", "date"])["raw"].mean().rename("variant").reset_index()
    v = df[["course_surf", "date"]].merge(variant, how="left")["variant"].to_numpy()
    return (raw - v).clip(-6, 4)


def _past_mean(df: pd.DataFrame, keys: list[str], value: str, prior: int) -> pd.DataFrame:
    """その日より前の ``value`` の平均 (件数 ``prior`` 分だけ 0 に寄せる) と件数。"""
    daily = df.groupby([*keys, "date"], sort=False)[value].agg(["sum", "count"]).reset_index()
    daily = daily.sort_values("date", kind="stable")
    g = daily.groupby(keys, sort=False)
    n = g["count"].cumsum() - daily["count"]
    daily["mean"] = (g["sum"].cumsum() - daily["sum"]) / (n + prior)
    daily["n"] = n
    return df[[*keys, "date"]].merge(daily[[*keys, "date", "mean", "n"]], how="left")[["mean", "n"]]


def _recent_form(df: pd.DataFrame, key: str, days: int = 60, prior: int = 30) -> np.ndarray:
    """直近 ``days`` 日 (当日を除く) の 3 着内の上振れ。"""
    daily = df.groupby([key, "day"])["beat_top3"].agg(["sum", "count"]).reset_index()
    daily = daily.sort_values([key, "day"])
    roll = (
        daily.set_index("day").groupby(key)[["sum", "count"]]
        .rolling(f"{days}D", closed="left").sum().reset_index()
    )
    roll["form"] = roll["sum"].fillna(0) / (roll["count"].fillna(0) + prior)
    return df[[key, "day"]].merge(roll[[key, "day", "form"]], how="left")["form"].to_numpy()


def _shared(s: pd.Series) -> pd.Series:
    """同じ文字列を 1 つの実体にまとめる。DB から読んだり結合したりしたままだと、行ごとに別の実体がメモリを占める。"""
    codes, unique = pd.factorize(s)
    # fill_value を省くと、欠損 (-1) が最後の値で埋まる
    return pd.Series(unique.take(codes, allow_fill=True, fill_value=np.nan), index=s.index)


def _share_strings(df: pd.DataFrame) -> pd.DataFrame:
    for c in df.columns:
        if pd.api.types.is_string_dtype(df[c]):
            df[c] = _shared(df[c])
    return df


def _corners(passing: pd.Series) -> tuple[np.ndarray, np.ndarray]:
    """「3-3-5-4」のような通過順の、最初と最後。種類が限られるため、種類ごとに 1 度だけ分ける。"""
    codes, unique = pd.factorize(passing.fillna(""))
    parts = pd.Series(unique).str.split("-")
    return tuple(pd.to_numeric(parts.str[i], errors="coerce").to_numpy("float64")[codes] for i in (0, -1))


def _load_entries(con, since: str) -> pd.DataFrame:
    chunks = pd.read_sql_query(text(_ENTRY_SQL), con, params={"since": since}, chunksize=_CHUNK)
    parts = [_share_strings(c) for c in chunks]
    return pd.concat(parts, ignore_index=True)


def compute_features(entries: pd.DataFrame, market: pd.DataFrame) -> pd.DataFrame:
    """``_ENTRY_SQL`` の行と市場の指標から、中央の全出走馬の特徴量を作る。"""
    df = entries.sort_values(["date", "race_id", "no"], kind="stable").reset_index(drop=True)
    del entries
    m = market[["race_id", "no", "win_share", "trio_any"]]
    df = df.merge(m, on=KEYS, how="left")
    df["day"] = pd.to_datetime(df["date"])
    race = df.groupby("race_id")
    df["field"] = race["no"].transform("size")
    inv = 1 / df["odds"]
    df["market"] = df["win_share"].fillna(inv / inv.groupby(df["race_id"]).transform("sum"))
    market_top3 = df["trio_any"].fillna((df["market"] * 2.6).clip(upper=0.95))
    done = df["finish"].notna()
    df["beat_win"] = ((df["finish"] == 1) - df["market"]).where(done | df["odds"].notna())
    df["beat_top3"] = ((df["finish"] <= 3) - market_top3).where(done | df["odds"].notna())
    # 結果がまだ無いレースは、集計にも履歴にも入れない
    ran = race["finish"].transform("count") > 0
    df.loc[~ran, ["beat_win", "beat_top3"]] = np.nan
    df["finish_pct"] = (df["finish"] - 1) / (df["field"] - 1).clip(lower=1)
    rank = df.groupby("race_id")["market"].rank(ascending=False)
    df["beat_rank"] = (rank - df["finish"]) / df["field"]

    df["track"] = _shared(df["course"] + df["surface"] + df["distance"].astype(str))
    df["course_surf"] = _shared(df["course"] + df["surface"])
    band = pd.cut(df["distance"], [0, 1300, 1700, 2100, 9999], labels=False).astype(str)
    df["surf_dist"] = _shared(df["surface"] + band)
    del band
    df["draw"] = _shared(pd.cut(df["no"] / df["field"], [0, 0.25, 0.5, 0.75, 1.01], labels=False).astype(str))
    df["pair"] = _shared(df["jockey_id"].fillna("") + "_" + df["trainer_id"].fillna(""))
    df["speed"] = _speed(df)
    df["last3f_rel"] = df.groupby("race_id")["last3f"].transform("mean") - df["last3f"]
    first, last = _corners(df["passing"])
    df["early"], df["late"] = first / df["field"], last / df["field"]
    df["class_rank"] = df["race_class"].map(_CLASS_RANK).fillna(_CLASS_UNKNOWN)

    out = df[KEYS].copy()
    for c in ("carried", "age", "body", "body_diff", "distance", "field", "class_rank"):
        out[c] = df[c]
    horse = df.groupby("horse_id", sort=False)
    out["starts"] = horse.cumcount()
    out["days_since"] = (df["day"] - horse["day"].shift(1)).dt.days
    for c in _LAGGED:
        prev = horse[c].shift(1)
        out[f"last_{c}"] = prev
        if c not in _TREND:
            continue
        out[f"last2_{c}"] = horse[c].shift(2)
        by_horse = prev.groupby(df["horse_id"], sort=False)
        out[f"avg_{c}"] = by_horse.ewm(halflife=2.5, ignore_na=True).mean().reset_index(0, drop=True)
        if c in ("speed", "last3f_rel", "finish_pct"):
            r = by_horse.rolling(6, min_periods=1)
            best = r.min() if c == "finish_pct" else r.max()
            out[f"best_{c}"] = best.reset_index(0, drop=True)
    out["d_distance"] = df["distance"] - out["last_distance"]
    out["d_class"] = df["class_rank"] - out["last_class_rank"]
    out["d_carried"] = df["carried"] - out["last_carried"]
    for c, name in (("surface", "surface_changed"), ("jockey_id", "jockey_changed")):
        prev = horse[c].shift(1)
        out[name] = (prev != df[c]).astype(float).where(prev.notna())

    del horse
    central = df["race_id"].str[4:6].isin(CENTRAL_COURSES)
    # 行が多いので、このあとの計算に使わない列から順に小さい型にする
    done_columns = [c for c in out if c not in (*KEYS, *_RELATIVE)]
    out = out.astype(dict.fromkeys(done_columns, "float32"))[central].reset_index(drop=True)
    df = df.loc[central, sorted({k for keys, *_ in _GROUPS for k in keys} | set(_USED_LATER))].reset_index(drop=True)
    columns = {}
    for keys, name, prior in _GROUPS:
        win, top3 = (_past_mean(df, keys, beat, prior) for beat in ("beat_win", "beat_top3"))
        for c, values in ((f"{name}_win", win["mean"]), (f"{name}_top3", top3["mean"]), (f"{name}_n", top3["n"])):
            columns[c] = values.to_numpy("float64" if c in _RELATIVE else "float32")
    out = pd.concat([out, pd.DataFrame(columns, index=out.index)], axis=1)
    out["jockey_form"] = _recent_form(df, "jockey_id")
    out["trainer_form"] = _recent_form(df, "trainer_id")
    out["sex"] = df["sex"].map({"牡": 0, "牝": 1, "セ": 2})
    out["surface"] = df["surface"].map({"芝": 0, "ダ": 1, "障": 2})
    out["going"] = df["going"].map(_GOING)
    out["course"] = pd.to_numeric(df["race_id"].str[4:6])
    out["month"] = df["day"].dt.month
    out["race_no"] = pd.to_numeric(df["race_id"].str[10:])
    g = out.groupby("race_id")
    for c in _RELATIVE:
        out[f"rel_{c}"] = out[c] - g[c].transform("mean")
    front = (out["avg_early"] < 0.25).astype(float)
    out["front_runners"] = front.groupby(out["race_id"]).transform("sum")
    return out.astype(dict.fromkeys(out.select_dtypes(exclude="float32").columns.difference(KEYS), "float32"))


def with_race_day_values(engine: Engine, features: pd.DataFrame, race_ids: list[str]) -> pd.DataFrame:
    """``race_ids`` の行だけを取り出し、当日に発表される馬体重と馬場状態を今の値にする。

    発表のたびに全レースを計算し直さずに済むよう、キャッシュのキーには含めていない。
    """
    rows = features[features["race_id"].isin(race_ids)].copy()
    marks = ",".join(f":r{i}" for i in range(len(race_ids)))
    with engine.connect() as con:
        now = pd.read_sql_query(
            text(
                "SELECT e.race_id, e.post_position AS no, e.horse_weight AS body,"
                " e.horse_weight_diff AS body_diff, r.track_condition AS going"
                f" FROM entries e JOIN races r USING (race_id) WHERE e.race_id IN ({marks})"
            ),
            con,
            params={f"r{i}": r for i, r in enumerate(race_ids)},
        )
    now["going"] = now["going"].map(_GOING)
    now = rows[KEYS].merge(now.drop_duplicates(KEYS), on=KEYS, how="left")
    for c in ("body", "body_diff", "going"):
        rows[c] = pd.to_numeric(now[c], errors="coerce").to_numpy("float32")
    return rows


def feature_table(engine: Engine, market: pd.DataFrame | None = None, since: str | None = None) -> pd.DataFrame:
    """``since`` 年からのレースで集計した特徴量。元のデータが変わっていなければキャッシュを返す (計算は 1〜2 分)。

    ``market`` を省くと、予測に使う最近の年だけを返す。出馬表と着順が同じなら ``REUSE_HOURS`` 時間以内の表を
    そのまま使う。確定オッズは 1 レースずつ何時間もかけて入るので、増えるたびに作り直すと画面が毎回待たされる。
    学習では必ず ``market`` を渡し、オッズまで揃った全期間の表を使う。
    """
    since = since or first_year()
    with engine.connect() as con:
        # 当日の結果は特徴量に使わない。開催中に結果が入るたびに作り直さないよう、判定からも除く
        ran = "finish_position IS NOT NULL AND race_id NOT IN (SELECT race_id FROM races WHERE date >= :today)"
        sig = con.execute(
            text(
                f"SELECT count(*), total({ran}), total(horse_weight * ({ran})),"
                " total(post_position), total(CAST(jockey_id AS INTEGER)),"
                " count(jockey_id), (SELECT count(*) FROM races WHERE date >= :since),"
                " (SELECT total(distance) FROM races WHERE date >= :since),"
                " (SELECT max(date) FROM races), (SELECT count(sire) FROM horses) FROM entries"
                " WHERE race_id IN (SELECT race_id FROM races WHERE date >= :since)"
            ),
            {"today": today_jst().isoformat(), "since": since},
        ).one()
        entries_key = hashlib.sha256(f"{FEATURE_VERSION}|{tuple(sig)}".encode()).hexdigest()[:20]
        path, recent_path = cache_dir(since) / "features.pkl", cache_dir(since) / "features-recent.pkl"
        predicting = market is None
        if predicting:
            key, recent = read_cache(recent_path)
            fresh = key is not None and time.time() - recent_path.stat().st_mtime < REUSE_HOURS * 3600
            if fresh and key[0] == entries_key:
                return recent
            market = market_table(since)
            if key == (entries_key, len(market)):
                return recent
        key = (entries_key, len(market))
        cached_key, table = read_cache(path)
        if cached_key != key:
            del table  # 作り直す間、古い表と新しい表の両方をメモリに置かない
            log.info("Building edge features since %s", since)
            table = compute_features(_load_entries(con, since), market)
            write_cache(path, key, table)
    recent = recent_rows(table)
    write_cache(recent_path, key, recent)
    return recent if predicting else table
