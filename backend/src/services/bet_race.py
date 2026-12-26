"""購入記録に添えるレースの情報。画面が日付やレースごとにまとめ、条件ごとに集計するのに使う。"""

from __future__ import annotations

from db.models.race import Race

_FIELDS = (
    "date", "course", "name", "race_class", "surface", "distance", "track_condition", "n_runners", "post_time",
)


def race_info(race: Race) -> dict:
    return {k: getattr(race, k) for k in _FIELDS}
