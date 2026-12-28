"""開催中に、発走直前の全券種のオッズを JRA-VAN から取得し、``data/jravan.db`` に保存する。

時系列オッズは約 5 分おきで単勝・複勝・枠連・馬連しか無い。発走 10 分前から最終オッズが届くまでの
速報オッズを 1 分おきに保存し、締切直前の変動を全券種で測れるようにする。

対象のレースと発走時刻は ``keiba.db`` から読む。発走時刻の変更に対応するため、1 分ごとに読み直す。
JV-Link の呼び出しは外から中断できないので、取得は子プロセスで行い、応答が無ければ起動し直す。
解約時は ``data/jravan.db`` を含む取得データをすべて削除する (docs/jra-van-migration.md)。

停止するには Ctrl-C か、起動時に表示したプロセスの終了を使う。``KEIBA_SCRAPER_STOP=1`` なら実行しない。

CLI:
    python -m jobs.record_jravan_odds                                  # 今日
    python -m jobs.record_jravan_odds --dates 2026-12-26,2026-12-27    # 指定した日が終わるまで待機しながら動く
"""

from __future__ import annotations

import argparse
import logging
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import NoReturn

from sqlalchemy import Engine, select

from core.logging import configure_logging, get_logger
from core.paths import db_path
from core.power import keep_awake
from db.jravan_db import make_jravan_engine, save_live
from db.models.race import Race, is_central_race
from db.odds_db import odds_session_scope
from db.session import make_engine, session_scope
from jobs.fetch_jravan_odds import _Watchdog
from scraper import stop_flag
from scraper.jvlink import ALL_ODDS, JVLink, JVLinkError, JVLinkUnavailable, race_key

log = get_logger(__name__)

_BEFORE = timedelta(minutes=10)
_AFTER = timedelta(minutes=10)  # 発走が遅れた場合に、最終オッズを待つ時間
_INTERVAL = timedelta(seconds=60)
_POLL_SECONDS = 2.0
_HANG_SECONDS = 60.0
_RESTART_SECONDS = 15.0
_AWAKE_BEFORE = timedelta(hours=3)
_CLOSED = {b"3", b"4", b"5", b"9"}  # データ区分: 最終、確定、確定(月曜)、レース中止


def post_times(engine: Engine, dates: list[str]) -> dict[str, datetime]:
    """race_id → 発走時刻 (日本時間、タイムゾーンなし)。"""
    with session_scope(engine) as s:
        rows = s.execute(
            select(Race.race_id, Race.post_time).where(
                is_central_race(), Race.date.in_(dates), Race.post_time.is_not(None)
            )
        )
        return {r: datetime.fromisoformat(p).replace(tzinfo=None) for r, p in rows}


def is_final(records: list[bytes]) -> bool:
    """発売が終わったあとのオッズか。"""
    return bool(records) and all(r[2:3] in _CLOSED for r in records)


class Recorder:
    def __init__(self, connect: Callable[[], JVLink], engine: Engine, store: Engine, dates: list[str]) -> None:
        self._connect, self._engine, self._store, self._dates = connect, engine, store, dates
        self._link: JVLink | None = None
        self._posts: dict[str, datetime] = {}
        self._read_at = datetime.min
        self._last: dict[str, datetime] = {}
        self._done: set[str] = set()
        self.saved = 0

    def tick(self, now: datetime) -> bool:
        """時刻が来たレースのオッズを保存する。全レースが終わっていれば False。"""
        if now - self._read_at >= _INTERVAL:
            self._posts, self._read_at = post_times(self._engine, self._dates), now
        if not self._posts or now > max(self._posts.values()) + _AFTER:
            return False
        for race_id, post in sorted(self._posts.items(), key=lambda x: x[1]):
            due = now - self._last.get(race_id, datetime.min) >= _INTERVAL
            if race_id not in self._done and due and post - _BEFORE <= now <= post + _AFTER:
                self._last[race_id] = now
                self._record(race_id, post, now)
        return True

    def _record(self, race_id: str, post: datetime, now: datetime) -> None:
        try:
            with _Watchdog(_HANG_SECONDS):
                self._link = self._link or self._connect()
                records = self._link.fetch(ALL_ODDS, race_key(race_id, post.date().isoformat()))
        except JVLinkError as e:
            log.warning("%s: %s。次の回に取得し直します", race_id, e)
            self._link = None
            return
        if not records:
            log.warning("%s: オッズが提供されていません", race_id)
            return
        with odds_session_scope(self._store) as s:
            save_live(s, race_id, post, now, records)
        self.saved += 1
        if is_final(records):
            self._done.add(race_id)
        minutes = (post - now).total_seconds() / 60
        log.info("%s 発走 %.1f 分前: %d 券種%s", race_id, minutes, len(records), "、最終" if race_id in self._done else "")


def work(dates: list[str]) -> int:
    recorder = Recorder(JVLink, make_engine(db_path()), make_jravan_engine(), dates)
    try:
        while not stop_flag.is_stopped():
            now = datetime.now()
            if not recorder.tick(now):
                log.info("対象のレースは残っていません。保存 %d 回", recorder.saved)
                break
            keep_awake(any(p - _AWAKE_BEFORE <= now <= p + _AFTER for p in recorder._posts.values()))
            time.sleep(_POLL_SECONDS)
    except JVLinkUnavailable as e:
        log.error("%s", e)
        return 1
    return 0


def supervise(module: str, argv: list[str], again: tuple[str, ...] = ()) -> int:
    """子プロセスが異常終了したら起動し直す。親が終了すると、標準入力が閉じて子も終了する。

    ``again`` は、起動し直すときだけ加える引数。
    """
    while True:
        child = subprocess.Popen(
            [sys.executable, "-m", module, "--worker", *argv], stdin=subprocess.PIPE
        )
        code = child.wait()
        if code == 0:
            return 0
        log.error("取得のプロセスが終了しました (%d)。%.0f 秒後に起動し直します", code, _RESTART_SECONDS)
        time.sleep(_RESTART_SECONDS)
        argv = [*argv, *(a for a in again if a not in argv)]


def _exit_with_parent() -> None:
    sys.stdin.buffer.read()
    os._exit(0)


def run_worker(run: Callable[[], int]) -> NoReturn:
    """``supervise`` の子プロセスとして ``run`` を実行し、その戻り値で終了する。

    標準入力を待つスレッドが残ったまま通常の終了処理に入ると異常終了し、親が何度も起動し直すため、
    終了処理を通さずに終える。
    """
    threading.Thread(target=_exit_with_parent, daemon=True).start()
    code = run()
    logging.shutdown()
    os._exit(code)


def main() -> int:
    parser = argparse.ArgumentParser(description="Record live odds from JRA-VAN until each race closes")
    parser.add_argument("--dates", default=datetime.now().date().isoformat(), help="対象の日付 (カンマ区切り)")
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    configure_logging()
    dates = args.dates.split(",")
    if not args.worker:
        if stop_flag.is_stopped():
            return 0
        n = len(post_times(make_engine(db_path()), dates))
        log.info("対象 %d レース (%s)、プロセス %d", n, args.dates, os.getpid())
        return supervise("jobs.record_jravan_odds", ["--dates", args.dates]) if n else 0
    run_worker(lambda: work(dates))


if __name__ == "__main__":
    sys.exit(main())
