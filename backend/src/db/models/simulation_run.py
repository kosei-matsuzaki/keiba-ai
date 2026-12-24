"""SimulationRun ORM model — シミュレーション実行履歴。

Ledger の「シミュレーション」タブで実行するたびに 1 行 insert される。
新規 insert 時は古いものから順に削除し、合計 50 件以下に保つ
(persistence helper 側で実装)。
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from db.base import Base

if TYPE_CHECKING:
    from db.models.model_run import ModelRun


class SimulationRun(Base):
    __tablename__ = "simulation_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # 履歴一覧 API は created_at DESC で並べ替えるため index を作成する
    # （migration 0007 で ix_simulation_runs_created_at として作成済み）
    created_at: Mapped[str] = mapped_column(String, nullable=False, index=True)  # ISO 8601 UTC

    # 紐づくモデル (model_runs.id)。シミュレーションは必ずいずれか 1 モデルに対する
    # バックテストのため NOT NULL。モデル削除時は ON DELETE CASCADE で本行も削除される。
    # renumber_model_ids が model_runs.id を振り直すため、ON UPDATE CASCADE も付けて
    # 子の参照も更新されるようにする (registry.renumber_model_ids 参照)。
    # FK enforcement は db/session.py の PRAGMA foreign_keys=ON が前提。
    model_run_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("model_runs.id", ondelete="CASCADE", onupdate="CASCADE"),
        nullable=False,
        index=True,
    )

    # Input parameters
    #: 1 レースに使ってよい上限 (円)。**使い切る目標ではない。**
    #: 旧 `budget` (初期資産) から意味ごと置き換えた (migration 0015)。
    race_budget: Mapped[int] = mapped_column(Integer, nullable=False)
    window_start: Mapped[str | None] = mapped_column(String)           # YYYY-MM-DD
    window_end: Mapped[str | None] = mapped_column(String)
    # 表示用フォールバック (モデル名やパスを後から参照できるよう保持)。
    model_path: Mapped[str] = mapped_column(String, nullable=False)

    # Top-level result fields (FK 不要 / 検索用)
    n_races: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    n_settled_races: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: 0 から始まる累計損益。負の値もそのまま入る。
    final_profit: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    peak_profit: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    # Heavy result payload (json text)
    summary_json: Mapped[str] = mapped_column(String, nullable=False)
    by_bet_type_json: Mapped[str] = mapped_column(String, nullable=False)
    by_race_class_json: Mapped[str] = mapped_column(String, nullable=False)
    by_course_json: Mapped[str] = mapped_column(String, nullable=False)
    profit_timeseries_json: Mapped[str] = mapped_column(String, nullable=False)

    # この run を**どの条件で実行したか** (確率モデル・確信度のしきい値・履歴の無い
    # レースの除外・券種・1 点あたりの金額など)。設定を変えて再実行したときに、
    # 過去の run の条件が分からなくなるのを防ぐ。列を個別に追加せず一つの JSON に
    # まとめたのは、この種の設定項目が今後も増減するため (migration 0013)。
    # 0013 より前に保存された行は NULL = 「条件の記録なし」。
    conditions_json: Mapped[str | None] = mapped_column(String)

    # SQLAlchemy の unit-of-work が parent-first insert を解決できるよう、scalar
    # relationship を一つのみ定義する (back_populates 等は意図的に省略)。
    model_run: Mapped[ModelRun] = relationship("ModelRun", foreign_keys=[model_run_id])
