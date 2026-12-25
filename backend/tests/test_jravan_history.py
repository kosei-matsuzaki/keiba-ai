"""JRA-VAN の蓄積系データの一括取得 (JV-Link は使わず、同じ応答をする代役で確かめる)。"""

from __future__ import annotations

from datetime import date

import pytest

from db.jravan_raw_db import done_periods, iter_records, make_raw_engine, saved_files
from db.odds_db import odds_session_scope
from jobs import fetch_jravan_history as job
from scraper import stop_flag
from scraper.jvlink import JVLink, JVLinkError

PERIOD = ("RACE", "20261201000000-20261225000000")


class FakeCom:
    """``files`` は (ファイル名, レコードのリスト)。``fail_at`` 件目の読み出しで -503 を返す。"""

    def __init__(self, files, code=0, fail_at=None):
        self.files, self.code, self.fail_at, self.opens, self.reads = files, code, fail_at, [], []

    def JVInit(self, _sid):  # noqa: N802
        return 0

    def JVOpen(self, spec, fromtime, option, _r, _d, _t):  # noqa: N802
        self.opens.append((spec, fromtime, option))
        self.queue = [(-3, b"", "")]
        for name, records in self.files:
            self.queue += [(len(r), r + b"\0", name) for r in records] + [(-1, b"", name)]
        self.queue.append((0, b"", ""))
        return self.code, len(self.files), 0, "20261221133820"

    def JVGets(self, buff, _size, _name):  # noqa: N802
        assert len(buff) <= 1, "JV-Link は渡した配列を解放しないので、大きな配列を渡さない"
        code, data, name = self.queue.pop(0)
        if code > 0:
            self.reads.append(data[:code])
            if self.fail_at == len(self.reads):
                self.fail_at = None
                return -503, memoryview(b""), ""
        return code, memoryview(data), name

    def JVSkip(self):  # noqa: N802
        while self.queue[0][0] != -1:
            self.queue.pop(0)

    def JVClose(self):  # noqa: N802
        return 0


FILES = [
    ("RASW1.jvd", ["RA 中山\r\n".encode("cp932"), b"RA2\r\n"]),
    ("SESW1.jvd", [b"SE1\r\n", b"SE2\r\n", b"SE3\r\n"]),
    ("HRSW1.jvd", [b"HR1\r\n"]),
]


@pytest.fixture(autouse=True)
def _quick(monkeypatch):
    monkeypatch.setattr("scraper.jvlink._DOWNLOADING_WAIT", 0)
    stop_flag.clear_stopped()
    yield
    stop_flag.clear_stopped()


@pytest.fixture
def store(tmp_path):
    return make_raw_engine(tmp_path / "raw.db")


def _run(com, store, **kw):
    return job.run(lambda: JVLink(com), store, [PERIOD], job.SETUP, sleep=lambda _s: None, **kw)


def test_saves_every_record_unchanged_and_skips_finished_periods(store):
    com = FakeCom(FILES)
    assert _run(com, store) == 1
    with odds_session_scope(store) as s:
        assert sorted(iter_records(s, "RACE")) == sorted(r for _, rs in FILES for r in rs)
        assert list(iter_records(s, "RACE", "HR")) == [b"HR1\r\n"]
        assert done_periods(s) == {("RACE", f"{job.SETUP}:{PERIOD[1]}")}
    assert _run(com, store) == 0
    assert len(com.opens) == 1


def test_resumes_after_an_error_without_saving_a_partial_file(store):
    com = FakeCom(FILES, fail_at=4)  # SE の 2 件目
    assert _run(com, store) == 1
    assert com.reads.count(b"RA2\r\n") == 1  # 保存済みのファイルは先頭の 1 件だけ読んで飛ばす
    with odds_session_scope(store) as s:
        assert saved_files(s, "RACE") == {n for n, _ in FILES}
        assert list(iter_records(s, "RACE", "SE")) == FILES[1][1]


def test_permanent_errors_and_empty_periods(store):
    with pytest.raises(JVLinkError, match="有効期限"):
        _run(FakeCom([], code=-302), store)
    assert _run(FakeCom([], code=-1), store) == 1


def test_stop_flag_keeps_the_period_unfinished(store):
    com = FakeCom(FILES)

    def stop() -> None:
        if com.reads:
            stop_flag.set_stopped()

    assert _run(com, store, beat=stop) == 0
    with odds_session_scope(store) as s:
        assert saved_files(s, "RACE") == {"RASW1.jvd"}
        assert not done_periods(s)


def test_months_cover_the_whole_period_without_gaps():
    got = job.months(date(1986, 1, 1), date(2026, 12, 25))
    assert got[0] == "20261201000000-20261225000000"
    assert got[-1] == "19860101000000-19860201000000"
    assert all(newer[:14] == older[15:] for newer, older in zip(got, got[1:], strict=False))
    assert len(got) == 12 * 41
    assert job.months(date(2025, 12, 26), date(2026, 1, 1)) == ["20251226000000-20260101000000"]


def test_plan_leaves_out_kinds_the_normal_data_does_not_have():
    specs = {s for s, _ in job.plan(job.MONTHLY + job.WHOLE, date(2026, 1, 1), date(2026, 12, 25), job.NORMAL)}
    assert specs == set(job.MONTHLY + job.WHOLE) - job.SETUP_ONLY


def test_empty_response_is_retried(store):
    """メモリが足りないと、読み出しに成功したのに中身が無いことがある。"""
    com = FakeCom(FILES)
    gets, broken = com.JVGets, []

    def flaky(*args):
        code, data, name = gets(*args)
        if code > 0 and not broken:
            broken.append(name)
            return code, None, name
        return code, data, name

    com.JVGets = flaky
    assert _run(com, store) == 1
    with odds_session_scope(store) as s:
        assert saved_files(s, "RACE") == {n for n, _ in FILES}
