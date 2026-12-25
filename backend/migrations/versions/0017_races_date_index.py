"""add index on races.date

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-25

JRA-VAN への切り替えで 1986 年以降のレースが入り、日付で絞る問い合わせ (カレンダーなど) が
出走記録を全件読むようになったため。
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index("ix_races_date", "races", ["date"])


def downgrade() -> None:
    op.drop_index("ix_races_date", table_name="races")
