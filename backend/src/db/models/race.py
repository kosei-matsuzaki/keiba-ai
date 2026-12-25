"""Race ORM model — one row per race event."""

from __future__ import annotations

from sqlalchemy import ColumnElement, Integer, String, and_, func, not_
from sqlalchemy.orm import InstrumentedAttribute, Mapped, mapped_column

from core.tracks import LOCAL_CODE_MAX, LOCAL_CODE_MIN
from db.base import Base


class Race(Base):
    __tablename__ = "races"

    # race_id is TEXT (structured identifier like "202406010101"); not an integer.
    race_id: Mapped[str] = mapped_column(String, primary_key=True)
    date: Mapped[str] = mapped_column(String, nullable=False, index=True)
    course: Mapped[str] = mapped_column(String, nullable=False)
    surface: Mapped[str] = mapped_column(String, nullable=False)
    distance: Mapped[int] = mapped_column(Integer, nullable=False)
    weather: Mapped[str | None] = mapped_column(String)
    track_condition: Mapped[str | None] = mapped_column(String)
    race_class: Mapped[str | None] = mapped_column(String)
    n_runners: Mapped[int | None] = mapped_column(Integer)
    payout_win: Mapped[int | None] = mapped_column(Integer)
    payout_place: Mapped[str | None] = mapped_column(String)  # JSON string
    name: Mapped[str | None] = mapped_column(String, nullable=True)
    # 発走時刻 (ISO 8601、+09:00)。出馬表から取るので、結果だけを取り込んだ過去のレースは NULL。
    post_time: Mapped[str | None] = mapped_column(String)


def is_central_race(race_id: InstrumentedAttribute[str] | None = None) -> ColumnElement[bool]:
    """中央のレースに絞る SQL 条件。``race_id`` は対象の列で、省略すると ``Race.race_id``。

    `races` には地方の交流重賞も入っている (馬の過去走に使うため)。**レースを対象として
    選ぶクエリと、騎手・調教師・血統の集計には必ずこの条件を付ける。** 付けないと、
    学習・評価・画面に地方のレースが混ざり、エラーは出ない。
    付けないのは、馬の過去走を読むクエリだけである。
    """
    column = Race.race_id if race_id is None else race_id
    code = func.substr(column, 5, 2)
    return not_(
        and_(
            func.length(column) == 12,
            code >= LOCAL_CODE_MIN,
            code <= LOCAL_CODE_MAX,
        )
    )
