"""JRA-VAN の蓄積系データ (レース、成績、払戻、票数、オッズ、馬、血統、調教など) を一括で取得する。

受け取ったファイルを解析せず ``data/jravan_raw.db`` に保存する。途中で止めても、同じコマンドで続きから始まる。
既定では、通常データの提供期間である直近 1 年分を取得する。1986 年以降の全期間 (``--setup``) は、
**有料契約後だけ**使う (docs/jra-van-migration.md)。

``--setup`` の初回は、JV-Link がスタートキットの有無を尋ねる画面を開く。「持っていない」を選ぶ。
利用規約の確認画面が開くこともある。画面を操作できるように、ウィンドウを隠さずに実行する。
停止するには Ctrl-C を使う。``KEIBA_SCRAPER_STOP=1`` なら実行しない。

CLI:
    python -m jobs.fetch_jravan_history                      # 直近 1 年分
    python -m jobs.fetch_jravan_history --setup              # 1986 年以降の全期間。有料契約後のみ
    python -m jobs.fetch_jravan_history --specs RACE,DIFN    # 種別を指定する
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta

from sqlalchemy import Engine

from core.logging import configure_logging, get_logger
from core.power import keep_awake
from db.jravan_raw_db import done_periods, make_raw_engine, mark_done, save_file, saved_files
from db.odds_db import odds_session_scope
from scraper import stop_flag
from scraper.jvlink import JVLink, JVLinkError, JVLinkUnavailable

log = get_logger(__name__)

NORMAL, SETUP = 1, 4
FIRST_DAY = date(1986, 1, 1)
# 期間の終わりを指定できる種別は、1 か月ごとに分けて新しい月から取得する
MONTHLY = ("RACE", "BLDN", "SNPN", "SLOP", "WOOD", "YSCH", "MING")
# 指定できない種別は、全期間を 1 回で取得する
WHOLE = ("DIFN", "HOSN", "HOYU", "COMM")
SETUP_ONLY = {"MING", "COMM"}
_RETRIES = 5
_RETRY_SECONDS = 60.0
_HANG_SECONDS = 900.0  # 確認画面への操作を待つ時間を含む


def months(start: date, today: date) -> list[str]:
    """「開始-終了」の並び。新しい月が先。終了の時刻は含まれ、開始の時刻は含まれない。"""
    out = []
    first = today.replace(day=1)
    end = f"{today:%Y%m%d}000000"
    while first > start:
        out.append(f"{first:%Y%m%d}000000-{end}")
        end = f"{first:%Y%m%d}000000"
        first = (first - timedelta(days=1)).replace(day=1)
    out.append(f"{start:%Y%m%d}000000-{end}")
    return [p for p in out if p[:14] != p[15:]]


def plan(specs: tuple[str, ...], start: date, today: date, option: int) -> list[tuple[str, str]]:
    out = []
    for spec in specs:
        if option == NORMAL and spec in SETUP_ONLY:
            continue
        periods = months(start, today) if spec in MONTHLY else [f"{start:%Y%m%d}000000"]
        out += [(spec, p) for p in periods]
    return out


class _Heartbeat:
    """COM の呼び出しは外から中断できないので、応答が途絶えたらプロセスごと終了する。"""

    def __init__(self, seconds: float) -> None:
        self._seconds, self._last = seconds, time.monotonic()
        threading.Thread(target=self._watch, daemon=True).start()

    def beat(self) -> None:
        self._last = time.monotonic()

    def _watch(self) -> None:
        while time.monotonic() - self._last < self._seconds:
            time.sleep(5)
        log.error("JV-Link から %.0f 秒応答がないため終了します。確認画面が開いていないか確かめ、同じコマンドで再開してください", self._seconds)
        os._exit(3)


def fetch_period(
    link: JVLink, store: Engine, spec: str, period: str, option: int, beat: Callable[[], None], mark: bool = True
) -> tuple[int, int, bool]:
    """(保存したファイル数, 圧縮後のバイト数, 最後まで取得したか)。``mark`` なら、期間を取得済みとして記録する。"""
    with odds_session_scope(store) as s:
        saved = saved_files(s, spec)
    files = size = 0
    for name, records in link.fetch_files(spec, period, option, skip=saved.__contains__, progress=beat):
        with odds_session_scope(store) as s:
            size += save_file(s, spec, name, records)
        files += 1
        if stop_flag.is_stopped():
            return files, size, False
    if mark:
        with odds_session_scope(store) as s:
            mark_done(s, spec, f"{option}:{period}")
    return files, size, True


def run(
    connect: Callable[[], JVLink],
    store: Engine,
    todo: list[tuple[str, str]],
    option: int,
    *,
    beat: Callable[[], None] = lambda: None,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    """取得が終わった期間の数を返す。"""
    with odds_session_scope(store) as s:
        done = done_periods(s)
    todo = [(spec, p) for spec, p in todo if (spec, f"{option}:{p}") not in done]
    link, finished, total = None, 0, 0
    for i, (spec, period) in enumerate(todo, 1):
        for attempt in range(1, _RETRIES + 1):
            if stop_flag.is_stopped():
                return finished
            beat()
            try:
                link = link or connect()
                files, size, complete = fetch_period(link, store, spec, period, option, beat)
                break
            except JVLinkError as e:
                if not e.transient or attempt == _RETRIES:
                    raise
                log.warning("%s %s: %s。%.0f 秒後に続きから再開します", spec, period, e, _RETRY_SECONDS)
                link = None
                sleep(_RETRY_SECONDS)
        if not complete:
            return finished
        finished += 1
        total += size
        log.info("%d/%d %s %s: %d ファイル (累計 %.0f MB)", i, len(todo), spec, period, files, total / 1e6)
    return finished


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch stored race data from JRA-VAN")
    parser.add_argument("--setup", action="store_true", help="1986 年以降の全期間を取得する。有料契約後のみ")
    parser.add_argument("--specs", default=",".join(MONTHLY + WHOLE), help="データ種別 (カンマ区切り)")
    args = parser.parse_args()
    configure_logging()
    specs = tuple(args.specs.split(","))
    if unknown := set(specs) - {*MONTHLY, *WHOLE}:
        parser.error(f"対応していない種別です: {', '.join(sorted(unknown))}")
    today = date.today()
    option, start = (SETUP, FIRST_DAY) if args.setup else (NORMAL, today - timedelta(days=364))
    todo = plan(specs, start, today, option)
    keep_awake(True)
    try:
        n = run(JVLink, make_raw_engine(), todo, option, beat=_Heartbeat(_HANG_SECONDS).beat)
    except (JVLinkUnavailable, JVLinkError) as e:
        print(e, file=sys.stderr)
        return 1
    finally:
        keep_awake(False)
    log.info("%s 終了しました。%d 期間を取得", datetime.now().isoformat(timespec="minutes"), n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
