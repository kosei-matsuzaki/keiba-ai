"""開催日の自動更新 (jobs/raceday) の予定と、最新オッズの回数制限。"""

from __future__ import annotations

import asyncio
import datetime as dt

import pytest

from jobs import raceday
from jobs.capture_odds import JST, DailyLimitReached

NOW = dt.datetime(2026, 12, 26, 9, 0, tzinfo=JST)


def at(hour: int, minute: int = 0) -> str:
    return NOW.replace(hour=hour, minute=minute).isoformat()


def test_schedule_orders_updates_and_skips_started_races():
    events = raceday.schedule({"started": at(8, 30), "late": at(9, 30), "later": at(11)}, NOW)
    got = [(e.race_id, e.offset, e.at.strftime("%H:%M")) for e in events]
    # 60 分前を過ぎている late は、すぐに 1 回だけ取り直す
    assert got == [
        ("late", 60, "09:00"), ("late", 12, "09:18"), ("late", 5, "09:25"),
        ("later", 60, "10:00"), ("later", 12, "10:48"), ("later", 5, "10:55"),
    ]


def test_schedule_runs_only_the_last_update_when_all_are_late():
    events = raceday.schedule({"r": at(9, 4)}, NOW)
    assert [(e.offset, e.at) for e in events] == [(12, NOW)]


@pytest.mark.parametrize("picks", [True, False])
def test_latest_odds_are_used_only_for_picks_and_stop_at_the_limit(monkeypatch, picks):
    calls = []

    async def limited(client, engine, cap):
        calls.append(cap.race_id)
        raise DailyLimitReached

    monkeypatch.setattr(raceday, "has_picks", lambda *a: picks)
    monkeypatch.setattr(raceday, "capture_one", limited)
    day = raceday.RaceDay(None, None, None)
    for race in ("a", "b"):
        asyncio.run(day.handle(raceday.Event(NOW, race, at(10), raceday.LATEST_OFFSET), "2026-12-26"))
    assert calls == (["a"] if picks else [])
