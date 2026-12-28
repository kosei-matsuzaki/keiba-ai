"""学習・検証に使う表 (市場の指標 + 特徴量 + 結果と払戻) を組み立てる。"""

from __future__ import annotations

import pandas as pd
from sqlalchemy import Engine, text

from ai.edge.features import KEYS, feature_table
from ai.edge.market import FULL_COLUMNS, market_table

_RESULT_SQL = """
SELECT e.race_id, e.post_position AS no, r.date
FROM entries e JOIN races r USING (race_id)
WHERE e.post_position IS NOT NULL AND e.odds_win IS NOT NULL AND r.payout_win IS NOT NULL
"""


def _payouts(con, bet_type: str, name: str) -> pd.DataFrame:
    df = pd.read_sql_query(
        text("SELECT race_id, combo, amount FROM payouts WHERE bet_type = :b"), con, params={"b": bet_type}
    )
    df["no"] = pd.to_numeric(df["combo"].str.strip(), errors="coerce")
    df = df.dropna(subset=["no"]).astype({"no": int})
    df[name] = df["amount"] / 100
    return df[[*KEYS, name]].drop_duplicates(KEYS)


def results_table(engine: Engine, market: pd.DataFrame, features: pd.DataFrame | None = None) -> pd.DataFrame:
    """結果と全券種のオッズが揃った中央の全出走馬。``features`` を渡すと、その列も付ける。

    競走中止・失格は賭け金を失うので、着順が無くても負けとして残す。取消・除外 (返還) は
    オッズが付かないため、最初から含まれない。
    """
    with engine.connect() as con:
        df = pd.read_sql_query(text(_RESULT_SQL), con)
        for bet_type, name in (("単勝", "pay_win"), ("複勝", "pay_place")):
            df = df.merge(_payouts(con, bet_type, name), on=KEYS, how="left")
    df = df.merge(market, on=KEYS)
    if features is not None:
        df = df.merge(features, on=KEYS)
    df[["pay_win", "pay_place"]] = df[["pay_win", "pay_place"]].fillna(0.0)
    df["win"] = (df["pay_win"] > 0).astype(float)
    df["top3"] = (df["pay_place"] > 0).astype(float)
    df = df.dropna(subset=FULL_COLUMNS)
    df = df[df.groupby("race_id")["win"].transform("sum") > 0]
    df["year"] = df["date"].str[:4].astype(int)
    return df.sort_values(["date", *KEYS]).reset_index(drop=True)


def training_table(engine: Engine) -> pd.DataFrame:
    """``results_table`` に特徴量を付けた、三連複 (試験中) と以前の型の学習用の表。"""
    market = market_table()
    return results_table(engine, market, feature_table(engine, market))
