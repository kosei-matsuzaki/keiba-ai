# KEIBA AI

netkeiba のデータと Set Transformer で競馬を予想する個人研究用ツール。FastAPI (`backend/`) と React の管理画面 (`frontend/`)、外出先から見るための公開用サーバー (`cloud/`、Cloudflare Worker) からなる。概要は [README.md](README.md)、仕様と設計は [docs/README.md](docs/README.md) から辿る。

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
- `torch` と `lightning` は optional の `nn` に入っている。無い環境ではモデルの読み込みと予測が `ModuleNotFoundError` になる
- API に認証は無い。uvicorn は `127.0.0.1` 以外にバインドしない。外から使うのは `cloud/` だけで、アイコンとログイン画面以外はすべてパスワードを確かめてから返す ([docs/cloud.md](docs/cloud.md))
- 公開用の画面は `isRemote` (`frontend/src/lib/remote.ts`) で分ける。画面が新しい API を読むようにしたら、`jobs/publish.py` の送信対象にも足す。足さないと公開用だけ 404 になる
- ジョブの状態はメモリにしか無く、再起動で消える。永続化するときは先にユーザーの合意を取る

### データ

- スクレイピングのループでは `scraper/stop_flag.py` の `is_stopped()` を毎回見る。見ないと UI からも `KEIBA_SCRAPER_STOP=1` でも止められない
- `race_id` や `horse_id` などの ID は文字列で扱う
- `races` には地方の交流重賞も入っている。対象のレースを選ぶクエリには `is_central_race()` (`db/models/race.py`) を付ける。付けないと学習・評価・画面に地方が混ざり、エラーは出ない
- `payouts.combo` は `1 - 10` のように空白が入り、買い目は `1-10` と書く。突き合わせるときは必ず `core.bet_types.normalize_combo` を通す。通さないと連系が全部外れになる

### 特徴量とモデル

- 特徴量は、対象レースの日付より前の情報だけで作る (`Race.date < 対象日`)。馬・騎手・調教師の ID は `FEATURE_COLUMNS` (`features/builder.py`) に入れない
- 特徴量を変える環境変数を使うときは `KEIBA_DISABLE_FRAME_CACHE=1` も付ける。キャッシュのキーに環境変数が入らないので、付けないと古い特徴量のまま学習が正常に終わる
- `predict_race` 系には `session=` を渡す。渡さないと過去走が 0 で埋まり、エラーも出ずに回収率だけが落ちる
- 損失や監視指標で使うオッズは、標準化前の `odds_win_raw` と `place_ret_raw` を使う。`odds_win` は標準化されている
- backtest には `--start` で学習終了より後の日付を渡す。省くと学習期間を含んだ値が出る

### 買い目と設定

- Set Transformer の 2 モデルでは、買うかどうかを EV で決めない (期待値で選ぶのは割安度モデル `ai/edge` だけ)。戻す提案をする前に [docs/set-transformer.md](docs/set-transformer.md) の「推奨ベットルール」を読む
- 馬を選ぶのは active モデル、的中確率を出すのは `probability_model_path` の確率モデル。確率モデルに馬を選ばせると回収率が落ちる
- 設定の項目を足したら `api/routers/settings.py` の `_dict_to_response` にも足す。キー名を間違えてもエラーにならず、画面には既定値が返る

### 画面と文書

- `shadcn` の CLI は使わず、`frontend/src/components/ui/` に手で書く。Tailwind の `fontSize` と `borderRadius` は差し替えてあり、`text-xl` や `rounded-lg` は効かない。使える値は [docs/ui-style.md](docs/ui-style.md) にある
- 回収率の数値は [docs/ai-model.md](docs/ai-model.md) の「OOS 実測」を正本とし、ここには書かない
- `README.md` の `portfolio:begin` から `portfolio:end` までは portfolio-site から生成される。直すなら生成元を直す

## 日本語を直すとき

文書や画面の文言の日本語を直すときは `/nihongo <範囲>` を使う。
