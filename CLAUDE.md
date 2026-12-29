# KEIBA AI

JRA-VAN のデータと予想モデル Edge (`backend/src/ai/edge`、LightGBM) で競馬を予想する個人研究用ツール。FastAPI (`backend/`)、React の画面 (`frontend/`)、外出先から見るための公開用サーバー (`cloud/`、Cloudflare Worker) からなる。概要は [README.md](README.md)、仕様と設計は [docs/README.md](docs/README.md) から辿る。

## コマンド

```bash
bash scripts/dev.sh                       # 依存の同期、migration、API (:8765) と Vite (:5173) の起動
cd backend && uv run pytest               # 単体は uv run pytest tests/test_foo.py::test_bar
cd backend && uv run ruff check src tests
cd frontend && pnpm test                  # 単体は pnpm test -- foo。ほかに pnpm lint、pnpm build
cd frontend && pnpm dev:demo              # 架空のデータで画面だけを開く (API は不要)
cd cloud && pnpm test
```

取り込み・学習・評価・バックアップの CLI は [docs/operations.md](docs/operations.md) にある。

## 構成と環境

- `scraper` を呼ぶのは `api` と `jobs` だけ。`ai` からは呼ばない。`api/routers/` にロジックを置かない ([docs/design.md](docs/design.md))
- `data/` のパスは `core/paths.py` の `data_dir()` から組み立てる。テストは `KEIBA_DATA_DIR` で場所を差し替えている
- `backend/src/main.py` は wheel にコピーされる。router を足したら `cd backend && uv pip install -e . --no-deps --offline` で入れ直す。入れ直さないと pytest からは 404 のままになる
- `uv sync` には `--extra edge --extra nn --extra jravan` を付ける。付けないと `lightgbm`・`torch`・`pywin32` が消される
- API に認証は無い。uvicorn は `127.0.0.1` 以外にバインドしない。外から使うのは `cloud/` だけ ([docs/cloud.md](docs/cloud.md))
- `cloud/` と `frontend/` は main に push すると自動で公開される。テーブルの変更は反映されないため、push の前に適用する ([手順](docs/cloud.md#自動公開の設定))
- 公開用の画面は `isRemote` (`frontend/src/lib/remote.ts`) で分ける。画面が新しい API を読むようにしたら `jobs/publish.py` の送信対象にも足す。足さないと公開用だけ 404 になる
- `races`・`edge`・`horses` の応答の形を変えたら `jobs/publish_archive.py` の `_FORMAT` を増やす。増やさないと、公開用の過去のレースだけ古い形のまま残る
- ジョブの状態はメモリにしか無く、再起動で消える。永続化するときは先にユーザーの合意を取る

## データ

- 予想と画面が読むのは `data/jravan/` の DB。`data/keiba.db`・`data/odds.db` は netkeiba から作った以前のもので、更新しない。netkeiba からの取得は再開しない
- JRA-VAN のデータを見てよいのは契約者本人だけ。公開用の閲覧用パスワード (`VIEW_PASSWORD`) は設定しない。文書や README に載せる画面写真は、デモモードの架空のデータで撮る (`frontend/scripts/screenshots.mjs`)
- 解約時に全データを削除するため、`data/jravan/`・`data/jravan.db`・`data/jravan_raw.db`・`D:\keiba-ai-backup` 以外に JRA-VAN のデータを保存しない ([docs/jra-van-migration.md](docs/jra-van-migration.md))
- `jravan_raw.db` を取得中に長く読まない (集計など)。書き込みが待ちきれずに取得が止まる
- 取得のループでは `scraper/stop_flag.py` の `is_stopped()` を毎回見る。見ないと、画面からも `KEIBA_SCRAPER_STOP=1` でも止められない
- `races` には地方の交流重賞も入っている。対象のレースを選ぶクエリには `is_central_race()` (`db/models/race.py`) を付ける。付けなくてもエラーは出ず、学習・評価・画面に地方が混ざる
- `race_id` や `horse_id` などの ID は文字列で扱う
- `payouts.combo` は `1 - 10`、買い目は `1-10` と書く。突き合わせるときは `core.bet_types.normalize_combo` を通す。通さないと連系がすべて不的中になる

## モデル

- 特徴量は、対象レースの日付より前の情報だけで作る (`Race.date < 対象日`)。馬・騎手・調教師の ID は特徴量に入れない
- 過去のレースには、そのレースより前の年だけで学習した検証時の予測を返す (`ai/edge/service.py`)。運用モデルで予測すると、結果を学習した値になり、成績が良く見える
- 購入候補と成績は、発走の約 6 分前のオッズで固定した値だけを使う (`ai/edge/prerace.py`)。最新のオッズで選び直すと、実際には購入できない候補の成績になる
- 予測は単勝・複勝が `ai/edge/value.py`、連系が `combo.py`、購入額が `staking.py`。購入額が 0 円でない馬と組が購入候補になる。`model.py`・`timing.py`・`train.py` の予測と購入条件 (単勝 60 倍未満など) は以前の方法との比較用で、画面に出さない
- `python -m ai.edge.prerace` と `python -m ai.edge.train` は、終わると `data/models/edge/current.txt` を新しいモデルに書き換える。運用モデルを替えるかどうかは、前進検証の結果をユーザーに見せて決めてもらう
- 同じ検証期間を見て条件を調整し直さない。回収率が見かけだけ上がる。回収率の数値は [docs/ai-model.md](docs/ai-model.md#oos-実測) を正本とし、ここには書かない
- 以前のモデル (Set Transformer) は CLI だけを残してある (`ai/` の `edge` 以外、`features/`)。画面と API に戻さない。触る前に [docs/archive/set-transformer.md](docs/archive/set-transformer.md) を読む。`predict_race` に `session=` を渡さない、特徴量を変える環境変数に `KEIBA_DISABLE_FRAME_CACHE=1` を付けない、のどちらもエラーにならず値だけが狂う

## 画面と文書

- 画面のデザインを変えるときは [docs/ui-style.md](docs/ui-style.md) の決まりとトークン (`frontend/src/globals.css`、`frontend/tailwind.config.ts`) に従い、部品に色や余白の値を直接書かない。`fontSize` と `borderRadius` は差し替えてあり、`text-xl` や `rounded-lg` は効かない
- 決まりをまとめ直すときは `/ui` を使う。`/ui` のいう `design.md` は、ここでは `docs/ui-style.md` を指す。`docs/design.md` はアーキテクチャの文書なので、デザインの決まりを書かない
- `shadcn` の CLI は使わず、`frontend/src/components/ui/` に手で書く
- 文書や画面の文言の日本語を直すときは `/nihongo <範囲>` を使う
- `README.md` の `portfolio:begin` から `portfolio:end` までは portfolio-site から生成される。直すなら生成元を直す
