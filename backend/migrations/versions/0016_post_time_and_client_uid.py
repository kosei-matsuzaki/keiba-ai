"""add races.post_time and bet_records.client_uid

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-25

post_time は購入画面で発走順に並べるため、client_uid は公開用の画面と購入記録を
重複なく同期するために使う。既存行はどちらも NULL のままでよい。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("races", sa.Column("post_time", sa.String(), nullable=True))
    op.add_column("bet_records", sa.Column("client_uid", sa.String(), nullable=True))
    op.create_index("ix_bet_records_client_uid", "bet_records", ["client_uid"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_bet_records_client_uid", table_name="bet_records")
    op.drop_column("bet_records", "client_uid")
    op.drop_column("races", "post_time")
