"""JRA-VAN から過去の時系列オッズを取得し、``data/jravan.db`` に保存する。

発走前のオッズで選んだ場合の回収率を検証するために使う (比較は ``python -m ai.edge.timing``)。
新しいレースから順に取得し、保存済みのレースは飛ばす。途中で止めても、同じコマンドで続きから始まる。

既定では最新の 1 開催日分 (最大 36 レース) だけを取得する。``--all`` は、時系列オッズの提供が保証されている
直近 1 年分を取得する。それより前も 2003 年 10 月まで取得できるが、提供は保証されていない。取得するには
``--start`` で日付を指定する (docs/jra-van-migration.md)。サーバーに負荷をかけないよう、1 件ごとに 1 秒の
間隔を空ける。開催中は当日の更新を優先して休む。
解約時は ``data/jravan.db`` を含む取得データをすべて削除する (docs/jra-van-migration.md)。

停止するには Ctrl-C を使う。``KEIBA_SCRAPER_STOP=1`` なら実行しない。

CLI:
    python -m jobs.fetch_jravan_odds --check             # 接続の確認。1 レースだけ取得し、保存しない
    python -m jobs.fetch_jravan_odds                     # 最新の 1 開催日分 (単勝・複勝)
    python -m jobs.fetch_jravan_odds --all               # 直近 1 年分
    python -m jobs.fetch_jravan_odds --all --quinella    # 馬連も取得する
    python -m jobs.fetch_jravan_odds --all --start 2003-10-04    # 提供されている全期間
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy import Engine, select

from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.jravan_db import make_jravan_engine, parse_win_place, save_series, saved_races
from db.models.race import Race, is_central_race
from db.odds_db import odds_session_scope
from db.session import make_engine, session_scope
from scraper import stop_flag
from scraper.jvlink import QUINELLA, WIN_PLACE, JVLink, JVLinkError, JVLinkUnavailable, race_key

log = get_logger(__name__)

_EMPTY_DAYS = 5  # 1 レースも取得できない開催日がこれだけ続いたら、提供期間の外とみなす
_RACING_HOURS = range(9, 17)
_PAUSE = 1.0  # 1 件ごとの間隔。運営が短時間の大量のリクエストを控えるよう求めている
_RETRIES = 3
_BUSY_SECONDS = 60.0
_RETRY_SECONDS = 30.0
_HANG_SECONDS = 180.0  # JV-Link が応答しなくなった場合に終了するまでの時間


def target_races(engine: Engine, start: str, end: str) -> list[tuple[str, str]]:
    """(race_id, 日付)。新しい順。"""
    with session_scope(engine) as s:
        rows = s.execute(
            select(Race.race_id, Race.date)
            .where(is_central_race(), Race.date >= start, Race.date <= end)
            .order_by(Race.date.desc(), Race.race_id)
        )
        return [(r, d) for r, d in rows]


def latest_day(races: list[tuple[str, str]]) -> list[tuple[str, str]]:
    return [x for x in races if x[1] == races[0][1]]


def post_times(engine: Engine, races: list[tuple[str, str]]) -> dict[str, datetime]:
    """race_id → 発走時刻 (日本時間、タイムゾーンなし)。"""
    with session_scope(engine) as s:
        rows = s.execute(
            select(Race.race_id, Race.post_time).where(
                Race.post_time.is_not(None), Race.date >= min(d for _, d in races), Race.date <= max(d for _, d in races)
            )
        )
        return {r: datetime.fromisoformat(p).replace(tzinfo=None) for r, p in rows}


def racing_now(engine: Engine, now: datetime) -> bool:
    """開催中か。この間は当日の更新を優先し、過去のデータは取得しない。"""
    if now.hour not in _RACING_HOURS:
        return False
    with session_scope(engine) as s:
        return s.scalar(select(Race.race_id).where(is_central_race(), Race.date == now.date().isoformat()).limit(1)) is not None


class _Watchdog:
    """COM の呼び出しは外から中断できないので、応答が無ければプロセスごと終了する。"""

    def __init__(self, seconds: float) -> None:
        self._seconds = seconds

    def _expire(self) -> None:
        log.error("JV-Link から %.0f 秒応答がないため終了します。JV-Link の確認画面が開いていないか確認し、同じコマンドで再開してください", self._seconds)
        os._exit(3)

    def __enter__(self) -> None:
        self._timer = threading.Timer(self._seconds, self._expire)
        self._timer.daemon = True
        self._timer.start()

    def __exit__(self, *_: object) -> None:
        self._timer.cancel()


def _fetch(link: JVLink, dataspec: str, key: str, sleep: Callable[[float], None]) -> list[bytes]:
    for attempt in range(1, _RETRIES + 1):
        try:
            with _Watchdog(_HANG_SECONDS):
                return link.fetch(dataspec, key)
        except JVLinkError as e:
            if not e.transient or attempt == _RETRIES:
                raise
            log.warning("%s。%.0f 秒後に再試行します", e, _RETRY_SECONDS)
            sleep(_RETRY_SECONDS)
    raise AssertionError("unreachable")


def run_fetch(
    link: JVLink,
    races: list[tuple[str, str]],
    posts: dict[str, datetime],
    store: Engine,
    dataspecs: tuple[str, ...] = (WIN_PLACE,),
    *,
    pause: float = _PAUSE,
    sleep: Callable[[float], None] = time.sleep,
    busy: Callable[[], bool] = lambda: False,
) -> dict[str, int]:
    """``races`` は新しい順。提供期間より前に達したら終了する。``busy`` の間は待つ。"""
    counts = {"saved": 0, "no_data": 0, "no_post_time": 0}
    with odds_session_scope(store) as s:
        done = {spec: saved_races(s, spec) for spec in dataspecs}
    day, day_found, empty_days = None, True, 0
    started = time.monotonic()
    for race_id, date in races:
        if stop_flag.is_stopped():
            log.info("停止の指示があったため終了します")
            break
        if date != day:
            while busy() and not stop_flag.is_stopped():
                sleep(_BUSY_SECONDS)
            empty_days = 0 if day_found else empty_days + 1
            if empty_days >= _EMPTY_DAYS:
                log.info("%s 以前のデータは提供されていないため終了します", day)
                break
            day, day_found = date, False
        todo = [spec for spec in dataspecs if race_id not in done[spec]]
        if len(todo) < len(dataspecs):
            day_found = True
        if not todo:
            continue
        at = posts.get(race_id)
        if at is None:
            counts["no_post_time"] += 1
            day_found = True  # 提供の有無を確かめていないので、空の日とは数えない
            continue
        for spec in todo:
            records = _fetch(link, spec, race_key(race_id, date), sleep)
            sleep(pause)
            if not records:
                counts["no_data"] += 1
                continue
            day_found = True
            with odds_session_scope(store) as s:
                save_series(s, race_id, spec, at, records)
            counts["saved"] += 1
            if counts["saved"] % 100 == 0:
                rate = counts["saved"] / (time.monotonic() - started)
                log.info("%s まで %d 件を保存 (1 秒あたり %.1f 件)", date, counts["saved"], rate)
    return counts


def check(link: JVLink, races: list[tuple[str, str]], posts: dict[str, datetime]) -> bool:
    """最新の 1 レースを取得し、内容を表示する。"""
    for race_id, date in races:
        at = posts.get(race_id)
        records = _fetch(link, WIN_PLACE, race_key(race_id, date), time.sleep) if at else []
        series = [x for r in records if (x := parse_win_place(r, at)) is not None]
        if not series:
            continue
        before = [x for x in series if x.announced_at < at]
        print(f"接続できました。{date} {race_id} (発走 {at:%H:%M}): {len(records)} 件")
        for x in before[-3:]:
            favorite = min(x.odds, key=lambda no: x.odds[no][0])
            minutes = (at - x.announced_at).total_seconds() / 60
            print(f"  発走 {minutes:.0f} 分前  {len(x.odds)} 頭  1 番人気 {favorite} 番 {x.odds[favorite][0]} 倍")
        return bool(before)
    print("時系列オッズを取得できませんでした。")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch historical odds series from JRA-VAN")
    parser.add_argument("--all", action="store_true", help="直近 1 年分を取得する")
    parser.add_argument("--start", help="--all で取得する最も古い日付 (既定は 1 年前)")
    parser.add_argument("--quinella", action="store_true", help="馬連も取得する")
    parser.add_argument("--check", action="store_true", help="1 レースだけ取得して内容を表示する")
    args = parser.parse_args()
    configure_logging()
    start = args.start or (datetime.now() - timedelta(days=364)).date().isoformat()
    yesterday = (datetime.now() - timedelta(days=1)).date().isoformat()
    engine = make_engine(db_path())
    races = target_races(engine, start, yesterday)
    if not args.all:
        races = latest_day(races)
    posts = post_times(engine, races) if races else {}
    try:
        with _Watchdog(_HANG_SECONDS):
            link = JVLink()
        if args.check:
            return 0 if check(link, races, posts) else 1
        specs = (WIN_PLACE, QUINELLA) if args.quinella else (WIN_PLACE,)
        log.info("対象 %d レース", len(races))
        counts = run_fetch(
            link, races, posts, make_jravan_engine(), specs, busy=lambda: racing_now(engine, datetime.now())
        )
    except (JVLinkUnavailable, JVLinkError) as e:
        print(e, file=sys.stderr)
        return 1
    log.info("保存 %(saved)d 件、データなし %(no_data)d 件、発走時刻なし %(no_post_time)d 件", counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
