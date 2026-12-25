"""JRA-VAN の蓄積系データを、受け取ったまま保存する ``data/jravan_raw.db``。

解析の誤りが後から見つかっても取得し直さずに済むよう、解析の前にファイルの単位で保存する。
容量が大きく書き込みも長いため、開催中に書き込む ``jravan.db`` とは分ける。
"""

from __future__ import annotations

import gzip
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import Engine, Integer, LargeBinary, String, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from core.paths import data_dir
from db.odds_db import make_odds_engine


class RawBase(DeclarativeBase):
    pass


class RawFile(RawBase):
    """JV-Link の 1 ファイル。"""

    __tablename__ = "raw_files"

    dataspec: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String, primary_key=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)  # 先頭のレコードの種別 (RA, SE, O1 など)
    n_records: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    fetched_at: Mapped[str] = mapped_column(String, nullable=False)


class RawPeriod(RawBase):
    """取得が終わった期間。再開したときに問い合わせを省く。"""

    __tablename__ = "raw_periods"

    dataspec: Mapped[str] = mapped_column(String, primary_key=True)
    fromtime: Mapped[str] = mapped_column(String, primary_key=True)
    done_at: Mapped[str] = mapped_column(String, nullable=False)


def jravan_raw_db_path() -> Path:
    return data_dir() / "jravan_raw.db"


def make_raw_engine(path: Path | None = None) -> Engine:
    engine = make_odds_engine(path or jravan_raw_db_path())
    RawBase.metadata.create_all(engine)
    return engine


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def save_file(session: Session, dataspec: str, name: str, records: list[bytes]) -> int:
    """保存した圧縮後のバイト数を返す。"""
    data = gzip.compress(b"".join(records), compresslevel=6)
    session.merge(
        RawFile(
            dataspec=dataspec,
            name=name,
            kind=records[0][:2].decode("ascii"),
            n_records=len(records),
            data=data,
            fetched_at=_now(),
        )
    )
    return len(data)


def saved_files(session: Session, dataspec: str) -> set[str]:
    return set(session.scalars(select(RawFile.name).where(RawFile.dataspec == dataspec)))


def mark_done(session: Session, dataspec: str, fromtime: str) -> None:
    session.merge(RawPeriod(dataspec=dataspec, fromtime=fromtime, done_at=_now()))


def done_periods(session: Session) -> set[tuple[str, str]]:
    return {(d, f) for d, f in session.execute(select(RawPeriod.dataspec, RawPeriod.fromtime))}


def iter_records(session: Session, dataspec: str, kind: str | None = None) -> Iterator[bytes]:
    """保存したレコードを、ファイル名の順に 1 件ずつ返す。"""
    stmt = select(RawFile.data).where(RawFile.dataspec == dataspec).order_by(RawFile.name)
    if kind is not None:
        stmt = stmt.where(RawFile.kind == kind)
    for data in session.scalars(stmt.execution_options(yield_per=20)):
        # レコードは CR LF で終わる。Shift_JIS の 2 バイト目に 0x0D・0x0A は現れない
        yield from gzip.decompress(data).splitlines(keepends=True)
