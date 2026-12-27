"""予想と購入記録を、公開用の画面 (cloud/) と同期する。

画面が読む API の応答を作って送り、公開側で付けた購入記録を取り込む。送るのは前回から
変わった分だけである。接続先は ``data/publish.json`` に ``{"url": ..., "token": ...}`` で書く。
設置の手順は docs/cloud.md を参照。

CLI:
    python -m jobs.publish              # 直近の開催日と今後の開催日。過去のレースの送信を始めていれば、その続きも送る
    python -m jobs.publish --archive    # 過去のレースの送信を始める。1 回に送るのは約 3 万行まで
    python -m jobs.publish --recent     # 過去のレースは送らない (開催中の更新用)。--limit で、打ち切るまでの秒数を指定する
    python -m jobs.publish --dry-run    # 送らずに、件数と大きさだけを表示する
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import sys
import threading
from collections.abc import Callable
from urllib.parse import urlencode

import httpx
from sqlalchemy import Engine, select

import scraper  # noqa: F401  TLS の回避策を適用する (core/tls.py)
from core.dates import today_jst
from core.logging import configure_logging, get_logger
from core.paths import data_dir, db_path, uses_jravan
from db.models.entry import Entry
from db.models.race import Race, is_central_race
from db.session import make_engine, session_scope
from jobs.publish_archive import pack, sync_archive
from services.cloud_sync import apply_changes, bet_rows, changed

log = get_logger(__name__)

PAST_DAYS = 4  # 送る直近の開催日の数
AHEAD_DAYS = 7
EXAMPLE_RACE = "202609050407"  # frontend/src/components/EdgeExplainer.tsx の計算の例
_CHUNK_BYTES = 900_000  # D1 の 1 つの値の上限 (2MB) に余裕を持たせる
_BET_CHUNK = 2_000
_PACKED = {"edge/simulation"}  # そのままでは D1 の上限を超えるため、過去のレースと同じ表に圧縮して入れる
EXPIRED = 3  # 打ち切ったときの終了コード

Fetch = Callable[[str], dict | None]


def config() -> dict | None:
    path = data_dir() / "publish.json"
    if not path.exists():
        return None
    conf = json.loads(path.read_text(encoding="utf-8"))
    url = conf["url"].rstrip("/")
    if not url.startswith(("https://", "http://127.0.0.1", "http://localhost")):
        raise ValueError("publish.json の url は https:// で始まる必要があります")
    return {"url": url, "token": conf["token"]}


def _month_ranges(today: datetime.date) -> list[tuple[str, str]]:
    """前月・今月・翌月の初日と末日 (カレンダーが読む期間)。"""
    out = []
    for shift in (-1, 0, 1):
        y, m = divmod(today.year * 12 + today.month - 1 + shift, 12)
        first = datetime.date(y, m + 1, 1)
        last = (first + datetime.timedelta(days=32)).replace(day=1) - datetime.timedelta(days=1)
        out.append((first.isoformat(), last.isoformat()))
    return out


def race_days(engine: Engine, today: datetime.date) -> list[str]:
    until = (today + datetime.timedelta(days=AHEAD_DAYS)).isoformat()
    with session_scope(engine) as s:
        days = s.scalars(
            select(Race.date).where(is_central_race(), Race.date <= until).distinct()
            .order_by(Race.date.desc()).limit(PAST_DAYS + AHEAD_DAYS)
        ).all()
    ahead = [d for d in days if d >= today.isoformat()]
    return ahead + [d for d in days if d < today.isoformat()][:PAST_DAYS]


def build_snapshots(fetch: Fetch, engine: Engine, today: datetime.date) -> dict[str, dict]:
    """``{API のパス: 応答}``。取得できなかったパスは含めない。"""
    out: dict[str, dict] = {}

    def add(path: str, **query: str | int) -> dict | None:
        key = f"{path}?{urlencode(sorted(query.items()))}" if query else path
        body = fetch(key)
        if body is not None:
            out[key] = body
        return body

    add("races/upcoming", days=AHEAD_DAYS)
    for path in (
        "races/schedule", "races/this_weekend", "races/coverage", "edge/report", "edge/simulation", f"edge/races/{EXAMPLE_RACE}",
    ):
        add(path)
    for first, last in _month_ranges(today):
        add("races/calendar", **{"from": first, "to": last})
    for day in race_days(engine, today):
        races = (add("races/by_date", date=day) or {}).get("races", [])
        for edge in (add(f"edge/days/{day}") or {}).get("races", []):
            out[f"edge/races/{edge['race_id']}"] = edge
        for race in races:
            add(f"races/{race['race_id']}")
        if day >= today.isoformat():
            with session_scope(engine) as s:
                horses = s.scalars(
                    select(Entry.horse_id).where(Entry.race_id.in_([r["race_id"] for r in races])).distinct()
                ).all()
            for horse in horses:
                add(f"horses/{horse}/history", before=day, limit=5)
    return out


def _chunks(items: dict[str, dict]) -> list[list[dict]]:
    chunks: list[list[dict]] = [[]]
    size = 0
    for path, body in items.items():
        text = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
        n = len(text.encode())
        if chunks[-1] and size + n > _CHUNK_BYTES:
            chunks.append([])
            size = 0
        chunks[-1].append({"path": path, "body": text})
        size += n
    return [c for c in chunks if c]


class ViewerEnabled(Exception):
    """公開用の画面を契約者以外も閲覧できるため、JRA-VAN のデータを送れない。"""


def sync(client: httpx.Client, engine: Engine, snapshots: dict[str, dict], state: dict) -> dict[str, int]:
    """公開側の変更を取り込んでから、変わった分だけを送る。``state`` は送信済みの記録で、書き換える。"""

    def call(method: str, path: str, **kw) -> dict:
        res = client.request(method, path, **kw)
        res.raise_for_status()
        return res.json()

    changes = call("GET", "/sync/changes")
    # JRA-VAN のデータを閲覧できるのは契約者本人だけ (docs/jra-van-migration.md)。
    # 閲覧用パスワードが無いと確かめられないとき (以前の Worker など) も送らない
    if uses_jravan() and changes.get("viewer") is not False:
        raise ViewerEnabled
    items = changes["items"]
    with session_scope(engine) as s:
        applied = apply_changes(s, items)
        rows = bet_rows(s)

    sent_bets, sent_paths = state.setdefault("bets", {}), state.setdefault("paths", {})
    new_bets, gone_bets = changed(rows, sent_bets)
    # 公開側で変わった記録は、こちらの内容で必ず上書きする (払戻を付けるため)
    uids = {a.split(":")[0] for a in applied}
    push = [rows[u] for u in rows if u in new_bets or u in uids]
    for i in range(0, max(len(push), 1), _BET_CHUNK):
        first = i == 0
        if not (push[i : i + _BET_CHUNK] or applied or gone_bets):
            break
        call("POST", "/sync/bets", json={
            "applied": applied if first else [],
            "removed": gone_bets if first else [],
            "bets": push[i : i + _BET_CHUNK],
        })
    sent_bets.update(new_bets)
    for uid in gone_bets:
        del sent_bets[uid]

    sent_packed = state.setdefault("packed", {})
    new_packed, _ = changed({p: b for p, b in snapshots.items() if p in _PACKED}, sent_packed)
    for path in new_packed:
        call("POST", "/sync/archive", json={"items": [{"key": path, "body": pack(snapshots[path])}]})
        sent_packed[path] = new_packed[path]

    snapshots = {p: b for p, b in snapshots.items() if p not in _PACKED}
    new_paths, gone_paths = changed(snapshots, sent_paths)
    for chunk in _chunks({p: snapshots[p] for p in new_paths}):
        call("POST", "/sync/snapshots", json={"items": chunk, "removed": []})
        sent_paths.update({c["path"]: new_paths[c["path"]] for c in chunk})
    call("POST", "/sync/snapshots", json={"items": [], "removed": gone_paths})
    for path in gone_paths:
        del sent_paths[path]
    return {"snapshots": len(new_packed) + len(new_paths), "bets": len(push), "received": len(applied)}


def publish(*, dry_run: bool = False, archive: bool = False, recent: bool = False) -> dict[str, int] | None:
    """1 回分の同期。接続先が未設定なら何もせず None を返す。

    ``archive`` は過去のレースの送信を始める。``recent`` なら過去のレースは送らない。
    """
    conf = config()
    if conf is None and not dry_run:
        log.info("data/publish.json が無いため、公開用の画面には送りません")
        return None

    from fastapi.testclient import TestClient

    from main import create_app

    engine = make_engine(db_path())
    with TestClient(create_app()) as api:

        def fetch(path: str) -> dict | None:
            res = api.get(f"/api/{path}")
            return res.json() if res.status_code == 200 else None

        snapshots = build_snapshots(fetch, engine, today_jst())
        if dry_run:
            size = sum(len(json.dumps(b, ensure_ascii=False).encode()) for b in snapshots.values())
            return {"snapshots": len(snapshots), "kilobytes": size // 1000}

        assert conf is not None
        state_path = data_dir() / "publish-state.json"
        state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
        if state.get("url") != conf["url"]:
            state = {"url": conf["url"]}

        def save() -> None:
            tmp = state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(state), encoding="utf-8")
            tmp.replace(state_path)

        headers = {"Authorization": f"Bearer {conf['token']}"}
        try:
            with httpx.Client(base_url=conf["url"], headers=headers, timeout=60) as client:
                result = sync(client, engine, snapshots, state)
                if not recent and (archive or "archive" in state):
                    sent = state.setdefault("archive", {})
                    result["archive"] = sync_archive(client, fetch, engine, sent, today_jst(), save)
                return result
        except ViewerEnabled:
            log.warning("閲覧用パスワードが設定されているか、確認できないため、公開用の画面には送りません")
            return None
        finally:
            save()  # 途中で失敗しても、送れた分は次回に送り直さない


def _expire(seconds: float) -> None:
    log.error("公開用の画面への送信が %.0f 秒で終わらないため、打ち切ります", seconds)
    os._exit(EXPIRED)  # メモリ不足で止まった処理は、例外では終わらない


def cli_main() -> int:
    parser = argparse.ArgumentParser(description="予想と購入記録を公開用の画面と同期する")
    parser.add_argument("--archive", action="store_true", help="過去のレースの送信を始める")
    parser.add_argument("--recent", action="store_true", help="過去のレースは送らない")
    parser.add_argument("--dry-run", action="store_true", help="送らずに件数と大きさを表示する")
    parser.add_argument("--limit", type=float, help="打ち切るまでの秒数")
    args = parser.parse_args()
    configure_logging()
    if args.limit:
        # 起動した側が落ちても残らないよう、時間は送る側で計る
        timer = threading.Timer(args.limit, _expire, [args.limit])
        timer.daemon = True
        timer.start()
    result = publish(dry_run=args.dry_run, archive=args.archive, recent=args.recent)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(cli_main())
