"""1 レース・1 日分の予測。

過去のレースには、そのレースより前の年だけで学習した前進検証の予測を返す。運用モデルは全期間で
学習しているので、過去のレースに当てると答えを見た予測になり、実力より良く見えてしまう。
"""

from __future__ import annotations

import json
import pickle
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import Engine, select

from ai.edge import simulation, trio
from ai.edge.features import KEYS, feature_table, with_race_day_values
from ai.edge.market import load_signals
from ai.edge.model import EdgeModel, usable_variant
from ai.edge.train import RULES, current_dir, picks
from core.bet_types import normalize_combo
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.payout import Payout
from db.models.race import Race, is_central_race
from db.odds_db import RaceOdds, odds_session_scope
from db.session import session_scope

_WHY = "why_"
_lock = threading.Lock()


@lru_cache(maxsize=1)
def _walkforward(folder: str) -> tuple[pd.DataFrame, dict[str, np.ndarray]]:
    """(前進検証の予測, レースごとの行番号)。常駐するので、レースごとの表には分けずに持つ。"""
    df = pd.read_pickle(Path(folder) / "walkforward.pkl")
    df = df[df["variant"] == "full"].reset_index(drop=True)
    return df, df.groupby("race_id").indices


@lru_cache(maxsize=4)
def _model(folder: str, variant: str) -> EdgeModel:
    return EdgeModel.load(Path(folder) / f"{variant}.pkl")


@lru_cache(maxsize=1)
def _trio(folder: str) -> dict | None:
    """三連複の係数 (``model``) と、過去のレースの購入候補 (``past``)。"""
    path = Path(folder) / trio.FILE
    return pickle.loads(path.read_bytes()) if path.exists() else None  # noqa: S301 — 自分で保存したファイル


@lru_cache(maxsize=1)
def _report(folder: str) -> dict:
    return json.loads((Path(folder) / "report.json").read_text(encoding="utf-8"))


def load_report() -> dict | None:
    """前進検証の結果。まだ学習していなければ None。"""
    folder = current_dir()
    if folder is None:
        return None
    return _report(str(folder)) | {"trained_at": folder.name, "rules": RULES}


@lru_cache(maxsize=1)
def _simulation(folder: str, engine: Engine) -> bytes:
    combos = _trio(folder)
    data = simulation.build(engine, _walkforward(folder)[0], combos["past"] if combos else {})
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def load_simulation(engine: Engine) -> bytes | None:
    """シミュレーション用のデータ (JSON)。まだ学習していなければ None。"""
    folder = current_dir()
    return None if folder is None else _simulation(str(folder), engine)


def _runners(pred: pd.DataFrame) -> list[dict]:
    why = [c for c in pred.columns if c.startswith(_WHY)]
    pred = pred.assign(pick_win=picks(pred, "win"), pick_place=picks(pred, "place")).sort_values("no")
    out = []
    for row in pred.to_dict("records"):
        reasons = sorted(
            ({"label": c.removeprefix(_WHY), "effect": round(float(row[c]), 3)} for c in why if pd.notna(row[c])),
            key=lambda r: -abs(r["effect"]),
        )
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
                "reasons": reasons[:4],
            }
        )
    return out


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
    folder = current_dir()
    if folder is None:
        return {}
    walkforward, rows_of = _walkforward(str(folder))
    combos = _trio(str(folder))
    past = combos["past"] if combos else {}
    result = {
        r: {
            "source": "walkforward", "variant": "full", "odds": "confirmed",
            "runners": _runners(walkforward.iloc[rows_of[r]]),
            "trio": [dict(c) for c in past.get(r, [])],
        }
        for r in race_ids
        if r in rows_of
    }
    groups: dict[str, list[pd.DataFrame]] = {}
    state: dict[str, str] = {}
    taken: dict[str, str | None] = {}  # 発走前のオッズの時点
    pools: dict[str, dict] = {}  # 三連複の計算に使うオッズ
    with odds_session_scope(odds_engine) as s:
        for race_id in (r for r in race_ids if r not in result):
            for confirmed in (True, False):
                signals = load_signals(s, race_id, confirmed=confirmed)
                variant = usable_variant(signals)
                if variant is not None:
                    groups.setdefault(variant, []).append(signals)
                    state[race_id] = "confirmed" if confirmed else "live"
                    odds = trio.load_odds(s, race_id, confirmed=confirmed) if combos and variant == "full" else None
                    if odds is not None:
                        pools[race_id] = odds
                    if not confirmed:
                        taken[race_id] = s.scalar(
                            select(RaceOdds.official_datetime).where(
                                RaceOdds.race_id == race_id, RaceOdds.bet_type == "単勝"
                            )
                        )
                    break
    if not groups:
        return result
    with _lock:  # 特徴量の作り直しは 1〜2 分かかるため、同時に 2 本走らせない
        features = with_race_day_values(engine, feature_table(engine), list(state))
    for variant, parts in groups.items():
        frame = pd.concat(parts, ignore_index=True).merge(features, on=KEYS)
        if frame.empty:
            continue
        pred = _model(str(folder), variant).predict(frame, explain=True)
        for race_id, rows in pred.groupby("race_id"):
            result[race_id] = {
                "source": "model", "variant": variant, "odds": state[race_id],
                "odds_at": taken.get(race_id), "runners": _runners(rows),
                "trio": trio.trio_picks(combos["model"], pools[race_id], rows) if race_id in pools else [],
            }
    return result


def races_on(engine: Engine, date: str) -> list[str]:
    with session_scope(engine) as s:
        return list(
            s.scalars(
                select(Race.race_id).where(is_central_race(), Race.date == date).order_by(Race.race_id)
            )
        )
