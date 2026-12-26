"""公開用の画面 (cloud/) と購入記録を同期するための変換。通信は jobs/publish.py が行う。

記録はどちら側でも追加・削除できる。両側に同じ ``client_uid`` を持たせ、公開側で変わった分を
先に取り込んでから、こちらの内容を送る。確定した払戻はこちらだけが計算する。
"""

from __future__ import annotations

import hashlib
import json
import secrets

from sqlalchemy import select
from sqlalchemy.orm import Session

from db.models.bet_record import BetRecord
from db.models.race import Race
from services.bet_race import race_info
from services.bet_settlement import settle_bet

# 公開側はこの値をそのまま id に使う。JavaScript が正確に扱える整数の範囲に収める。
_UID_BITS = 52


def new_uid() -> str:
    return str(secrets.randbits(_UID_BITS) + 1)


def apply_changes(session: Session, items: list[dict]) -> list[str]:
    """公開側で追加・削除された記録を反映し、反映できた ``uid:rev`` を返す。

    レースがまだ取り込まれていない記録は残しておき、次の同期で反映する。
    """
    done: list[str] = []
    for item in items:
        uid = str(item["uid"])
        existing = session.scalar(select(BetRecord).where(BetRecord.client_uid == uid))
        if item["deleted"]:
            if existing is not None:
                session.delete(existing)
        elif existing is None:
            if session.get(Race, item["race_id"]) is None:
                continue
            record = BetRecord(
                client_uid=uid,
                **{k: item[k] for k in ("created_at", "race_id", "bet_type", "combo", "stake", "source", "notes")},
            )
            session.add(record)
            session.flush()
            settle_bet(session, record)
        done.append(f"{uid}:{item['rev']}")
    session.commit()
    return done


def bet_rows(session: Session) -> dict[str, dict]:
    """公開側へ送る全記録。``client_uid`` の無い記録には、ここで割り当てる。"""
    rows: dict[str, dict] = {}
    for bet, race in session.execute(
        select(BetRecord, Race).join(Race, Race.race_id == BetRecord.race_id)
    ):
        if bet.client_uid is None:
            bet.client_uid = new_uid()
        rows[bet.client_uid] = {
            "uid": bet.client_uid,
            "race_class": race.race_class,
            "race": race_info(race),
            **{
                k: getattr(bet, k)
                for k in ("created_at", "race_id", "bet_type", "combo", "stake", "source",
                          "notes", "settled_at", "payout", "profit")
            },
        }
    session.commit()
    return rows


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]


def changed(rows: dict[str, object], sent: dict[str, str]) -> tuple[dict[str, str], list[str]]:
    """前回送った内容との差分。``(新しいハッシュ, 無くなったキー)`` を返す。"""
    now = {k: digest(v) for k, v in rows.items()}
    return {k: h for k, h in now.items() if sent.get(k) != h}, [k for k in sent if k not in now]
