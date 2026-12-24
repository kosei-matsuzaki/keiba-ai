"""Tests for /api/scraper endpoints."""

from __future__ import annotations

from unittest.mock import patch

from fastapi.testclient import TestClient

from scraper import stop_flag


def test_scraper_status_defaults(api_client: TestClient) -> None:
    stop_flag.clear_stopped()
    resp = api_client.get("/api/scraper/status")
    assert resp.status_code == 200
    data = resp.json()
    assert data["stopped"] is False
    assert data["last_fetched_date"] is None
    assert data["current_job_id"] is None


def test_scraper_stop(api_client: TestClient) -> None:
    stop_flag.clear_stopped()
    resp = api_client.post("/api/scraper/stop")
    assert resp.status_code == 200
    assert stop_flag.is_stopped() is True
    # Cleanup for subsequent tests
    stop_flag.clear_stopped()


def test_scraper_status_after_stop(api_client: TestClient) -> None:
    stop_flag.clear_stopped()
    api_client.post("/api/scraper/stop")
    resp = api_client.get("/api/scraper/status")
    assert resp.status_code == 200
    assert resp.json()["stopped"] is True
    stop_flag.clear_stopped()


def test_scraper_resume_clears_the_stop_flag(api_client: TestClient) -> None:
    api_client.post("/api/scraper/stop")
    assert api_client.post("/api/scraper/resume").json() == {"ok": True}
    assert api_client.get("/api/scraper/status").json()["stopped"] is False


def test_discovery_respects_the_stop_flag(api_client: TestClient) -> None:
    api_client.post("/api/scraper/stop")
    with (
        patch("scraper.discovery.RobotsCache.is_allowed", return_value=True),
        patch("httpx.AsyncClient.get") as get,
    ):
        resp = api_client.get("/api/scraper/discover_today_race_ids")
    assert resp.status_code == 502
    get.assert_not_called()


def test_scraper_run_returns_job_accepted(api_client: TestClient) -> None:
    """POST /api/scraper/run should accept the job immediately.

    The actual HTTP fetch is never triggered because we don't await the task.
    TestClient uses anyio in its event loop; asyncio.create_task will schedule
    but tests exit before it runs — so no real network call happens.
    """
    stop_flag.clear_stopped()

    # Patch the ingest coroutine so nothing touches the network
    async def _noop(*args, **kwargs) -> dict:
        return {"fetched": 0, "skipped": 0, "errors": 0}

    with patch("jobs.ingest.run_ingest", new=_noop):
        resp = api_client.post(
            "/api/scraper/run",
            json={"date": "2025-01-01", "limit": 1},
        )
    assert resp.status_code == 200
    data = resp.json()
    assert "job_id" in data
    assert data["status"] == "running"
