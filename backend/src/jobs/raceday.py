"""開催日の自動更新。出馬表とオッズを取り直し、予想を計算して公開用の画面へ送る。

朝に起動すると、前日までの結果を取り込み、当日のレースがあれば最終レースまで動き続ける。

- 起動時: 前日までの結果 → 当日の全レースの出馬表とオッズ → 送信
- 各レースの発走 60 分前と 12 分前: 馬体重とオッズを取り直して送信
- 発走 5 分前: 購入候補のあるレースに限り、単勝・複勝の最新オッズを記録 (無料の範囲で 1 日 5 回)

出馬表とともに取るオッズは約 1 時間ごとに変わる値で、締切直前の値ではない。何時の値かは画面に
表示する。オッズの取得元を替えるときは ``refresh`` を差し替える。

停止するには Ctrl-C か ``schtasks /End`` を使う。``KEIBA_SCRAPER_STOP=1`` なら起動しない。

CLI:
    python -m jobs.raceday                 # 今日
    python -m jobs.raceday --prepare       # 翌日の出馬表だけを取って終わる (前日の夜)
    python -m jobs.raceday --dry-run       # 予定だけを表示する
"""

from __future__ import annotations

import argparse
import asyncio
import ctypes
import datetime
import json
import sys
from dataclasses import dataclass

import httpx
from sqlalchemy import Engine

from ai.edge.service import predict_races
from core.config import load_settings
from core.dates import today_jst
from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.odds_db import init_odds_db, make_odds_engine
from db.session import make_engine, session_scope
from jobs.capture_odds import (
    JST,
    WIN_PLACE_TYPES,
    Capture,
    DailyLimitReached,
    _wait_until,
    capture_one,
    fetch_post_times_with_retry,
)
from jobs.ingest_results import run_ingest_recent_results
from jobs.ingest_shutuba import run_ingest_shutuba
from jobs.publish import publish
from scraper import stop_flag
from scraper.netkeiba import NetkeibaClient
from scraper.rate_limiter import AsyncRateLimiter
from scraper.robots import RobotsCache
from scraper.stop_flag import ScraperStopped

log = get_logger(__name__)

REFRESH_OFFSETS = (60, 12)  # 馬体重の発表 (約 70 分前) のあとと、投票する直前
LATEST_OFFSET = 5
RESULT_DAYS = 7


@dataclass(frozen=True)
class Event:
    at: datetime.datetime
    race_id: str
    post_time: str
    offset: int


def schedule(post_times: dict[str, str], now: datetime.datetime) -> list[Event]:
    """これから行う更新を早い順に並べる。遅れた分は、発走前なら最後の 1 回だけをすぐに行う。"""
    events = []
    for race_id, post in post_times.items():
        start = datetime.datetime.fromisoformat(post)
        if start <= now:
            continue
        times = [(start - datetime.timedelta(minutes=m), m) for m in (*REFRESH_OFFSETS, LATEST_OFFSET)]
        late = [m for at, m in times if at < now and m != LATEST_OFFSET]
        for at, m in times:
            if at >= now:
                events.append(Event(at, race_id, post, m))
            elif late and m == min(late):
                events.append(Event(now, race_id, post, m))
    return sorted(events, key=lambda e: (e.at, e.post_time, e.race_id))


def has_picks(engine: Engine, odds_engine: Engine, race_id: str) -> bool:
    race = predict_races(engine, odds_engine, [race_id]).get(race_id)
    return race is not None and any(r["pick_win"] or r["pick_place"] for r in race["runners"])


def _safe_publish() -> None:
    try:
        result = publish()
        if result:
            log.info("Published: %s", result)
    except Exception as exc:  # noqa: BLE001 — 送れなくても取得は続ける。次の更新でまとめて送る
        log.error("Publish failed: %s", exc)


class RaceDay:
    def __init__(self, client: NetkeibaClient, engine: Engine, odds_engine: Engine) -> None:
        self.client, self.engine, self.odds_engine = client, engine, odds_engine
        self.latest_available = True

    async def refresh(self, date: str, race_ids: list[str] | None = None) -> None:
        """出馬表 (馬体重・馬場状態・取消) と全券種のオッズを取り直す。"""
        with session_scope(self.engine) as s:
            counters = await run_ingest_shutuba(
                date, self.client, s, race_ids=race_ids, odds_engine=self.odds_engine
            )
        log.info("Refreshed %s: %s", race_ids or date, counters)

    async def finish_previous(self, today: datetime.date) -> None:
        """前日までの結果と確定オッズを取り込む。購入記録の払戻もここで確定する。"""
        end = today - datetime.timedelta(days=1)
        start = end - datetime.timedelta(days=RESULT_DAYS - 1)
        with session_scope(self.engine) as s:
            counters = await run_ingest_recent_results(
                self.client, s, self.odds_engine, start=start.isoformat(), end=end.isoformat()
            )
        log.info("Previous results: %s", counters)

    async def handle(self, event: Event, date: str) -> None:
        if event.offset != LATEST_OFFSET:
            await self.refresh(date, [event.race_id])
            await asyncio.to_thread(_safe_publish)
            return
        if not self.latest_available:
            return
        if not await asyncio.to_thread(has_picks, self.engine, self.odds_engine, event.race_id):
            return
        try:
            await capture_one(
                self.client, self.odds_engine,
                Capture(event.at, event.race_id, event.post_time, event.offset, WIN_PLACE_TYPES),
            )
        except DailyLimitReached:
            self.latest_available = False
            log.info("最新オッズの 1 日の取得回数を使い切ったため、以降は記録しません")

    async def run(self, date: str, events: list[Event]) -> int:
        errors = 0
        for event in events:
            now = datetime.datetime.now(JST)
            if datetime.datetime.fromisoformat(event.post_time) <= now:
                continue  # 前のレースの処理が長引いて発走を過ぎた
            await _wait_until(event.at, lambda: datetime.datetime.now(JST), asyncio.sleep)
            if stop_flag.is_stopped():
                raise ScraperStopped("stop flag set during race day")
            try:
                await self.handle(event, date)
            except ScraperStopped:
                raise
            except Exception as exc:  # noqa: BLE001 — 1 レースの失敗で 1 日を止めない
                errors += 1
                log.error("Update failed for %s (-%dm): %s", event.race_id, event.offset, exc)
        return errors


def _keep_awake(on: bool) -> None:
    """動いている間だけ PC の自動スリープを止める (画面は消えてよい)。Windows 以外では何もしない。"""
    if sys.platform == "win32":
        continuous, system_required = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(continuous | (system_required if on else 0))


async def main(args: argparse.Namespace) -> int:
    configure_logging()
    if stop_flag.is_stopped():
        log.warning("KEIBA_SCRAPER_STOP is set; not started")
        return 1
    today = today_jst()
    day = today + datetime.timedelta(days=1) if args.prepare else today
    date = day.isoformat()

    settings = load_settings()
    engine, odds_engine = make_engine(db_path()), make_odds_engine()
    init_odds_db(odds_engine)
    async with httpx.AsyncClient() as http:
        client = NetkeibaClient(
            AsyncRateLimiter(settings), RobotsCache(settings.user_agent), http, settings
        )
        runner = RaceDay(client, engine, odds_engine)
        try:
            post_times = await fetch_post_times_with_retry(client, date)
            events = [] if args.prepare else schedule(post_times, datetime.datetime.now(JST))
            print(json.dumps({"date": date, "races": len(post_times), "updates": len(events)}), flush=True)
            if args.dry_run:
                for e in events:
                    print(f"{e.at:%H:%M} {e.race_id} -{e.offset}m")
                return 0
            _keep_awake(True)
            if not args.prepare:
                await runner.finish_previous(today)
            if post_times:
                await runner.refresh(date)
            await asyncio.to_thread(_safe_publish)
            errors = await runner.run(date, events)
        except ScraperStopped:
            log.warning("Stopped by the stop flag")
            return 1
        finally:
            _keep_awake(False)
            engine.dispose()
            odds_engine.dispose()
    return 0 if errors == 0 else 1


def cli_main() -> int:
    parser = argparse.ArgumentParser(description="開催日の出馬表・オッズ・予想を自動で更新する")
    parser.add_argument("--prepare", action="store_true", help="翌日の出馬表だけを取って終わる")
    parser.add_argument("--dry-run", action="store_true", help="予定だけを表示する")
    return asyncio.run(main(parser.parse_args()))


if __name__ == "__main__":
    sys.exit(cli_main())
