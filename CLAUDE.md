# KEIBA AI

JRA-VAN のデータと予想モデル Edge (`backend/src/ai/edge`、LightGBM) で競馬を予想する個人研究用ツール。FastAPI (`backend/`) と React の管理画面 (`frontend/`)、外出先から見るための公開用サーバー (`cloud/`、Cloudflare Worker) からなる。概要は [README.md](README.md)、仕様と設計は [docs/README.md](docs/README.md) から辿る。

## コマンド

```bash
bash scripts/dev.sh                                    # 依存の同期、migration、API (:8765) と Vite (:5173) の起動

cd backend && uv run pytest                            # 単体は uv run pytest tests/test_foo.py::test_bar
cd backend && uv run ruff check src tests

cd frontend && pnpm test                               # 単体は pnpm test -- foo
cd frontend && pnpm lint
cd frontend && pnpm build

cd cloud && pnpm test
```

取り込み・学習・評価・バックアップの CLI は [docs/operations.md](docs/operations.md) にある。

## 守らないと壊れること

### 構成と環境

- `ai` から `scraper` を呼ばない。`scraper` を呼ぶのは `api` と `jobs` だけ。`api/routers/` にロジックを置かない。依存の向きは [docs/design.md](docs/design.md) に従う
- `data/` のパスは `core/paths.py` の `data_dir()` から組み立てる。`KEIBA_DATA_DIR` で場所が変わり、テストもこれで差し替えている
- `backend/src/main.py` は wheel にコピーされる。router を足したら `cd backend && uv pip install -e . --no-deps --offline` で入れ直す。入れ直さないと pytest からは 404 のままになる
- `lightgbm` は optional の `edge`、`torch` と `lightning` は `nn`、`pywin32` は `jravan` に入っている。`uv sync` に `--extra` を付けないと、入れてあっても消される
- 以前のモデル (Set Transformer) は画面と API から外し、学習済みモデルも 2026-12-27 に削除した。CLI (`ai/` の `edge` 以外、`features/`) は残してある。画面に戻さない
- API に認証は無い。uvicorn は `127.0.0.1` 以外にバインドしない。外から使うのは `cloud/` だけで、アイコンとログイン画面以外はすべてパスワードを確かめてから返す ([docs/cloud.md](docs/cloud.md))
- 公開用の画面は `isRemote` (`frontend/src/lib/remote.ts`) で分ける。画面が新しい API を読むようにしたら、`jobs/publish.py` の送信対象にも足す。足さないと公開用だけ 404 になる。`races`・`edge`・`horses` の応答の形を変えたら `jobs/publish_archive.py` の `_FORMAT` を増やす。増やさないと、公開用の過去のレースだけ古い形のまま残る
- `cloud/` と `frontend/` は main に push すると自動で公開される。テーブルの変更は自動では反映されないため、push の前に適用する ([docs/cloud.md](docs/cloud.md#自動公開の設定))
- ジョブの状態はメモリにしか無く、再起動で消える。永続化するときは先にユーザーの合意を取る

### データ

- スクレイピングのループでは `scraper/stop_flag.py` の `is_stopped()` を毎回見る。見ないと UI からも `KEIBA_SCRAPER_STOP=1` でも止められない
- `race_id` や `horse_id` などの ID は文字列で扱う
- `races` には地方の交流重賞も入っている。対象のレースを選ぶクエリには `is_central_race()` (`db/models/race.py`) を付ける。付けないと学習・評価・画面に地方が混ざり、エラーは出ない
- 予想と画面が読むのは `data/jravan/` の DB で、`data/keiba.db`・`data/odds.db` は netkeiba から作った以前のもの (更新停止)。切り替えは `KEIBA_DB_DIR`。解約時に JRA-VAN の全データを削除するため、`data/jravan/`・`data/jravan.db`・`data/jravan_raw.db` と、バックアップ先の `D:\keiba-ai-backup` 以外に JRA-VAN のデータを保存しない ([docs/jra-van-migration.md](docs/jra-van-migration.md))
- netkeiba からの取得は 2026-12-25 に停止した。再開しない
- JRA-VAN のデータを見てよいのは契約者本人だけ。公開用の閲覧用パスワード (`VIEW_PASSWORD`) は設定しない。`jobs/publish.py` は、設定が無いと確かめられたときだけ送る
- `jravan_raw.db` を取得中に長く読まない (集計など)。書き込みが待ちきれずに取得が止まる
- `payouts.combo` は `1 - 10` のように空白が入り、買い目は `1-10` と書く。突き合わせるときは必ず `core.bet_types.normalize_combo` を通す。通さないと連系が全部外れになる

### モデル

- 特徴量は、対象レースの日付より前の情報だけで作る (`Race.date < 対象日`)。馬・騎手・調教師の ID は特徴量に入れない
- 過去のレースには、そのレースより前の年だけで学習した検証時の予測を返す (`ai/edge/service.py`)。運用モデルで予測すると、結果を学習した状態の値になり、成績が良く見える
- 画面の購入候補と成績は、発走の約 6 分前のオッズで固定した値だけを使う (`ai/edge/prerace.py`)。開いた時点の最新のオッズで選び直すと、締切後のオッズで選んだ、実際には買えない候補の成績になる
- `python -m ai.edge.prerace` と `python -m ai.edge.train` は、終わると `data/models/edge/current.txt` を新しいモデルに書き換える。運用モデルを替えるかどうかは、前進検証の結果をユーザーに見せて決めてもらう
- 単勝・複勝の予測は `ai/edge/value.py`、連系 (試験中) は `ai/edge/combo.py`、購入額は `ai/edge/staking.py` (基準額 1 万円のケリー配分、100 円単位の四捨五入)。購入候補は購入額が 0 円でない馬と組で、単勝 60 倍未満の制限は無い。`ai/edge/model.py`・`timing.py`・`train.py` は以前の方法との比較用で、画面には使わない。同じ検証期間を見て条件を調整し直すと、回収率が見かけだけ上がる
- 以前のモデルの CLI を触る前に [docs/archive/set-transformer.md](docs/archive/set-transformer.md) を読む。`predict_race` 系に `session=` を渡さない、特徴量を変える環境変数に `KEIBA_DISABLE_FRAME_CACHE=1` を付けない、backtest で `--start` を省く、のいずれもエラーにならず値だけが狂う

### 画面と文書

- `shadcn` の CLI は使わず、`frontend/src/components/ui/` に手で書く。Tailwind の `fontSize` と `borderRadius` は差し替えてあり、`text-xl` や `rounded-lg` は効かない。使える値は [docs/ui-style.md](docs/ui-style.md) にある
- 回収率の数値は [docs/ai-model.md](docs/ai-model.md) の「OOS 実測」を正本とし、ここには書かない
- `README.md` の `portfolio:begin` から `portfolio:end` までは portfolio-site から生成される。直すなら生成元を直す

## 日本語を直すとき

文書や画面の文言の日本語を直すときは `/nihongo <範囲>` を使う。
