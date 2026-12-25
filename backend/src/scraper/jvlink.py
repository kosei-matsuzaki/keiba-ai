"""JRA-VAN の JV-Link (64bit 版) を呼び出して、レースごとの速報系データを受け取る。

JV-Link は Windows の COM として動く別のソフトウェアで、通信と認証はその中で行われる。
インストールと設定の手順は docs/jra-van-migration.md にある。

レコードは解析せず、受け取ったバイト列のまま返す (解析は ``db.jravan_db``)。
"""

from __future__ import annotations

import time
from typing import Any

# 時系列オッズ。値はレコードの種別
WIN_PLACE = "0B41"  # O1: 単勝・複勝・枠連
QUINELLA = "0B42"  # O2: 馬連
# 速報オッズ。O1〜O6 の全券種で、取得した時点の値だけが返る
ALL_ODDS = "0B30"

# 名前 (JVDTLab.JVLink) では呼び出さない。32bit 版と共有の登録で、32bit 版をアンインストールすると消える
_CLSID = "{2AB1774D-0C41-11D7-916F-0003479BEB3F}"
_SID = "UNKNOWN"  # 仕様書が開発中のソフトウェアに指定している値
_BUFFER = 110_000
_DOWNLOADING_WAIT = 0.2
_DOWNLOADING_LIMIT = 300  # 約 1 分

_NO_DATA = -1
_MESSAGES = {
    -111: "データ種別の指定が不正です",
    -114: "レースの指定が不正です",
    -201: "JVInit が行われていません",
    -202: "前回の取得が閉じられていません",
    -211: "JV-Link の設定が不正です。設定画面で、データの保存先に存在するフォルダを指定してください",
    -301: "認証エラーです。同じ利用キーを複数の PC で使用していないか確認してください",
    -302: "利用キーの有効期限が切れています",
    -303: "利用キーが設定されていません。サービス「JVLink64Agent」が起動しているかも確認してください",
    -305: "利用規約に同意していません。JV-Link の画面で規約を確認してください",
    -401: "JV-Link の内部エラーです",
    -411: "サーバーエラーです (404)",
    -412: "サーバーエラーです (403)",
    -413: "サーバーエラーです",
    -421: "サーバーの応答が不正です",
    -431: "サーバーの内部エラーです",
    -502: "ダウンロードに失敗しました",
    -503: "ダウンロードしたファイルが見つかりません",
    -504: "サーバーがメンテナンス中です",
}
# 時間をおけば解消する可能性があるもの。それ以外は、設定を直すまで何度実行しても失敗する
_TRANSIENT = {-402, -403, -411, -412, -413, -421, -431, -502, -503}


class JVLinkError(Exception):
    def __init__(self, method: str, code: int) -> None:
        self.code = code
        self.transient = code in _TRANSIENT
        super().__init__(f"{method}: {_MESSAGES.get(code, 'エラーが発生しました')} ({code})")


class JVLinkUnavailable(Exception):
    """JV-Link か pywin32 が入っていない。"""


def race_key(race_id: str, date: str) -> str:
    """JV-Link のレースの指定 (YYYYMMDDJJKKHHRR)。``race_id`` は netkeiba の 12 桁。"""
    if len(race_id) != 12 or not race_id.isdigit():
        raise ValueError(f"race_id が 12 桁の数字ではありません: {race_id}")
    return date.replace("-", "") + race_id[4:]


def _connect() -> Any:
    try:
        import win32com.client
    except ImportError as e:
        raise JVLinkUnavailable(
            "pywin32 が入っていません。uv sync に --extra jravan を付けて実行してください"
        ) from e
    try:
        return win32com.client.Dispatch(_CLSID)
    except Exception as e:  # pywintypes.com_error
        raise JVLinkUnavailable(
            "64bit 版の JV-Link を呼び出せません。JRA-VAN のサイトの「無料体験」から入るのは 32bit 版なので、"
            f"開発者向けページの SDK (64bit) に入っている JV-Link.exe をインストールしてください ({e})"
        ) from e


class JVLink:
    def __init__(self, com: Any | None = None) -> None:
        self._com = com if com is not None else _connect()
        code = int(self._com.JVInit(_SID))
        if code != 0:
            raise JVLinkError("JVInit", code)

    def fetch(self, dataspec: str, key: str) -> list[bytes]:
        """1 レース分のレコード。提供されていなければ空のリスト。"""
        code = int(self._com.JVRTOpen(dataspec, key))
        try:
            if code == _NO_DATA:
                return []
            if code != 0:
                raise JVLinkError("JVRTOpen", code)
            return self._read()
        finally:
            self._com.JVClose()

    def _read(self) -> list[bytes]:
        records: list[bytes] = []
        waited = 0
        while True:
            code, data, *_ = self._com.JVGets(bytearray(_BUFFER), _BUFFER, bytearray())
            code = int(code)
            if code > 0:
                records.append(bytes(data)[:code])
            elif code == 0:
                return records
            elif code == -3 and waited < _DOWNLOADING_LIMIT:  # ダウンロード中
                waited += 1
                time.sleep(_DOWNLOADING_WAIT)
            elif code != -1:  # -1 はファイルの切り替わりなので読み続ける
                raise JVLinkError("JVGets", code)
