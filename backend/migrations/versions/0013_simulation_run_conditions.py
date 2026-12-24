"""add simulation_runs.conditions_json

Revision ID: 0013
Revises: 0012
Create Date: 2026-08-28

シミュレーションの保存レコードには「どの条件で実行したか」が残っていなかった。
記録していたのは budget / strategy / window / model_path のみで、次の条件は
いずれも結果を大きく左右するにもかかわらず、保存していなかった。

  * 確率モデルを使用したか (複勝の確信度・連系の確率がそのモデルに由来するか)
  * 複勝を買う確信度のしきい値
  * 履歴の無いレース (新馬戦など) を除外したか
  * 対象券種と、券種ごとの 1 点あたりの金額
  * 1 レースの上限と、買い目を組む頭数

そのため、設定を変更して再実行すると、過去の run の条件が分からなくなり、
履歴間で比較できなかった。

列を個別に追加せず 1 つの JSON にまとめたのは、この種の設定項目が今後も増減するため
(実際に 2026-08 だけで EV 閾値の廃止・確率モデルの追加・プリセットの再定義があった)。

既存行は NULL のままとし、「条件不明」を表す。UI では「記録なし」と表示する。
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "simulation_runs",
        sa.Column("conditions_json", sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("simulation_runs", "conditions_json")
