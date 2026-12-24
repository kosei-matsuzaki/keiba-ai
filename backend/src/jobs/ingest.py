"""Daily race ingest job.

Usage:
    python -m jobs.ingest --date 2024-12-28
    python -m jobs.ingest --date 2024-12-28 --limit 3
"""

from __future__ import annotations

import argparse
import asyncio
import os

import httpx
import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from core.config import load_settings
from core.logging import configure_logging, get_logger
from core.paths import db_path
from core.tracks import is_local_race_id
from db.base import Base
from db.models.entry import Entry
from db.models.horse import Horse
from db.models.payout import Payout
from db.models.race import Race
from db.session import make_engine, session_scope
from jobs.scrape_log import already_scraped, record_scrape_log
from jobs.upserts import upsert_horse, upsert_jockey, upsert_trainer
from scraper import cache as cache_module
from scraper import stop_flag
from scraper.netkeiba import NetkeibaClient
from scraper.parsers.horse_detail import parse_horse_detail
from scraper.parsers.horse_pedigree import parse_horse_pedigree
from scraper.parsers.payout import parse_payouts
from scraper.parsers.race_calendar import parse_race_ids_from_calendar
from scraper.parsers.race_result import (
    ParsedRaceResult,
    parse_race_result,
)
from scraper.parsers.race_result import (
    ParseError as ResultParseError,
)
from scraper.rate_limiter import AsyncRateLimiter
from scraper.robots import RobotsCache
from scraper.stop_flag import ScraperStopped
from services.bet_settlement import settle_bets_for_race

logger = get_logger(__name__)

_CALENDAR_URL = "https://db.netkeiba.com/race/list/{date}/"
_RESULT_URL = "https://db.netkeiba.com/race/{race_id}/"


def _upsert_race(session: Session, result: ParsedRaceResult) -> None:
    # SQLite upsert: INSERT OR REPLACE semantics via dialect-specific insert
    stmt = sqlite_insert(Race).values(
        race_id=result.race_id,
        date=result.date or "",
        course=result.course or "",
        surface=result.surface or "",
        distance=result.distance or 0,
        weather=result.weather,
        track_condition=result.track_condition,
        race_class=result.race_class,
        name=result.name,
        n_runners=result.n_runners,
        payout_win=result.payout_win,
        payout_place=result.payout_place,
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=["race_id"],
        set_={
            "date": stmt.excluded.date,
            "course": stmt.excluded.course,
            "surface": stmt.excluded.surface,
            "distance": stmt.excluded.distance,
            "weather": stmt.excluded.weather,
            "track_condition": stmt.excluded.track_condition,
            "race_class": stmt.excluded.race_class,
            # name は COALESCE で既存値を保護する（上書きは refill_race_meta が行う）
            "name": sa.func.coalesce(stmt.excluded.name, Race.name),
            "n_runners": stmt.excluded.n_runners,
            "payout_win": stmt.excluded.payout_win,
            "payout_place": stmt.excluded.payout_place,
        },
    )
    session.execute(stmt)


async def _ensure_masters(
    session: Session,
    result: ParsedRaceResult,
    client: NetkeibaClient | None = None,
) -> None:
    """Upsert horses, jockeys, trainers referenced by entries.

    For horses without detail in DB, additionally fetches the horse
    detail page and pedigree page to populate name, sex, birth_date, sire, dam.
    Fetching is best-effort: failures log a warning but do not fail the ingest.
    """
    horses_seen: set[str] = set()
    jockeys_seen: set[str] = set()
    trainers_seen: set[str] = set()

    for e in result.entries:
        if e.horse_id and e.horse_id not in horses_seen:
            horses_seen.add(e.horse_id)

            # 詳細 (性別・生年月日・血統) が揃っていない馬だけ取得する。名前だけで判断すると、
            # 出馬表や地方の交流重賞で名前だけ先に入った馬の血統が、ずっと空のままになる。
            existing = session.get(Horse, e.horse_id)
            need_detail = client is not None and (
                existing is None
                or existing.name is None
                or (existing.sire is None and existing.birth_date is None)
            )

            horse_kwargs: dict[str, object] = {"horse_id": e.horse_id, "name": e.horse_name}

            if need_detail:
                try:
                    detail_html = await client.fetch(
                        f"https://db.netkeiba.com/horse/{e.horse_id}/"
                    )
                    detail = parse_horse_detail(detail_html, e.horse_id)
                    if detail.name:
                        horse_kwargs["name"] = detail.name
                    horse_kwargs["sex"] = detail.sex
                    horse_kwargs["birth_date"] = detail.birth_date
                except Exception as exc:
                    logger.warning("horse_detail fetch failed for %s: %s", e.horse_id, exc)

                try:
                    ped_html = await client.fetch(
                        f"https://db.netkeiba.com/horse/ped/{e.horse_id}/"
                    )
                    ped = parse_horse_pedigree(ped_html, e.horse_id)
                    horse_kwargs["sire"] = ped.sire_name
                    horse_kwargs["dam"] = ped.dam_name
                except Exception as exc:
                    logger.warning("horse_pedigree fetch failed for %s: %s", e.horse_id, exc)

            upsert_horse(session, horse_kwargs)

        if e.jockey_id and e.jockey_id not in jockeys_seen:
            upsert_jockey(session, e.jockey_id, e.jockey_name)
            jockeys_seen.add(e.jockey_id)

        if e.trainer_id and e.trainer_id not in trainers_seen:
            upsert_trainer(session, e.trainer_id, e.trainer_name)
            trainers_seen.add(e.trainer_id)


def _insert_entries(session: Session, result: ParsedRaceResult) -> None:
    # Remove existing entries for this race to avoid duplicates on re-ingest
    session.execute(
        Entry.__table__.delete().where(Entry.race_id == result.race_id)
    )
    for e in result.entries:
        session.add(Entry(
            race_id=e.race_id,
            horse_id=e.horse_id,
            post_position=e.post_position,
            jockey_id=e.jockey_id,
            trainer_id=e.trainer_id,
            weight_carried=e.weight_carried,
            age=e.age,
            sex=e.sex,
            horse_weight=e.horse_weight,
            horse_weight_diff=e.horse_weight_diff,
            odds_win=e.odds_win,
            popularity=e.popularity,
            finish_position=e.finish_position,
            finish_time=e.finish_time,
            margin=e.margin,
            agari_3f=e.agari_3f,
            passing=e.passing,
        ))


def _upsert_payouts(session: Session, race_id: str, html: str) -> int:
    """払戻テーブルを DELETE → INSERT で冪等に更新する。

    既存 race の再 ingest 時に重複行が生じないよう、対象 race_id の payouts 行を
    すべて削除してから parse_payouts() の結果を INSERT する。

    Returns:
        挿入した行数（0 は払戻データを取得できなかったことを意味する）
    """
    session.execute(
        Payout.__table__.delete().where(Payout.race_id == race_id)
    )
    payout_rows = parse_payouts(html)
    for row in payout_rows:
        session.add(Payout(
            race_id=race_id,
            bet_type=row.bet_type,
            combo=row.combo,
            amount=row.amount,
            popularity=row.popularity,
        ))
    return len(payout_rows)


def _parse_result_or_none(html: str, race_id: str):
    """結果ページを解析する。結果テーブルがまだ無ければ None。

    直近のレースは db.netkeiba のアーカイブ反映が遅れ、結果テーブルがまだ無い
    ことがある。これは想定内のため、quiet=True を指定して ERROR を記録しない。
    """
    try:
        return parse_race_result(html, race_id, quiet=True)
    except ResultParseError:
        return None


def _has_results(parsed) -> bool:
    return any(e.finish_position is not None for e in parsed.entries)


async def ingest_one_race_result(
    client: NetkeibaClient,
    session: Session,
    race_id: str,
    date_str: str | None = None,
    *,
    skip_if_scraped: bool = True,
) -> str:
    """Fetch + ingest one race RESULT page (db.netkeiba).

    Returns one of:
      - "skipped"     結果を取り込み済み (scrape_log ok)
      - "no_results"  結果未掲載（発走前 / 確定前）。**ok は記録せず**、後で再取得できる
      - "fetched"     結果の取り込みと bet の確定が完了
      - "error"       取得または解析に失敗

    結果未確定のレースに ok を記録すると、以後は再取得できなくなる。これを防ぐため、
    finish_position が一つも無いページは確定とみなさず "no_results" を返す。
    """
    result_url = _RESULT_URL.format(race_id=race_id)

    if skip_if_scraped and already_scraped(session, result_url):
        return "skipped"

    try:
        html = await client.fetch(result_url, cache_max_age_hours=24 * 30)
        parsed = _parse_result_or_none(html, race_id)
        if parsed is None or not _has_results(parsed):
            # **結果未掲載のページが 30 日キャッシュに残ると、その間は取り込めない。**
            # ok を記録しないだけでは不十分で (再取得しても同じキャッシュを読み込む)、
            # キャッシュを使用せずに 1 度だけ再取得する。実際に 2026-08-22 の 15 レースで
            # 未確定時点のキャッシュが参照され続け、9 日後も結果が取り込まれていなかった。
            html = await client.fetch(result_url, cache_max_age_hours=0)
            parsed = _parse_result_or_none(html, race_id)
            if parsed is None or not _has_results(parsed):
                return "no_results"
        if date_str:
            parsed.date = date_str

        _upsert_race(session, parsed)
        # 地方の交流重賞は、中央の馬の過去走として使うだけなので、地方所属の馬の詳細
        # (1 頭 2 ページ) までは取りに行かない。中央で走ったときに取得する。
        await _ensure_masters(
            session, parsed, client=None if is_local_race_id(race_id) else client
        )
        _insert_entries(session, parsed)
        n_payouts = _upsert_payouts(session, race_id, html)
        record_scrape_log(session, result_url, "ok", cache_module.content_hash(html))

        n_settled = settle_bets_for_race(session, race_id)
        if n_settled:
            logger.info("Settled %d bet(s) for race %s", n_settled, race_id)

        session.commit()
        logger.info(
            "Ingested race %s (%d entries, %d payouts)",
            race_id, len(parsed.entries), n_payouts,
        )
        return "fetched"

    except ScraperStopped:
        raise
    except Exception as exc:
        logger.error("Error ingesting race %s: %s", race_id, exc)
        session.rollback()
        try:
            record_scrape_log(session, result_url, "error")
            session.commit()
        except Exception:
            session.rollback()
        return "error"


async def run_ingest(
    date_str: str,
    client: NetkeibaClient,
    session: Session,
    limit: int | None = None,
) -> dict[str, int]:
    """Core ingest logic; returns summary counters."""
    counters = {"fetched": 0, "skipped": 0, "errors": 0}

    # Step 1: fetch calendar
    calendar_url = _CALENDAR_URL.format(date=date_str.replace("-", ""))
    logger.info("Fetching calendar: %s", calendar_url)
    calendar_html = await client.fetch(calendar_url, cache_max_age_hours=24)
    # 既定は中央と地方の交流重賞。KEIBA_INCLUDE_NAR=1 で地方の全レースを含める。
    include_nar = os.getenv("KEIBA_INCLUDE_NAR", "0") == "1"
    race_ids = parse_race_ids_from_calendar(calendar_html, include_nar=include_nar)

    if limit is not None:
        race_ids = race_ids[:limit]
        logger.info("Limiting to %d races (--limit)", limit)

    logger.info("Found %d race IDs for %s", len(race_ids), date_str)

    for race_id in race_ids:
        if stop_flag.is_stopped():
            raise ScraperStopped("stop flag set during race loop")

        status = await ingest_one_race_result(client, session, race_id, date_str)
        if status == "fetched":
            counters["fetched"] += 1
        elif status == "error":
            counters["errors"] += 1
        else:  # "skipped" / "no_results"
            counters["skipped"] += 1

    return counters


async def main(args: argparse.Namespace) -> int:
    configure_logging()
    engine = make_engine(db_path())

    # Create all tables (idempotent; Alembic manages schema in production,
    # but create_all ensures the CLI works even without running migrations first)
    Base.metadata.create_all(engine)

    rate_limiter = AsyncRateLimiter(load_settings())
    robots_cache = RobotsCache(load_settings().user_agent)

    async with httpx.AsyncClient() as http_client:
        client = NetkeibaClient(rate_limiter, robots_cache, http_client, load_settings())
        with session_scope(engine) as session:
            try:
                counters = await run_ingest(args.date, client, session, limit=args.limit)
            except ScraperStopped:
                logger.warning("Scraper stopped by stop flag")
                return 1

    logger.info(
        "Ingest complete — fetched=%d skipped=%d errors=%d",
        counters["fetched"], counters["skipped"], counters["errors"],
    )
    return 0 if counters["errors"] == 0 else 1


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Ingest netkeiba race results for a given date")
    parser.add_argument(
        "--date",
        required=True,
        metavar="YYYY-MM-DD",
        help="Race date to ingest (e.g. 2024-12-28)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        metavar="N",
        help="Maximum number of races to fetch (debug use)",
    )
    return parser.parse_args()


def cli_main() -> int:
    args = _parse_args()
    return asyncio.run(main(args))


if __name__ == "__main__":
    raise SystemExit(cli_main())
