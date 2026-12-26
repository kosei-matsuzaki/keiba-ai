"""出馬表に表示する、締切後の複勝オッズ。

確定した単勝オッズは ``entries.odds_win`` にあるが、複勝は ``race_odds`` にしか無い。
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from db.odds_db import RaceOdds, decompress_odds


def final_place_odds(session: Session, race_id: str, post_time: str | None) -> dict[int, tuple[float, float]]:
    """``{馬番: (下限, 上限)}``。締切後のオッズが無ければ空。

    確定オッズが届くのは当日の夜の更新のため、それまでは発走時刻以降に発表された最終オッズを返す。
    """
    row = session.execute(
        select(RaceOdds.data, RaceOdds.is_confirmed, RaceOdds.official_datetime).where(
            RaceOdds.race_id == race_id, RaceOdds.bet_type == "複勝"
        )
    ).first()
    if row is None:
        return {}
    closed = post_time and row.official_datetime and row.official_datetime[:16] >= post_time[:16].replace("T", " ")
    if not (row.is_confirmed or closed):
        return {}
    return {int(no): (float(v[0]), float(v[1])) for no, v in decompress_odds(row.data).items() if v[0] and v[1]}
