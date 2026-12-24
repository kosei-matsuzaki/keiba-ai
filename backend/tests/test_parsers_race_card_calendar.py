"""Tests for race-card calendar parser (race.netkeiba.com/top/race_list.html)."""

from __future__ import annotations

from pathlib import Path

import pytest

from scraper.parsers.race_card_calendar import (
    ParseError,
    parse_post_times_from_card_calendar,
    parse_race_ids_from_card_calendar,
)

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture()
def card_calendar_html() -> str:
    return (FIXTURES / "race_card_calendar_20260505.html").read_text(encoding="utf-8")


def test_extracts_central_race_ids(card_calendar_html: str) -> None:
    """フィクスチャの中央レース (東京2本と京都2本) が抽出されること。"""
    race_ids = parse_race_ids_from_card_calendar(card_calendar_html)
    assert race_ids == [
        "202605010101",
        "202605010111",
        "202608070901",
        "202608070911",
    ]


def test_no_duplicates(card_calendar_html: str) -> None:
    race_ids = parse_race_ids_from_card_calendar(card_calendar_html)
    assert len(race_ids) == len(set(race_ids))


def test_race_id_format(card_calendar_html: str) -> None:
    race_ids = parse_race_ids_from_card_calendar(card_calendar_html)
    for rid in race_ids:
        assert len(rid) == 12
        assert rid.isdigit()


def test_nar_excluded_by_default(card_calendar_html: str) -> None:
    """地方 (NAR) の大井レース (track code 44) はデフォルトで除外されること。"""
    race_ids = parse_race_ids_from_card_calendar(card_calendar_html)
    assert "202644010101" not in race_ids


def test_include_nar_keeps_all(card_calendar_html: str) -> None:
    """include_nar=True で地方も含めて返すこと。"""
    race_ids = parse_race_ids_from_card_calendar(card_calendar_html, include_nar=True)
    assert "202644010101" in race_ids
    # 中央も含まれる
    assert "202605010101" in race_ids


def test_raises_parse_error_on_empty_html() -> None:
    with pytest.raises(ParseError):
        parse_race_ids_from_card_calendar("<html><body><p>no races</p></body></html>")


def test_raises_parse_error_when_only_nar() -> None:
    """中央のレースが 1 件もない HTML では ParseError が発生する。"""
    html = """
    <html><body>
      <a href="/race/shutuba.html?race_id=202644010101">大井 1R</a>
      <a href="/race/shutuba.html?race_id=202655010101">佐賀 1R</a>
    </body></html>
    """
    with pytest.raises(ParseError):
        parse_race_ids_from_card_calendar(html)


def test_allow_empty_returns_empty_for_no_kaisai_page() -> None:
    """開催のない日の race_list_sub.html (空の RaceList_Box) は、allow_empty=True なら [] を返す。"""
    html = (
        '<div class="RaceList_Body RaceList_Top" id="RaceTopRace">'
        '<div class="RaceList_Box clearfix"></div></div>'
    )
    assert parse_race_ids_from_card_calendar(html, allow_empty=True) == []


def test_allow_empty_returns_empty_when_only_nar() -> None:
    """NAR のみの HTML も allow_empty=True なら [] を返す (構造は正常と判断する)。"""
    html = """
    <html><body>
      <a href="/race/shutuba.html?race_id=202644010101">大井 1R</a>
    </body></html>
    """
    assert parse_race_ids_from_card_calendar(html, allow_empty=True) == []


def test_allow_empty_still_raises_on_unrecognized_html() -> None:
    """race_id も RaceList 系コンテナもない HTML では、allow_empty=True でも ParseError が発生する。"""
    with pytest.raises(ParseError):
        parse_race_ids_from_card_calendar(
            "<html><body><p>maintenance</p></body></html>", allow_empty=True
        )


def test_central_only_filter_inline() -> None:
    """インライン HTML で、JRA 中央のレースのみに絞り込まれること。"""
    html = """
    <html><body>
      <a href="/race/shutuba.html?race_id=202605010101">東京 1R</a>
      <a href="/race/shutuba.html?race_id=202608070901">京都 1R</a>
      <a href="/race/shutuba.html?race_id=202644010103">大井 3R</a>
    </body></html>
    """
    race_ids = parse_race_ids_from_card_calendar(html)
    assert race_ids == ["202605010101", "202608070901"]
    assert "202644010103" not in race_ids


def test_post_times_from_race_day_list() -> None:
    html = (FIXTURES / "race_card_calendar_20261213.html").read_text(encoding="utf-8")
    times = parse_post_times_from_card_calendar(html, "2026-12-13")
    assert len(times) == 36
    assert times["202606050401"] == "2026-12-13T09:50:00+09:00"
    assert set(times) == set(parse_race_ids_from_card_calendar(html))


def test_post_times_skip_rows_without_time() -> None:
    """出馬表の確定前は一覧の時刻欄が空のため、その行を除外する。"""
    html = """
    <ul><li class="RaceList_DataItem">
      <a href="../race/shutuba.html?race_id=202606050501&rf=race_list">
        <span class="RaceList_Itemtime"> </span></a></li>
    <li class="RaceList_DataItem">
      <a href="../race/shutuba.html?race_id=202606050511&rf=race_list">
        <span class="RaceList_Itemtime">15:25 </span></a></li></ul>
    """
    assert parse_post_times_from_card_calendar(html, "2026-12-19") == {
        "202606050511": "2026-12-19T15:25:00+09:00"
    }
