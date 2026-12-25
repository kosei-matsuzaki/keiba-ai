"""取得間隔の読み込み。環境変数、data/settings.json、既定値の順に優先する。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from core.config import load_settings


@pytest.fixture
def save(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path))
    for key in ("RATE_MIN", "RATE_MAX", "NIGHT_MIN"):
        monkeypatch.delenv(f"KEIBA_{key}_SECONDS", raising=False)
    return lambda **values: (tmp_path / "settings.json").write_text(json.dumps(values), "utf-8")


def test_defaults(save) -> None:
    s = load_settings()
    assert (s.rate_min_seconds, s.rate_max_seconds, s.night_min_seconds) == (3.0, 6.0, 5.0)


def test_file_is_used_and_env_var_wins(save, monkeypatch: pytest.MonkeyPatch) -> None:
    save(rate_min_seconds=4.5)
    assert load_settings().rate_min_seconds == 4.5
    monkeypatch.setenv("KEIBA_RATE_MIN_SECONDS", "5.5")
    assert load_settings().rate_min_seconds == 5.5


def test_interval_never_goes_below_the_floor(save, monkeypatch: pytest.MonkeyPatch) -> None:
    save(rate_min_seconds=0.5)
    monkeypatch.setenv("KEIBA_NIGHT_MIN_SECONDS", "1")
    s = load_settings()
    assert (s.rate_min_seconds, s.night_min_seconds) == (3.0, 3.0)
