"""取得の設定。環境変数、data/settings.json、既定値の順に優先する。"""

from __future__ import annotations

import os
from dataclasses import dataclass

from core.settings_store import SettingsStore

_DEFAULT_UA = "Mozilla/5.0 (compatible; keiba-ai-research/0.1; personal research only)"
_MIN_SECONDS = 3.0  # netkeiba に負荷をかけないための下限。これより短い指定は無視する


@dataclass(frozen=True)
class Settings:
    user_agent: str = _DEFAULT_UA
    rate_min_seconds: float = 3.0
    rate_max_seconds: float = 6.0
    night_min_seconds: float = 5.0


def load_settings() -> Settings:
    saved = SettingsStore().load()

    def seconds(key: str) -> float:
        return max(_MIN_SECONDS, float(os.getenv(f"KEIBA_{key.upper()}") or saved[key]))

    return Settings(
        user_agent=os.getenv("KEIBA_USER_AGENT") or _DEFAULT_UA,
        rate_min_seconds=seconds("rate_min_seconds"),
        rate_max_seconds=seconds("rate_max_seconds"),
        night_min_seconds=seconds("night_min_seconds"),
    )
