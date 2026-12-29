"""Tests for /api/bets endpoints."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from db.models.bet_record import BetRecord
from db.models.payout import Payout
from db.models.race import Race


def _insert_race(session: Session, race_id: str = "202406010101") -> Race:
    race = Race(
        race_id=race_id,
        date="2024-06-01",
        course="東京",
        surface="芝",
        distance=2400,
    )
    session.add(race)
    session.commit()
    return race


def _insert_payout(
    session: Session,
    race_id: str,
    bet_type: str,
    combo: str,
    amount: int,
) -> None:
    session.add(Payout(race_id=race_id, bet_type=bet_type, combo=combo, amount=amount, popularity=1))
    session.commit()


def _insert_settled_bet(session: Session, race_id: str = "202406010101") -> BetRecord:
    """Helper: insert an already-settled bet directly."""
    bet = BetRecord(
        created_at="2024-06-01T10:00:00+00:00",
        race_id=race_id,
        bet_type="単勝",
        combo="5",
        stake=1000,
        source="manual",
        settled_at="2024-06-01T16:00:00+00:00",
        payout=2800,
        profit=1800,
    )
    session.add(bet)
    session.commit()
    return bet


def _get_engine_and_session(app_with_temp_db):
    from core.paths import db_path
    from db.session import make_engine
    engine = make_engine(db_path())
    return engine


# ── POST /api/bets ────────────────────────────────────────────────────────────

class TestCreateBet:
    def test_create_bet_201(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)

        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets", json={
                "race_id": "202406010101",
                "bet_type": "単勝",
                "combo": "5",
                "stake": 1000,
                "source": "manual",
            })
        assert resp.status_code == 201
        data = resp.json()
        assert data["race_id"] == "202406010101"
        assert data["bet_type"] == "単勝"
        assert data["stake"] == 1000
        assert data["settled_at"] is None  # payouts が無いため未確定

    def test_create_bet_immediately_settled(self, app_with_temp_db: FastAPI) -> None:
        """payouts が既に存在する場合は POST と同時に確定する。"""
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            _insert_payout(session, "202406010101", "単勝", "5", 280)

        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets", json={
                "race_id": "202406010101",
                "bet_type": "単勝",
                "combo": "5",
                "stake": 1000,
                "source": "recommendation",
                "recommendation_id": 99,
            })
        assert resp.status_code == 201
        data = resp.json()
        assert data["settled_at"] is not None
        assert data["payout"] == 2800
        assert data["profit"] == 1800

    def test_create_bet_race_not_found_404(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets", json={
                "race_id": "NONEXISTENT",
                "bet_type": "単勝",
                "combo": "5",
                "stake": 1000,
                "source": "manual",
            })
        assert resp.status_code == 404

    def test_create_bet_invalid_bet_type_422(self, app_with_temp_db: FastAPI) -> None:
        """bet_type が Literal に無い値なら 422 を返す。"""
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)

        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets", json={
                "race_id": "202406010101",
                "bet_type": "不明な馬券",
                "combo": "5",
                "stake": 1000,
                "source": "manual",
            })
        assert resp.status_code == 422

    def test_create_bet_invalid_source_422(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)

        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets", json={
                "race_id": "202406010101",
                "bet_type": "単勝",
                "combo": "5",
                "stake": 1000,
                "source": "unknown_source",
            })
        assert resp.status_code == 422


# ── POST /api/bets/bulk ───────────────────────────────────────────────────────

def _point(bet_type: str, combo: str, stake: int = 100, source: str = "manual") -> dict:
    return {"bet_type": bet_type, "combo": combo, "stake": stake, "source": source}


class TestCreateBetsBulk:
    def test_bulk_records_mixed_bet_types_and_settles_them(self, app_with_temp_db: FastAPI) -> None:
        """1 レースで購入した単勝・複勝・馬連を、1 回で登録できる。"""
        engine = _get_engine_and_session(app_with_temp_db)
        with Session(engine) as session:
            _insert_race(session)
            _insert_payout(session, "202406010101", "複勝", "5", 240)

        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets/bulk", json={
                "race_id": "202406010101",
                "points": [_point("単勝", "5"), _point("複勝", "5", 200, "recommendation"), _point("馬連", "1-5")],
            })
        assert resp.status_code == 201
        items = resp.json()["items"]
        assert [(i["bet_type"], i["source"], i["payout"]) for i in items] == [
            ("単勝", "manual", 0), ("複勝", "recommendation", 480), ("馬連", "manual", 0),
        ]
        assert items[0]["race"] == {
            "date": "2024-06-01", "course": "東京", "name": None, "race_class": None, "surface": "芝",
            "distance": 2400, "track_condition": None, "n_runners": None, "post_time": None,
        }

    def test_bulk_replaces_records_of_the_same_race_only(self, app_with_temp_db: FastAPI) -> None:
        """編集では、置き換える記録の削除と登録を同時に行う。失敗したら、どちらも行わない。"""
        engine = _get_engine_and_session(app_with_temp_db)
        with Session(engine) as session:
            _insert_race(session)
            _insert_race(session, "202406010102")

        with TestClient(app_with_temp_db) as client:
            def add(race_id: str, *points: dict, **extra: object) -> object:
                return client.post("/api/bets/bulk", json={"race_id": race_id, "points": points, **extra})

            first = add("202406010101", _point("単勝", "1"), _point("複勝", "1")).json()["items"]
            other = add("202406010102", _point("単勝", "9")).json()["items"][0]
            ids = [first[0]["id"], other["id"]]
            assert add("NONEXISTENT", _point("単勝", "2"), replace_ids=ids).status_code == 404
            assert client.get("/api/bets").json()["total"] == 3
            assert add("202406010101", _point("単勝", "2", 300), replace_ids=ids).status_code == 201
            left = client.get("/api/bets").json()["items"]
        assert sorted((b["race_id"][-2:], b["bet_type"], b["combo"], b["stake"]) for b in left) == [
            ("01", "単勝", "2", 300), ("01", "複勝", "1", 100), ("02", "単勝", "9", 100),
        ]

    def test_bulk_without_points_422(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets/bulk", json={"race_id": "202406010101", "points": []})
        assert resp.status_code == 422

    def test_bulk_race_not_found_404(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.post("/api/bets/bulk", json={"race_id": "NONEXISTENT", "points": [_point("単勝", "1")]})
        assert resp.status_code == 404

    def test_bulk_delete_removes_group(self, app_with_temp_db: FastAPI) -> None:
        """複数の id をまとめて削除できる。"""
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)

        with TestClient(app_with_temp_db) as client:
            created = client.post("/api/bets/bulk", json={
                "race_id": "202406010101", "points": [_point("馬連", "1-2"), _point("馬連", "1-3")],
            }).json()
            ids = [it["id"] for it in created["items"]]

            resp = client.post("/api/bets/bulk_delete", json={"ids": ids})
            assert resp.status_code == 200
            assert resp.json()["deleted"] == 2

            remaining = client.get("/api/bets").json()
        assert remaining["total"] == 0


# ── GET /api/bets ─────────────────────────────────────────────────────────────

class TestListBets:
    def test_list_empty(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 0
        assert data["items"] == []

    def test_list_all(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            for combo in ("3", "7"):
                session.add(BetRecord(
                    created_at="2024-06-01T10:00:00+00:00",
                    race_id="202406010101",
                    bet_type="複勝",
                    combo=combo,
                    stake=500,
                    source="manual",
                ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets")
        assert resp.status_code == 200
        assert resp.json()["total"] == 2

    def test_period_filter_matches_the_aggregates(self, app_with_temp_db: FastAPI) -> None:
        """期間フィルタは、集計と同じく **確定日 (settled_at)** で絞り込む。

        以前はこの一覧のみ created_at で絞り込んでいたため、同じ画面の同じ日付フィルタで
        サマリと明細の件数が一致していなかった (サマリ 118 件・明細 0 件)。
        """
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            # 6/10 に記録し、レース当日 (6/1) に確定したものとする
            session.add(BetRecord(
                created_at="2024-06-10T10:00:00+00:00",
                settled_at="2024-06-01T17:30:00+00:00",
                race_id="202406010101",
                bet_type="単勝",
                combo="3",
                stake=100,
                source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            # 確定日を含む窓なら取得できる (記録日 6/10 は窓の外)
            assert client.get("/api/bets?from=2024-06-01&to=2024-06-02").json()["total"] == 1
            # 記録日しか含まない窓では取得できない
            assert client.get("/api/bets?from=2024-06-09&to=2024-06-11").json()["total"] == 0

    def test_period_filter_includes_the_end_day(self, app_with_temp_db: FastAPI) -> None:
        """`to` には日付のみが渡される。末尾の時刻を補わないと **当日分が必ず除外される**。

        `"2024-06-01T17:30" <= "2024-06-01"` は文字列比較で偽になる。
        """
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            session.add(BetRecord(
                created_at="2024-06-01T17:30:00+00:00",
                race_id="202406010101",
                bet_type="単勝",
                combo="3",
                stake=100,
                source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            assert client.get("/api/bets?from=2024-06-01&to=2024-06-01").json()["total"] == 1

    def test_filter_by_race_id(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session, "202406010101")
            _insert_race(session, "202406010201")
            session.add(BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="5", stake=100, source="manual",
            ))
            session.add(BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010201",
                bet_type="単勝", combo="3", stake=100, source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets?race_id=202406010101")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["items"][0]["race_id"] == "202406010101"

    def test_filter_by_race_ids(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        with Session(engine) as session:
            for race_id in ("202406010101", "202406010102", "202406010103"):
                _insert_race(session, race_id)
                _insert_settled_bet(session, race_id)
        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets?race_ids=202406010101,202406010103")
        assert resp.status_code == 200
        assert {b["race_id"] for b in resp.json()["items"]} == {"202406010101", "202406010103"}

    def test_filter_settled_true(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            _insert_settled_bet(session)
            session.add(BetRecord(
                created_at="2024-06-01T11:00:00+00:00",
                race_id="202406010101",
                bet_type="複勝", combo="3", stake=100, source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets?settled=true")
        assert resp.json()["total"] == 1
        assert resp.json()["items"][0]["settled_at"] is not None

    def test_filter_settled_false(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            _insert_settled_bet(session)
            session.add(BetRecord(
                created_at="2024-06-01T11:00:00+00:00",
                race_id="202406010101",
                bet_type="複勝", combo="3", stake=100, source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets?settled=false")
        assert resp.json()["total"] == 1
        assert resp.json()["items"][0]["settled_at"] is None

    def test_filter_by_source(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            session.add(BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="5", stake=100, source="recommendation",
            ))
            session.add(BetRecord(
                created_at="2024-06-01T10:01:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="3", stake=100, source="manual",
            ))
            session.commit()

        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets?source=recommendation")
        assert resp.json()["total"] == 1
        assert resp.json()["items"][0]["source"] == "recommendation"


# ── GET /api/bets/{id} ────────────────────────────────────────────────────────

class TestGetBet:
    def test_get_existing(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            bet = BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="5", stake=1000, source="manual",
            )
            session.add(bet)
            session.commit()
            bet_id = bet.id

        with TestClient(app_with_temp_db) as client:
            resp = client.get(f"/api/bets/{bet_id}")
        assert resp.status_code == 200
        assert resp.json()["id"] == bet_id

    def test_get_not_found(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.get("/api/bets/99999")
        assert resp.status_code == 404


# ── PUT /api/bets/{id} ────────────────────────────────────────────────────────

class TestUpdateBet:
    def test_update_notes(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            bet = BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="5", stake=1000, source="manual",
            )
            session.add(bet)
            session.commit()
            bet_id = bet.id

        with TestClient(app_with_temp_db) as client:
            resp = client.put(f"/api/bets/{bet_id}", json={"notes": "テストメモ"})
        assert resp.status_code == 200
        assert resp.json()["notes"] == "テストメモ"

    def test_update_settled_bet_409(self, app_with_temp_db: FastAPI) -> None:
        """settled な bet を更新すると 409 を返す。"""
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            bet = _insert_settled_bet(session)
            bet_id = bet.id

        with TestClient(app_with_temp_db) as client:
            resp = client.put(f"/api/bets/{bet_id}", json={"notes": "変更試みる"})
        assert resp.status_code == 409

    def test_update_not_found(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.put("/api/bets/99999", json={"notes": "存在しない"})
        assert resp.status_code == 404


# ── DELETE /api/bets/{id} ─────────────────────────────────────────────────────

class TestDeleteBet:
    def test_delete_204(self, app_with_temp_db: FastAPI) -> None:
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            bet = BetRecord(
                created_at="2024-06-01T10:00:00+00:00",
                race_id="202406010101",
                bet_type="単勝", combo="5", stake=1000, source="manual",
            )
            session.add(bet)
            session.commit()
            bet_id = bet.id

        with TestClient(app_with_temp_db) as client:
            resp = client.delete(f"/api/bets/{bet_id}")
        assert resp.status_code == 204

        # 削除後に GET すると 404
        with TestClient(app_with_temp_db) as client:
            resp = client.get(f"/api/bets/{bet_id}")
        assert resp.status_code == 404

    def test_delete_settled_allowed(self, app_with_temp_db: FastAPI) -> None:
        """個人台帳の訂正用に、settled な bet も削除できる (204)。"""
        engine = _get_engine_and_session(app_with_temp_db)
        from db.session import session_scope
        with session_scope(engine) as session:
            _insert_race(session)
            bet = _insert_settled_bet(session)
            bet_id = bet.id

        with TestClient(app_with_temp_db) as client:
            resp = client.delete(f"/api/bets/{bet_id}")
        assert resp.status_code == 204

        with TestClient(app_with_temp_db) as client:
            resp = client.get(f"/api/bets/{bet_id}")
        assert resp.status_code == 404

    def test_delete_not_found(self, app_with_temp_db: FastAPI) -> None:
        with TestClient(app_with_temp_db) as client:
            resp = client.delete("/api/bets/99999")
        assert resp.status_code == 404
