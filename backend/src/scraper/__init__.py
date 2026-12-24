"""netkeiba スクレイパー。

import 時に TLS 環境のワークアラウンドを適用する。TLS 傍受を行うアンチウイルス
(Norton 等) が設定する ``SSLKEYLOGFILE`` は、プロセスを abort させるため例外として
捕捉できない。HTTPS 接続を行う entry point (API / 各 ingest CLI) の一つでも適用が漏れると
プロセスが異常終了するため、個々の呼び出し側ではなくここに集約している。
詳細は :mod:`core.tls` を参照。
"""

from __future__ import annotations

from core.tls import install_tls_workarounds

install_tls_workarounds()
