"""``KEIBA_DB_DIR`` で JRA-VAN のデータベースを使っているときに、netkeiba の取得と公開用への送信をしないこと。"""

from __future__ import annotations

import subprocess

import httpx
import pytest

from api.routers import scraper as router
from core.paths import db_path, jravan_dir, uses_jravan
from db.models.race import Race
from db.session import make_engine, session_scope
from jobs import publish
from scraper.netkeiba import NetkeibaClient


@pytest.fixture()
def jravan_mode(tmp_path, monkeypatch):
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))  # conftest の app と同じ場所
    assert not uses_jravan()
    monkeypatch.setenv("KEIBA_DB_DIR", str(jravan_dir()))
    assert uses_jravan()


def test_jravan_database_is_the_default_once_built(tmp_path, monkeypatch):
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("KEIBA_DB_DIR", raising=False)
    assert db_path() == tmp_path / "keiba.db"
    jravan_dir().mkdir()
    (jravan_dir() / "keiba.db").touch()
    assert db_path() == tmp_path / "jravan/keiba.db" and uses_jravan()
    with pytest.raises(RuntimeError, match="netkeiba"):
        NetkeibaClient(None, None, None, None)
    monkeypatch.setenv("KEIBA_DB_DIR", str(tmp_path))
    assert db_path() == tmp_path / "keiba.db" and not uses_jravan()


@pytest.mark.parametrize(
    ("path", "body", "args"),
    [
        ("run", {"date": "2026-12-20"}, []),
        ("run_results", {"days": 1}, []),
        ("run_shutuba", {"race_ids": ["202606050811"]}, ["--races", "202606050811"]),
    ],
)
def test_buttons_refresh_from_jravan(jravan_mode, api_client, monkeypatch, path, body, args):
    calls = []
    monkeypatch.setattr(router.subprocess, "run", lambda cmd, **_: calls.append(cmd) or subprocess.CompletedProcess(cmd, 1))
    job = api_client.post(f"/api/scraper/{path}", json=body).json()["job_id"]
    for _ in range(100):
        info = api_client.get(f"/api/jobs/{job}").json()
        if info["status"] != "running":
            break
    assert [c[1:] for c in calls] == [["-m", "jobs.jravan_raceday", "--once", *args]]
    assert info["status"] == "failed" and "終了コード 1" in info["error"]


def test_race_list_comes_from_the_database(jravan_mode, api_client):
    with session_scope(make_engine(db_path())) as s:
        s.add(Race(race_id="202606050811", date="2026-12-20", course="中山", surface="芝", distance=2500))
    res = api_client.get("/api/scraper/discover_today_race_ids", params={"date": "2026-12-20"})
    assert res.json()["race_ids"] == ["202606050811"]
    assert api_client.get("/api/scraper/discover_this_weekend_race_ids").status_code == 410


@pytest.mark.parametrize(
    ("changes", "sent"),
    [({"viewer": False, "items": []}, True), ({"viewer": True, "items": []}, False), ({"items": []}, False)],
)
def test_public_site_is_updated_only_when_nobody_else_can_see_it(jravan_mode, tmp_path, monkeypatch, changes, sent):
    (tmp_path / "data/jravan").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data/publish.json").write_text('{"url": "https://example.com", "token": "x"}', encoding="utf-8")
    posts = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.method == "GET":
            return httpx.Response(200, json=changes)
        posts.append(req.url.path)
        return httpx.Response(200, json={})

    client = httpx.Client
    monkeypatch.setattr(publish.httpx, "Client", lambda **kw: client(**kw, transport=httpx.MockTransport(handler)))
    assert (publish.publish(recent=True) is not None) == sent
    assert bool(posts) == sent
