"""``data/jravan_raw.db`` から、予想と画面が読む ``keiba.db`` と ``odds.db`` を作る。

出力先は ``data/jravan/``。何度実行しても同じ結果になり、追加で取得した分も同じコマンドで反映できる。
netkeiba から作った ``data/keiba.db`` は変更しない。購入記録とシミュレーションの履歴は、
``--copy-user-data`` で写す。

CLI:
    python -m jobs.build_jravan_db                       # 取得済みの全期間
    python -m jobs.build_jravan_db --since 2015          # 指定した年以降のレースだけ
    python -m jobs.build_jravan_db --until 2014          # 指定した年までのレースだけ
    python -m jobs.build_jravan_db --kinds O6            # 種別を指定する
    python -m jobs.build_jravan_db --extra               # 調教・血統・ラップなどの extra.db だけを作る
    python -m jobs.build_jravan_db --copy-user-data      # 購入記録などを netkeiba 版の keiba.db から写すだけ
"""

from __future__ import annotations

import argparse
import gzip
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config

from core.logging import configure_logging, get_logger
from core.paths import data_dir, jravan_dir
from db import jravan_extra
from db.jravan_import import import_kind, odds_rows, write_odds
from db.jravan_raw_db import jravan_raw_db_path
from db.odds_db import init_odds_db, make_odds_engine
from db.session import make_engine

log = get_logger(__name__)

ROW_KINDS = ("RA", "SE", "HR", "UM", "KS", "CH")  # SE と HR は RA のあと
ODDS_KINDS = ("O1", "O2", "O3", "O4", "O5", "O6")
_YEAR = re.compile(r"^..[A-Z]{2}(\d{4})")
_USER_TABLES = ("bet_records", "model_runs", "simulation_runs")


def _upgrade(db: Path) -> None:
    root = Path(__file__).resolve().parents[2]
    config = Config()  # alembic.ini を渡すと、ログの設定が置き換わる
    config.set_main_option("script_location", str(root / "migrations"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{db}")
    command.upgrade(config, "head")


def migrate(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    _upgrade(out / "keiba.db")


def file_names(raw: Path, kind: str, since: int = 0, until: int = 9999, after: str = "") -> list[str]:
    """対象のファイル名を、作成された順に返す。同じレースや馬の情報は、後のもので上書きする。

    ``after`` は取得した時刻 (UTC) の下限。
    """
    con = sqlite3.connect(f"file:{raw}?mode=ro", uri=True, timeout=60)
    try:
        rows = con.execute("SELECT DISTINCT name FROM raw_files WHERE kind = ? AND fetched_at >= ?", (kind, after))
        names = [n for (n,) in rows]
    finally:
        con.close()
    names.sort(key=lambda n: (n[-18:-4], n))  # 名前の末尾 14 桁が作成日時
    if kind not in ("RA", "SE", "HR", *ODDS_KINDS):
        return names
    return [n for n in names if (m := _YEAR.match(n)) is None or since <= int(m[1]) <= until]


def read_records(raw: Path, names: list[str]) -> Iterator[bytes]:
    con = sqlite3.connect(f"file:{raw}?mode=ro", uri=True, timeout=60)
    try:
        for name in names:
            # 読み終えてから返す。カーソルを開いたままにすると、並行する取得が書き込めない
            for (data,) in con.execute("SELECT data FROM raw_files WHERE name = ?", (name,)).fetchall():
                yield from gzip.decompress(data).splitlines(keepends=True)
    finally:
        con.close()


def _convert_odds(raw: Path, name: str) -> list[dict]:
    return odds_rows(read_records(raw, [name]), datetime.now(UTC).isoformat(timespec="seconds"))


def copy_user_data(source: Path, target: Path) -> dict[str, int]:
    """購入記録などを写す。写し先に既にある行は変えない。"""
    counts = {}
    con = sqlite3.connect(f"file:{target}", uri=True, timeout=60)  # uri=True でないと ATTACH が読み取り専用にならない
    try:
        con.execute("ATTACH DATABASE ? AS src", (f"file:{source}?mode=ro",))
        with con:
            for table in _USER_TABLES:
                where = " WHERE race_id IN (SELECT race_id FROM races)" if table == "bet_records" else ""
                cur = con.execute(f"INSERT OR IGNORE INTO {table} SELECT * FROM src.{table}{where}")
                counts[table] = cur.rowcount
    finally:
        con.close()
    return counts


def build(
    raw: Path, out: Path, kinds: tuple[str, ...], since: int, workers: int, until: int = 9999, after: str = ""
) -> None:
    engine, odds_engine = make_engine(out / "keiba.db"), make_odds_engine(out / "odds.db")
    init_odds_db(odds_engine)
    try:
        for kind in (k for k in ROW_KINDS if k in kinds):
            start, names = time.monotonic(), file_names(raw, kind, since, until, after)
            n = import_kind(engine, odds_engine, kind, read_records(raw, names))
            log.info("%s: %d ファイル、%d 件 (%.0f 秒)", kind, len(names), n, time.monotonic() - start)
        todo = [(k, n) for k in ODDS_KINDS if k in kinds for n in file_names(raw, k, since, until, after)]
        start, rows = time.monotonic(), 0
        with ProcessPoolExecutor(workers) as pool:
            # 結果を溜めないように、少しずつ渡す
            for i in range(0, len(todo), 24):
                jobs = [pool.submit(_convert_odds, raw, n) for _, n in todo[i : i + 24]]
                for job in as_completed(jobs):
                    write_odds(odds_engine, converted := job.result())
                    rows += len(converted)
                log.info("オッズ: %d/%d ファイル、%d 件 (%.0f 秒)", min(i + 24, len(todo)), len(todo), rows, time.monotonic() - start)
        with engine.begin() as con:
            con.exec_driver_sql("ANALYZE")  # 無いと、日付で絞る問い合わせが出走記録を全件読む
    finally:
        engine.dispose()
        odds_engine.dispose()


def build_extra(raw: Path, out: Path, kinds: tuple[str, ...], after: str = "") -> None:
    """予想と画面がまだ使っていない情報を ``extra.db`` に展開する。"""
    con = jravan_extra.connect(out / "extra.db")
    try:
        for kind in kinds:
            start, names = time.monotonic(), file_names(raw, kind, after=after)
            n = jravan_extra.store(con, read_records(raw, names))
            log.info("%s: %d ファイル、%d 行 (%.0f 秒)", kind, len(names), n, time.monotonic() - start)
        jravan_extra.create_indexes(con)
    finally:
        con.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Build keiba.db and odds.db from JRA-VAN records")
    parser.add_argument("--since", type=int, default=1986, help="この年以降のレースだけを対象にする")
    parser.add_argument("--until", type=int, default=9999, help="この年までのレースだけを対象にする")
    parser.add_argument("--kinds", help="レコードの種別 (カンマ区切り)。省略すると全種別")
    parser.add_argument("--extra", action="store_true", help="調教・血統・ラップなどの extra.db だけを作る")
    parser.add_argument("--copy-user-data", action="store_true", help="購入記録とシミュレーションの履歴を写すだけ")
    parser.add_argument("--workers", type=int, default=min(4, max(1, (os.cpu_count() or 2) // 2)))
    args = parser.parse_args()
    configure_logging()
    kinds = tuple(args.kinds.split(",")) if args.kinds else None
    migrate(jravan_dir())
    if args.extra:
        build_extra(jravan_raw_db_path(), jravan_dir(), kinds or tuple(jravan_extra.PARSERS))
        return 0
    if args.copy_user_data:
        log.info("写した件数: %s", copy_user_data(data_dir() / "keiba.db", jravan_dir() / "keiba.db"))
        return 0
    build(jravan_raw_db_path(), jravan_dir(), kinds or ROW_KINDS + ODDS_KINDS, args.since, args.workers, args.until)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
