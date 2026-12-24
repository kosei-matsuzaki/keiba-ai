"""Async rate limiter that enforces a minimum delay between HTTP requests.

間隔はインスタンスごとではなくプロセス全体で空ける。画面の操作ごとに別のインスタンスを作るため、
開催日を探した直後の取り込みや、同時に走る 2 つのジョブでも間隔を保つにはこの形が必要になる。
"""

from __future__ import annotations

import asyncio
import random
import time
from datetime import datetime
from zoneinfo import ZoneInfo

from core.config import Settings

_JST = ZoneInfo("Asia/Tokyo")


def _is_night_jst() -> bool:
    """Return True during 22:00-05:00 JST (inclusive start, exclusive end)."""
    hour = datetime.now(_JST).hour
    return hour >= 22 or hour < 5


_last_slot = float("-inf")  # 最後に割り当てた時刻。プロセス内のすべての取得で共有する


class AsyncRateLimiter:
    """Enforces per-request delays with jitter and a night-time floor."""

    def __init__(self, settings: Settings) -> None:
        self._min = settings.rate_min_seconds
        self._max = settings.rate_max_seconds
        self._night_min = settings.night_min_seconds

    def _interval(self) -> float:
        base = self._min + random.random() * (self._max - self._min)
        return max(base, self._night_min) if _is_night_jst() else base

    async def acquire(self) -> None:
        """直前の取得から間隔が空くまで待つ。待つ前に時刻を確保し、並行する呼び出しとも重ならない。"""
        global _last_slot
        now = time.monotonic()
        slot = max(now, _last_slot + self._interval())
        _last_slot = slot
        if slot > now:
            await asyncio.sleep(slot - now)
