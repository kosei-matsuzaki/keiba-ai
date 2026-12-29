"""発走前のオッズで選んだ購入候補と、その成績。

画面を開いた時点の最新のオッズで計算すると、レースが終わったあとは締切後のオッズで選んだ候補に
入れ替わり、購入できなかった候補の成績が表示される。そのため、判断する時点のオッズで候補を固定する。

- 開催日のレース: ``jobs/jravan_raceday.py`` が保存したオッズから、発走 ``MINUTES`` 分前までに取得した
  最後の値を使う (``fixed_odds``)
- 過去のレース: 時系列オッズから、発走の約 6 分前に発表された値を使う。各年を、それより前の年だけで学習した
  モデルで予測し、運用モデルのフォルダに保存する (``build``)

どの年の予測も、2004 年からのデータで学習する (``ai/edge/value.py`` の ``SINCE``)。2017 年までの結果は変わらない
ため、1 度だけ計算して保存する (``early``)。

Usage:
    python -m ai.edge.prerace early    # 2009〜2017 年の検証。時系列オッズが揃ったあとに 1 度だけ行う
    python -m ai.edge.prerace          # 2018 年以降の検証と運用モデルの学習。終わると運用モデルを切り替える
"""

from __future__ import annotations

import argparse
import gc
import gzip
import json
import sys
from collections.abc import Iterable
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import Engine, create_engine, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from ai.edge import combo
from ai.edge.data import results_table
from ai.edge.extra import extra_table, mining_features
from ai.edge.features import KEYS, feature_table
from ai.edge.market import cache_dir, market_table
from ai.edge.path import QUINELLA, WIN_PLACE, at_decision, past_paths, path_features
from ai.edge.staking import LATER_FROM, RECENT_FROM, UNIT, periods, result
from ai.edge.train import edge_dir
from ai.edge.value import (
    BETS,
    FILE,
    MARKET,
    RULES,
    SINCE,
    History,
    Moves,
    Payout,
    Reasons,
    ValueModel,
    fit_first,
    fit_second,
    join_inputs,
    moves,
    outputs,
    reasons_of,
    stakes_of,
)
from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.jravan_db import OddsLive, OddsSeries, jravan_db_path, make_jravan_engine
from db.jravan_import import odds_rows, write_odds
from db.models.race import Race, is_central_race
from db.odds_db import init_odds_db, odds_session_scope
from db.session import make_engine, session_scope

log = get_logger(__name__)

MINUTES = 6  # 即PAT の締切は発走 1 分前。購入の操作にかかる時間を見込む
_SLACK = timedelta(seconds=30)  # 1 分おきの取得は、予定の時刻から数秒遅れる
_MAX_STALE = 15  # 判断する時点より、これ以上前のオッズしか無ければ使わない (分)
PRED_FILE, REPORT_FILE = "prerace.pkl", "prerace.json"

FIRST_TEST_YEAR = 2009  # 三連単が全レースで発売され、オッズの指標がすべて揃った最初の年
SPLIT_YEAR = 2018  # これより前の年は ``early`` で計算したものを使う
_FIRST_FOLD = 2005  # 2 段目の学習に使う、1 段目の予測を始める年
# 馬連の時系列オッズを入力に使うか。使わない場合との比較で決めた (docs/ai-model.md)
USE_QUINELLA = False


# ── 判断する時点のオッズ ──────────────────────────────────────────────────────


def _decided(session: Session, race_id: str, now: datetime) -> tuple[str, datetime] | None:
    """判断する時点に使うオッズの (取得時刻, 発走予定時刻)。まだその時点でないか、記録が無ければ None。"""
    rows = [
        (datetime.fromisoformat(at), datetime.fromisoformat(post), at)
        for at, post in session.execute(
            select(OddsLive.fetched_at, OddsLive.post_time).where(OddsLive.race_id == race_id, OddsLive.kind == "O1")
        )
    ]
    if not rows:
        return None
    limit = max(rows)[1] - timedelta(minutes=MINUTES) + _SLACK  # 発走時刻の変更は、最後の記録に合わせる
    usable = [r for r in rows if r[0] <= limit]
    if now < limit or not usable or limit - max(usable)[0] > timedelta(minutes=_MAX_STALE):
        return None
    return max(usable)[2], max(usable)[1]


def fixed_odds(
    race_ids: Iterable[str], now: datetime | None = None
) -> tuple[Engine, dict[str, tuple[datetime, str]]] | None:
    """判断する時点を過ぎたレースの、その時点のオッズ。``race_odds`` と同じ形の表をメモリに作る。

    開催中の記録が無ければ、時系列オッズの値を使う。返すのは
    (表, {race_id: (発走予定時刻, 使った取得時刻)}) で、時系列オッズなら取得時刻は空。該当するレースが無ければ None。
    """
    if not jravan_db_path().exists():
        return None
    now = now or datetime.now()
    posts, records = {}, []
    with odds_session_scope(make_jravan_engine()) as s:
        for race_id in race_ids:
            found = _decided(s, race_id, now)
            if found is not None:
                at, post = found
                posts[race_id] = (post, at)
                stmt = select(OddsLive.data).where(OddsLive.race_id == race_id, OddsLive.fetched_at == at)
                records += map(gzip.decompress, s.scalars(stmt))
            elif (series := s.get(OddsSeries, (race_id, WIN_PLACE))) is not None:
                record = at_decision(series)
                if record is not None:
                    posts[race_id] = (datetime.fromisoformat(series.post_time), "")
                    records.append(record)
                    pairs = s.get(OddsSeries, (race_id, QUINELLA))
                    record = at_decision(pairs) if pairs is not None else None
                    records += [record] if record is not None else []
    if not posts:
        return None
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    init_odds_db(engine)
    write_odds(engine, odds_rows(records, now.isoformat()))
    return engine, posts


# ── 前進検証 ──────────────────────────────────────────────────────────────────

_PAYS = ["date", "pay_win", "pay_place"]
_CLOSE = ["win_odds", "place_low", "place_high"]
# ``load_paths`` と ``walk`` が返す表のうち、推移の特徴量ではない列
NOT_PATH = {*KEYS, *_PAYS, *_CLOSE, *(f"close_{c}" for c in _CLOSE), "starts", "minutes", "win_share", *(f"d_{b}" for b in BETS)}


def _small(df: pd.DataFrame) -> pd.DataFrame:
    return df.astype(dict.fromkeys(df.select_dtypes("float64").columns, "float32"))


@dataclass
class Table:
    """1 段目の学習に使う表。``x`` は ``rows`` と同じ順に並んだ ``features`` の値。"""

    rows: pd.DataFrame  # 確定オッズ、払戻、過去の出走数。日付の古い順
    features: list[str]
    x: np.ndarray

    def of(self, runners: pd.DataFrame) -> np.ndarray:
        """``runners`` の順に並べた特徴量。"""
        at = _index(self.rows).get_indexer(_index(runners))
        if (at < 0).any():
            raise ValueError("特徴量の無い出走馬がある")
        return self.x[at]

    def discard(self) -> None:
        """``x`` のファイルを消す。Windows では、開いたままのファイルを消せない。"""
        path = Path(self.x.filename)
        del self.x
        gc.collect()  # 学習に渡した参照が循環していて、すぐには解放されない
        with suppress(PermissionError):  # 消せなくても、次の学習で上書きする
            path.unlink()


def _index(df: pd.DataFrame) -> pd.MultiIndex:
    return pd.MultiIndex.from_frame(df[KEYS])


def load_table(engine: Engine, until: str = "9999") -> Table:
    """``until`` より前の全出走馬の表。

    特徴量は 100 万行を超え、メモリに置くと数 GB になるため、ファイルに書いて必要な分だけ読む。
    """
    market = market_table(SINCE)
    rows = results_table(engine, market)
    rows = _small(rows[rows["date"] < until].reset_index(drop=True))
    index, features = _index(rows), []
    path = cache_dir(SINCE) / "inputs.bin"
    with path.open("wb") as f:
        for load in (
            lambda: feature_table(engine, market, SINCE),
            lambda: extra_table(engine, market, SINCE),
            lambda: mining_features(rows, everything=True),
        ):
            part = load()
            at = _index(part).get_indexer(index)
            if (at < 0).any():
                raise ValueError("特徴量の無い出走馬がある")
            for c in part.columns.difference(KEYS, sort=False):  # 列ごとに続けて書く
                values = part[c].to_numpy("float32")[at]
                f.write(values.tobytes())
                features.append(c)
                if c == "starts":
                    rows[c] = values
            del part
    x = np.memmap(path, "float32", "r", shape=(len(rows), len(features)), order="F")
    return Table(rows, features, x)


def load_paths(rows: pd.DataFrame, store: Engine) -> pd.DataFrame:
    """``Table.rows`` のうち、判断する時点のオッズが全頭分あるレースの、その時点のオッズと推移の特徴量。"""
    paths = past_paths(store, WIN_PLACE)
    paths = paths[paths["race_id"].isin(set(rows["race_id"]))]
    paths = paths.merge(past_paths(store, QUINELLA), on=KEYS, how="left")
    m = rows.loc[rows["race_id"].isin(set(paths["race_id"])), [*KEYS, *_PAYS, *_CLOSE, "starts"]]
    m = m.rename(columns={c: f"close_{c}" for c in _CLOSE}).merge(paths, on=KEYS, how="left")
    del paths
    whole = m[["win_5", "low_5", "high_5"]].notna().all(axis=1).groupby(m["race_id"]).transform("all")
    m = m[whole].reset_index(drop=True)
    x = path_features(m.drop(columns=[*_PAYS, "starts", *(f"close_{c}" for c in _CLOSE)]))
    m = m[[*KEYS, *_PAYS, "starts", "minutes", *(f"close_{c}" for c in _CLOSE), "win_5", "low_5", "high_5"]]
    m = m.rename(columns={"win_5": "win_odds", "low_5": "place_low", "high_5": "place_high"})
    out = pd.concat([m, x], axis=1)
    out["win_share"] = np.exp(out["share"])
    out.attrs["features"] = [c for c in x if USE_QUINELLA or not c.startswith("quinella_")]
    return out


def _moves(rows: pd.DataFrame, seen: pd.DataFrame) -> Moves:
    return moves(rows[rows["race_id"].isin(set(seen["race_id"]))], seen)


def walk(table: Table, now: pd.DataFrame, years: list[int], before: pd.DataFrame | None) -> History:
    """``years`` の各年を、それより前の年だけで学習したモデルで予測する。

    ``before`` は、それより前の年の ``History.frame``。``FIRST_TEST_YEAR`` より前の年は 1 段目だけを計算する。
    """
    features = now.attrs["features"]
    frames = [] if before is None else [before]
    seen = pd.concat([f[[*KEYS, "date", *MARKET]] for f in (*frames, now)])
    seen = seen.drop_duplicates(KEYS).sort_values(["date", *KEYS], ignore_index=True)
    preds, reasons = [], []
    for year in years:
        target = now[now["date"].str[:4] == str(year)].reset_index(drop=True)
        if target.empty:
            continue
        end = int(np.searchsorted(table.rows["date"], f"{year}-01-01"))
        past = table.rows.iloc[:end].reset_index(drop=True)
        moved = _moves(past, seen[seen["date"] < f"{year}-01-01"])
        stage, _ = fit_first(past, table.features, table.x[:end], moved)
        x = join_inputs(table.of(target), target)
        d = stage.score(x)
        target = target.assign(**{f"d_{b}": d[b].astype("float32") for b in BETS})
        if year >= FIRST_TEST_YEAR and frames:
            train = pd.concat(frames, ignore_index=True)
            second = fit_second(train, features)
            z = target[second.features].to_numpy("float32")
            more, parts, extra = second.score(z), stage.explain(x), second.explain(z)
            pred = outputs(target, {b: d[b] + more[b] for b in BETS}, _payout(train))
            reasons.append(reasons_of(pred, {b: parts[b] + extra[b] for b in BETS}, target["starts"]))
            for b in BETS:
                pred[f"ev_{b}_first"] = np.exp(target[f"d_{b}"])
            preds.append(pred.join(target[[*_PAYS, "minutes", *(f"close_{c}" for c in _CLOSE)]]))
            del train
        frames.append(target)
        log.info("検証 %d 年: %d レース", year, target["race_id"].nunique())
    new = frames if before is None else frames[1:]
    pred = _small(pd.concat(preds, ignore_index=True))
    pred["year"] = pred["date"].str[:4].astype(int)
    return History(pd.concat(new, ignore_index=True), pred, Reasons.concat(reasons))


def _payout(frame: pd.DataFrame) -> Payout:
    return Payout.fit(frame["close_place_low"], frame["close_place_high"], frame["pay_place"])


def _early_file() -> Path:
    return cache_dir(SINCE) / "value.pkl"


def early(engine: Engine, store: Engine) -> History:
    """``SPLIT_YEAR`` より前の年の検証。"""
    table = load_table(engine, str(SPLIT_YEAR))
    now = load_paths(table.rows, store)
    out = walk(table, now, list(range(_FIRST_FOLD, SPLIT_YEAR)), None)
    table.discard()
    pd.to_pickle(out, _early_file())
    return out


# ── 検証結果 ──────────────────────────────────────────────────────────────────

_EV_BANDS = [0.0, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 100.0]
_ODDS_BANDS = [0, 5, 10, 20, 40, 60, 100, 1000]


def _bought(pred: pd.DataFrame, bet: str, stake: np.ndarray | int | None = None) -> pd.DataFrame:
    """購入する馬と、その購入額。``stake`` を省くと、採用している配分になる。"""
    out = pred.assign(stake=stakes_of(pred, bet) if stake is None else stake)
    return out[out["stake"] > 0]


def _result(q: pd.DataFrame, bet: str) -> dict:
    return result(q, f"pay_{bet}")


def _calibration(pred: pd.DataFrame, bet: str) -> list[dict]:
    """期待値の帯ごとの、見込みと実際の回収率。どの馬も同じ額で計算する。"""
    out = []
    for low, high in pairwise(_EV_BANDS):
        q = pred[pred[f"ev_{bet}"].ge(low) & pred[f"ev_{bet}"].lt(high)]
        if len(q):
            row = _result(q.assign(stake=UNIT), bet)
            out.append({"low": low, "high": high, "expected": round(float(q[f"ev_{bet}"].mean()), 4), **row})
    return out


def _moved(pred: pd.DataFrame, bet: str) -> dict:
    """判断した時点から確定までに、オッズが動いた比率。1 未満なら下がっている。"""
    now, close = ("win_odds", "close_win_odds") if bet == "win" else ("place_low", "close_place_low")
    move = np.log(pred[close] / pred[now])
    chosen = stakes_of(pred, bet) > 0
    return {
        "picks": round(float(np.exp(move[chosen].mean())), 4) if chosen.any() else None,
        "all": round(float(np.exp(move.mean())), 4),
        "spread": round(float(move.std()), 4),
    }


def _methods(pred: pd.DataFrame, bet: str) -> list[dict]:
    """購入方法を変えた成績。何が効いたかを示すために使う。"""
    p, race = "p_win" if bet == "win" else "p_top3", pred.groupby("race_id")
    chosen = {
        "favorite": pred.loc[race["win_odds"].idxmin()].assign(stake=UNIT),  # 1 番人気を毎レース購入する
        "top_pick": pred.loc[race[p].idxmax()].assign(stake=UNIT),  # AI の本命を毎レース購入する
        "flat": pred[pred[f"ev_{bet}"] >= RULES[bet]].assign(stake=UNIT),  # 期待値で選び、同じ額を購入する
        "first": _bought(pred.assign(**{f"ev_{bet}": pred[f"ev_{bet}_first"]}), bet),  # オッズの推移を使わない
        "value": _bought(pred, bet),  # 採用している方法
    }
    return [{"method": name, **_result(q, bet)} for name, q in chosen.items() if len(q)]


def _bands(pred: pd.DataFrame, bet: str) -> list[dict]:
    """単勝オッズの帯ごとの、出走馬の数と購入候補の成績。"""
    chosen, out = _bought(pred, bet), []
    for low, high in pairwise(_ODDS_BANDS):
        inside = [x["win_odds"].ge(low) & x["win_odds"].lt(high) for x in (pred, chosen)]
        out.append({"low": low, "high": high, "runners": int(inside[0].sum()), **_result(chosen[inside[1]], bet)})
    return out


def build_report(pred: pd.DataFrame) -> dict:
    """検証結果。どの年も、その年より前だけで学習したモデルの値。"""
    bets, days = {}, pred["date"].unique()
    for bet, rule in RULES.items():
        q = _bought(pred, bet)
        years = [{"year": int(y), **_result(g, bet)} for y, g in q.groupby("year")]
        bets[bet] = {"rule": rule, **periods(q, days, f"pay_{bet}"), "years": years, "moved": _moved(pred, bet)}
    return {
        "first_year": int(pred["year"].min()), "later_from": LATER_FROM, "recent_from": RECENT_FROM,
        "last_date": pred["date"].max(),
        "races": int(pred["race_id"].nunique()), "minutes": round(float(pred["minutes"].mean())), "bets": bets,
        "methods": {b: _methods(pred, b) for b in RULES},
        "bands": {b: _bands(pred, b) for b in RULES},
        "calibration": {b: _calibration(pred, b) for b in RULES},
        "built_at": datetime.now(UTC).strftime("%Y%m%dT%H%M%S"),
    }


def _missing(engine: Engine, pred: pd.DataFrame) -> set[str]:
    """検証した最後の日までのレースのうち、予測の無いもの。発走前のオッズが無いか、検証を始める前の年のもの。

    運用モデルは結果を学習しているため、これらのレースの予測には使えない。
    """
    with session_scope(engine) as s:
        ids = s.scalars(select(Race.race_id).where(is_central_race(), Race.date <= pred["date"].max())).all()
    return set(ids) - set(pred["race_id"])


def build(folder: Path, engine: Engine, store: Engine) -> dict:
    """検証結果と運用モデルを作り、``folder`` に保存する。"""
    old: History = pd.read_pickle(_early_file())
    table = load_table(engine)
    rows = table.rows
    now = load_paths(rows[rows["year"] >= SPLIT_YEAR], store)
    new = walk(table, now, list(range(SPLIT_YEAR, int(rows["year"].max()) + 1)), old.frame)
    pred = pd.concat([old.pred, new.pred], ignore_index=True)
    reasons = Reasons.concat([old.reasons, new.reasons])
    report = build_report(pred) | {
        "trained_races": int(rows["race_id"].nunique()),
        "features": len(table.features) + len(MARKET) + len(now.attrs["features"]),
    }
    saved = pred.drop(columns=[c for c in pred if c.endswith("_first") or c.startswith("close_")])
    pd.to_pickle({"pred": saved, "reasons": reasons, "missing": _missing(engine, pred)}, folder / PRED_FILE)
    (folder / REPORT_FILE).write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
    log.info("検証: %d レース。運用モデルを学習します", report["races"])
    frame = pd.concat([old.frame, new.frame], ignore_index=True)
    del old, new, pred, saved, reasons
    second = fit_second(frame, now.attrs["features"])
    payout = _payout(frame)
    first, _ = fit_first(rows, table.features, table.x, _moves(rows, frame))
    table.discard()
    ValueModel(first, second, payout, str(rows["date"].max())).save(folder / FILE)
    del rows, table, frame, first, second
    combo.build(folder, pd.read_pickle(folder / PRED_FILE)["pred"], store)
    return report


def version(folder: Path | None) -> str:
    """過去のレースの予測を識別する値。公開用の画面へ送り直すかどうかの判定に使う。"""
    if folder is None:
        return ""
    path = folder / REPORT_FILE
    return f"{folder.name}/{json.loads(path.read_text(encoding='utf-8'))['built_at']}" if path.exists() else folder.name


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and train the value model on pre-race odds")
    parser.add_argument("command", nargs="?", choices=["early"], help="省略すると、検証と運用モデルの学習を行う")
    args = parser.parse_args()
    configure_logging()
    engine, store = make_engine(db_path()), make_jravan_engine()
    if args.command == "early":
        history = early(engine, store)
        log.info("%s", json.dumps(build_report(history.pred), ensure_ascii=False))
        return 0
    if not _early_file().exists():
        log.error("先に python -m ai.edge.prerace early を実行してください")
        return 1
    out = edge_dir() / datetime.now(UTC).strftime("%Y%m%dT%H%M%S")
    out.mkdir()
    build(out, engine, store)
    (edge_dir() / "current.txt").write_text(out.name, encoding="utf-8")
    log.info("運用モデルを %s に切り替えました", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
