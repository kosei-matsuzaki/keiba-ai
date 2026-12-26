"""発走前のオッズで選んだ購入候補。

画面を開いた時点の最新のオッズで計算すると、レースが終わったあとは締切後のオッズで選んだ候補に
入れ替わり、購入できなかった候補の成績が表示される。そのため、判断する時点のオッズで候補を固定する。

- 開催日のレース: ``jobs/jravan_raceday.py`` が保存したオッズから、発走 ``MINUTES`` 分前までに取得した
  最後の値を使う (``fixed_odds``)
- 過去のレース: 時系列オッズから、発走の約 6 分前に発表された値を使う。各年を、それより前の年だけで学習した
  モデルで予測し、運用モデルのフォルダに保存する (``build``)。JRA-VAN が過去の推移を提供するのは単勝・複勝・
  枠連・馬連だけなので、単勝・複勝だけを使う型で計算する

Usage:
    python -m ai.edge.prerace    # 過去のレースの予測と検証結果を作り直す (運用モデルは変えない)
"""

from __future__ import annotations

import gzip
import json
import sys
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pandas as pd
from sqlalchemy import Engine, create_engine, select
from sqlalchemy.pool import StaticPool

from ai.edge.data import training_table
from ai.edge.market import cache_dir
from ai.edge.timing import compare_years, snapshots
from ai.edge.train import FIRST_TEST_YEAR, RULES, build_report, current_dir, summary
from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.jravan_db import OddsLive, jravan_db_path, make_jravan_engine
from db.jravan_import import odds_rows, write_odds
from db.odds_db import init_odds_db, odds_session_scope
from db.session import make_engine

log = get_logger(__name__)

MINUTES = 6  # 即PAT の締切は発走 1 分前。購入の操作にかかる時間を見込む
_SLACK = timedelta(seconds=30)  # 1 分おきの取得は、予定の時刻から数秒遅れる
_MAX_STALE = 15  # 判断する時点より、これ以上前のオッズしか無ければ使わない (分)
VARIANT = "win_place"
OFFSET = 5  # 時系列オッズは約 5 分おきで、発走 5 分前までの最後の値は平均で約 6 分前に発表されている
EARLIER = 10
PRED_FILE, REPORT_FILE = "prerace.pkl", "prerace.json"


def _decided(session, race_id: str, now: datetime) -> str | None:  # noqa: ANN001
    """判断する時点に使うオッズの取得時刻。まだ判断する時点になっていないか、記録が無ければ None。"""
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
    return max(usable)[2]


def fixed_odds(race_ids: Iterable[str], now: datetime | None = None) -> tuple[Engine, dict[str, datetime]] | None:
    """判断する時点を過ぎたレースの、その時点のオッズ。``race_odds`` と同じ形の表をメモリに作る。

    返すのは (表, {race_id: 発走予定時刻})。該当するレースが無ければ None。
    """
    if not jravan_db_path().exists():
        return None
    now = now or datetime.now()
    posts, records = {}, []
    with odds_session_scope(make_jravan_engine()) as s:
        for race_id in race_ids:
            at = _decided(s, race_id, now)
            if at is None:
                continue
            for post, data in s.execute(
                select(OddsLive.post_time, OddsLive.data).where(OddsLive.race_id == race_id, OddsLive.fetched_at == at)
            ):
                posts[race_id] = datetime.fromisoformat(post)
                records.append(data)
    if not posts:
        return None
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    init_odds_db(engine)
    write_odds(engine, odds_rows(map(gzip.decompress, records), now.isoformat()))
    return engine, posts


def _timing(pred: pd.DataFrame, minutes: dict[int, float], bet: str) -> list[dict]:
    """同じレースを、時点だけ変えて選んだ場合の成績。早い順。"""
    return [
        {"minutes": round(minutes.get(int(offset), 0.0)), **summary(g, bet, RULES[bet])}
        for offset, g in sorted(pred.groupby("offset"), key=lambda x: -x[0])
    ]


def build(folder: Path, engine: Engine, store: Engine, table: pd.DataFrame | None = None) -> dict:
    """過去のレースの予測と検証結果を作り、``folder`` に保存する。"""
    if table is None:
        table = training_table(engine)
        table = table.astype(dict.fromkeys(table.select_dtypes("float64").columns, "float32"))
    first = table["year"] >= FIRST_TEST_YEAR
    ids = set(table.loc[first, "race_id"])
    snap = snapshots(store, (EARLIER, OFFSET), since=str(FIRST_TEST_YEAR))
    snap = snap[snap["race_id"].isin(ids)]
    years = sorted(int(y) for y in table.loc[first, "year"].unique())
    table_path, snap_path = cache_dir() / "prerace_table.pkl", cache_dir() / "prerace_snapshots.pkl"
    table.to_pickle(table_path)
    snap.to_pickle(snap_path)
    del table
    at = snap[snap["offset"] == OFFSET].drop_duplicates("race_id").set_index("race_id")["minutes"]
    minutes = snap.drop_duplicates(["race_id", "offset"]).groupby("offset")["minutes"].mean().to_dict()
    try:
        pred = compare_years(table_path, snap_path, years, (VARIANT,), explain=OFFSET)
    finally:
        table_path.unlink()
        snap_path.unlink()
    fixed = pred[pred["offset"] == OFFSET].reset_index(drop=True)
    report = build_report(fixed.assign(drift=0.0), main=VARIANT)
    for bet, entry in report["variants"][VARIANT]["bets"].items():
        del entry["drift"]
        entry["timing"] = _timing(pred, minutes, bet)
    report |= {"main": VARIANT, "minutes": round(minutes[OFFSET]), "built_at": datetime.now(UTC).strftime("%Y%m%dT%H%M%S")}
    fixed["minutes"] = fixed["race_id"].map(at)
    fixed = fixed.astype(dict.fromkeys(fixed.select_dtypes("float64").columns, "float32"))
    # 発走前のオッズが無いレースは、確定オッズの予測で埋めずに「予測なし」とする
    pd.to_pickle({"pred": fixed.drop(columns="offset"), "missing": ids - set(fixed["race_id"])}, folder / PRED_FILE)
    (folder / REPORT_FILE).write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
    log.info("発走前のオッズでの検証: %d レース、オッズが無い %d レース", fixed["race_id"].nunique(), len(ids - set(fixed["race_id"])))
    return report


def version(folder: Path | None) -> str:
    """過去のレースの予測を識別する値。公開用の画面へ送り直すかどうかの判定に使う。"""
    if folder is None:
        return ""
    path = folder / REPORT_FILE
    return f"{folder.name}/{json.loads(path.read_text(encoding='utf-8'))['built_at']}" if path.exists() else folder.name


def main() -> int:
    configure_logging()
    folder = current_dir()
    if folder is None or not jravan_db_path().exists():
        log.error("運用モデルか時系列オッズがありません")
        return 1
    build(folder, make_engine(db_path()), make_jravan_engine())
    return 0


if __name__ == "__main__":
    sys.exit(main())
