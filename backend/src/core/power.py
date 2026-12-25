"""PC のスリープを抑える。"""

from __future__ import annotations

import sys


def keep_awake(on: bool) -> None:
    """このプロセスが動いている間だけ有効で、終了すると元に戻る。Windows 以外では何もしない。"""
    if sys.platform == "win32":
        import ctypes

        continuous, system_required = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(continuous | (system_required if on else 0))
