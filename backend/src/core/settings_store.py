"""User-facing settings persisted as JSON in the data directory."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from core.bet_types import DEFAULT_COMBO_MIN_HIT_PROB
from core.paths import data_dir

_DEFAULTS: dict = {
    "user_agent": (
        "Mozilla/5.0 (compatible; keiba-ai-research/0.1; personal research only; "
        "contact: your-email@example.com)"
    ),
    "rate_min_seconds": 3.0,
    "rate_max_seconds": 6.0,
    "night_min_seconds": 5.0,
    # 単勝のオッズ下限。買い方に EV 条件は無い (2026-08-28 に連系の EV 閾値も廃止し、
    # 全券種で「確率の高い買い目から予算の限り買う」に統一)。較正済み確率のもとでは、
    # EV フィルタによって回収率が 0.931 から 0.698 に低下するため。
    "win_min_odds": 1.1,
    "scraper_stopped": False,
    # 賭け金の設定 (定額)。1 レースに使う上限と 1 点あたりの額のみで決まる。
    # 1 レースに使ってよい上限 (円)。**使い切る目標ではない。**
    # 1 点 = 100 円は固定 (`ai.betting.strategy.STAKE_UNIT`)。券種ごとの 1 点の額
    # (旧 `stake_units`) と、ふだん買う券種 (旧 `enabled_bet_types`) は廃止した:
    # 賭け金の厚みは「1 点いくらか」ではなく **何点買うか** で表し、どの券種を買うかは
    # 確信度 (的中確率の下限) で決まるため。
    "race_budget": 5_000,
    # 複勝の確信度フィルタ。proper scoring rule で学習した確率モデルの
    # ディレクトリを指定すると、AI の本命についてそのモデルが算出した **3 着内率** が
    # place_min_hit_prob 未満のレースでは複勝を買わない。
    # 未設定 (None) なら従来どおり全レースで複勝を買う。
    #
    # **キー名を place_min_confidence から変えたのは、しきい値の尺度が変わったため。**
    # 旧実装は 1 着確率で判定しており、0.30 で買う割合が 22% だった。3 着内率では 0.30 を
    # ほぼ全レースが満たすため、**旧設定の値を引き継ぐと気づかないままフィルタが無効になる**。
    # 同程度に選別できるのは 3 着内率 0.60 前後 (OOF 14,619 レースで買う割合 25% は 0.655)。
    # 成績は同等 (25% 選別で 0.904 → 0.907) で、値の意味は「複勝が当たる確率」と一致する。
    "probability_model_path": None,
    "place_min_hit_prob": 0.60,
    # 連系を買う的中確率の下限 (券種ごと)。点数を固定せず、この下限を超えた買い目
    # のみを買うため **買う点数がレースごとに変わる**。根拠は core/bet_types.py。
    "combo_min_hit_prob": dict(DEFAULT_COMBO_MIN_HIT_PROB),
}

# 旧 Kelly 設定 (bankroll × max_stake_per_race_pct) から race_budget を復元する。
_LEGACY_KELLY_KEYS = ("bankroll", "kelly_fraction", "max_stake_per_race_pct")


def _migrate_legacy(data: dict) -> dict:
    """保存済みの旧 Kelly 設定を新しい定額設定に読み替える。

    race_budget が無く bankroll と max_stake_per_race_pct がある場合、
    「1 レースに使っていた上限額」= bankroll × 割合 を引き継ぐ。
    設定していた金額の規模を保つための移行処理。
    """
    out = dict(data)
    if "race_budget" not in out:
        bankroll = out.get("bankroll")
        pct = out.get("max_stake_per_race_pct")
        if isinstance(bankroll, (int, float)) and isinstance(pct, (int, float)):
            budget = int(round(float(bankroll) * float(pct)))
            if budget >= 100:
                out["race_budget"] = budget
    for key in _LEGACY_KELLY_KEYS:
        out.pop(key, None)
    return out


def resolve_model_path(value: str | None) -> Path | None:
    """設定に入っているモデルパスを解決する。

    絶対パスならそのまま返し、相対パスなら ``data_dir()`` を基準に解決する。
    相対パスで保存すれば、設定ファイルが環境に依存しない (この repo は Windows と
    WSL の両方から使用するため、絶対パスを保存すると片方で解決できなくなる)。
    """
    if not value:
        return None
    p = Path(value)
    return p if p.is_absolute() else (data_dir() / p)


def is_probability_model(model_path: str | None, settings: dict) -> bool:
    """``model_path`` が確率モデルとして設定されているか。

    保存済みのパスは環境によって表記が異なる (Windows / WSL、絶対 / data_dir 相対)
    ため、`ai.model.registry` と同じく **basename で比較する**。
    """
    configured = settings.get("probability_model_path")
    if not configured or not model_path:
        return False
    return Path(configured).name == Path(model_path).name


class SettingsStore:
    """Load and persist user-editable settings as JSON."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path or (data_dir() / "settings.json")

    def load(self) -> dict:
        if not self._path.exists():
            return dict(_DEFAULTS)
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            # Fill any missing keys from defaults (forward-compatibility)
            merged = dict(_DEFAULTS)
            merged.update(_migrate_legacy(data))
            # **廃止したキーは除外する。** 設定を廃止しても保存済み JSON には残り続け、
            # 「有効に見えるが実際は無視される」設定になる
            # (win_ev_threshold / place_ev_threshold で実際に発生した)。
            return {k: v for k, v in merged.items() if k in _DEFAULTS}
        except (json.JSONDecodeError, OSError):
            return dict(_DEFAULTS)

    def save(self, data: dict) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )


@dataclass(frozen=True)
class BettingSettings:
    """買い方を決める設定を、解決済みの値で保持する。

    place_min_confidence の設定キーは `place_min_hit_prob`。旧 `place_min_confidence`
    (1 着確率) とは尺度が異なるため、フィールド名をそのまま設定キーに使用しないこと。
    """

    probability_model_path: Path | None
    place_min_confidence: float
    combo_min_hit_prob: dict[str, float]
    win_min_odds: float


def resolve_betting_settings(settings: Mapping[str, Any]) -> BettingSettings:
    """settings dict を「買い方のパラメータ」に変換する。I/O は行わない。

    RACE 画面・シミュレーション (同期/ジョブ)・モデル評価・backtest CLI の 4 経路
    が同じ買い方を再現する必要がある。以前は各経路に同じ数行を複製しており、既定値が
    5 箇所に分散していた。**手作業で一致させ続ける必要がある**状態で、実際に
    シミュレーションのみ win_min_odds を渡し忘れ、Settings を変えても反映されない
    まま実行されていた。
    """
    floors = settings.get("combo_min_hit_prob")
    return BettingSettings(
        probability_model_path=resolve_model_path(settings.get("probability_model_path")),
        place_min_confidence=float(
            settings.get("place_min_hit_prob", _DEFAULTS["place_min_hit_prob"])
        ),
        combo_min_hit_prob=(
            {k: float(v) for k, v in floors.items()}
            if isinstance(floors, dict)
            else dict(DEFAULT_COMBO_MIN_HIT_PROB)
        ),
        win_min_odds=float(settings.get("win_min_odds", _DEFAULTS["win_min_odds"])),
    )
