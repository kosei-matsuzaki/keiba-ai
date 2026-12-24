"""add bet_records.conditions_json

Revision ID: 0014
Revises: 0013
Create Date: 2026-08-29

購入記録には「どの条件で選ばれた買い目か」が残っていなかった。記録していたのは
券種・買い目・金額・source のみで、次の条件はいずれも買い目を左右するにも
かかわらず、保存していなかった。

  * 買い目を決めたモデル (active) がどれか
  * 確からしさを計算するモデル (確率モデル) を使用していたか
  * 複勝を買う確信度のしきい値
  * 単勝のオッズ下限・券種ごとの 1 点あたりの金額

そのため、モデルや設定を変更すると、**過去の購入記録がどの条件によるものか
分からなくなり、実績を評価できない**。シミュレーションには 0013 で同じ仕組みを
導入しており、実運用の記録にも必要である。

条件にはクライアントから送信された値ではなく、登録時点の設定を保存する。
推奨買い目を確認してから記録するまでに設定が変わると、理論上は差異が生じる。
ただし、クライアントの申告に依存するより確実で、実運用では両者の時間差は数秒である。

既存行は NULL のままとし、「条件の記録なし」を表す。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "bet_records",
        sa.Column("conditions_json", sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("bet_records", "conditions_json")
