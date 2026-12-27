"""過去のレースを公開用の画面に送る。``jobs/publish.py`` から呼び出す。

予想がある ``SINCE`` 年以降を対象にする。4 万レースを超えるため、圧縮して保存し、送り直すのは次の場合に限る。

- 結果の件数が変わった日のレースと、その日に走った馬の過去走
- 運用モデルを替えたとき、過去のレースの予測を作り直したときの予想 (全期間)

行の分け方は ``cloud/migrations/0002_archive.sql`` を参照。
"""

from __future__ import annotations

import base64
import datetime
import gzip
import json
from collections.abc import Callable
from itertools import batched

import httpx
from sqlalchemy import Engine, func, select

from ai.edge.prerace import version
from ai.edge.train import current_dir
from api.routers.horses import past_runs
from core.logging import get_logger
from db.models.entry import Entry
from db.models.race import Race, is_central_race
from db.session import session_scope

log = get_logger(__name__)

# 送る API (races、edge、horses) の応答の形を変えたら 1 増やす。全件を送り直す
_FORMAT = 4
SINCE = "2015-01-01"  # これより前も送ると、D1 の無料枠 (500 MB) を超える
MAX_ROWS = 30_000  # 1 回に送る行数の目安。D1 の無料枠 (1 日 10 万行) を使い切ると、当日の予想を送れない
_CHUNK_BYTES = 900_000  # D1 に渡せる 1 つの値の上限 (2MB) に余裕を持たせる
_BUCKETS_PER_QUERY = 50

Fetch = Callable[[str], dict | None]


def _compress(body: object) -> bytes:
    return gzip.compress(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode(), mtime=0)


def pack(body: object) -> str:
    """文字列のまま保存する形。大きい値は、バイナリより公開用サーバーが速く読める。"""
    return base64.b64encode(_compress(body)).decode()


def _pack_binary(body: object) -> str:
    """公開用サーバーがバイナリに直して保存する形。base64 のまま保存するより 25% 小さい。"""
    return _compress(body).hex()


def _without_factors(day: dict) -> dict:
    """日ごとの予想は候補の一覧にしか使わないため、容量の半分を占める補正の要因を省く。レースごとの予想には残る。"""
    races = [
        {**r, "runners": [{k: v for k, v in h.items() if k != "factors"} for h in r.get("runners", [])]}
        for r in day["races"]
    ]
    return {**day, "races": races}


class _Sender:
    """行をためて送り、届いた分だけを送信済みとして記録する。"""

    def __init__(self, client: httpx.Client, save: Callable[[], None]) -> None:
        self.client, self.save = client, save
        self.items: list[dict] = []
        self.marks: list[Callable[[], None]] = []
        self.size = self.rows = 0

    def add(self, key: str, **columns: object) -> None:
        row = {"key": key, **{k: _pack_binary(v) for k, v in columns.items() if v is not None}}
        n = sum(map(len, row.values()))
        if self.size + n > _CHUNK_BYTES:
            self._post()
        self.items.append(row)
        self.size += n

    def done(self, mark: Callable[[], None]) -> None:
        """ここまでに足した行がすべて届いたら ``mark`` を呼ぶ。"""
        self.marks.append(mark)

    def full(self) -> bool:
        return self.rows + len(self.items) >= MAX_ROWS

    def _post(self) -> None:
        if self.items:
            self.client.post("/sync/archive", json={"items": self.items}).raise_for_status()
            self.rows += len(self.items)
            self.items, self.size = [], 0

    def flush(self) -> None:
        self._post()
        for mark in self.marks:
            mark()
        self.marks = []
        self.save()


def _month(day: str) -> tuple[str, str]:
    first = datetime.date.fromisoformat(day).replace(day=1)
    last = (first + datetime.timedelta(days=32)).replace(day=1) - datetime.timedelta(days=1)
    return first.isoformat(), last.isoformat()


def sync_archive(
    client: httpx.Client, fetch: Fetch, engine: Engine, state: dict, today: datetime.date,
    save: Callable[[], None],
) -> int:
    """前日までのレースのうち、まだ送っていない分を新しい順に送る。``state`` を書き換え、送った行数を返す。

    ``MAX_ROWS`` に達したら、残りは次に呼び出したときに送る。
    """
    before = today.isoformat()
    model_id = version(current_dir())
    bucket = func.substr(Entry.horse_id, 1, func.length(Entry.horse_id) - 1)
    counts = (func.count(), func.count(Entry.finish_position))
    with session_scope(engine) as s:
        days = s.execute(
            select(Race.date, *counts).join(Entry)
            .where(is_central_race(), Race.date >= SINCE, Race.date < before)
            .group_by(Race.date).order_by(Race.date.desc())
        ).all()
        horses = s.execute(
            select(bucket, *counts).join(Race).where(Race.date < before).group_by(bucket)
            .having(func.max(Race.date) >= SINCE).order_by(func.max(Race.date).desc())
        ).all()

    if state.get("format") != _FORMAT:
        state.clear()
        state["format"] = _FORMAT
    sent_days, sent_horses = state.setdefault("days", {}), state.setdefault("horses", {})
    out = _Sender(client, save)

    months: set[str] = set()
    for day, entries, finished in days:
        if out.full():
            break
        now = [entries, finished, model_id]
        old = sent_days.get(day)
        if old == now:
            continue
        races_changed = old is None or old[:2] != now[:2]
        edges = fetch(f"edge/days/{day}")
        by_race = {e["race_id"]: e for e in (edges or {}).get("races", [])}
        listing = fetch(f"races/by_date?date={day}") or {"races": []}
        out.add(f"races/by_date?date={day}", body=listing if races_changed else None, edge=edges and _without_factors(edges))
        for race in listing["races"]:
            rid = race["race_id"]
            detail = fetch(f"races/{rid}") if races_changed else None
            if detail is not None or rid in by_race:
                out.add(f"races/{rid}", body=detail, edge=by_race.get(rid))
        first, last = _month(day)
        if races_changed and first not in months:
            months.add(first)
            path = f"races/calendar?from={first}&to={last}"
            out.add(path, body=fetch(path))
        out.done(lambda day=day, now=now: sent_days.__setitem__(day, now))
        if len(out.marks) >= 10:
            out.flush()
            log.info("Archive: %s まで送信 (%d 行)", day, out.rows)

    stale = [(b, [n, f]) for b, n, f in horses if sent_horses.get(b) != [n, f]]
    for group in batched(stale, _BUCKETS_PER_QUERY):
        if out.full():
            break
        with session_scope(engine) as s:
            runs = past_runs(s, [b + c for b, _ in group for c in "0123456789abcdef"], before=before)
        rows: dict[str, dict[str, list[dict]]] = {b: {} for b, _ in group}
        for horse, items in runs.items():
            if items:
                rows[horse[:-1]][horse] = [r.model_dump() for r in items]
        for b, now in group:
            out.add(f"horses/{b}", body=rows[b])
            out.done(lambda b=b, now=now: sent_horses.__setitem__(b, now))
        out.flush()
    out.flush()
    return out.rows
