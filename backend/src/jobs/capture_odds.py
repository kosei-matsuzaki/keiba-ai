"""Record pre-race odds at fixed minutes before each post time.

学習も backtest も確定オッズを入力として判断しているが、実際に買う時点で参照できるのは
締切前のオッズで、締切直前にも票は大きく動く。この差を計測するには判断時点の値が必要な
ため、当日の全レースについて発走 N 分前のオッズを ``race_odds_snapshots`` に追記する。

keiba.db にはアクセスせず (レース一覧は netkeiba から直接取得する)、odds.db にのみ書き込む。
開催の無い日はレース一覧を 1 回取得して終了するため、毎日起動してよい。

停止フラグはプロセス内で保持しており、別プロセスで動くこのジョブは画面・API からは停止できない。
停止するには Ctrl-C か ``schtasks /End`` を使用する。起動時に ``KEIBA_SCRAPER_STOP=1`` なら実行しない。

CLI:
    python -m jobs.capture_odds                       # 今日 (JST)
    python -m jobs.capture_odds --date 2026-12-19
    python -m jobs.capture_odds --offsets 30,10,5,3 --full-offset 5
    python -m jobs.capture_odds --dry-run             # 予定のみ表示して終了する
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import httpx

from core.config import load_settings
from core.logging import configure_logging, get_logger
from db.odds_db import append_odds_snapshot, init_odds_db, make_odds_engine, odds_session_scope
from jobs.ingest_odds import _FETCH_UNITS, _odds_url
from scraper import stop_flag
from scraper.netkeiba import NetkeibaClient
from scraper.parsers.odds import parse_odds_payload
from scraper.parsers.race_card_calendar import (
    parse_post_times_from_card_calendar,
    parse_race_ids_from_card_calendar,
)
from scraper.rate_limiter import AsyncRateLimiter
from scraper.robots import RobotsCache
from scraper.stop_flag import ScraperStopped

logger = get_logger(__name__)

JST = timezone(timedelta(hours=9))

_CARD_CALENDAR_URL = "https://race.netkeiba.com/top/race_list_sub.html?kaisai_date={date}"

# JRA の発売締切は発走 2 分前のため、3 分前の値が、実際に買える最後の時点の値に近い。
DEFAULT_OFFSETS = (30, 10, 5, 3)
DEFAULT_FULL_OFFSET = 5
WIN_PLACE_TYPES = (1,)
ALL_TYPES = tuple(code for code, _ in _FETCH_UNITS)

# 停止フラグを確認する間隔。待機が数十分続いても、Ctrl-C 以外の停止を検知できるようにする。
_POLL_SECONDS = 5.0

# レース一覧は朝に 1 回しか取得しないため、失敗するとその日のオッズをすべて記録できない。
_LIST_ATTEMPTS = 3
_LIST_RETRY_SECONDS = 300.0


@dataclass(frozen=True)
class Capture:
    at: datetime
    race_id: str
    post_time: str
    offset_min: int
    type_codes: tuple[int, ...]


class DailyLimitReached(Exception):
    """最新オッズの 1 日の取得回数を使い切った。その日はもう取得しない。"""


def build_schedule(
    post_times: dict[str, str],
    offsets: tuple[int, ...],
    full_offset: int | None,
    now: datetime,
    grace_seconds: float,
) -> list[Capture]:
    """Captures still worth taking, earliest first.

    ``full_offset`` の時点では全券種、それ以外では単複のみを取得する。予定時刻を
    ``grace_seconds`` より長く過ぎたものは除外する (遅れて取得した値は別の時点の値になるため)。
    """
    offs = sorted(set(offsets) | ({full_offset} if full_offset else set()), reverse=True)
    out: list[Capture] = []
    for race_id, post in post_times.items():
        post_dt = datetime.fromisoformat(post)
        for off in offs:
            at = post_dt - timedelta(minutes=off)
            if (now - at).total_seconds() > grace_seconds:
                continue
            types = ALL_TYPES if off == full_offset else WIN_PLACE_TYPES
            out.append(Capture(at, race_id, post, off, types))
    out.sort(key=lambda c: (c.at, c.post_time, c.race_id))
    return out


async def capture_one(client, odds_engine, cap: Capture) -> int:
    """Fetch and append one capture. Returns the number of bet types stored.

    発走後 (status="result") の値は発走前の snapshot ではないため保存しない。
    """
    stored = 0
    for type_code in cap.type_codes:
        try:
            raw = await client.fetch(
                _odds_url(cap.race_id, type_code), use_cache=False, write_to_cache=False
            )
        except ScraperStopped:
            raise
        except Exception as exc:  # noqa: BLE001 — 1 券種の失敗で残りの券種を捨てない
            logger.warning("Odds fetch failed for %s type=%d: %s", cap.race_id, type_code, exc)
            continue
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("Non-JSON odds for %s type=%d", cap.race_id, type_code)
            continue
        if isinstance(payload, dict) and payload.get("status") == "limit":
            raise DailyLimitReached
        if not isinstance(payload, dict) or payload.get("status") != "middle":
            logger.info(
                "Skip %s type=%d: status=%s",
                cap.race_id,
                type_code,
                payload.get("status") if isinstance(payload, dict) else None,
            )
            continue
        official_dt, parsed = parse_odds_payload(payload, accept_live=True)
        if not parsed:
            continue
        with odds_session_scope(odds_engine) as s:
            for bet_type, combos in parsed.items():
                append_odds_snapshot(
                    s, cap.race_id, bet_type, official_dt, combos, post_time=cap.post_time
                )
                stored += 1
    return stored


async def _wait_until(
    at: datetime,
    clock: Callable[[], datetime],
    sleep: Callable[[float], Awaitable[None]],
) -> None:
    while (delta := (at - clock()).total_seconds()) > 0:
        if stop_flag.is_stopped():
            raise ScraperStopped("stop flag set while waiting for next odds capture")
        await sleep(min(delta, _POLL_SECONDS))


async def run_capture(
    client,
    odds_engine,
    schedule: list[Capture],
    *,
    clock: Callable[[], datetime] = lambda: datetime.now(JST),
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> dict[str, int]:
    counters = {"captured": 0, "empty": 0, "errors": 0}
    for cap in schedule:
        await _wait_until(cap.at, clock, sleep)
        if stop_flag.is_stopped():
            raise ScraperStopped("stop flag set before odds capture")
        try:
            n = await capture_one(client, odds_engine, cap)
        except ScraperStopped:
            raise
        except DailyLimitReached:
            logger.info("Daily odds limit reached at %s; no more captures today", cap.race_id)
            break
        except Exception as exc:  # noqa: BLE001 — 1 レースの失敗で 1 日を捨てない
            counters["errors"] += 1
            logger.error("Odds capture failed for %s (-%dm): %s", cap.race_id, cap.offset_min, exc)
            continue
        counters["captured" if n else "empty"] += 1
        print(
            json.dumps(
                {
                    "race_id": cap.race_id,
                    "offset_min": cap.offset_min,
                    "bet_types": n,
                    "at": datetime.now(JST).isoformat(timespec="seconds"),
                }
            ),
            flush=True,
        )
    return counters


async def fetch_post_times(client, date: str) -> dict[str, str]:
    html = await client.fetch(
        _CARD_CALENDAR_URL.format(date=date.replace("-", "")),
        use_cache=False,
        write_to_cache=False,
    )
    race_ids = parse_race_ids_from_card_calendar(html, allow_empty=True)
    # 出馬表の確定前は時刻欄が空 (出馬表ページの「発走」も同様)。当日の朝に実行する前提。
    post_times = parse_post_times_from_card_calendar(html, date)
    missing = [r for r in race_ids if r not in post_times]
    if missing:
        logger.warning("No post time for %d race(s) on %s: %s", len(missing), date, missing)
    if race_ids and not post_times:
        # レースはあるのに時刻を一つも取得できない場合は、ページ構造の変化とみなし、0 件で正常終了させない。
        raise RuntimeError(f"race list for {date} has {len(race_ids)} races but no post times")
    return post_times


async def fetch_post_times_with_retry(
    client,
    date: str,
    *,
    clock: Callable[[], datetime] = lambda: datetime.now(JST),
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> dict[str, str]:
    for attempt in range(1, _LIST_ATTEMPTS + 1):
        try:
            return await fetch_post_times(client, date)
        except ScraperStopped:
            raise
        except Exception as exc:
            if attempt == _LIST_ATTEMPTS:
                raise
            logger.warning("Race list fetch failed (%d/%d): %s", attempt, _LIST_ATTEMPTS, exc)
            await _wait_until(clock() + timedelta(seconds=_LIST_RETRY_SECONDS), clock, sleep)
    raise AssertionError("unreachable")


async def main(args: argparse.Namespace) -> int:
    configure_logging()
    date = args.date or datetime.now(JST).date().isoformat()
    offsets = tuple(int(x) for x in args.offsets.split(",") if x.strip())
    full_offset = args.full_offset or None

    if stop_flag.is_stopped():
        logger.warning("KEIBA_SCRAPER_STOP is set; odds capture not started")
        return 1

    settings = load_settings()
    async with httpx.AsyncClient() as http_client:
        client = NetkeibaClient(
            AsyncRateLimiter(settings), RobotsCache(settings.user_agent), http_client, settings
        )
        try:
            post_times = await fetch_post_times_with_retry(client, date)
        except ScraperStopped:
            logger.warning("Stop flag set; odds capture aborted before scheduling")
            return 1
        schedule = build_schedule(
            post_times, offsets, full_offset, datetime.now(JST), args.grace_seconds
        )
        print(
            json.dumps({"date": date, "races": len(post_times), "captures": len(schedule)}),
            flush=True,
        )
        if args.dry_run or not schedule:
            for cap in schedule:
                print(f"{cap.at:%H:%M} {cap.race_id} -{cap.offset_min}m types={cap.type_codes}")
            return 0

        odds_engine = make_odds_engine()
        init_odds_db(odds_engine)
        try:
            counters = await run_capture(client, odds_engine, schedule)
        except ScraperStopped:
            logger.warning("Stop flag set; odds capture aborted")
            return 1

    print(json.dumps({"summary": counters}), flush=True)
    return 0 if counters["errors"] == 0 else 1


def _parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Record pre-race odds snapshots into odds.db")
    p.add_argument("--date", metavar="YYYY-MM-DD", default=None, help="Race date (default: today JST)")
    p.add_argument(
        "--offsets",
        default=",".join(str(o) for o in DEFAULT_OFFSETS),
        help="Minutes before post to capture 単複 (comma separated)",
    )
    p.add_argument(
        "--full-offset",
        type=int,
        default=DEFAULT_FULL_OFFSET,
        help="Minutes before post to capture all bet types (0 = never)",
    )
    p.add_argument(
        "--grace-seconds",
        type=float,
        default=60.0,
        help="Drop captures already this late when the job starts",
    )
    p.add_argument("--dry-run", action="store_true", help="Print the schedule and exit")
    return p.parse_args()


def cli_main() -> int:
    return asyncio.run(main(_parse_args()))


if __name__ == "__main__":
    sys.exit(cli_main())
