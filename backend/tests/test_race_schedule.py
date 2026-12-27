"""開催日程 (GET /api/races/schedule)。"""

from __future__ import annotations

import datetime

from sqlalchemy.orm import Session

from db.jravan_raw_db import make_raw_engine, save_file
from db.jravan_records import parse_schedule
from services import race_schedule

TODAY = datetime.date(2026, 12, 28)


def ys(day: str, course: str, *races: tuple[str, str], made: str = "20261225", division: str = "1") -> bytes:
    r = bytearray(b" " * 380 + b"\r\n")
    r[:26] = f"YS{division}{made}{day}{course}01014".encode().ljust(26)
    for i, (name, grade) in enumerate(races):
        at = 26 + 118 * i
        r[at + 4 : at + 64] = name.encode("cp932").ljust(60)
        r[at + 105 : at + 106] = grade.encode()
    return bytes(r)


def save(*files: tuple[str, list[bytes]]) -> None:
    engine = make_raw_engine()
    with Session(engine) as s:
        for name, records in files:
            save_file(s, "YSCH", name, records)
        s.commit()
    engine.dispose()


def test_days_ahead_with_graded_races(app_with_temp_db, api_client):
    save(
        ("YSNW2026.jvd", [ys("20261227", "06", ("有馬記念", "A"))]),
        ("YSNW2027.jvd", [
            ys("20270105", "06"),
            ys("20270104", "06", ("日刊スポーツ賞中山金杯", "C")),
            ys("20270104", "08", ("スポニチ賞京都金杯", "B")),
        ]),
    )  # fmt: skip
    assert [d["date"] for d in race_schedule.upcoming_days(TODAY)] == ["2027-01-04", "2027-01-05"]
    day = race_schedule.upcoming_days(TODAY)[0]
    assert day["courses"] == ["中山", "京都"]
    assert [(g["name"], g["grade"], g["course"]) for g in day["graded"]] == [
        ("スポニチ賞京都金杯", "GII", "京都"), ("日刊スポーツ賞中山金杯", "GIII", "中山"),
    ]  # fmt: skip
    assert api_client.get("/api/races/schedule").status_code == 200


def test_newer_record_wins_and_cancelled_meeting_is_dropped(app_with_temp_db):
    save(
        ("a.jvd", [ys("20270104", "06", made="20261226", division="9"), ys("20270105", "06", ("新", "A"), made="20261226")]),
        ("b.jvd", [ys("20270104", "06"), ys("20270105", "06", ("旧", "A"))]),
    )
    days = race_schedule.upcoming_days(TODAY)
    assert [(d["date"], d["graded"][0]["name"]) for d in days] == [("2027-01-05", "新")]


def test_no_data(app_with_temp_db, api_client):
    assert api_client.get("/api/races/schedule").json() == {"days": []}


def test_jump_race_and_local_course():
    assert parse_schedule(ys("20270417", "06", ("中山グランドジャンプ", "F")))["graded"][0]["grade"] == "JGI"
    assert parse_schedule(ys("20270104", "44")) is None
