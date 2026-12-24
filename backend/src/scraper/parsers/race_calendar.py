r"""Parse netkeiba race calendar page → list of race IDs.

Target URL:
  https://db.netkeiba.com/race/list/YYYYMMDD/

実 HTML 構造（2026 年時点で確認済み）:
  <dl class="race_top_data_info fc">
    <dt>1R</dt>
    <dd>
      <a href="/race/202406050901/" title="...">...</a>
      <a href="/race/movie/202406050901">...</a>  ← movie URL は除外
    </dd>
  </dl>

`/race/movie/<id>` は `/race/(\d{12})` パターンに一致しないため（間に `movie/` が入る）、
個別の処理なしで除外される。

If zero race IDs are extracted, raise ParseError so the caller can log and
decide whether to continue or abort.
"""

from __future__ import annotations

import re

from bs4 import BeautifulSoup

from core.logging import get_logger
from core.tracks import is_central_race_id

logger = get_logger(__name__)

_RACE_ID_RE = re.compile(r"race_id=(\d{12})")
_RACE_PATH_RE = re.compile(r"/race/(\d{12})")

# 地方の交流重賞の格 (一覧のレース名の末尾に "(JpnI)" の形で付く)。東京大賞典だけは
# 国際格付けの "(GI)"。地方だけの重賞は "(重賞)" と書かれるので一致しない。
_LOCAL_GRADED_RE = re.compile(r"\((?:Jpn|G)(?:III|II|I|[123])\)")


class ParseError(Exception):
    pass


def parse_race_ids_from_calendar(
    html: str, *, include_nar: bool = False, raise_if_empty: bool = True
) -> list[str]:
    """Extract race IDs from a kaisai_date calendar page.

    Searches all <a> tags whose href contains a 12-digit race_id in either of:
      - ?race_id=<id> query parameter
      - /race/<id>/ path segment

    既定では、中央のレース (競馬場コード 01〜10) と、地方の交流重賞 (Jpn 格と、国際格の
    東京大賞典) を返す。交流重賞は中央の馬の過去走に使うため取り込む (core/tracks.py)。
    ほかの地方のレースも含めるときは include_nar=True を渡す。

    Raises:
        ParseError: 返すレースが 1 件も無い場合 (セレクタの変更が疑われる)。
    """
    soup = BeautifulSoup(html, "lxml")
    race_ids: list[str] = []
    seen: set[str] = set()
    nar_skipped = 0

    for a in soup.find_all("a", href=True):
        href: str = a["href"]
        m = _RACE_ID_RE.search(href) or _RACE_PATH_RE.search(href)
        if not m:
            continue
        race_id = m.group(1)
        if race_id in seen:
            continue
        seen.add(race_id)
        if (
            not include_nar
            and not is_central_race_id(race_id)
            and not _LOCAL_GRADED_RE.search(a.get("title") or a.get_text(strip=True))
        ):
            nar_skipped += 1
            continue
        race_ids.append(race_id)

    if not race_ids:
        # raise_if_empty=False は、開催のない日や、直近で db.netkeiba に未掲載の日を含む
        # 範囲をスキャンする場合に指定する。空でも ERROR ログを出力せずに [] を返す。
        if not raise_if_empty:
            return []
        logger.error(
            "No target race IDs found in calendar HTML — netkeiba page structure may have changed "
            "(skipped %d NAR ids)",
            nar_skipped,
        )
        raise ParseError("No race IDs found in calendar HTML")

    if nar_skipped:
        logger.info(
            "Extracted %d race IDs from calendar (skipped %d NAR)",
            len(race_ids),
            nar_skipped,
        )
    else:
        logger.info("Extracted %d race IDs from calendar", len(race_ids))
    return race_ids
