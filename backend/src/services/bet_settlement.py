"""Bet settlement service — payouts テーブルまたは races の fallback フィールドを使用して
bet_records を確定する（settled_at / payout / profit を更新する）。

優先順位:
  1. payouts テーブル (bet_type + combo の厳密一致) — 全券種に対応
  2. races.payout_win  (単勝の fallback、payouts が未 ingest の場合のみ)
  3. races.payout_place JSON (複勝の fallback、payouts が未 ingest の場合のみ)

payouts にヒットした場合は payout_win / payout_place は参照しない。
payouts テーブルに該当 race のデータがあり、combo が一致しない場合は外れとする（payout=0）。
該当 race のデータがない場合に限り fallback を使用する。
fallback では、combo を entries と照合してから払戻を返す。
"""

from __future__ import annotations

import datetime
import json
import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.bet_types import normalize_combo
from db.models.bet_record import BetRecord
from db.models.entry import Entry
from db.models.payout import Payout
from db.models.race import Race

logger = logging.getLogger(__name__)


def _now_iso() -> str:
    return datetime.datetime.now(datetime.UTC).isoformat()


def _calc_payout(amount_per_100: int, stake: int) -> int:
    """100 円あたりの払戻金 amount_per_100 と賭け金 stake（円）から払戻金を計算する。

    JRA の払戻は 100 円あたりの金額で表示されるため、stake / 100 を掛ける。
    stake が 100 の倍数でなくても比例計算する。
    """
    return int(amount_per_100 * stake / 100)


def _resolve_payout_from_payouts_table(
    session: Session, race_id: str, bet_type: str, combo: str
) -> int | None:
    """payouts テーブルから払戻金 (100 円あたり) を取得する。該当がなければ None。

    **表記を正規化してから比較する。** payouts の combo は netkeiba の HTML 由来で
    ``1 - 10`` / ``7 → 1`` と空白が入るが、bet_records の combo は買い目由来の
    ``1-10`` / ``7→1`` のため、単純な文字列比較では連系が常に外れとして扱われる
    (`core.bet_types.normalize_combo`)。
    """
    target = normalize_combo(combo)
    rows = session.execute(
        select(Payout).where(
            Payout.race_id == race_id,
            Payout.bet_type == bet_type,
        )
    ).scalars()
    for row in rows:
        if normalize_combo(row.combo) == target:
            return row.amount
    return None


def _resolve_payout_win_fallback(session: Session, race_id: str, combo: str) -> int | None:
    """単勝の fallback。combo (post_position の文字列) が 1 着馬と一致した場合に payout_win を返す。

    payouts テーブルが未 ingest のレガシーデータ向け。
    entries から 1 着馬の post_position を取得して combo と照合する。
    一致すれば的中 (payout_win)、不一致なら外れ (0)。
    """
    race = session.get(Race, race_id)
    if race is None or race.payout_win is None:
        return None
    winner = session.execute(
        select(Entry.post_position).where(
            Entry.race_id == race_id,
            Entry.finish_position == 1,
        ).limit(1)
    ).scalar_one_or_none()
    if winner is None:
        return None  # 結果が未確定、または entries が未取得
    if str(winner) == combo:
        return race.payout_win  # 1 着馬と一致 → 的中
    return 0  # 1 着馬と不一致 → 外れ


def _resolve_payout_place_fallback(session: Session, race_id: str, combo: str) -> int | None:
    """複勝の fallback。

    combo は post_position（馬番）。races.payout_place は
    {"1": 110, "2": 160, "3": 150} 形式の JSON 文字列（キーは finish_position 1/2/3、値はその着順の馬の払戻）。

    手順:
      1. combo (post_position) に対応する finish_position を entries から取得する
      2. finish_position が 1/2/3 なら、payout_place からその着順の払戻を返す
      3. 4 着以下 / NULL なら 0（外れ）
      4. entries または payout_place がなければ None（確定不能）
    """
    race = session.get(Race, race_id)
    if race is None or race.payout_place is None:
        return None
    try:
        post_pos = int(combo)
    except (ValueError, TypeError):
        return None
    fp = session.execute(
        select(Entry.finish_position).where(
            Entry.race_id == race_id,
            Entry.post_position == post_pos,
        ).limit(1)
    ).scalar_one_or_none()
    if fp is None:
        return None  # entries が未取得、または該当する馬番なし
    if fp not in (1, 2, 3):
        return 0  # 4 着以下 → 外れ
    try:
        place_map: dict[str, int] = json.loads(race.payout_place)
    except (json.JSONDecodeError, TypeError):
        return None
    return place_map.get(str(fp))  # JSON のキーは文字列（2 着なら "2"）


def settle_bet(session: Session, bet_record: BetRecord) -> None:
    """単一の BetRecord を確定する。

    settled_at が設定済みのレコードは再確定しない。
    payout / profit / settled_at を更新する（コミットは呼び出し側の責務）。
    """
    if bet_record.settled_at is not None:
        return

    amount_per_100: int | None = _resolve_payout_from_payouts_table(
        session, bet_record.race_id, bet_record.bet_type, bet_record.combo
    )

    # payouts テーブルにヒットしなかった場合の処理
    if amount_per_100 is None:
        # 該当 race に payouts のデータが存在するか確認する
        has_payouts = session.execute(
            select(Payout.id).where(Payout.race_id == bet_record.race_id).limit(1)
        ).first() is not None

        if has_payouts:
            # payouts は ingest 済みだが、該当する combo がない → 外れで確定
            amount_per_100 = 0
        else:
            # payouts 未 ingest（レガシーデータ）→ races.payout_* fallback（combo 検証つき）
            if bet_record.bet_type == "単勝":
                amount_per_100 = _resolve_payout_win_fallback(
                    session, bet_record.race_id, bet_record.combo
                )
            elif bet_record.bet_type == "複勝":
                amount_per_100 = _resolve_payout_place_fallback(
                    session, bet_record.race_id, bet_record.combo
                )
            # 単勝・複勝以外で payouts が空なら確定不能（None のまま）

    if amount_per_100 is None:
        # 払戻データが未取得（結果が未確定、またはデータ欠損）のため確定しない
        return

    payout = _calc_payout(amount_per_100, bet_record.stake) if amount_per_100 > 0 else 0
    bet_record.payout = payout
    bet_record.profit = payout - bet_record.stake
    bet_record.settled_at = _now_iso()


def settle_bets_for_race(session: Session, race_id: str) -> int:
    """指定 race_id の未確定 bet を一括確定する。確定した件数を返す。

    `session.commit()` は呼ばない（呼び出し側の責務）。ingest 経路では
    結果取り込みのトランザクション内で他の upsert と一緒に commit され、
    API 経路では各エンドポイントが個別に commit する。
    """
    pending = session.scalars(
        select(BetRecord).where(
            BetRecord.race_id == race_id,
            BetRecord.settled_at.is_(None),
        )
    ).all()

    count = 0
    for bet in pending:
        before = bet.settled_at
        settle_bet(session, bet)
        if bet.settled_at is not None and before is None:
            count += 1

    return count


def settle_all_pending(session: Session) -> int:
    """未確定の bet をすべて一括確定する。

    payouts / payout_win / payout_place のデータが存在する場合のみ確定する。
    データが未取得で確定できない bet はスキップする。
    確定した件数を返す。
    """
    pending = session.scalars(
        select(BetRecord).where(BetRecord.settled_at.is_(None))
    ).all()

    count = 0
    for bet in pending:
        before = bet.settled_at
        settle_bet(session, bet)
        if bet.settled_at is not None and before is None:
            count += 1

    return count
