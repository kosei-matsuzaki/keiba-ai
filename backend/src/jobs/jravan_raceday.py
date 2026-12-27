"""開催日の自動更新 (JRA-VAN)。出馬表・馬体重・馬場・オッズ・結果を取得し、予想に使うデータを最新にする。

起動すると、直近 1 週間の結果と先の開催の出馬表を取り込み、当日は最終レースの結果が出るまで動き続ける。

- 1 分おき: 出馬表の変更、馬体重、天候と馬場状態、結果
- 発走 10 分前から最終オッズまで 1 分おき: 全券種のオッズ。それより前は 5 分おき
- 発走 12 分前に 1 回: 単勝・複勝・馬連の時系列オッズ (記録を始める前からの推移)
- 5 分おき: JRA-VAN の予想 (発走の約 40〜80 分前に公表される)
- 前日の 18 時から 1 時間おき: 翌日のレースのオッズ (前日発売)
- 開催中は 3 分おき、発走まで 10 分以内のレースがある間は 1 分おき: 公開用の画面への送信 (``jobs/publish.py``)

予想は画面を開いた時点のオッズで計算するため、ここでは計算しない。受け取ったオッズは変換せずに
``data/jravan.db`` にも保存し、締切直前の変動の検証に使う。

書き込み先は ``data/jravan/`` の ``keiba.db``・``odds.db``・``extra.db``。停止するには Ctrl-C を使う。
``KEIBA_SCRAPER_STOP=1`` なら実行しない。

CLI:
    python -m jobs.jravan_raceday                               # 今日
    python -m jobs.jravan_raceday --dates 2026-12-26,2026-12-27 # 指定した日が終わるまで動く
    python -m jobs.jravan_raceday --once                        # 取り込みを 1 回だけ行う
    python -m jobs.jravan_raceday --once --races 202606050811   # オッズは指定したレースだけにする
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta

from sqlalchemy import Engine, select

from core.logging import configure_logging, get_logger
from core.paths import db_path, jravan_dir
from core.power import keep_awake
from db import jravan_extra
from db.jravan_db import OddsSeries, make_jravan_engine, save_live, save_live_series, save_series
from db.jravan_import import import_announcements, import_kind, import_live
from db.jravan_records import kind, race_date
from db.models.race import Race, is_central_race
from db.odds_db import RaceOdds, init_odds_db, make_odds_engine, odds_session_scope
from db.session import make_engine, session_scope
from jobs.fetch_jravan_odds import _Watchdog
from jobs.publish import EXPIRED
from jobs.record_jravan_odds import is_final, post_times, supervise
from scraper import stop_flag
from scraper.jvlink import (
    ALL_ODDS,
    QUINELLA,
    WIN_PLACE,
    JVLink,
    JVLinkError,
    JVLinkUnavailable,
    race_key,
)
from services.bet_settlement import settle_all_pending

log = get_logger(__name__)

LINEUPS, WEIGHTS, CHANGES, RESULTS = "0B15", "0B11", "0B14", "0B12"
MINING = ("0B13", "0B17")  # JRA-VAN の予想 (タイム型、対戦型)
_MINING_INTERVAL = timedelta(minutes=5)
_SERIES_BEFORE = timedelta(minutes=12)  # 候補を決める発走 6 分前までに、全レース分の取得が終わる時間
_REFRESH = timedelta(minutes=1)
_IDLE_REFRESH = timedelta(minutes=30)  # 開催の時間帯の外
_NEAR = timedelta(minutes=10)
_NEAR_INTERVAL = timedelta(minutes=1)
_FAR_INTERVAL = timedelta(minutes=5)
_EVE_INTERVAL = timedelta(hours=1)
_EVE_HOUR = 18  # 前日発売のオッズを読み始める時刻
_AFTER_LAST = timedelta(minutes=60)  # 最終レースの結果を待つ時間
_ACTIVE_BEFORE = timedelta(hours=2)
_PAST_DAYS = 7  # 速報の提供期間は 1 週間
_AHEAD_DAYS = 3
_PUBLISH_INTERVAL = timedelta(minutes=3)
_NEAR_PUBLISH_INTERVAL = timedelta(minutes=1)  # 発走 6 分前に確定する候補を、締切までに画面へ出す
_PUBLISH_SECONDS, _MAX_PUBLISH_SECONDS = 360, 1440  # 送信を打ち切るまでの時間。通常は 1〜5 分で終わる
_POLL_SECONDS = 2.0
_HANG_SECONDS = 60.0
_WARM_SECONDS = 900.0  # 特徴量の計算を待つ上限。超えたらオッズの取得を優先する


class RaceDay:
    def __init__(
        self, connect: Callable[[], JVLink], engine: Engine, odds_engine: Engine, store: Engine, dates: list[str]
    ) -> None:
        self._connect, self._engine, self._odds_engine, self._store = connect, engine, odds_engine, store
        self.dates = dates
        self._link: JVLink | None = None
        self._refreshed = datetime.min
        self._odds_at: dict[str, datetime] = {}
        self._last_odds: dict[str, list[bytes]] = {}
        self._done: set[str] = set()
        self._last: dict[tuple[str, str], set[bytes]] = {}  # 前回と同じレコードは書き込まない
        self._mined = datetime.min
        self._traced: set[str] = set()  # 時系列オッズを取得したレース
        self.posts: dict[str, datetime] = {}

    def _fetch(self, dataspec: str, key: str) -> list[bytes]:
        try:
            with _Watchdog(_HANG_SECONDS):
                self._link = self._link or self._connect()
                return self._link.fetch(dataspec, key)
        except JVLinkError as e:
            log.warning("%s %s: %s。次の回に取得し直します", dataspec, key, e)
            self._link = None
            return []

    def _changed(self, dataspec: str, day: str) -> list[bytes]:
        """1 日分のうち前回から変わったレコード。

        出走馬は、変わったレースの全頭をまとめて返す (取り消された馬の判定に使う)。区分は馬ごとに変わるため、
        まとめる単位に含めない。
        """
        key = (dataspec, day.replace("-", ""))
        records = self._fetch(*key)
        if not records:
            return []
        before, self._last[key] = self._last.get(key, set()), set(records)
        new = {r[:2] + r[11:27] for r in records if r not in before}
        return [r for r in records if r[:2] + r[11:27] in new]

    def refresh(self, dates: list[str]) -> None:
        """出馬表、馬体重、馬場、結果。結果が出たレースは購入記録も確定する。"""
        settled = False
        for day in dates:
            records = self._changed(LINEUPS, day)
            if records:
                counts = import_live(self._engine, self._odds_engine, records)
                self._store_extra(records)
                settled |= counts["HR"] > 0
                log.info("%s 出馬表・結果: %s", day, dict(counts))
            notes = self._changed(WEIGHTS, day) + self._changed(CHANGES, day)
            if notes:
                import_announcements(self._engine, notes)
                log.info("%s 馬体重・馬場: %d 件", day, len(notes))
        if settled:
            self._settle()
        self.posts = post_times(self._engine, self.dates)

    def _store_extra(self, records: list[bytes]) -> None:
        """賞金やブリンカー、JRA-VAN の予想など、``extra.db`` にだけ入れる項目。"""
        groups: dict[str, list[bytes]] = {}
        for r in records:
            if kind(r) in ("RA", "SE", "DM", "TM"):
                groups.setdefault(kind(r), []).append(r)
        if not groups:
            return
        con = jravan_extra.connect(jravan_dir() / "extra.db")
        try:
            for part in groups.values():
                jravan_extra.store(con, part)
        finally:
            con.close()

    def mine(self, day: str) -> None:
        """JRA-VAN の予想。レースごとに、発走の約 40〜80 分前に公表される。"""
        records = [r for spec in MINING for r in self._changed(spec, day)]
        if records:
            self._store_extra(records)
            log.info("%s JRA-VAN の予想: %d 件", day, len(records))

    def _trace(self, race_id: str) -> None:
        """前日からのオッズの推移。前日の最後のオッズなど、記録を始める前の値を補う。"""
        self._traced.add(race_id)
        post = self.posts[race_id]
        for spec in (WIN_PLACE, QUINELLA):
            records = self._fetch(spec, race_key(race_id, post.date().isoformat()))
            if records:
                with odds_session_scope(self._store) as s:
                    save_live_series(s, race_id, spec, post, records)

    def _settle(self) -> None:
        with session_scope(self._engine) as s:
            if n := settle_all_pending(s):
                log.info("購入記録 %d 件を確定しました", n)

    def has_races(self, days: list[str]) -> bool:
        """``days`` のどれかに、中央の出馬表があるか。"""
        with session_scope(self._engine) as s:
            return s.scalar(select(Race.race_id).where(is_central_race(), Race.date.in_(days)).limit(1)) is not None

    def catch_up(self, today: date) -> None:
        """直近 1 週間の結果、確定オッズ、JRA-VAN の予想、時系列オッズのうち、まだ無いものを取り込む。"""
        for back in range(1, _PAST_DAYS + 1):
            day = (today - timedelta(days=back)).isoformat()
            records = self._changed(RESULTS, day)
            if records:
                log.info("%s 結果: %s", day, dict(import_live(self._engine, self._odds_engine, records)))
                self.mine(day)  # 毎日の更新には含まれない
        self._settle()
        with session_scope(self._engine) as s:
            races = s.execute(
                select(Race.race_id, Race.date).where(
                    is_central_race(), Race.payout_win.is_not(None),
                    Race.date >= (today - timedelta(days=_PAST_DAYS)).isoformat(),
                )
            ).all()  # fmt: skip
        with odds_session_scope(self._odds_engine) as s:
            # レースを絞らないと 2GB 近い表を端から読み、メモリが足りないときに 10 分以上止まる
            have = set(s.scalars(select(RaceOdds.race_id).where(
                RaceOdds.race_id.in_([r for r, _ in races]), RaceOdds.bet_type == "三連複", RaceOdds.is_confirmed == 1,
            )))
        missing = [(r, d) for r, d in races if r not in have]
        for race_id, day in missing:
            self._import_odds(self._fetch(ALL_ODDS, race_key(race_id, day)))
        if missing:
            log.info("確定オッズ: %d レース", len(missing))
        self._catch_up_series([r for r, _ in races])

    def _catch_up_series(self, race_ids: list[str]) -> None:
        """終わったレースの時系列オッズ。開催中の記録が無いレースの候補と、次の学習に使う。"""
        with odds_session_scope(self._store) as s:
            have = set(s.execute(select(OddsSeries.race_id, OddsSeries.dataspec).where(OddsSeries.race_id.in_(race_ids))).tuples())
        with session_scope(self._engine) as s:
            posts = dict(s.execute(select(Race.race_id, Race.post_time).where(Race.race_id.in_(race_ids))).tuples().all())
        saved = 0
        for race_id in race_ids:
            if stop_flag.is_stopped() or not posts[race_id]:
                continue
            post = datetime.fromisoformat(posts[race_id]).replace(tzinfo=None)
            for spec in (WIN_PLACE, QUINELLA):
                if (race_id, spec) in have:
                    continue
                if records := self._fetch(spec, race_key(race_id, post.date().isoformat())):
                    with odds_session_scope(self._store) as s:
                        save_series(s, race_id, spec, post, records)
                    saved += 1
        if saved:
            log.info("時系列オッズ: %d 件", saved)

    def _import_odds(self, records: list[bytes]) -> None:
        for record in records:
            import_kind(self._engine, self._odds_engine, kind(record), [record])

    def _odds(self, race_id: str, now: datetime) -> None:
        post = self.posts[race_id]
        records = self._fetch(ALL_ODDS, race_key(race_id, post.date().isoformat()))
        # 同じ race_id の別の日のレースではないことを確かめる (代替開催)
        records = [r for r in records if race_date(r) == post.date().isoformat()]
        if not records:
            return
        if post - now > _NEAR and records == self._last_odds.get(race_id):
            return
        self._last_odds[race_id] = records
        with odds_session_scope(self._store) as s:
            save_live(s, race_id, post, now, records)
        self._import_odds(records)
        if is_final(records) and now > post:
            self._done.add(race_id)
        if post - now <= _NEAR:
            log.info("%s 発走 %.1f 分前のオッズ", race_id, (post - now).total_seconds() / 60)

    def active(self, now: datetime) -> bool:
        return any(p - _ACTIVE_BEFORE <= now <= p + _AFTER_LAST for p in self.posts.values())

    def publish_interval(self, now: datetime) -> timedelta:
        if any(timedelta() <= p - now <= _NEAR for p in self.posts.values()):
            return _NEAR_PUBLISH_INTERVAL
        return _PUBLISH_INTERVAL if self.active(now) else _IDLE_REFRESH

    def tick(self, now: datetime) -> bool:
        """時刻が来た取得を行う。対象の日がすべて終わっていれば False。"""
        if now - self._refreshed >= (_REFRESH if self.active(now) else _IDLE_REFRESH):
            self._refreshed = now
            self.refresh([d for d in self.dates if d >= now.date().isoformat()])
        if self.active(now) and now - self._mined >= _MINING_INTERVAL:
            self._mined = now
            self.mine(now.date().isoformat())
        last_day = max(self.dates)
        if last_day < now.date().isoformat():
            return False
        left = [p for p in self.posts.values() if now <= p + _AFTER_LAST]
        if not left and last_day == now.date().isoformat():
            return False
        for race_id, post in sorted(self.posts.items(), key=lambda x: x[1]):
            interval = self._interval(post, now)
            if race_id in self._done or interval is None:
                continue
            if now - self._odds_at.get(race_id, datetime.min) >= interval:
                self._odds_at[race_id] = now
                self._odds(race_id, now)
            if race_id not in self._traced and timedelta() <= post - now <= _SERIES_BEFORE:
                self._trace(race_id)
        return True

    @staticmethod
    def _interval(post: datetime, now: datetime) -> timedelta | None:
        """オッズを取得する間隔。発売中でなければ None。"""
        if now > post + _NEAR:
            return None
        if post.date() == now.date():
            return _NEAR_INTERVAL if post - now <= _NEAR else _FAR_INTERVAL
        eve = post.date() - now.date() == timedelta(days=1) and now.hour >= _EVE_HOUR
        return _EVE_INTERVAL if eve else None

    def refresh_odds(self, now: datetime, race_ids: list[str]) -> None:
        """発売中のレースのオッズを 1 回取得する。``race_ids`` があればそのレースだけ。"""
        posts = post_times(self._engine, ahead(now.date())[:2])
        self.posts |= posts
        for race_id, post in posts.items():
            if self._interval(post, now) is not None and (not race_ids or race_id in race_ids):
                self._odds(race_id, now)


def ahead(today: date) -> list[str]:
    return [(today + timedelta(days=i)).isoformat() for i in range(_AHEAD_DAYS + 1)]


def _warm() -> None:
    from ai.edge.extra import extra_table  # 動き続ける側のメモリを増やさない
    from ai.edge.features import feature_table

    engine = make_engine(db_path())
    feature_table(engine)
    extra_table(engine)


def warm_features() -> None:
    """過去のレースから計算する特徴量を保存しておき、画面を開いたときに待たせない。

    計算に約 3GB のメモリを使うため、別のプロセスで行って解放する。標準入力は親が監視に使っている。
    引き継ぐと (multiprocessing は引き継ぐ) 子プロセスが起動の途中で止まるため、必ず切り離す。
    """
    code = "from jobs.jravan_raceday import _warm; _warm()"
    try:
        subprocess.run([sys.executable, "-c", code], stdin=subprocess.DEVNULL, timeout=_WARM_SECONDS, check=True)
    except (OSError, subprocess.SubprocessError) as e:  # 失敗しても、画面を開いたときに計算される
        log.warning("特徴量を先に計算できませんでした: %s", e)


class Publisher:
    """公開用の画面へ、別のプロセスで送る。送信に時間がかかっても、オッズの取得を遅らせない。

    止まった送信は打ち切られ (``jobs.publish --limit``)、すぐに次を始める。時間のかかる計算を
    繰り返し打ち切らないよう、上限は打ち切るたびに倍にし、終わったら戻す。
    """

    def __init__(self) -> None:
        self._process: subprocess.Popen | None = None
        self._at = datetime.min
        self._limit = _PUBLISH_SECONDS

    def tick(self, now: datetime, interval: timedelta) -> None:
        code = self._process.poll() if self._process is not None else 0
        if code is None:
            return
        if code == EXPIRED:
            self._limit = min(self._limit * 2, _MAX_PUBLISH_SECONDS)
        elif now - self._at < interval:
            return
        else:
            self._limit = _PUBLISH_SECONDS
        self._at = now
        # 標準入力は親が監視に使っているため渡さない
        self._process = subprocess.Popen(
            [sys.executable, "-m", "jobs.publish", "--recent", "--limit", str(self._limit)], stdin=subprocess.DEVNULL
        )


def work(dates: list[str], once: bool, race_ids: list[str] | None = None, resumed: bool = False) -> int:
    """``resumed`` は途中で落ちて起動し直したとき。初めの起動で済ませた準備を省き、オッズの取得をすぐに再開する。"""
    odds_engine = make_odds_engine()
    init_odds_db(odds_engine)
    runner = RaceDay(JVLink, make_engine(db_path()), odds_engine, make_jravan_engine(), dates)
    try:
        if not resumed:
            today = date.today()
            runner.catch_up(today)
            runner.refresh(sorted({*ahead(today), *dates}))
        if once:
            runner.refresh_odds(datetime.now(), race_ids or [])
        # 計算は約 3GB のメモリを使う。開催が無ければ、次の開催の前日の夜まで行わない
        upcoming = ahead(date.today())[1:2] if once else dates
        if not race_ids and not resumed and runner.has_races(upcoming):
            warm_features()
        if once:
            return 0
        publisher = Publisher()
        while not stop_flag.is_stopped():
            now = datetime.now()
            if not runner.tick(now):
                log.info("対象の開催は終わりました")
                break
            keep_awake(runner.active(now))
            publisher.tick(now, runner.publish_interval(now))
            time.sleep(_POLL_SECONDS)
    except JVLinkUnavailable as e:
        log.error("%s", e)
        return 1
    finally:
        keep_awake(False)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Keep race-day data up to date from JRA-VAN")
    parser.add_argument("--dates", default=date.today().isoformat(), help="対象の日付 (カンマ区切り)")
    parser.add_argument("--once", action="store_true", help="取り込みを 1 回だけ行って終わる")
    parser.add_argument("--races", help="--once でオッズを取得する race_id (カンマ区切り)")
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--resumed", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    configure_logging()
    if stop_flag.is_stopped():
        return 0
    dates = args.dates.split(",")
    if args.once:
        return work(dates, once=True, race_ids=args.races.split(",") if args.races else None)
    if not args.worker:
        log.info("対象 %s、書き込み先 %s、プロセス %d", args.dates, db_path(), os.getpid())
        return supervise("jobs.jravan_raceday", ["--dates", args.dates], again=("--resumed",))
    threading.Thread(target=_exit_with_parent, daemon=True).start()
    return work(dates, once=False, resumed=args.resumed)


def _exit_with_parent() -> None:
    sys.stdin.buffer.read()
    os._exit(0)


if __name__ == "__main__":
    sys.exit(main())
