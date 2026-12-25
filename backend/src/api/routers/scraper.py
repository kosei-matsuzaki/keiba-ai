"""Scraper management endpoints: status, recent activity, run, stop."""

from __future__ import annotations

import asyncio
import re
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from typing import Annotated
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from api.deps import get_job_registry, get_session
from api.jobs import JobInfo, JobRegistry
from api.schemas import (
    DiscoverThisWeekendRaceIdsResponse,
    DiscoverTodayRaceIdsResponse,
    JobAccepted,
    ScraperRecentActivity,
    ScraperRunRequest,
    ScraperRunResultsRequest,
    ScraperRunShutubaRequest,
    ScraperStatus,
)
from core.config import load_settings
from core.paths import db_path, uses_jravan
from db.models.race import Race, is_central_race
from db.models.scrape_log import ScrapeLog
from db.odds_db import init_odds_db, make_odds_engine
from db.session import make_engine, session_scope
from jobs.ingest import run_ingest
from jobs.ingest_results import run_ingest_recent_results
from jobs.ingest_shutuba import run_ingest_shutuba
from scraper import discovery, stop_flag
from scraper.discovery import DiscoveryError
from scraper.netkeiba import NetkeibaClient
from scraper.rate_limiter import AsyncRateLimiter
from scraper.robots import RobotsCache

# netkeiba の race_id は JST 基準で YYYYMMDD を含むため、JST の日付を使用する
_JST = ZoneInfo("Asia/Tokyo")

router = APIRouter()

_RACE_ID_FROM_URL_RE = re.compile(r"/race/(\d{12})")


def _accepted(info: JobInfo) -> JobAccepted:
    return JobAccepted(job_id=info.job_id, status=info.status, started_at=info.started_at)


async def _refresh_from_jravan(race_ids: list[str] | None = None) -> None:
    """出馬表・結果・オッズを JRA-VAN から 1 回取得する。JV-Link は別のプロセスで使う。"""
    if stop_flag.is_stopped():
        raise RuntimeError("取り込みは停止中です")
    cmd = [sys.executable, "-m", "jobs.jravan_raceday", "--once"]
    if race_ids:
        cmd += ["--races", ",".join(race_ids)]
    done = await asyncio.to_thread(subprocess.run, cmd, stdin=subprocess.DEVNULL, timeout=900)
    if done.returncode:
        raise RuntimeError(f"JRA-VAN からの取り込みに失敗しました (終了コード {done.returncode})")


@router.get("/scraper/status", response_model=ScraperStatus)
def get_scraper_status(
    session: Annotated[Session, Depends(get_session)],
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
) -> ScraperStatus:
    # Latest fetched_at from scrape_log (status='ok')
    row = session.execute(
        select(func.max(ScrapeLog.fetched_at)).where(ScrapeLog.status == "ok")
    ).scalar()
    last_fetched = row if row else None

    return ScraperStatus(
        stopped=stop_flag.is_stopped(),
        last_fetched_date=last_fetched,
        current_job_id=registry.current_ingest_job_id(),
    )


@router.get("/scraper/recent_activity", response_model=ScraperRecentActivity)
def recent_activity(
    session: Annotated[Session, Depends(get_session)],
    minutes: int = Query(default=10, ge=1, le=1440),
) -> ScraperRecentActivity:
    """Aggregate scrape_log over the last N minutes.

    Designed to surface CLI-driven ingest progress alongside UI-launched jobs.
    fetched_at is stored as UTC ISO 8601, so a string `>=` cutoff works.
    """
    cutoff = (datetime.now(UTC) - timedelta(minutes=minutes)).isoformat()

    # Phase 2 ingest の実行中は scrape_log への INSERT が高頻度で発生し、
    # 直近 10 分で数千〜万行に達することがある。UI が参照するのは集計と最新の
    # latest_race_id のみのため、新しい順に上限件数まで取得する。
    # 上限は控えめに 2000 行とする。~5 秒/件 で 10000 秒分 (約 2.7 時間相当の
    # ピーク fetch 数) に当たり、通常運用では cutoff 以降の行を十分に収められる。
    rows = session.execute(
        select(ScrapeLog.url, ScrapeLog.status, ScrapeLog.fetched_at)
        .where(ScrapeLog.fetched_at >= cutoff)
        .order_by(ScrapeLog.fetched_at.desc())
        .limit(2000)
    ).all()

    total = len(rows)
    ok = sum(1 for r in rows if r.status == "ok")
    err = sum(1 for r in rows if r.status == "error")
    skipped = sum(1 for r in rows if r.status == "skipped")

    latest_fetched_at = rows[0].fetched_at if rows else None
    latest_race_id: str | None = None
    if rows:
        m = _RACE_ID_FROM_URL_RE.search(rows[0].url)
        if m:
            latest_race_id = m.group(1)

    rate_per_min = ok / max(minutes, 1)

    return ScraperRecentActivity(
        window_minutes=minutes,
        total_fetched=total,
        ok_count=ok,
        error_count=err,
        skipped_count=skipped,
        rate_per_min=round(rate_per_min, 2),
        latest_fetched_at=latest_fetched_at,
        latest_race_id=latest_race_id,
    )


@router.post("/scraper/run", response_model=JobAccepted)
async def run_scraper(
    body: ScraperRunRequest,
    session: Annotated[Session, Depends(get_session)],  # noqa: ARG001
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
) -> JobAccepted:
    if uses_jravan():
        return _accepted(registry.start("ingest", _refresh_from_jravan))
    date_str = body.date
    limit = body.limit

    async def _coro() -> None:
        settings = load_settings()
        rate_limiter = AsyncRateLimiter(settings)
        robots_cache = RobotsCache(settings.user_agent)
        engine = make_engine(db_path())

        async with httpx.AsyncClient() as http_client:
            client = NetkeibaClient(rate_limiter, robots_cache, http_client, settings)
            with session_scope(engine) as s:
                await run_ingest(date_str, client, s, limit=limit)

    info = registry.start("ingest", _coro)
    return JobAccepted(
        job_id=info.job_id,
        status=info.status,
        started_at=info.started_at,
    )


@router.post("/scraper/run_results", response_model=JobAccepted, status_code=202)
async def run_results_scraper(
    body: ScraperRunResultsRequest,
    session: Annotated[Session, Depends(get_session)],  # noqa: ARG001
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
) -> JobAccepted:
    """確定したレースの結果と確定オッズを、指定期間の未取得分のみ取り込む。

    from と to の両方を指定した場合はその範囲、それ以外は直近 days 日（昨日まで）を
    対象とする。取り込み済みのレースはスキップし、今日は未確定のため自動的に除外する。
    202 を即座に返し、実処理はバックグラウンドジョブで実行する。
    """
    if uses_jravan():
        return _accepted(registry.start("ingest", _refresh_from_jravan))
    # 期間を決定する（today は JST）。今日の除外と span 上限は run_ingest_recent_results でも適用する。
    base_day = datetime.now(_JST).date()
    if body.from_ and body.to:
        start, end = body.from_, body.to
    else:
        yesterday = base_day - timedelta(days=1)
        start = (yesterday - timedelta(days=body.days - 1)).isoformat()
        end = yesterday.isoformat()

    async def _coro() -> None:
        settings = load_settings()
        rate_limiter = AsyncRateLimiter(settings)
        robots_cache = RobotsCache(settings.user_agent)
        engine = make_engine(db_path())
        odds_engine = make_odds_engine()
        init_odds_db(odds_engine)

        async with httpx.AsyncClient() as http_client:
            client = NetkeibaClient(rate_limiter, robots_cache, http_client, settings)
            with session_scope(engine) as s:
                await run_ingest_recent_results(client, s, odds_engine, start=start, end=end)
        odds_engine.dispose()

    info = registry.start("ingest", _coro)
    return JobAccepted(
        job_id=info.job_id,
        status=info.status,
        started_at=info.started_at,
    )


@router.post("/scraper/run_shutuba", response_model=JobAccepted, status_code=202)
async def run_shutuba_scraper(
    body: ScraperRunShutubaRequest,
    session: Annotated[Session, Depends(get_session)],  # noqa: ARG001
    registry: Annotated[JobRegistry, Depends(get_job_registry)],
) -> JobAccepted:
    """Fetch and ingest shutuba (出馬表) pages for the given date or specific race IDs.

    - race_ids を指定した場合: calendar fetch を省略し、指定したレースのみ ingest する。
    - date のみを指定した場合: calendar から race_id 一覧を取得して ingest する（既存の動作）。
    - 両方を指定した場合: race_ids を優先する（CLI の仕様と一致）。

    Returns 202 Accepted immediately; the actual scraping runs as a background job.
    """
    if uses_jravan():
        return _accepted(registry.start("ingest_shutuba", lambda: _refresh_from_jravan(body.race_ids)))
    # race_ids を優先する。
    # race_ids のみの指定では date を None のまま渡し、HTML から日付を抽出させる。
    # date が明示的に指定された場合のみ date_str に渡す（calendar fetch / CLI との互換のため）。
    race_ids = body.race_ids or None
    date_str: str | None = body.date  # None も許容する（HTML の日付を優先させるため）
    limit = body.limit

    async def _coro() -> None:
        settings = load_settings()
        rate_limiter = AsyncRateLimiter(settings)
        robots_cache = RobotsCache(settings.user_agent)
        engine = make_engine(db_path())
        # ライブの全券種の実オッズを odds.db に保存する（推奨買い目で実オッズを使用するため）。
        odds_engine = make_odds_engine()
        init_odds_db(odds_engine)

        async with httpx.AsyncClient() as http_client:
            client = NetkeibaClient(rate_limiter, robots_cache, http_client, settings)
            with session_scope(engine) as s:
                await run_ingest_shutuba(
                    date_str, client, s, limit=limit, race_ids=race_ids, odds_engine=odds_engine
                )
        odds_engine.dispose()

    info = registry.start("ingest_shutuba", _coro)
    return JobAccepted(
        job_id=info.job_id,
        status=info.status,
        started_at=info.started_at,
    )


@router.get("/scraper/discover_today_race_ids", response_model=DiscoverTodayRaceIdsResponse)
async def discover_today_race_ids(
    session: Annotated[Session, Depends(get_session)],
    date: str = Query(
        default="",
        description="YYYY-MM-DD 形式の日付。省略時は JST 当日を使用する。",
        pattern=r"^(\d{4}-\d{2}-\d{2})?$",
    ),
) -> DiscoverTodayRaceIdsResponse:
    """当日（または指定日）の開催 race_id 一覧を netkeiba から自動取得する。

    - date 省略時は JST 当日を使用する。
    - 該当日に開催が無い場合は race_ids=[] を返す（404 ではない）。
    - netkeiba との通信エラーや想定外のレスポンスの場合は 502 を返す。
    """
    if uses_jravan():
        day = date or datetime.now(_JST).date().isoformat()
        rows = session.scalars(select(Race.race_id).where(Race.date == day, is_central_race()).order_by(Race.race_id))
        return DiscoverTodayRaceIdsResponse(race_ids=list(rows), discovered_at=datetime.now(UTC).isoformat())
    # YYYY-MM-DD → YYYYMMDD (date 省略時は JST 当日)
    kaisai_date = date.replace("-", "") if date else datetime.now(_JST).strftime("%Y%m%d")

    try:
        race_ids = await discovery.discover_today_race_ids(kaisai_date)
    except DiscoveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return DiscoverTodayRaceIdsResponse(
        race_ids=race_ids,
        discovered_at=datetime.now(UTC).isoformat(),
    )


@router.get(
    "/scraper/discover_this_weekend_race_ids",
    response_model=DiscoverThisWeekendRaceIdsResponse,
)
async def discover_this_weekend_race_ids(
    refresh: bool = Query(
        default=False,
        description="True の場合は in-process キャッシュを無視して再取得する。",
    ),
) -> DiscoverThisWeekendRaceIdsResponse:
    """今週末 (土・日) の JRA 開催 race_id 一覧を netkeiba から自動取得する。

    取得処理の本体は scraper.discovery.discover_this_weekend_race_ids に委譲する。
    開催が無い場合は race_ids=[]（404 ではない）、netkeiba との通信やパースに
    失敗した場合は 502 を返す。
    """
    if uses_jravan():
        raise HTTPException(status_code=410, detail="JRA-VAN のデータを使っているため、netkeiba からは取得しません")
    try:
        result = await discovery.discover_this_weekend_race_ids(refresh=refresh)
    except DiscoveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return DiscoverThisWeekendRaceIdsResponse(
        race_ids=result.race_ids,
        saturday_date=result.saturday_date,
        sunday_date=result.sunday_date,
        total_kaisai_days_probed=result.total_kaisai_days_probed,
        discovered_at=datetime.now(UTC).isoformat(),
    )


@router.post("/scraper/stop", status_code=200)
def stop_scraper() -> dict:
    stop_flag.set_stopped()
    return {"ok": True}


@router.post("/scraper/resume", status_code=200)
def resume_scraper() -> dict:
    """画面から止めた取り込みを再開できるようにする。``KEIBA_SCRAPER_STOP=1`` は解除できない。"""
    stop_flag.clear_stopped()
    return {"ok": not stop_flag.is_stopped()}
