"""今日以降の開催日程。JRA-VAN の開催スケジュール (YS) を、保存したファイルから読む。"""

from __future__ import annotations

import datetime

from sqlalchemy.orm import Session

from db.jravan_raw_db import iter_records, jravan_raw_db_path, make_raw_engine
from db.jravan_records import created, parse_schedule, race_date

_DAYS = 12  # 返す開催日の数
_GRADES = ("GI", "JGI", "GII", "JGII", "GIII", "JGIII")


def upcoming_days(today: datetime.date) -> list[dict]:
    """開催日の古い順。JRA-VAN のデータが無ければ空。"""
    if not jravan_raw_db_path().exists():
        return []
    latest: dict[bytes, bytes] = {}  # 同じ日の同じ場は、新しく作られたレコードを使う
    engine = make_raw_engine()
    try:
        with Session(engine) as s:
            for r in iter_records(s, "YSCH"):  # 年に 1 ファイルで、合わせて 200KB ほど
                key = r[11:21]
                if race_date(r) >= today.isoformat() and (key not in latest or created(r) >= created(latest[key])):
                    latest[key] = r
    finally:
        engine.dispose()
    days: dict[str, dict] = {}
    for _, r in sorted(latest.items()):
        meeting = parse_schedule(r)
        if meeting is None:
            continue
        day = days.setdefault(meeting["date"], {"date": meeting["date"], "courses": [], "graded": []})
        day["courses"].append(meeting["course"])
        day["graded"] += [{**g, "course": meeting["course"]} for g in meeting["graded"]]
    for day in days.values():
        day["graded"].sort(key=lambda g: _GRADES.index(g["grade"]))
    return list(days.values())[:_DAYS]
