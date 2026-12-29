"""モデル画面のシミュレーションで使うデータ。

前進検証 (学習に使っていない年) の予測から、条件ごとの集計に必要な列だけを取り出す。絞り込みと
集計は画面で行うので、ここでは 1 点ごとの行を返す。公開用の画面にも 1 つの応答として送るため、
分類の列は 1 行 1 文字の文字列にする。圧縮した大きさを 2MB (D1 の 1 つの値の上限) に収める。
大きいほど公開用サーバーの CPU 時間 (無料枠は 1 回 10ms) も長くなるため、行数を増やすときは確かめる。
"""

from __future__ import annotations

import re

import numpy as np
import pandas as pd
from sqlalchemy import Engine, text

from ai.edge.combo import KINDS
from ai.edge.staking import BANK, MAX_BANK, UNIT, shares
from ai.edge.value import RULES, shares_of

# 画面で期待値の下限を下げられる範囲
MIN_LEVEL = 1.0
SHARE_UNIT = 100_000  # 基準額に対する割合を整数で送るための倍率
_CODES = np.array(list("0123456789abcdefghijklmnopqrstuvwxyz"))

COURSES = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"]
CLASSES = ["新馬", "未勝利", "1勝クラス", "2勝クラス", "3勝クラス", "オープン・L", "G3", "G2", "G1", "障害"]
SURFACES = ["芝", "ダート", "障害"]
GOINGS = ["良", "稍重", "重", "不良"]
# (下限, 名前)。下限以上、次の下限未満
DISTANCES = [(0, "1300m以下"), (1301, "1400〜1600m"), (1601, "1700〜2000m"), (2001, "2100m以上")]
FIELDS = [(0, "10頭以下"), (11, "11〜14頭"), (15, "15頭以上")]
RANKS = [(1, "1〜3番人気"), (4, "4〜6番人気"), (7, "7〜9番人気"), (10, "10番人気以下")]
ODDS = [(0, "5倍未満"), (5, "5〜10倍"), (10, "10〜20倍"), (20, "20〜40倍"), (40, "40〜60倍"), (60, "60倍以上")]

_CLASS_OF = {"OP": "オープン・L", "Listed": "オープン・L", "重賞": "オープン・L"}
# クラス名を取り込めていない 2018〜2019 年のレースは、レース名から判断する
_CLASS_IN_NAME = [
    (re.compile(r"\(1勝\)|(?<!\d)500万"), "1勝クラス"),
    (re.compile(r"\(2勝\)|1000万"), "2勝クラス"),
    (re.compile(r"\(3勝\)|1600万"), "3勝クラス"),
]
_JUMP = re.compile(r"障害|ジャンプ|スプリングJ|ハイJ|JS(?=\(|$)")


def class_of(race_class: str | None, name: str | None) -> str | None:
    """画面で使うクラスの名前。分からなければ None。"""
    name = name or ""
    if _JUMP.search(name):
        return "障害"
    known = _CLASS_OF.get(race_class or "", race_class)
    if known in CLASSES:
        return known
    return next((label for pattern, label in _CLASS_IN_NAME if pattern.search(name)), None)


def _encode(codes: np.ndarray) -> str:
    """0 始まりの番号を 1 文字ずつに並べる。分類できない行 (負の番号) は ``-``。"""
    codes = np.asarray(codes, int)
    return "".join(np.where(codes < 0, "-", _CODES[np.maximum(codes, 0)]))


def _named(values: pd.Series, labels: list[str]) -> dict:
    return {"labels": labels, "codes": _encode(pd.Categorical(values, categories=labels).codes)}


def _band(values: pd.Series, bands: list[tuple[int, str]]) -> str:
    return _encode(np.searchsorted([low for low, _ in bands], values.to_numpy("float64"), side="right") - 1)


def _races(engine: Engine, runners: pd.Series) -> pd.DataFrame:
    """``runners`` (レースごとの頭数) にあるレースを、日付順に並べた表。"""
    sql = "SELECT race_id, date, course, surface, distance, track_condition, race_class, name FROM races"
    with engine.connect() as con:
        df = pd.read_sql_query(text(sql), con)
    df = df[df["race_id"].isin(runners.index)].sort_values(["date", "race_id"]).reset_index(drop=True)
    df["class"] = [class_of(c, n) for c, n in zip(df["race_class"], df["name"], strict=True)]
    df["surface"] = df["surface"].replace({"ダ": "ダート", "障": "障害"}).mask(df["class"] == "障害", "障害")
    df["going"] = df["track_condition"].replace({"稍": "稍重", "不": "不良"})
    df["field"] = df["race_id"].map(runners)
    return df


def _level(ev: pd.Series) -> list[int]:
    """期待値を 0.01 単位に切り捨てた値 (1.05 なら 105)。float32 の誤差で 1 つ下がらないように丸める。"""
    return np.floor(ev.astype("float64").round(6) * 100 + 1e-6).clip(upper=999).astype(int).tolist()


def _rows(bet: str, df: pd.DataFrame) -> dict:
    """1 点 1 行。``race`` は前の行からの差、``pay`` は 100 円あたりの払戻を 10 円単位にした値。

    購入額は基準額を変えながら画面で計算するため、``share`` (基準額に対する割合) を送る。端数を切り捨てるのは、
    100 円単位に四捨五入する境目が、採用中の基準額でずれないようにするためである。基準額を ``MAX_BANK`` 円に
    しても購入しない行は除く。単勝のオッズと人気の列は、連系には無い。
    """
    df = df[df["share"] * MAX_BANK >= UNIT / 2]
    out = {
        "bet": bet,
        "race": np.diff(df["race"], prepend=0).tolist(), "pay": (df["pay"] * 10).round().astype(int).tolist(),
        "level": _level(df["ev"]), "share": np.floor(df["share"] * SHARE_UNIT + 1e-6).astype(int).tolist(),
    }
    return out | {"odds": _band(df["odds"], ODDS), "rank": _band(df["rank"], RANKS)} if "odds" in df else out


def build(engine: Engine, walkforward: pd.DataFrame, combos: pd.DataFrame | None = None) -> dict:
    """``walkforward`` は、発走前のオッズでの前進検証の予測。オッズと人気の区分も発走前の値で決める。

    ``combos`` は連系の過去の購入候補 (``ai/edge/combo.py``)。
    """
    df = walkforward[
        ["race_id", "no", "win_odds", "place_payout", "ev_win", "ev_place", "pay_win", "pay_place"]
    ]
    races = _races(engine, df.groupby("race_id")["no"].size())
    race_no = pd.Series(races.index, index=races["race_id"])
    df = df[df["race_id"].isin(race_no.index)]
    df = df.assign(
        race=df["race_id"].map(race_no), odds=df["win_odds"],
        rank=df.groupby("race_id")["win_odds"].rank(method="min"),
    ).sort_values(["race", "no"]).reset_index(drop=True)
    rows = []
    for bet in ("win", "place"):
        rows.append(_rows(bet, df.assign(pay=df[f"pay_{bet}"], ev=df[f"ev_{bet}"], share=shares_of(df, bet))))
    for bet in KINDS if combos is not None else ():
        view = combos[(combos["bet"] == bet) & combos["race_id"].isin(race_no.index)]
        view = view.assign(race=view["race_id"].map(race_no), share=shares(view["ev"], view["price"]))
        rows.append(_rows(bet, view.sort_values("race", kind="stable")[["race", "ev", "share", "pay"]]))
    days = races.groupby("date").size()
    return {
        "rules": dict(RULES) | ({} if combos is None else dict.fromkeys(KINDS, MIN_LEVEL)),
        "min_level": MIN_LEVEL,
        "bank": BANK,
        "max_bank": MAX_BANK,
        "share_unit": SHARE_UNIT,
        "days": days.index.tolist(),
        "races_per_day": days.tolist(),
        "race_dims": {
            "course": _named(races["course"], COURSES),
            "class": _named(races["class"], CLASSES),
            "surface": _named(races["surface"], SURFACES),
            "distance": {"labels": [x for _, x in DISTANCES], "codes": _band(races["distance"], DISTANCES)},
            "going": _named(races["going"], GOINGS),
            "field": {"labels": [x for _, x in FIELDS], "codes": _band(races["field"], FIELDS)},
        },
        "bet_dims": {"odds": [x for _, x in ODDS], "rank": [x for _, x in RANKS]},
        "rows": rows,
    }
