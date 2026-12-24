"""How much do the reported ROIs depend on deciding with confirmed odds?

学習も backtest も、確定オッズを特徴量に含めて馬を選び、同じ確定オッズで払戻を計算している。
実際に買えるのは締切前のオッズであるため、``jobs.capture_odds`` が保存した発走 N 分前の
snapshot と確定値を照合し、その差を 2 段階で計測する。

  1. 市場のみ: 確定までのオッズの変動幅、1 番人気が入れ替わる割合、
     snapshot の確率と確定の確率のどちらが勝敗をより正確に予測するか (field NLL)
  2. active モデル: odds_win / popularity を snapshot の値に差し替えて再予測し、
     本命が変わる割合と、単勝 1 点の回収率の差を求める (払戻はどちらも確定オッズ)

差し替えるのは odds_win / popularity のみ (2026-12 時点でオッズ由来の特徴量はこの 2 列)。
オッズ由来の列を追加したら、ここにも追加する。追加しないと確定オッズがリークし、
差が実際より小さく見える。

回収率の差は、窓が短いと判断できない (単勝で 0.05 の差に 5.6 年)。データが少ない段階で
判断に使えるのは、1 の変動の大きさと 2 の「本命が変わる割合」。変わる割合が小さければ、
回収率への影響の上限もその割合で決まる。

Usage (backend/):
  uv run --offline python -m scripts.odds_timing_gap
  uv run --offline python -m scripts.odds_timing_gap --offsets 10,5,3 --no-model
"""

from __future__ import annotations

import argparse
import math
from collections import defaultdict
from datetime import datetime

import numpy as np
from sqlalchemy import select

from core.paths import db_path
from core.settings_store import SettingsStore, resolve_betting_settings
from db.models.entry import Entry
from db.odds_db import (
    RaceOdds,
    RaceOddsSnapshot,
    decompress_odds,
    init_odds_db,
    make_odds_engine,
)
from db.session import make_engine, session_scope


def _minutes_to_post(fetched_at: str, post_time: str) -> float:
    return (
        datetime.fromisoformat(post_time) - datetime.fromisoformat(fetched_at)
    ).total_seconds() / 60.0


def load_snapshots(offsets: list[int], tolerance: float) -> dict[int, dict[str, dict[int, float]]]:
    """``{offset: {race_id: {馬番: 単勝オッズ}}}``. 各 offset に最も近い snapshot を 1 つ選ぶ。"""
    engine = make_odds_engine()
    init_odds_db(engine)
    best: dict[tuple[int, str], tuple[float, dict[int, float]]] = {}
    with engine.connect() as conn:
        rows = conn.execute(
            select(
                RaceOddsSnapshot.race_id,
                RaceOddsSnapshot.fetched_at,
                RaceOddsSnapshot.post_time,
                RaceOddsSnapshot.data,
            ).where(RaceOddsSnapshot.bet_type == "単勝", RaceOddsSnapshot.post_time.is_not(None))
        ).all()
    for race_id, fetched_at, post_time, blob in rows:
        m = _minutes_to_post(fetched_at, post_time)
        for off in offsets:
            gap = abs(m - off)
            if gap > tolerance:
                continue
            key = (off, race_id)
            if key not in best or gap < best[key][0]:
                odds = {
                    int(k): float(v[0])
                    for k, v in decompress_odds(blob).items()
                    if v and v[0] and float(v[0]) > 0
                }
                best[key] = (gap, odds)
    out: dict[int, dict[str, dict[int, float]]] = defaultdict(dict)
    for (off, race_id), (_, odds) in best.items():
        out[off][race_id] = odds
    return out


def load_results(race_ids: set[str]) -> dict[str, dict[int, tuple[float | None, int | None]]]:
    """``{race_id: {馬番: (確定単勝オッズ, 着順)}}`` for races whose results are in keiba.db."""
    engine = make_engine(db_path())
    out: dict[str, dict[int, tuple[float | None, int | None]]] = defaultdict(dict)
    with session_scope(engine) as s:
        rows = s.execute(
            select(Entry.race_id, Entry.post_position, Entry.odds_win, Entry.finish_position)
            .where(Entry.race_id.in_(race_ids))
        ).all()
    for race_id, pp, odds, fin in rows:
        if pp is not None:
            out[race_id][int(pp)] = (odds, fin)
    return {r: v for r, v in out.items() if any(fin == 1 for _, fin in v.values())}


def _confirmed_win_odds(race_ids: set[str]) -> dict[str, dict[int, float]]:
    engine = make_odds_engine()
    out: dict[str, dict[int, float]] = {}
    with engine.connect() as conn:
        rows = conn.execute(
            select(RaceOdds.race_id, RaceOdds.data).where(
                RaceOdds.bet_type == "単勝",
                RaceOdds.is_confirmed == 1,
                RaceOdds.race_id.in_(race_ids),
            )
        ).all()
    for race_id, blob in rows:
        out[race_id] = {
            int(k): float(v[0]) for k, v in decompress_odds(blob).items() if v and v[0]
        }
    return out


def _implied(odds: dict[int, float]) -> dict[int, float]:
    inv = {k: 1.0 / v for k, v in odds.items() if v > 0}
    z = sum(inv.values())
    return {k: p / z for k, p in inv.items()}


def _bootstrap_ratio_diff(
    stake_a: np.ndarray, pay_a: np.ndarray, stake_b: np.ndarray, pay_b: np.ndarray,
    iters: int, seed: int = 0,
) -> tuple[float, float]:
    rng = np.random.default_rng(seed)
    n = len(stake_a)
    diffs = np.empty(iters)
    for i in range(iters):
        idx = rng.integers(0, n, n)
        diffs[i] = pay_a[idx].sum() / max(stake_a[idx].sum(), 1e-9) - pay_b[idx].sum() / max(
            stake_b[idx].sum(), 1e-9
        )
    lo, hi = np.percentile(diffs, [2.5, 97.5])
    return float(lo), float(hi)


def market_report(off: int, snaps: dict[str, dict[int, float]], results, confirmed) -> None:
    abs_log, fav_changed, nll_snap, nll_final = [], 0, [], []
    pay_snapfav, n = [], 0
    for race_id, snap in snaps.items():
        res = results.get(race_id)
        final = confirmed.get(race_id) or (
            {k: o for k, (o, _) in res.items() if o} if res else None
        )
        if not res or not final:
            continue
        winner = next(k for k, (_, fin) in res.items() if fin == 1)
        common = set(snap) & set(final)
        if winner not in common or len(common) < 2:
            continue
        n += 1
        abs_log.extend(abs(math.log(final[k] / snap[k])) for k in common)
        fav_s = min(common, key=lambda k: snap[k])
        fav_f = min(common, key=lambda k: final[k])
        fav_changed += fav_s != fav_f
        nll_snap.append(-math.log(_implied({k: snap[k] for k in common})[winner]))
        nll_final.append(-math.log(_implied({k: final[k] for k in common})[winner]))
        pay_snapfav.append(final[fav_s] * 100.0 if fav_s == winner else 0.0)
    if n == 0:
        print(f"  -{off}m: no races with both snapshot and result")
        return
    print(
        f"  -{off}m: races={n}  |log(確定/snapshot)| median={np.median(abs_log):.3f}"
        f" p90={np.percentile(abs_log, 90):.3f}  1番人気が入れ替わる={fav_changed / n:.1%}"
    )
    print(
        f"         field NLL snapshot={np.mean(nll_snap):.4f} 確定={np.mean(nll_final):.4f}"
        f" (差 {np.mean(nll_snap) - np.mean(nll_final):+.4f})"
        f"  snapshot の 1番人気を確定で精算した単勝回収率={np.mean(pay_snapfav) / 100:.3f}"
    )


def model_report(
    off: int,
    snaps: dict[str, dict[int, float]],
    results,
    win_min_odds: float,
    iters: int,
    session,
    bundle,
    frames: dict,
) -> None:
    """``frames`` は、特徴量と確定オッズでの予測を offset 間で再利用するためのキャッシュ。"""
    import pandas as pd  # noqa: PLC0415

    from ai.inference.predict import predict_race  # noqa: PLC0415
    from features.builder import build_inference_frame  # noqa: PLC0415

    stake_f, pay_f, stake_s, pay_s, changed, failed = [], [], [], [], 0, 0
    for race_id, snap in snaps.items():
        res = results.get(race_id)
        if not res:
            continue
        if race_id not in frames:
            try:
                f0 = build_inference_frame(session, race_id)
                top0 = predict_race(bundle, f0, session=session).iloc[0]["horse_id"]
            except Exception:  # noqa: BLE001 — 1 レースの失敗で集計を止めない
                frames[race_id] = None
            else:
                frames[race_id] = (f0, str(top0))
        if frames[race_id] is None:
            failed += 1
            continue
        frame, final_top = frames[race_id]
        pps = frame["post_position"].astype("Int64")
        if pps.isna().any() or not set(int(p) for p in pps) <= set(snap):
            continue
        final_odds = frame["odds_win"].to_numpy(dtype=float)
        snap_frame = frame.copy()
        snap_odds = pd.Series([snap[int(p)] for p in pps], dtype=float)
        snap_frame["odds_win"] = snap_odds.to_numpy()
        snap_frame["popularity"] = (
            pd.Series(snap_odds.to_numpy()).rank(method="min").astype(int).to_numpy()
        )

        snap_top = str(predict_race(bundle, snap_frame, session=session).iloc[0]["horse_id"])
        ids = frame["horse_id"].astype(str).to_numpy()
        picks = []
        for top, decide_odds in ((final_top, final_odds), (snap_top, snap_odds.to_numpy())):
            i = int(np.flatnonzero(ids == top)[0])
            picks.append((i, decide_odds[i] > win_min_odds))
        winner_idx = {
            i for i, p in enumerate(pps) if res.get(int(p), (None, None))[1] == 1
        }
        for (i, buy), stakes, pays in ((picks[0], stake_f, pay_f), (picks[1], stake_s, pay_s)):
            stakes.append(100.0 if buy else 0.0)
            won = buy and i in winner_idx
            pays.append(final_odds[i] * 100.0 if won and not math.isnan(final_odds[i]) else 0.0)
        changed += picks[0][0] != picks[1][0]
    n = len(stake_f)
    if n == 0:
        print(f"  -{off}m: no races")
        return
    a, b = np.array(stake_s), np.array(pay_s)
    c, d = np.array(stake_f), np.array(pay_f)
    roi_s, roi_f = b.sum() / max(a.sum(), 1), d.sum() / max(c.sum(), 1)
    lo, hi = _bootstrap_ratio_diff(a, b, c, d, iters)
    print(
        f"  -{off}m: races={n}  本命が変わる={changed / n:.1%}"
        f"  単勝回収率 snapshot で判断={roi_s:.3f} 確定で判断={roi_f:.3f}"
        f"  差={roi_s - roi_f:+.3f} 95%CI[{lo:+.3f}, {hi:+.3f}]"
        + (f"  (予測できず除外 {failed})" if failed else "")
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--offsets", default="30,10,5,3")
    p.add_argument("--tolerance", type=float, default=1.5, help="minutes around each offset")
    p.add_argument(
        "--win-min-odds",
        type=float,
        default=None,
        help="単勝で買うオッズの下限 (既定: settings.json の win_min_odds。backtest と同じ)",
    )
    p.add_argument("--bootstrap-iters", type=int, default=2000)
    p.add_argument("--no-model", action="store_true", help="market part only (no torch needed)")
    args = p.parse_args()
    if args.win_min_odds is None:
        args.win_min_odds = resolve_betting_settings(SettingsStore().load()).win_min_odds

    offsets = [int(x) for x in args.offsets.split(",") if x.strip()]
    snaps = load_snapshots(offsets, args.tolerance)
    race_ids = {r for by_race in snaps.values() for r in by_race}
    if not race_ids:
        print("No snapshots yet. Run jobs.capture_odds on race days first.")
        return
    results = load_results(race_ids)
    confirmed = _confirmed_win_odds(race_ids)
    print(f"snapshot races={len(race_ids)}  with results={len(results)}")

    print("[市場] 確定までの動き")
    for off in offsets:
        market_report(off, snaps.get(off, {}), results, confirmed)
    if args.no_model:
        return
    from ai.model.registry import get_active, load_model_full  # noqa: PLC0415

    print("[active] odds を snapshot に差し替えて再予測 (払戻は確定オッズ)")
    frames: dict = {}
    with session_scope(make_engine(db_path())) as session:
        active = get_active(session)
        if active is None:
            print("  no active model")
            return
        bundle = load_model_full(active)
        for off in offsets:
            model_report(
                off, snaps.get(off, {}), results, args.win_min_odds, args.bootstrap_iters,
                session, bundle, frames,
            )


if __name__ == "__main__":
    main()
