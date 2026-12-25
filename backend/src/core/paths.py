"""Canonical path resolution for all data directories.

All paths are resolved relative to the repository root so that the package
works regardless of the current working directory.
"""

from __future__ import annotations

import os
from pathlib import Path


def _repo_root() -> Path:
    """Walk up from this file to find the repository root (contains .git)."""
    candidate = Path(__file__).resolve()
    for parent in candidate.parents:
        if (parent / ".git").exists():
            return parent
    # Fallback: assume cwd is inside the repo
    return Path.cwd()


def data_dir() -> Path:
    """Return the data directory, creating it if necessary."""
    env_val = os.getenv("KEIBA_DATA_DIR", "")
    d = Path(env_val) if env_val else _repo_root() / "data"
    d.mkdir(parents=True, exist_ok=True)
    return d


def raw_dir() -> Path:
    return data_dir() / "raw"


def raw_path(yyyy: str, mm: str, filename: str) -> Path:
    """Return (and create) the cache path for a dated HTML file."""
    p = raw_dir() / yyyy / mm
    p.mkdir(parents=True, exist_ok=True)
    return p / filename


def db_dir() -> Path:
    """keiba.db と odds.db、そこから計算したキャッシュの場所。

    JRA-VAN から作ったデータベース (``data/jravan/``) があればそれを使い、無ければ ``data/`` を使う。
    netkeiba から作った以前のデータベースを使うときは ``KEIBA_DB_DIR`` に ``data/`` の場所を指定する。
    モデルと設定は ``data_dir()`` に置いて共用する。
    """
    env_val = os.getenv("KEIBA_DB_DIR", "")
    if env_val:
        d = Path(env_val)
    else:
        d = jravan_dir() if (jravan_dir() / "keiba.db").exists() else data_dir()
    d.mkdir(parents=True, exist_ok=True)
    return d


def jravan_dir() -> Path:
    """JRA-VAN のデータから作るデータベースの場所。解約時は中身をすべて削除する。"""
    return data_dir() / "jravan"


def uses_jravan() -> bool:
    """予想と画面が、JRA-VAN のデータから作ったデータベースを読んでいるか。"""
    return db_dir().resolve() == jravan_dir().resolve()


def db_path() -> Path:
    return db_dir() / "keiba.db"


def odds_db_path() -> Path:
    """Separate SQLite file for scraped confirmed combination odds.

    Kept apart from keiba.db so the large, write-heavy (and fully
    re-scrapeable) odds dataset can never corrupt the irreplaceable
    race/entry data. See db/odds_db.py.
    """
    env_val = os.getenv("KEIBA_ODDS_DB", "")
    return Path(env_val) if env_val else db_dir() / "odds.db"
