"""馬連の時系列オッズから、発走の約 6 分前の全部の組のオッズを取り出す (edge_combo_value.py が使う)。"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd
from sqlalchemy import select

from ai.edge.path import QUINELLA, at_decision
from core.paths import data_dir
from db.jravan_db import OddsSeries, make_jravan_engine
from db.jravan_records import parse_odds
from db.odds_db import odds_session_scope


def read(ids: list[str]) -> pd.DataFrame:
    race, key, odds = [], [], []
    with odds_session_scope(make_jravan_engine()) as s:
        for i in range(0, len(ids), 50):
            stmt = select(OddsSeries).where(OddsSeries.dataspec == QUINELLA, OddsSeries.race_id.in_(ids[i : i + 50]))
            for series in s.scalars(stmt).all():
                record = at_decision(series)
                for combo, v in (parse_odds(record).get("馬連", {}) if record else {}).items():
                    a, b = sorted(map(int, combo.split("-")))
                    race.append(series.race_id)
                    key.append(a * 100 + b)
                    odds.append(v[0])
            s.expunge_all()
    return pd.DataFrame({"race_id": pd.Categorical(race), "key": np.array(key, "int16"), "odds": np.array(odds, "float32")})


def main() -> None:
    with odds_session_scope(make_jravan_engine()) as s:
        ids = sorted(s.scalars(select(OddsSeries.race_id).where(OddsSeries.dataspec == QUINELLA, OddsSeries.race_id >= "2009")))
    parts = [ids[i : i + 500] for i in range(0, len(ids), 500)]
    with ProcessPoolExecutor(5) as ex:
        tables = list(ex.map(read, parts))
    race = pd.api.types.union_categoricals([t["race_id"] for t in tables])
    out = pd.concat([t.drop(columns="race_id") for t in tables], ignore_index=True).assign(race_id=race)
    path = data_dir() / "jravan" / "experiments" / "combos" / "quinella-6min.pkl"
    out.to_pickle(path)
    print(len(ids), out["race_id"].nunique(), len(out))


if __name__ == "__main__":
    main()
