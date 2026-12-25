#!/usr/bin/env bash
# ブラウザ確認用 dev サーバ一発起動。
# - Python deps を uv sync
# - DB migration を alembic upgrade head（新規テーブル/列の同期）
# - Frontend deps を pnpm install
# - uvicorn (port 8765) + Vite を並列起動
#
# Ctrl-C で `trap 'kill 0' EXIT` により全子プロセス停止。
# PR 取り込み直後でもこれ一本で動かせるように、依存同期と migration を毎回実行する。
set -e

SCRIPT_DIR=$(dirname "$(readlink -f "$0")")
REPO_ROOT="$SCRIPT_DIR/.."

trap 'kill 0' EXIT

# TLS を傍受するアンチウイルス/プロキシ配下では、uv 同梱のルート証明書だと
# pypi への接続が `invalid peer certificate: UnknownIssuer` で失敗する。
# native-tls = OS の証明書ストアを使う指定で、傍受用ルートは OS 側に入っている
# ため通る。素の環境でも OS ストアを使うだけなので影響はない。
export UV_NATIVE_TLS="${UV_NATIVE_TLS:-1}"

echo "[dev] Syncing backend dependencies (uv sync --extra nn --extra edge --extra jravan)..."
# --extra nn: 以前のモデル (Set Transformer) の CLI とテストが torch を使用する。
#
# --extra edge: 予想モデル Edge (ai/edge) の LightGBM。付けないと、入れてあっても消される。
#
# --extra jravan: JRA-VAN の JV-Link を呼び出す pywin32。Windows 以外では何も入らない。
#
# ネットワーク不通で sync に失敗しても、既存の .venv で dev サーバは動かせる。
# ここで set -e により全体が止まると「起動すらできない」になるので警告に留める。
if ! ( cd "$REPO_ROOT/backend" && uv sync --extra nn --extra edge --extra jravan ); then
    echo "[dev] WARNING: uv sync に失敗しました。既存の .venv のまま続行します。"
fi

echo "[dev] Applying database migrations (alembic upgrade head)..."
( cd "$REPO_ROOT/backend" && uv run --no-sync alembic upgrade head )

# Frontend deps: pnpm-lock.yaml が node_modules/.modules.yaml より新しいときだけ install。
# pnpm install を毎回走らせると Windows でファイルロック起因の EACCES
# (.ignored_eslint / .ignored_autoprefixer 等) を踏みやすいため、PR 取り込み等で
# lockfile が更新されたタイミングだけ install を実行する。
LOCKFILE="$REPO_ROOT/frontend/pnpm-lock.yaml"
MODULES_MARKER="$REPO_ROOT/frontend/node_modules/.modules.yaml"
if [[ -f "$MODULES_MARKER" && "$MODULES_MARKER" -nt "$LOCKFILE" ]]; then
    echo "[dev] Frontend deps already in sync with pnpm-lock.yaml — skipping pnpm install"
else
    echo "[dev] Installing frontend dependencies (pnpm install)..."
    ( cd "$REPO_ROOT/frontend" && pnpm install )
fi

echo "[dev] Starting FastAPI backend on http://127.0.0.1:8765 ..."
# WATCHFILES_FORCE_POLLING=true: Windows + Git Bash 環境で uvicorn --reload の
# multiprocessing 子プロセス起動が WinError 87 で死ぬ問題への回避策。
# native fs event の代わりにポーリングを使うことでシグナル伝播の不具合を避ける。
( cd "$REPO_ROOT/backend" && WATCHFILES_FORCE_POLLING=true uv run --no-sync uvicorn main:app --host 127.0.0.1 --port 8765 --reload --reload-dir src ) &

echo "[dev] Starting Vite dev server (browse to http://localhost:5173) ..."
( cd "$REPO_ROOT/frontend" && pnpm dev ) &

wait
