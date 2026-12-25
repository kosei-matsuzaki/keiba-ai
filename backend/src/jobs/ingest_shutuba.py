"""Shutuba (出馬表) ingest job — registers upcoming races before they run.

Usage:
    uv run keiba-ingest-shutuba --date 2025-05-05
    uv run keiba-ingest-shutuba --date 2025-05-05 --limit 3
    uv run keiba-ingest-shutuba --race-ids 202506050911,202506050912
    uv run keiba-ingest-shutuba --date 2025-05-05 --race-ids 202506050911
    python -m jobs.ingest_shutuba --date 2025-05-05

フロー (--date のみ):
  1. race.netkeiba.com/top/race_list_sub.html?kaisai_date=YYYYMMDD から当日 race_id 一覧取得
     (race_list.html 本体は AJAX 化により race_id を含まないため、AJAX で
     読み込まれる HTML 断片 race_list_sub.html を直接 fetch する)
  2. 各 race_id について shutuba page を fetch してパース
  3. races / entries テーブルに upsert

フロー (--race-ids 指定時):
  calendar fetch を行わず、指定された race_id の shutuba HTML を直接取得して ingest する。
  --date も指定できるが、calendar fetch には使用せず、DB に保存する date 値として使用する。
  両方を指定した場合は --race-ids を優先し、calendar fetch は行わない。

upsert ポリシー:
  - races: race row が存在しない場合のみ INSERT。
    既存 row (finish_position 確定済み) があっても race メタ情報 (surface/distance) を
    shutuba で上書きする必要はほとんどないため、INSERT OR IGNORE 相当とする。
    ただし n_runners は最新値で更新する（除外馬が出た場合などに対応するため）。
  - entries: finish_position が NULL の entry は最新の odds_win/popularity で上書きする。
    finish_position が登録済みの entry は結果確定済みのため skip する。
  - 新規 entry は INSERT する。
"""

from __future__ import annotations

import argparse
import asyncio
import datetime
import json
import os

import httpx
import sqlalchemy as sa
from sqlalchemy import Engine
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from core.config import load_settings
from core.logging import configure_logging, get_logger
from core.paths import db_path
from db.base import Base
from db.models.entry import Entry
from db.models.race import Race
from db.odds_db import init_odds_db, make_odds_engine
from db.session import make_engine, session_scope
from jobs.ingest_odds import ingest_live_odds_for_race
from jobs.scrape_log import record_scrape_log
from jobs.upserts import upsert_horse, upsert_jockey, upsert_trainer
from scraper import cache as cache_module
from scraper import stop_flag
from scraper.netkeiba import NetkeibaClient
from scraper.parsers.odds import parse_live_win_odds
from scraper.parsers.race_card_calendar import parse_race_ids_from_card_calendar
from scraper.parsers.shutuba import ParsedShutuba, ShutubaEntry, parse_shutuba
from scraper.rate_limiter import AsyncRateLimiter
from scraper.robots import RobotsCache
from scraper.stop_flag import ScraperStopped

logger = get_logger(__name__)

_CARD_CALENDAR_URL = "https://race.netkeiba.com/top/race_list_sub.html?kaisai_date={date}"
_SHUTUBA_URL = "https://race.netkeiba.com/race/shutuba.html?race_id={race_id}"
# 単勝オッズと人気のライブ JSON。出馬表 HTML のオッズは JS で後から挿入されるため、
# 静的取得では placeholder しか得られない。type=1 は単勝/複勝で、action=init は
# 発走前でも約 1 時間ごとの値を返す (jobs/ingest_odds.py の _odds_url)。
_ODDS_API_URL = (
    "https://race.netkeiba.com/api/api_get_jra_odds.html"
    "?pid=api_get_jra_odds&race_id={race_id}&type=1&action=init"
)


async def _fetch_live_win_odds(
    client: NetkeibaClient, race_id: str
) -> dict[int, tuple[float | None, int | None]]:
    """Fetch live 単勝オッズ + 人気 (per 馬番) from netkeiba's odds JSON API.

    取得や JSON parse に失敗しても ingest 本体は停止せず ``{}`` を返す（オッズは
    後の再取り込みか結果 ingest で登録されるため）。常に最新の値が必要なため、
    キャッシュは使用しない。stop flag による中断は呼び出し側へ伝播させる。
    """
    url = _ODDS_API_URL.format(race_id=race_id)
    try:
        raw = await client.fetch(url, use_cache=False, write_to_cache=False)
    except ScraperStopped:
        raise
    except Exception as exc:  # noqa: BLE001 — network 失敗は best-effort で握りつぶす
        logger.warning("Live odds fetch failed for %s: %s", race_id, exc)
        return {}
    try:
        payload = json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        logger.warning("Live odds response for %s was not valid JSON", race_id)
        return {}
    return parse_live_win_odds(payload)


def _merge_live_odds(
    parsed: ParsedShutuba, live_odds: dict[int, tuple[float | None, int | None]]
) -> None:
    """ライブの単勝オッズと人気を、馬番をキーにして出馬表 entry にマージする。

    HTML の placeholder (None) を API のライブ値で上書きする。API の値が None の
    フィールドは HTML の値を維持する。"""
    if not live_odds:
        return
    for e in parsed.entries:
        if e.post_position is None:
            continue
        od = live_odds.get(e.post_position)
        if od is None:
            continue
        win_odds, win_pop = od
        if win_odds is not None:
            e.odds_win = win_odds
        if win_pop is not None:
            e.popularity = win_pop


def _upsert_race_from_shutuba(session: Session, result: ParsedShutuba) -> None:
    """Upsert race row from shutuba data.

    既存の race row がある場合は、n_runners や当日公表される weather・track_condition
    などを更新する。weather / track_condition は **結果未確定 (payout_win IS NULL)**
    の場合に限り更新し、結果 ingest で保存した確定値を上書きしない。
    payout / race_class などは shutuba では確定できないため既存値を保持する。
    race row が存在しない場合は新規に INSERT する。
    """
    stmt = sqlite_insert(Race).values(
        race_id=result.race_id,
        # date は初回登録値を保持する設計（on_conflict 側の set_ に含めない）。
        # CLI 経由では --date の値が必ず入る。万一 "" になっても shutuba ingest では
        # 上書きに使用されないため、既存値は失われない。
        date=result.date or "",
        course=result.course or "",
        surface=result.surface or "",
        distance=result.distance or 0,
        weather=result.weather,
        track_condition=result.track_condition,
        race_class=result.race_class,
        name=result.name,
        n_runners=result.n_runners,
        post_time=result.post_time,
        payout_win=None,
        payout_place=None,
    )
    # 当日公表される weather / track_condition は、結果確定前 (payout_win IS NULL) に限り
    # 最新値で更新し、確定後は結果 ingest の値を保持する。取得した値が None（未公表）の
    # 場合は、COALESCE で既存値を維持する。
    def _pre_result(new_val, existing_col):
        return sa.case(
            (Race.payout_win.is_(None), sa.func.coalesce(new_val, existing_col)),
            else_=existing_col,
        )

    stmt = stmt.on_conflict_do_update(
        index_elements=["race_id"],
        set_={
            # shutuba で確定できるフィールドのみ更新する
            "n_runners": stmt.excluded.n_runners,
            "post_time": sa.func.coalesce(stmt.excluded.post_time, Race.post_time),
            # name / race_class は COALESCE で既存値を保護する
            "name": sa.func.coalesce(stmt.excluded.name, Race.name),
            "race_class": sa.func.coalesce(stmt.excluded.race_class, Race.race_class),
            # 当日公表される天候・馬場状態は、結果未確定の場合に最新化する
            "weather": _pre_result(stmt.excluded.weather, Race.weather),
            "track_condition": _pre_result(stmt.excluded.track_condition, Race.track_condition),
            # date は shutuba HTML から取得できた場合に限り上書きする。
            # PR #159 以前は date に取り込み日が誤って登録されることがあったため、
            # 以後の shutuba ingest で HTML から正しい date を取得できた場合は必ず
            # 上書きする。HTML から date を取得できない（excluded.date=""）場合は
            # 既存値を保持する（ingest_range で確定した date を上書きしないため）。
            "date": sa.case(
                (stmt.excluded.date != "", stmt.excluded.date),
                else_=Race.date,
            ),
            # 既存の確定済みデータ (payout) は保持する
            # course / surface / distance は初回登録値を保持し、上書きしない
        },
    )
    session.execute(stmt)


def _upsert_masters_from_shutuba(session: Session, result: ParsedShutuba) -> None:
    """Upsert horses, jockeys, trainers from shutuba entries.

    出馬表段階では horse_detail / pedigree の fetch は行わない（最小限の ingest）。
    既存の name / sire / dam は COALESCE で保持する。
    """
    horses_seen: set[str] = set()
    jockeys_seen: set[str] = set()
    trainers_seen: set[str] = set()

    for e in result.entries:
        if e.horse_id and e.horse_id not in horses_seen:
            horses_seen.add(e.horse_id)
            # 出馬表段階では name のみを渡す。sex/birth_date/sire/dam は渡さず、既存値を保持する。
            upsert_horse(session, {"horse_id": e.horse_id, "name": e.horse_name})

        if e.jockey_id and e.jockey_id not in jockeys_seen:
            upsert_jockey(session, e.jockey_id, e.jockey_name)
            jockeys_seen.add(e.jockey_id)

        if e.trainer_id and e.trainer_id not in trainers_seen:
            upsert_trainer(session, e.trainer_id, e.trainer_name)
            trainers_seen.add(e.trainer_id)


def _upsert_entry_from_shutuba(session: Session, e: ShutubaEntry) -> None:
    """Upsert one entry row.

    shutuba ingest は finish_position が NULL の entry にのみ書き込む。
    - finish_position が NULL の entry: 全 shutuba カラムを最新値で上書きする
    - finish_position が確定済みの entry: いずれの shutuba カラムも変更しない
    - 新規 entry: INSERT する

    結果データ (finish_position / finish_time / margin / agari_3f / passing) は
    shutuba では取得できないため set_ に含めない。
    """
    stmt = sqlite_insert(Entry).values(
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
        finish_position=None,
        finish_time=None,
        margin=None,
        agari_3f=None,
        passing=None,
    )
    # finish_position が NULL (レース前) の entry に限り、shutuba 由来のカラムを更新する。
    # finish_position が確定済みの場合は、結果データを保護するため全カラムの既存値を保持する。
    # SQLAlchemy sqlite_insert の on_conflict_do_update は WHERE をサポートしないため、
    # sa.case() で既存 finish_position の NULL チェックを行う。
    def _shutuba_case(new_val, existing_col):
        """finish_position が NULL の場合に限り新しい値を採用するヘルパー。"""
        return sa.case(
            (Entry.finish_position.is_(None), new_val),
            else_=existing_col,
        )

    stmt = stmt.on_conflict_do_update(
        index_elements=["race_id", "horse_id"],
        set_={
            "post_position": _shutuba_case(stmt.excluded.post_position, Entry.post_position),
            "odds_win": _shutuba_case(stmt.excluded.odds_win, Entry.odds_win),
            "popularity": _shutuba_case(stmt.excluded.popularity, Entry.popularity),
            # 馬体重・騎手・斤量も shutuba の最新値で更新する（出走取消・乗り替わりに対応するため）
            "horse_weight": _shutuba_case(stmt.excluded.horse_weight, Entry.horse_weight),
            "horse_weight_diff": _shutuba_case(stmt.excluded.horse_weight_diff, Entry.horse_weight_diff),
            "jockey_id": _shutuba_case(stmt.excluded.jockey_id, Entry.jockey_id),
            "weight_carried": _shutuba_case(stmt.excluded.weight_carried, Entry.weight_carried),
        },
    )
    session.execute(stmt)


async def _ingest_race_ids(
    race_ids: list[str],
    date_str: str | None,
    client: NetkeibaClient,
    session: Session,
    limit: int | None = None,
    odds_engine: Engine | None = None,
) -> dict[str, int]:
    """race_id リストを基に shutuba ingest を実行する。

    --race-ids と --date の両方の ingest フローから呼ばれる共通ロジック。
    date_str は、HTML から日付を取得できない場合の fallback としてのみ使用する。

    odds_engine を渡すと、各レースのライブの **全券種** の実オッズを odds.db に
    保存する（推奨買い目で実オッズを使用するため）。同時に type=1 由来の単勝オッズ・人気を
    entries に反映する。None の場合は entries 用の単勝オッズ・人気のみを取得する。
    """
    counters = {"fetched": 0, "skipped": 0, "errors": 0}

    if limit is not None:
        race_ids = race_ids[:limit]
        logger.info("Limiting to %d races (--limit)", limit)

    for race_id in race_ids:
        if stop_flag.is_stopped():
            raise ScraperStopped("stop flag set during shutuba race loop")

        shutuba_url = _SHUTUBA_URL.format(race_id=race_id)

        # shutuba はオッズが変動するため、キャッシュの有効期間を短くして最新の値を取得する。
        # scrape_log に "ok" が記録済みでも skip しない（再実行でオッズを更新するため）
        try:
            html = await client.fetch(shutuba_url, cache_max_age_hours=1)
            parsed = parse_shutuba(html, race_id)
            # HTML から抽出した date を最優先する。
            # HTML に date が無い場合に限り、date_str を fallback として使用する。
            # いずれも無い場合はこのレースをスキップし、エラーとして扱う
            # （date が空文字の row が増え続けるのを防ぐため）。
            if not parsed.date:
                if date_str:
                    parsed.date = date_str  # HTML から取得できない場合の fallback
                else:
                    logger.warning(
                        "Shutuba HTML lacks date for race %s; skipping", race_id
                    )
                    record_scrape_log(session, shutuba_url, "error")
                    session.commit()
                    counters["errors"] += 1
                    continue

            # オッズと人気は shutuba HTML では JS の placeholder のため、ライブ odds
            # API から補完する（取得に失敗した場合は HTML の値のまま）。
            # odds_engine があれば全券種の実オッズを odds.db に保存し、同時に type=1
            # 由来の単勝オッズ・人気を entries に反映する。
            if odds_engine is not None:
                live_odds = await ingest_live_odds_for_race(
                    client, odds_engine, race_id, post_time=parsed.post_time
                )
            else:
                live_odds = await _fetch_live_win_odds(client, race_id)
            _merge_live_odds(parsed, live_odds)

            _upsert_race_from_shutuba(session, parsed)
            _upsert_masters_from_shutuba(session, parsed)

            for e in parsed.entries:
                _upsert_entry_from_shutuba(session, e)

            record_scrape_log(session, shutuba_url, "ok", cache_module.content_hash(html))
            session.commit()

            counters["fetched"] += 1
            logger.info("Ingested shutuba race %s (%d entries)", race_id, len(parsed.entries))

        except ScraperStopped:
            raise
        except Exception as exc:
            logger.error("Error ingesting shutuba race %s: %s", race_id, exc)
            session.rollback()
            try:
                record_scrape_log(session, shutuba_url, "error")
                session.commit()
            except Exception:
                session.rollback()
            counters["errors"] += 1

    return counters


async def run_ingest_shutuba(
    date_str: str | None,
    client: NetkeibaClient,
    session: Session,
    limit: int | None = None,
    race_ids: list[str] | None = None,
    odds_engine: Engine | None = None,
) -> dict[str, int]:
    """Core shutuba ingest logic; returns summary counters.

    Args:
        date_str: Race date (YYYY-MM-DD) used as fallback when the HTML lacks a date.
            None も許容する。HTML から日付を取得できる場合は使用しない。
            race_ids を指定しない場合は、calendar fetch に必須。
        client: NetkeibaClient instance.
        session: SQLAlchemy Session.
        limit: Max number of races to fetch (debug use).
        race_ids: If provided, skip calendar fetch and ingest only these race IDs.
            CLI の --race-ids フラグに対応する。calendar を取得できない場合の回避策として使用する。
        odds_engine: odds.db の Engine。渡すと各レースのライブの全券種の実オッズを odds.db に
            保存する。None なら entries 用の単勝オッズ・人気のみを取得する。
    """
    if race_ids is not None:
        # --race-ids を指定した場合: calendar fetch を行わず直接 ingest する
        logger.info(
            "Ingesting %d race(s) from --race-ids (calendar fetch skipped)", len(race_ids)
        )
        return await _ingest_race_ids(
            race_ids, date_str, client, session, limit=limit, odds_engine=odds_engine
        )

    # calendar 経由で race_id 一覧を取得する（date_str が必須）
    if not date_str:
        raise ValueError("date_str is required for calendar-based shutuba ingest")
    card_calendar_url = _CARD_CALENDAR_URL.format(date=date_str.replace("-", ""))
    logger.info("Fetching race-card calendar: %s", card_calendar_url)
    # 当日のオッズは変動するため、shutuba ページには短いキャッシュ TTL (1 時間) を使用する
    calendar_html = await client.fetch(card_calendar_url, cache_max_age_hours=1)
    include_nar = os.getenv("KEIBA_INCLUDE_NAR", "0") == "1"
    fetched_race_ids = parse_race_ids_from_card_calendar(calendar_html, include_nar=include_nar)

    logger.info("Found %d race IDs for shutuba ingest on %s", len(fetched_race_ids), date_str)

    return await _ingest_race_ids(
        fetched_race_ids, date_str, client, session, limit=limit, odds_engine=odds_engine
    )


async def main(args: argparse.Namespace) -> int:
    configure_logging()
    engine = make_engine(db_path())
    Base.metadata.create_all(engine)

    rate_limiter = AsyncRateLimiter(load_settings())
    robots_cache = RobotsCache(load_settings().user_agent)

    # --race-ids を指定した場合は --date を省略できるよう、
    # date のデフォルトを今日の日付にする。
    date_str: str = args.date or datetime.date.today().isoformat()

    race_ids: list[str] | None = None
    if args.race_ids:
        race_ids = [rid.strip() for rid in args.race_ids.split(",") if rid.strip()]
        if not race_ids:
            logger.error("--race-ids is empty after splitting; aborting")
            return 1

    odds_engine = make_odds_engine()
    init_odds_db(odds_engine)

    async with httpx.AsyncClient() as http_client:
        client = NetkeibaClient(rate_limiter, robots_cache, http_client, load_settings())
        with session_scope(engine) as session:
            try:
                counters = await run_ingest_shutuba(
                    date_str,
                    client,
                    session,
                    limit=args.limit,
                    race_ids=race_ids,
                    odds_engine=odds_engine,
                )
            except ScraperStopped:
                logger.warning("Scraper stopped by stop flag")
                return 1
    odds_engine.dispose()

    logger.info(
        "Shutuba ingest complete — fetched=%d skipped=%d errors=%d",
        counters["fetched"], counters["skipped"], counters["errors"],
    )
    return 0 if counters["errors"] == 0 else 1


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Ingest shutuba (出馬表) pages for upcoming races"
    )
    parser.add_argument(
        "--date",
        default=None,
        metavar="YYYY-MM-DD",
        help=(
            "Race date to ingest shutuba for (e.g. 2025-05-05). "
            "Used for calendar fetch (--date のみを指定した場合) and as DB date value. "
            "--race-ids と併用した場合は calendar fetch を行わず、date は DB に保存する値として使用する。"
        ),
    )
    parser.add_argument(
        "--race-ids",
        default=None,
        metavar="ID1,ID2,...",
        help=(
            "Comma-separated list of race IDs to ingest directly, skipping calendar fetch. "
            "例: --race-ids 202506050911,202506050912 "
            "calendar (race_list_sub) 経由で自動取得できない場合に、このオプションで直接指定する。"
        ),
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
    if args.date is None and args.race_ids is None:
        print("Error: either --date or --race-ids must be specified")
        return 1
    return asyncio.run(main(args))


if __name__ == "__main__":
    raise SystemExit(cli_main())
