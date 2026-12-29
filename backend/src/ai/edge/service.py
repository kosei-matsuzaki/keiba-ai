"""1 レース・1 日分の予測。

過去のレースには、そのレースより前の年だけで学習した前進検証の予測を返す。運用モデルは全期間で
学習しているので、過去のレースに当てると答えを見た予測になり、実力より良く見えてしまう。

購入候補は、判断する時点 (発走の約 6 分前) のオッズで選んだものに固定する。終わったレースを確定オッズで
計算すると、購入できなかった候補の成績になる (``ai/edge/prerace.py``)。

単勝・複勝の候補は ``ai/edge/value.py`` のモデルで計算する。三連複 (試験中) の候補だけは、全券種の
オッズから確率を求めるモデル (``ai/edge/model.py``) を使う。
"""

from __future__ import annotations

import json
import pickle
import threading
from datetime import datetime
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from ai.edge import prerace, simulation, trio, value
from ai.edge.extra import extra_table, mining_features
from ai.edge.features import KEYS, feature_table, with_race_day_values
from ai.edge.market import load_signals
from ai.edge.model import EdgeModel, usable_variant
from ai.edge.path import live_paths, path_features
from ai.edge.train import current_dir, picks
from ai.edge.value import RULES, SINCE, Reasons, ValueModel
from core.bet_types import normalize_combo
from db.jravan_db import make_jravan_engine
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.payout import Payout
from db.models.race import Race, is_central_race
from db.odds_db import RaceOdds, odds_session_scope
from db.session import session_scope

_MIN_FACTOR = 0.0005  # 0.1 ポイントに満たない要因は返さず、画面で「その他」にまとめる
_lock = threading.Lock()


@lru_cache(maxsize=1)
def _walkforward(folder: str) -> tuple[pd.DataFrame, dict[str, np.ndarray], Reasons, set[str]]:
    """(前進検証の予測, レースごとの行番号, 補正の要因, 検証した最後の日までの、予測が無いレース)。

    常駐するので、レースごとの表には分けずに持つ。
    """
    saved = pd.read_pickle(Path(folder) / prerace.PRED_FILE)
    return saved["pred"], saved["pred"].groupby("race_id").indices, saved["reasons"], saved["missing"]


@lru_cache(maxsize=1)
def _model(folder: str) -> ValueModel:
    return ValueModel.load(Path(folder) / value.FILE)


@lru_cache(maxsize=1)
def _all_odds_model(folder: str) -> EdgeModel:
    """三連複の計算に使う、全券種のオッズから確率を求めるモデル。"""
    return EdgeModel.load(Path(folder) / "full.pkl")


@lru_cache(maxsize=1)
def _trio(folder: str) -> dict | None:
    """三連複の係数 (``model``) と、過去のレースの購入候補 (``past``)。

    ``past`` は確定オッズで選んだものなので、画面には出さない。三連複の過去の推移は提供されていない。
    """
    path = Path(folder) / trio.FILE
    return pickle.loads(path.read_bytes()) if path.exists() else None  # noqa: S301 — 自分で保存したファイル


@lru_cache(maxsize=1)
def _report(folder: str) -> dict:
    confirmed, fixed = (
        json.loads((Path(folder) / f).read_text(encoding="utf-8")) for f in ("report.json", prerace.REPORT_FILE)
    )
    return ({"trio": confirmed["trio"]} if "trio" in confirmed else {}) | fixed


def _folder() -> Path | None:
    """運用モデルの場所。過去のレースの予測がまだ無ければ None。"""
    folder = current_dir()
    return folder if folder and (folder / prerace.PRED_FILE).exists() else None


def load_report() -> dict | None:
    """発走前のオッズで購入候補を選んだ前進検証の結果。まだ学習していなければ None。"""
    folder = _folder()
    if folder is None:
        return None
    return _report(str(folder)) | {"trained_at": folder.name, "rules": RULES}


@lru_cache(maxsize=1)
def _simulation(folder: str, engine: Engine) -> bytes:
    data = simulation.build(engine, _walkforward(folder)[0])
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def load_simulation(engine: Engine) -> bytes | None:
    """シミュレーション用のデータ (JSON)。まだ学習していなければ None。"""
    folder = _folder()
    return None if folder is None else _simulation(str(folder), engine)


def _runners(pred: pd.DataFrame, reasons: Reasons) -> list[dict]:
    """``reasons`` は ``pred`` と同じ行の並び。"""
    pred = pred.assign(pick_win=picks(pred, "win", RULES["win"]), pick_place=picks(pred, "place", RULES["place"]))
    out = []
    for i, row in enumerate(pred.to_dict("records")):
        factors = {
            bet: [
                {"label": label, "effect": round(effect, 4)}
                for label, effect in reasons.of(i, bet)
                if abs(effect) >= _MIN_FACTOR
            ]
            for bet in RULES
        }
        out.append(
            {
                "post_position": int(row["no"]),
                **{
                    k: round(float(row[k]), 4)
                    for k in ("win_odds", "place_low", "place_high", "market_win", "market_top3",
                              "p_win", "p_top3", "place_payout", "ev_win", "ev_place")
                },
                "pick_win": bool(row["pick_win"]),
                "pick_place": bool(row["pick_place"]),
                "factors": factors,
            }
        )
    return sorted(out, key=lambda r: r["post_position"])


def _attach_facts(engine: Engine, races: dict[str, dict]) -> dict[str, dict]:
    """馬名と、確定していれば着順・払戻 (100 円あたり) を足す。払戻が未確定のレースは None。"""
    with session_scope(engine) as s:
        runners = {
            (r, no): (name, finish)
            for r, no, name, finish in s.execute(
                select(Entry.race_id, Entry.post_position, Horse.name, Entry.finish_position)
                .join(Horse, Horse.horse_id == Entry.horse_id)
                .where(Entry.race_id.in_(list(races)))
            )
        }
        paid = {
            (r, bet, normalize_combo(combo)): amount
            for r, bet, combo, amount in s.execute(
                select(Payout.race_id, Payout.bet_type, Payout.combo, Payout.amount).where(
                    Payout.race_id.in_(list(races)), Payout.bet_type.in_(["単勝", "複勝", "三連複"])
                )
            )
        }
    settled = {r for r, bet, _ in paid if bet == "単勝"}
    for race_id, race in races.items():
        for h in race["runners"]:
            no = h["post_position"]
            h["horse_name"], h["finish_position"] = runners.get((race_id, no), (None, None))
            for bet, key in (("単勝", "return_win"), ("複勝", "return_place")):
                h[key] = paid.get((race_id, bet, str(no)), 0) if race_id in settled else None
        for c in race["trio"]:
            combo = "-".join(map(str, c["numbers"]))
            c["paid"] = paid.get((race_id, "三連複", combo), 0) if race_id in settled else None
    return races


def predict_races(engine: Engine, odds_engine: Engine, race_ids: list[str]) -> dict[str, dict]:
    """``{race_id: 予測}``。オッズが無く予測できないレースは含まない。"""
    return _attach_facts(engine, _predict(engine, odds_engine, race_ids))


def _predict(engine: Engine, odds_engine: Engine, race_ids: list[str]) -> dict[str, dict]:
    folder = _folder()
    if folder is None:
        return {}
    walkforward, rows_of, reasons, missing = _walkforward(str(folder))
    combos = _trio(str(folder))
    result = {
        r: {
            "source": "walkforward", "odds": "fixed",
            "minutes_before": round(float(walkforward["minutes"].iloc[rows_of[r][0]])),
            "runners": _runners(walkforward.iloc[rows_of[r]], reasons.take(rows_of[r])), "trio": [],
        }
        for r in race_ids
        if r in rows_of
    }
    # 運用モデルは検証した最後の日までの結果を学習しているため、それより前のレースには使わない
    left = [r for r in race_ids if r not in result and r not in missing]
    fixed_engine, posts = prerace.fixed_odds(left) or (None, {})
    parts: list[pd.DataFrame] = []
    state: dict[str, str] = {}
    taken: dict[str, dict] = {}  # 発走前のオッズの時点
    pools: dict[str, dict] = {}  # 三連複の計算に使うオッズ

    def read(s: Session, race_id: str, name: str) -> bool:
        """予測に使うオッズを集める。揃っていなければ False。"""
        signals = load_signals(s, race_id, confirmed=False)
        usable = usable_variant(signals)
        if usable is None:
            return False
        parts.append(signals)
        state[race_id] = name
        odds = trio.load_odds(s, race_id, confirmed=False) if combos and usable == "full" else None
        if odds is not None:
            pools[race_id] = odds
        at = s.scalar(
            select(RaceOdds.official_datetime).where(RaceOdds.race_id == race_id, RaceOdds.bet_type == "単勝")
        )
        taken[race_id] = {"odds_at": at}
        if at and name == "fixed":
            minutes = (posts[race_id][0] - datetime.fromisoformat(at)).total_seconds() / 60
            taken[race_id]["minutes_before"] = round(minutes)
        return True

    if fixed_engine is not None:
        with odds_session_scope(fixed_engine) as s:
            left = [r for r in left if r not in posts or not read(s, r, "fixed")]
        fixed_engine.dispose()
    with odds_session_scope(odds_engine) as s:
        for race_id in left:
            read(s, race_id, "live")
    if not parts:
        return result
    signals = pd.concat(parts, ignore_index=True)
    frame = _inputs(engine, signals, posts)
    if frame.empty:
        return result
    pred, reasons = _model(str(folder)).predict(frame)
    # 三連複の係数は、全券種のオッズを使うモデルの予測に合わせて求めてある
    with_all = _features(engine, signals[signals["race_id"].isin(pools)])
    full = _all_odds_model(str(folder)).predict(with_all) if len(with_all) else with_all
    combo_rows = dict(iter(full.groupby("race_id")))
    eve = _on_eve(engine, {r: t["odds_at"] for r, t in taken.items()})
    for race_id, rows in pred.groupby("race_id").indices.items():
        runners = _runners(pred.iloc[rows], reasons.take(rows))
        triples = []
        if race_id in eve:
            for h in runners:
                h["pick_win"] = h["pick_place"] = False
        elif race_id in combo_rows:
            triples = trio.trio_picks(combos["model"], pools[race_id], combo_rows[race_id])
        result[race_id] = {
            "source": "model", "odds": state[race_id], **taken[race_id], "runners": runners, "trio": triples,
        }
    return result


def _on_eve(engine: Engine, odds_at: dict[str, str | None]) -> set[str]:
    """前日までのオッズしか無いレース。

    前日は売れている票が少なく、割安に見える馬が大幅に増えるため、購入候補を出さない。
    """
    with session_scope(engine) as s:
        days = s.execute(select(Race.race_id, Race.date).where(Race.race_id.in_(list(odds_at)))).all()
    return {r for r, day in days if (odds_at[r] or day)[:10] < day}


def _features(engine: Engine, signals: pd.DataFrame, since: str | None = None) -> pd.DataFrame:
    """オッズ ``signals`` に、``since`` 年からのレースで集計した特徴量を付ける。省くと三連複のモデルが使う年になる。"""
    if signals.empty:
        return signals
    with _lock:  # 特徴量の作り直しは 1〜2 分かかるため、同時に 2 本走らせない
        rows = with_race_day_values(engine, feature_table(engine, since=since), signals["race_id"].unique().tolist())
    return signals.merge(rows, on=KEYS)


def _inputs(engine: Engine, signals: pd.DataFrame, posts: dict[str, tuple[datetime, str]]) -> pd.DataFrame:
    """オッズ ``signals`` に、特徴量とオッズの推移を付ける。``posts`` は判断する時点を過ぎたレース。"""
    ids = signals["race_id"].unique().tolist()
    frame = _features(engine, signals, SINCE)
    with _lock:
        frame = frame.merge(extra_table(engine, since=SINCE), on=KEYS, how="left")
    if frame.empty:
        return frame
    frame = frame.merge(mining_features(frame), on=KEYS, how="left")
    until = datetime.now().isoformat(timespec="seconds")
    paths = live_paths(make_jravan_engine(), {r: posts.get(r) or (p, until) for r, p in _post_times(engine, ids).items()})
    # 推移の記録が無ければ、判断する時点のオッズだけを使う
    t = frame[[*KEYS, "win_odds", "place_low", "place_high"]].merge(paths, on=KEYS, how="left")
    for name, column in (("win_5", "win_odds"), ("low_5", "place_low"), ("high_5", "place_high")):
        t[name] = t[column]
    t = t.reindex(columns=list(dict.fromkeys([*t.columns, "hour", "place_votes_5"])))
    return pd.concat([frame, path_features(t.drop(columns=["win_odds", "place_low", "place_high"]))], axis=1)


def _post_times(engine: Engine, race_ids: list[str]) -> dict[str, datetime]:
    with session_scope(engine) as s:
        rows = s.execute(select(Race.race_id, Race.post_time).where(Race.race_id.in_(race_ids))).all()
    return {r: datetime.fromisoformat(t).replace(tzinfo=None) for r, t in rows if t}


def races_on(engine: Engine, date: str) -> list[str]:
    with session_scope(engine) as s:
        return list(
            s.scalars(
                select(Race.race_id).where(is_central_race(), Race.date == date).order_by(Race.race_id)
            )
        )
