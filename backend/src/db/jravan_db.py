"""JRA-VAN のオッズを保存する ``data/jravan.db``。

netkeiba のデータとは分けて保存する。利用条件が異なり、解約時にこのファイルだけを扱えるようにする。
解析の誤りが後から見つかっても取得し直さずに済むよう、受け取ったレコードを変えずに圧縮して持つ。
"""

from __future__ import annotations

import gzip
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from itertools import batched
from pathlib import Path

from sqlalchemy import Engine, Integer, LargeBinary, String, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from core.paths import data_dir
from db.odds_db import make_odds_engine

_RUNNERS = 28  # レコードの枠の数


class JravanBase(DeclarativeBase):
    pass


class OddsSeries(JravanBase):
    """1 レース・1 種別分の時系列オッズ。"""

    __tablename__ = "odds_series"

    race_id: Mapped[str] = mapped_column(String, primary_key=True)
    dataspec: Mapped[str] = mapped_column(String, primary_key=True)
    # 発走時刻 (ISO 8601、+09:00 なし)。発走何分前の値かを求めるために使う
    post_time: Mapped[str] = mapped_column(String, nullable=False)
    n_records: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    fetched_at: Mapped[str] = mapped_column(String, nullable=False)


class OddsLive(JravanBase):
    """開催中に取得した、1 レース・1 時点・1 券種分の速報オッズ。"""

    __tablename__ = "odds_live"

    race_id: Mapped[str] = mapped_column(String, primary_key=True)
    fetched_at: Mapped[str] = mapped_column(String, primary_key=True)  # 日本時間 (+09:00 なし)
    kind: Mapped[str] = mapped_column(String, primary_key=True)  # O1〜O6
    post_time: Mapped[str] = mapped_column(String, nullable=False)  # 取得した時点での発走予定時刻
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


def jravan_db_path() -> Path:
    return data_dir() / "jravan.db"


def make_jravan_engine(path: Path | None = None) -> Engine:
    engine = make_odds_engine(path or jravan_db_path())
    JravanBase.metadata.create_all(engine)
    return engine


def save_series(
    session: Session, race_id: str, dataspec: str, post_time: datetime, records: list[bytes]
) -> None:
    # レコードは 0x0D 0x0A で終わる固定長なので、つなげても長さで切り分けられる
    session.merge(
        OddsSeries(
            race_id=race_id,
            dataspec=dataspec,
            post_time=post_time.isoformat(),
            n_records=len(records),
            data=gzip.compress(b"".join(records)),
            fetched_at=datetime.now(UTC).isoformat(timespec="seconds"),
        )
    )


def save_live(
    session: Session, race_id: str, post_time: datetime, fetched_at: datetime, records: list[bytes]
) -> None:
    for record in records:
        session.add(
            OddsLive(
                race_id=race_id,
                fetched_at=fetched_at.isoformat(timespec="seconds"),
                kind=record[:2].decode("ascii"),
                post_time=post_time.isoformat(),
                data=gzip.compress(record),
            )
        )


_LIVE = ":live"  # 開催中に取得した分の印。確定後に取り直す時系列オッズと区別する


def save_live_series(session: Session, race_id: str, dataspec: str, post_time: datetime, records: list[bytes]) -> None:
    """開催中に取得した時系列オッズ。途中までの値なので、検証に使う分とは別に持つ。"""
    save_series(session, race_id, dataspec + _LIVE, post_time, records)


def live_series(session: Session, race_id: str, dataspec: str) -> list[bytes]:
    """``save_live_series`` で保存したレコード。無ければ空。"""
    return series_records(session, race_id, dataspec + _LIVE)


def series_records(session: Session, race_id: str, dataspec: str) -> list[bytes]:
    row = session.get(OddsSeries, (race_id, dataspec))
    if row is None or not row.n_records:
        return []
    raw = gzip.decompress(row.data)
    size = len(raw) // row.n_records
    return [raw[i : i + size] for i in range(0, len(raw), size)]


def saved_races(session: Session, dataspec: str) -> set[str]:
    return set(session.scalars(select(OddsSeries.race_id).where(OddsSeries.dataspec == dataspec)))


def iter_series(session: Session, dataspec: str, since: str = "") -> Iterator[tuple[str, datetime, list[bytes]]]:
    """``race_id`` が ``since`` 以降の時系列オッズ。読み取りを分け、書き込む側 (オッズの取得) を待たせない。"""
    ids = session.scalars(
        select(OddsSeries.race_id).where(OddsSeries.dataspec == dataspec, OddsSeries.race_id >= since)
    ).all()
    for chunk in batched(sorted(ids), 200):
        stmt = select(OddsSeries.race_id, OddsSeries.post_time, OddsSeries.n_records, OddsSeries.data).where(
            OddsSeries.dataspec == dataspec, OddsSeries.race_id.in_(chunk)
        )
        for race_id, post_time, n_records, data in sorted(session.execute(stmt).all()):
            raw = gzip.decompress(data)
            size = len(raw) // n_records if n_records else 1
            records = [raw[i : i + size] for i in range(0, len(raw), size)]
            yield race_id, datetime.fromisoformat(post_time), records


# ── レコードの解析 (JV-Data 仕様書「オッズ1（単複枠）」) ───────────────────────


@dataclass(frozen=True)
class WinPlaceOdds:
    """馬番ごとの (単勝, 複勝の下限, 複勝の上限)。オッズが付いていない馬は含まない。"""

    announced_at: datetime
    odds: dict[int, tuple[float, float, float]]


def announced_at(record: bytes, race_date: datetime) -> datetime | None:
    """オッズの発表時刻。確定オッズなど、時刻が付いていないレコードは None。

    レコードには月日までしか無いので、年は開催日から補う (年始の開催は前年末の値を含みうる)。
    """
    stamp = record[27:35].decode("ascii", "replace")
    if not stamp.isdigit() or stamp == "0" * 8:
        return None
    month, day, hour, minute = (int(stamp[i : i + 2]) for i in range(0, 8, 2))
    year = race_date.year - ((month, day) > (race_date.month, race_date.day))
    try:
        return datetime(year, month, day, hour, minute)
    except ValueError:
        return None


def _odds(raw: bytes) -> float:
    """10 倍した整数。発売前取消 (``----``)・発売後取消 (``****``)・無投票 (``0000``) は NaN。"""
    return int(raw) / 10 if raw.isdigit() and int(raw) > 0 else float("nan")


def parse_win_place(record: bytes, race_date: datetime) -> WinPlaceOdds | None:
    at = announced_at(record, race_date)
    if record[:2] != b"O1" or at is None:
        return None
    odds = {}
    for i in range(_RUNNERS):
        win = record[43 + 8 * i : 51 + 8 * i]
        place = record[267 + 12 * i : 279 + 12 * i]
        value = _odds(win[2:6])
        if win[:2].isdigit() and value == value:
            low, high = (_odds(place[2:6]), _odds(place[6:10])) if place[:2] == win[:2] else (float("nan"),) * 2
            odds[int(win[:2])] = (value, low, high)
    return WinPlaceOdds(at, odds)
