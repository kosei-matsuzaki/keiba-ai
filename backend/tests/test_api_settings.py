"""Tests for /api/settings endpoints."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.deps import get_settings_store
from core.config import load_settings
from core.settings_store import SettingsStore


def test_get_settings_defaults(api_client: TestClient) -> None:
    data = api_client.get("/api/settings").json()
    assert data == {"rate_min_seconds": 3.0, "rate_max_seconds": 6.0, "night_min_seconds": 5.0}


def test_saved_interval_is_used_for_fetching(isolated_client: TestClient, tmp_path) -> None:
    """保存した取得間隔が、実際の取得で使われる。"""
    resp = isolated_client.put("/api/settings", json={"rate_min_seconds": 4.5})
    assert resp.status_code == 200
    assert resp.json()["rate_max_seconds"] == 6.0  # 送らなかった項目は変わらない
    assert load_settings().rate_min_seconds == 4.5


def test_env_var_wins_over_the_saved_interval(isolated_client: TestClient, monkeypatch) -> None:
    isolated_client.put("/api/settings", json={"rate_min_seconds": 4.5})
    monkeypatch.setenv("KEIBA_RATE_MIN_SECONDS", "5.5")
    assert load_settings().rate_min_seconds == 5.5


def test_interval_below_the_floor_is_rejected(api_client: TestClient) -> None:
    assert api_client.put("/api/settings", json={"rate_min_seconds": 0.5}).status_code == 422


def test_max_below_min_is_rejected(api_client: TestClient) -> None:
    assert api_client.put("/api/settings", json={"rate_min_seconds": 8.0}).status_code == 422


@pytest.fixture
def isolated_client(app_with_temp_db: FastAPI, tmp_path: Path, monkeypatch):
    """設定ファイルをテスト専用の場所に置く。ほかのテストの既定値を変えないため。"""
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path))
    store = SettingsStore(tmp_path / "settings.json")
    app_with_temp_db.dependency_overrides[get_settings_store] = lambda: store
    try:
        with TestClient(app_with_temp_db) as client:
            yield client
    finally:
        app_with_temp_db.dependency_overrides.pop(get_settings_store, None)
