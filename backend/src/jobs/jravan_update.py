"""JRA-VAN の新しい蓄積系データを取得し、``data/jravan/`` のデータベースに反映する。

確定した成績と払戻、調教、新しく登録された馬などを取り込む。毎日 20 時の自動実行に含めている
(scripts/raceday.ps1)。前回の取得から増えたファイルだけを取得し、反映する。

CLI:
    python -m jobs.jravan_update              # 前回の更新以降
    python -m jobs.jravan_update --days 60    # 指定した日数までさかのぼって確かめる
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from sqlalchemy import Engine

from core.logging import configure_logging, get_logger
from core.paths import jravan_dir
from core.power import keep_awake
from db import jravan_extra
from db.jravan_raw_db import jravan_raw_db_path, make_raw_engine
from jobs.build_jravan_db import ODDS_KINDS, ROW_KINDS, build, build_extra, migrate
from jobs.fetch_jravan_history import (
    _HANG_SECONDS,
    MONTHLY,
    NORMAL,
    SETUP_ONLY,
    WHOLE,
    _Heartbeat,
    fetch_period,
)
from scraper import stop_flag
from scraper.jvlink import JVLink, JVLinkError, JVLinkUnavailable
from scraper.stop_flag import ScraperStopped

log = get_logger(__name__)

SPECS = tuple(s for s in MONTHLY + WHOLE if s not in SETUP_ONLY)
_OVERLAP_DAYS = 7  # 提供が遅れたファイルを取りこぼさないよう、前回より前から問い合わせる
_MAX_DAYS = 364  # 通常データの提供期間


def _state(out: Path) -> Path:
    return out / "updated-at.txt"


def fetch_new(link: JVLink, store: Engine, start: date, beat: Callable[[], None] = lambda: None) -> int:
    """``start`` 以降に作られたファイルのうち、まだ無いものを保存する。"""
    total = 0
    for spec in SPECS:
        files, _, complete = fetch_period(link, store, spec, f"{start:%Y%m%d}000000", NORMAL, beat, mark=False)
        total += files
        if files:
            log.info("%s: %d ファイル", spec, files)
        if not complete:
            raise ScraperStopped("取り込みが停止されました")
    return total


def update(
    connect: Callable[[], JVLink], raw: Path, out: Path, days: int | None = None,
    beat: Callable[[], None] = lambda: None,
) -> int:  # fmt: skip
    """取得したファイルの数を返す。反映まで終わったときだけ、更新の時刻を進める。"""
    began, state = datetime.now(UTC), _state(out)
    last = datetime.fromisoformat(state.read_text(encoding="utf-8").strip()) if state.exists() else None
    back = days if days is not None else ((began - last).days + _OVERLAP_DAYS if last else _MAX_DAYS)
    store = make_raw_engine(raw)
    try:
        n = fetch_new(connect(), store, date.today() - timedelta(days=min(back, _MAX_DAYS)), beat)
    finally:
        store.dispose()
    # 前回の反映が途中で終わっていれば、そのとき取得した分も反映する
    after = (last or began).isoformat(timespec="seconds")
    migrate(out)
    build(raw, out, ROW_KINDS + ODDS_KINDS, since=0, workers=1, after=after)
    build_extra(raw, out, tuple(jravan_extra.PARSERS), after=after)
    state.write_text(began.isoformat(timespec="seconds"), encoding="utf-8")
    return n


def main() -> int:
    parser = argparse.ArgumentParser(description="Bring the JRA-VAN databases up to date")
    parser.add_argument("--days", type=int, help="さかのぼる日数。省略すると前回の更新の 7 日前から")
    args = parser.parse_args()
    configure_logging()
    if stop_flag.is_stopped():
        return 0
    keep_awake(True)
    try:
        n = update(JVLink, jravan_raw_db_path(), jravan_dir(), args.days, _Heartbeat(_HANG_SECONDS).beat)
    except (JVLinkUnavailable, JVLinkError, ScraperStopped) as e:
        print(e, file=sys.stderr)
        return 1
    finally:
        keep_awake(False)
    log.info("更新しました。新しいファイル %d 件", n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
