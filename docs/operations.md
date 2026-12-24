# KEIBA AI — 運用ガイド

関連ドキュメント: [spec.md](spec.md) / [design.md](design.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md) / [set-transformer.md](set-transformer.md)

起動、データの取り込み、モデルの学習、障害への対応の手順をまとめる。

| やりたいこと | 節 |
|---|---|
| アプリを起動する | [起動](#起動) |
| 開催日の更新をすべて自動で行う | [開催日の自動更新](#開催日の自動更新) |
| スマートフォンから見る | [cloud.md](cloud.md) |
| 今週のレースの出馬表とオッズを取得する | [出馬表とオッズの取得](#出馬表とオッズの取得) |
| 発走直前のオッズを残す | [発走前オッズの記録](#発走前オッズの記録開催日に自動) |
| 終わったレースの結果を取り込む | [結果と確定オッズの取り込み](#結果と確定オッズの取り込み) |
| 買い候補を選ぶモデルを新しいデータで学習する | [割安度モデルの学習](#割安度モデルの学習) |
| 過去数年分のデータをそろえる | [過去分の取り込み](#過去分の取り込み) |
| 連系の買い目に使用するモデルを学習し、切り替える | [Set Transformer の再学習サイクル](#set-transformer-の再学習サイクル) |
| データを失わないようにする | [バックアップ](#バックアップ) |
| 取り込みを停止する、進み具合を確認する | [停止と進捗の確認](#停止と進捗の確認) |
| エラーの原因を調べる | [困ったとき](#困ったとき) |
| netkeiba から停止を求められた | [規約上の注意](#規約上の注意) |

コマンドは Git Bash の書き方で示す。**`uv run` で始まるものは、`backend/` に移動してから実行する。**

---

## 起動

### 初回セットアップ

[uv](https://docs.astral.sh/uv/)、Python 3.12 以上、Node.js 20 LTS 以上、pnpm（`npm install -g pnpm`）が必要である。

```bash
cd backend
uv sync --extra nn --extra edge   # nn: Set Transformer、edge: 割安度モデル
uv run alembic upgrade head       # data/keiba.db を作成する

cd ../frontend
pnpm install
```

- **`alembic upgrade head` は、API や取り込みを初めて実行する前に行う。** 先に実行すると、API や取り込みがテーブルを作成し、
  マイグレーションが `table races already exists` で失敗する
- `data/odds.db`（オッズ）は Alembic の管理外で、初回アクセス時に自動で作成される
- 取り込んだデータと学習済みモデルはリポジトリに含まれないため、初回は空の画面が表示される。
  [過去分の取り込み](#過去分の取り込み)、モデルの学習の順に進める
- **netkeiba にアクセスする前に、User-Agent を個人研究の目的と連絡先に変更する。**
  環境変数 `KEIBA_USER_AGENT` で指定する。設定画面の User-Agent と取り込み間隔は、現在の実装では実際の取得に反映されない

### 開発サーバ起動

```bash
bash scripts/dev.sh
# → http://localhost:5173 (画面) / http://127.0.0.1:8765 (API)。Ctrl-C ですべて停止する
```

`dev.sh` は、起動のたびに次の処理を行う。

| 手順 | 動作 |
|---|---|
| `uv sync --extra nn --extra edge` | 失敗しても警告を表示し、既存の `.venv` のまま続行する |
| `alembic upgrade head` | 未適用のマイグレーションを適用する。失敗するとそこで停止する |
| `pnpm install` | `pnpm-lock.yaml` が更新されたときのみ実行する |
| uvicorn と Vite | 並列に起動する |

個別に起動する場合は、次のコマンドを使用する。

```bash
# API（backend/ で実行）
uv run uvicorn main:app --host 127.0.0.1 --port 8765 --reload

# 画面（別のターミナルで、frontend/ で実行）
pnpm dev
```

- API に認証はないため、`127.0.0.1` 以外で待ち受けない
- アンチウイルスソフトなどが HTTPS 通信を検査する環境では、API と取り込みのコマンドに `KEIBA_TLS_RELAX_STRICT=1` を付ける。
  付けないと取得がすべて失敗する（→ [取り込みの失敗](#取り込みの失敗)）
- 別のポートを使用する場合は、API を `--port 9000` で、画面を `VITE_KEIBA_API_BASE_URL=http://127.0.0.1:9000 pnpm dev` で起動する
- 環境変数の一覧は [spec.md](spec.md#環境変数) にある

---

## 毎週の作業

| 時期 | 作業 | 方法 |
|---|---|---|
| 出馬表の確定後 | 出馬表とオッズの取得 | Race 画面、または `keiba-ingest-shutuba` |
| 開催日 | 発走前オッズの記録 | タスク スケジューラによる自動実行 |
| 翌日以降 | 結果と確定オッズの取り込み | Race 画面、または `jobs.ingest_results` |
| 新しい結果を学習に反映するとき | 割安度モデルの学習 | `ai.edge.train` |

上の 3 つは、次の「開催日の自動更新」でまとめて自動にできる。

取り込みは二つ同時に実行しない。リクエストの間隔はジョブごとに管理しているため、同時に実行すると間隔が守られなくなる。

### 開催日の自動更新

`jobs.raceday` は、結果の取り込み、出馬表とオッズの更新、予想の計算、[公開用の画面](cloud.md)への送信を、開催日の間続けて行う。
動く時刻と登録の手順は [cloud.md](cloud.md#開催日の動き) にある。公開用の画面を設置していない場合も、送信を省いて動作する。

```bash
uv run python -m jobs.raceday --dry-run   # 当日の予定のみ表示する（レース一覧は 1 回取得する）
uv run python -m jobs.raceday             # 当日の更新。最終レースまで動作し続ける
uv run python -m jobs.raceday --prepare   # 翌日の出馬表のみ取り込んで終了する
```

停止は、手動で起動した場合は Ctrl-C、タスク スケジューラから起動した場合は `schtasks /End /TN keiba-raceday` で行う。
動作している間は、PC が自動でスリープしないようにする。**この間に、ほかの取り込みを実行しない。**

### 出馬表とオッズの取得

Race 画面のカレンダーで日を選び、取込パネルの「レース情報を取り込む」（取り込み済みの日は「レース情報を更新」）を押す。
CLI では次のように実行する。

```bash
uv run keiba-ingest-shutuba --date 2026-12-26
uv run keiba-ingest-shutuba --race-ids 202606050811,202606050812   # レースを指定する
```

取得したオッズは約 1 時間ごとに更新される値で、発走直前の値ではない。

### 発走前オッズの記録（開催日に自動）

**買う時点のオッズは後から取得できないため、開催日に記録する。** 確定オッズは `race_odds` に保存され、発走前の値は残らない。
`jobs.capture_odds` は、当日の全レースについて発走 30 / 10 / 5 / 3 分前の単勝・複勝と、5 分前の全券種を
`odds.db` の `race_odds_snapshots` に追記する。記録が必要な理由は
[ai-model.md「締切までのオッズの動き」](ai-model.md#締切までのオッズの動き)にある。

```bash
uv run python -m jobs.capture_odds --dry-run   # 予定のみ表示する（レース一覧は 1 回取得する）
uv run python -m jobs.capture_odds             # 当日分を記録する。最終レースの 3 分前まで動作し続ける
```

**`jobs.raceday` を登録した場合、この記録は登録しない。** 最新オッズの取得回数を取り合うためである。`jobs.raceday` も、
買い候補のあるレースに限り、5 分前の単勝・複勝を記録する。

**現在は、予定の大半を記録できない。** netkeiba が発走前の最新オッズを返すのは 1 日 5 回までで、上限に達すると、その日の記録を終了する。
2026-12-19 と 20 の記録では、全レース分の予定に対して 5 回しか取得できていない。

毎朝の自動実行は、Windows のタスク スケジューラに登録する。`<repo>` はリポジトリの絶対パスに置き換える。

```powershell
# 登録（毎朝 9:00。PC が起動し、ログオンしている必要がある）
schtasks /Create /TN keiba-capture-odds /SC DAILY /ST 09:00 /F /TR "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File <repo>\scripts\capture-odds.ps1"
# 当日分の停止
schtasks /End /TN keiba-capture-odds
# 解除
schtasks /Delete /TN keiba-capture-odds /F
```

| 項目 | 内容 |
|---|---|
| 停止方法 | `schtasks /End`。手動で起動した場合は Ctrl-C。**画面と API の停止は、別のプロセスのため届かない** |
| 予定のリクエスト数 | 1 レース 10 回（単勝・複勝 4 回と、5 分前の残り 6 券種）。36 レースで 360 回 |
| 開催のない日 | レース一覧を 1 回取得して終了する |
| 発走時刻 | 起動時に取得するレース一覧の値を使用する（失敗した場合は 5 分おきに 3 回まで）。出馬表の確定前は空のため、当日に実行する。当日の時刻変更は反映されない |
| 遅れて起動したとき | 予定を 60 秒以上過ぎた分は、別の時点の値になるため取得しない |
| 書き込み先 | `odds.db` のみ。開催日は終日書き込むため、別の OS（WSL など）から同じ日に `ingest_odds` を実行しない |
| ログ | `data/logs/capture-odds-YYYYMMDD.log` |

記録と確定オッズの差は `uv run python -m scripts.odds_timing_gap` で計測する。結果を取り込むまで、そのレースは集計に含まれない。

### 結果と確定オッズの取り込み

**開催日の翌日以降に実行する。** 当日の結果は対象外で、netkeiba への掲載が数日遅れることもある。未掲載のレースは次回の実行で再取得される。

Race 画面では、対象の日を選んで「結果を取り込む」を押す。CLI では次のように実行する。

```bash
uv run python -m jobs.ingest_results                                      # 直近 14 日のうち未取得の分
uv run python -m jobs.ingest_results --start 2026-12-01 --end 2026-12-21  # 期間を指定する（最大 90 日）
```

着順・払戻と確定オッズをまとめて取り込む。ただし、**出馬表を取り込んでいない日に画面の「結果を取り込む」を押した場合は、
結果のみを取り込む**。もう一度押すか、CLI を実行すると、確定オッズも取り込まれる。

### 割安度モデルの学習

Race 画面とレース詳細の「市場との差」、買い候補に使用するモデル（`ai/edge`）を学習する。
`lightgbm`（`uv sync --extra nn --extra edge`）が必要で、確定オッズを取り込んだレースのみが学習の対象になる。

```bash
uv run python -m ai.edge.train                     # 2018 年以降の前進検証と、使用するモデルの学習
uv run python -m ai.edge.train --skip-validation   # 検証を省き、学習のみ行う
uv run python -m ai.edge.trio                      # 運用中のモデルに、三連複の係数と検証結果のみを加える
```

- 検証を含めて約 15 分かかり、1 プロセスで約 2 GB のメモリを使用する。メモリに余裕があれば、`--workers 2` で検証を並列に実行できる
- 結果は `data/models/edge/<日時>/` に保存し、すべて保存した後で `current.txt` を新しいモデルに切り替える。
  途中で停止した場合は、それまでのモデルを引き続き使用する
- **`--skip-validation` では、前回の検証結果を引き継ぐ。** 前回の検証より後のレースは、学習に含めたモデルで予測するため、
  画面の過去の成績が実力より良く見える。成績を確認するときは検証を省かない

---

## たまに行う作業

### 過去分の取り込み

`ingest_range` で結果と払戻を取り込んでから、`ingest_odds` で確定オッズを取り込む。開始前に次の点を確認する。

- netkeiba の利用規約と `robots.txt` を読み、スクレイピングが禁止されていないこと
- User-Agent に個人研究の目的と連絡先を設定したこと（`KEIBA_USER_AGENT`）
- 空き容量。2015〜2026 年の実績は、HTML 3.6 GB、`keiba.db` 0.2 GB、`odds.db` 1.0 GB の合計約 5 GB である
- 土日のレース時間帯（10〜17 時）を避けられること

```bash
uv run python -m jobs.ingest_range --start 2021-01-01 --end 2025-12-31
uv run python -m jobs.ingest_range --start 2021-01-01 --end 2021-01-31 --limit-per-day 3   # 動作確認用
```

| 項目 | 内容 |
|---|---|
| 所要時間 | 中央のレースは年間約 3,450。2026 年 5 月の実績は 1 日約 4,000〜6,000 レース。初めて登場する馬は 1 頭につき 2 ページを追加で取得するため、初回はさらに時間がかかる |
| 再開 | 同じコマンドを再実行する。取り込み済みの日は通信せずにスキップする |
| スキップの条件 | その日の `races` の行がすべて払戻を持つこと。**`--limit-per-day` で一部のみ取り込んだ日や、行が作られずに失敗したレースのある日もスキップされる**ため、`keiba-ingest --date` で取り直す |
| 開催のない日 | `status: error` と表示され、終了コードも 1 になるが、異常ではない |
| 地方の全レース | `KEIBA_INCLUDE_NAR=1` で対象に含める。既定は中央と地方の交流重賞 |
| キャッシュ | 馬詳細などの HTML は日ごとに自動で削除する。残す場合は `KEIBA_KEEP_MISC_CACHE=1` を指定する |

1 日分のみ取り込む場合は次のコマンドを使用する。いずれも確定オッズは取り込まない。

```bash
uv run keiba-ingest --date 2024-12-28            # --limit 3 で先頭 3 レースのみ

curl -X POST http://127.0.0.1:8765/api/scraper/run \
     -H "Content-Type: application/json" -d '{"date": "2024-12-28"}'
```

### 確定オッズの取り込み

**`keiba-ingest` と `ingest_range` では、確定オッズは取り込まれない。** 全券種・全組み合わせのオッズは、`ingest_odds` で `odds.db` に保存する。
`odds.db` が空のままでは、割安度モデルの学習、連系の買い目、確定オッズによる backtest の評価ができない。

```bash
uv run python -m jobs.ingest_odds                                        # keiba.db にあるレースを新しい順に
uv run python -m jobs.ingest_odds --start 2024-01-01 --end 2024-12-31    # 期間を指定する（両端を含む）
uv run python -m jobs.ingest_odds --oldest-first --limit 100             # 古い順に 100 レース
```

| 項目 | 内容 |
|---|---|
| リクエスト数 | 1 レース 7 回。2015 年以降の全レースで約 26 万回 |
| 所要時間 | 2026 年 6 月の実績は 1 日約 2,600 レース |
| 停止と再開 | Ctrl-C で停止し、同じコマンドで再開する。確定値のある券種はスキップする |
| オッズのないレース | 中止などで 1 件も返らないレースは `__none__` と記録し、以降は取得しない |
| `keiba.db` への影響 | 読み取りのみ |

### Set Transformer の再学習サイクル

連系の買い目、収支、シミュレーションに使用するモデルを、月に 1 回を目安に再学習する。1〜2 年分以上のデータが必要である。

1. 最新の結果を取り込む
2. 二段階で学習する（順位の事前学習 → 回収率を重視した追加の学習）
3. `--persist` を付けて評価する
4. 使用中のモデルより改善していれば、active に切り替える
5. netkeiba の利用規約と `robots.txt` を確認する

```bash
# 2. 学習
uv run python -m ai.training.train_nn --loss plackett_luce --monitor valid_ndcg3 \
    --train-end 2025-12-31 --valid-months 12 --test-months 6
uv run python -m ai.training.train_nn --loss multi --monitor valid_tansho_roi \
    --init-from ../data/models/<事前学習の日時>-nn \
    --train-end 2025-12-31 --valid-months 12 --test-months 6

# 3. 評価（--baseline favorite を付けると、1 番人気を買い続けた場合との差も表示する）
uv run python -m ai.evaluation.backtest --model ../data/models/<日時>-nn --persist

# 4. 切り替え（id は GET /api/models で確認する）
curl -X POST http://127.0.0.1:8765/api/models/{id}/activate
```

- **`--train-end` は学習の終了日ではなく、期間を分割する基準日である。** 引数、損失、監視指標の正本は
  [set-transformer.md](set-transformer.md#学習-cli) とする
- **学習の直後に、必ず `--persist` を付けて評価する。** 学習時に保存される指標は、対象のレースも定義もアプリの画面と異なる。
  `--persist` は、アプリと同じ買い方で計測した値に置き換える
- 評価の期間は、省略するとモデルが学習に使用していない期間になる。学習期間と重なる期間を指定した場合、`--persist` は保存しない
- 評価と切り替えは、Model 画面のモデル一覧の「⋯」メニューからも実行できる。5,000 レースの評価に 10 分前後かかる
- 回収率は再計測するたびに変わる。現在の値は [ai-model.md「OOS 実測」](ai-model.md#oos-実測)を参照する

#### モデルの保存先

`data/models/<UTC の日時>-nn/` に保存する。`<日時>` は `20260501T120000` の形式である。

| ファイル | 内容 |
|---|---|
| `model.pt` | 学習済みの重み |
| `meta.json` | 引数、学習と検証の期間、指標、特徴量の列、損失 |
| `preprocessor.pkl` | 標準化とカテゴリの符号化 |
| `temperature_scaler.pkl` | 勝率の温度スケーリング |
| `history_norm.pkl` | 過去走の正規化に使用する統計 |
| `speed_figure.pkl` | タイム指数の基準値（`KEIBA_SPEED_FIGURE` を有効にした場合のみ） |

使用中のモデルは、フォルダ名ではなく `model_runs` テーブルの `is_active` で管理する。古いモデルは自動では削除されない。
active のモデルと、確率モデルに割り当てたモデルは削除できない。

### バックアップ

```bash
uv run keiba-backup                 # keiba.db と odds.db。それぞれ最新の 7 世代を残す
uv run keiba-backup --db keiba      # keiba.db のみ
uv run keiba-backup --keep 14       # 残す世代数を変更する
```

`data/backups/<名前>-<YYYYMMDD-HHMMSS>.db` に保存する。取り込みの実行中でも安全に取得できる。
**`cp` は使用しない。** 書き込み途中の状態をコピーするおそれがあるためで、使用する場合は、書き込むプロセスをすべて停止する。

| 対象 | 頻度 | 失った場合 |
|---|---|---|
| `data/keiba.db` | 取り込みの直後と週 1 回 | 結果は再取得できるが、購入の記録とシミュレーションの履歴は戻らない |
| `data/odds.db` | 取り込みの直後と開催日の後 | 確定オッズは再取得できるが、**発走前の値（`race_odds_snapshots`）は戻らない** |
| `data/models/` | 再学習の後 | 再学習が必要になる |
| `data/raw/`（HTML） | 任意 | 再取得できる |

`keiba-backup` の対象はデータベースのみである。`data/models/` は手動でコピーする。

### 画面キャプチャの再撮影

`docs/images/` の画像は、`frontend/` で次のコマンドを実行して再撮影する。

```bash
node scripts/screenshots.mjs               # すべて
node scripts/screenshots.mjs race-detail   # 1 枚のみ（race-list / race-detail / models / ledger）
```

API と画面の起動、取り込み済みのデータ、学習済みのモデルが必要である。ない場合は空の画面が撮影される。
Windows の Chrome または Edge を使用するため、playwright は不要である。撮影する日付とレースは、スクリプト冒頭の `SHOTS` で指定する。
`dashboard.png` は対応する画面がなく、撮影の対象外である。

### テストとリント

```bash
cd backend && uv run pytest && uv run ruff check src tests
cd frontend && pnpm test && pnpm lint
```

---

## 停止と進捗の確認

**停止の方法は、取り込みを開始した場所によって異なる。** 停止フラグはプロセスごとに保持しており、別のプロセスには届かない。

| 開始した場所 | 停止方法 |
|---|---|
| 画面、API | 取込パネルの「停止」、または `curl -X POST http://127.0.0.1:8765/api/scraper/stop` |
| CLI | Ctrl-C |
| タスク スケジューラ | `schtasks /End /TN keiba-capture-odds` |
| これから起動するもの | 環境変数 `KEIBA_SCRAPER_STOP=1`。設定して起動したプロセスは取得を行わない |

いずれの方法でも、保存済みのデータは残り、再実行すれば続きから再開できる。

**画面や API で停止した後は、API を再起動するまで取り込めない。** 取込パネルの「スクレイパーを再開」を押しても、停止フラグは解除されない。

進捗は、画面から開始した場合は画面に表示される。CLI の場合は、コンソールの表示か次の API で確認する。

```bash
curl "http://127.0.0.1:8765/api/scraper/recent_activity?minutes=10"   # 直近 10 分に取得した結果と出馬表の件数
curl http://127.0.0.1:8765/api/jobs                                   # API が実行しているジョブ（再起動すると消える）
```

長時間の実行では、`KEIBA_LOG_DIR=../data/logs` を指定するとログをファイルにも出力する。

---

## 困ったとき

### 起動しない、画面が表示されない

| 症状 | 原因 | 対処 |
|---|---|---|
| API が起動しない | 依存関係が不足している | `uv sync --extra nn --extra edge` を実行する |
| | ポート 8765 を使用中 | 使用中のプロセスを停止するか、[別のポート](#開発サーバ起動)で起動する |
| `alembic` が `table races already exists` で失敗する | マイグレーションの前に API や取り込みがテーブルを作成した | テーブルを作成した後にコードを更新していなければ、`uv run alembic stamp head` で適用済みとして記録する。それ以外の場合は `keiba.db` を別の名前に変更してから `alembic upgrade head` を実行する。**`keiba.db` は削除しない** |
| 列やテーブルが存在しないというエラー | 未適用のマイグレーションがある | `keiba-backup` を実行してから `alembic upgrade head` を実行する。適用状況は `uv run alembic current` で確認する。`downgrade` は列ごとデータを失う場合があるため、先にバックアップを取得する |
| 画面に「ネットワークエラー」と表示される | API が起動していない、またはポートが異なる | API を起動し、`VITE_KEIBA_API_BASE_URL` を確認する |
| ブラウザに CORS エラーが表示される | 画面が 5173 以外のポートで起動した（5173 が使用中だと自動で変わる） | 5173 を空けるか、`KEIBA_CORS_EXTRA=http://localhost:<port>` を指定して API を起動する |
| `pnpm install` や `pnpm dev` が失敗する | Node.js が古い、または `node_modules` が壊れている | `node -v` で 20 以上であることを確認し、`frontend/node_modules` を削除して `pnpm install` を再実行する |

### 取り込みの失敗

| 症状 | 原因 | 対処 |
|---|---|---|
| `robots.txt disallows race_list_sub URL` と表示され、1 件も取得できない | HTTPS 通信を検査するソフトの証明書を検証できず、`robots.txt` の取得に失敗している（取得できない場合はすべて拒否する） | `KEIBA_TLS_RELAX_STRICT=1` を付けて API や CLI を起動する。解消しない場合は、`robots.txt` の内容が変わっていないかを確認する |
| 停止した後、取り込みを開始しても進まない | 停止フラグが残っている | API を再起動する |
| 結果が取り込まれない | 当日のレースである、または netkeiba に未掲載である | 翌日以降に `jobs.ingest_results` を実行する |
| 429 が続く | リクエストが多すぎる | 自動で 60 秒待機する。続く場合は手動で停止し、数時間〜半日空けてから再開する |
| `ParseError` が多発する | サイトの構造が変わった | 取得を停止し、`scrape_log` で対象の URL を確認してパーサーを修正する。修正が終わるまで全件を再取得しない |
| 発走前のオッズが途中から記録されない | 1 日 5 回の上限に達した | [発走前オッズの記録](#発走前オッズの記録開催日に自動)を参照する |

### 学習と予想の失敗

| 症状 | 原因 | 対処 |
|---|---|---|
| 予想が 503 になる（`No active model. Train and activate a model first.`） | active のモデルがない | Model 画面で切り替える。モデルがない場合は[学習](#set-transformer-の再学習サイクル)する |
| `No module named 'lightgbm'` | `edge` が入っていない | `uv sync --extra nn --extra edge` を実行する |
| `No module named 'torch'` | `nn` が入っていない | 同上 |
| `No training data found in the database.` | レースが取り込まれていない | [過去分の取り込み](#過去分の取り込み)を行う |
| `--model` や `--init-from` のモデルが見つからない | `backend/` からの相対パスになっていない | `../data/models/<日時>-nn` と指定する |
| `--loss multi` の学習が極端に遅い | `--combo-bet-type all` を指定している | 既定の `馬連` を使用する |
| `valid_tansho_roi` が NaN になる | 検証期間に、勝ち馬の確定オッズがあるレースがない | `--valid-months` を増やすか、オッズのある期間を指定する |
| 早期終了せず、最後のエポックまで学習する | `--valid-months 0` などで検証データが空になっている | 検証期間を 1 か月以上にする。過学習のおそれがあるため、検証なしのモデルは使用しない |
| `backtest --help` が `UnicodeEncodeError` で終了する | Windows のコンソール（cp932）が出力できない文字を含む | `PYTHONIOENCODING=utf-8` を付けて実行する |

### 画面のエラーメッセージ

HTTP ステータスに応じた文に、API が返した詳細を `:` でつないで表示する。次の二つは、文のみでは原因が分かりにくい。

| 表示 | 実際の原因 |
|---|---|
| バックエンドへの接続に失敗しました（502） | API は動作しており、netkeiba からの取得に失敗している |
| サービスを利用できません（503） | active のモデルがない、または学習していない |

設定画面で保存できない場合は、項目の下のエラーを確認する。間隔の上限（`rate_max`）は、下限（`rate_min`）以上にする必要がある。

---

## 規約上の注意

**取得したデータと学習済みモデルを第三者に提供・公開しない。** 本ツールの用途は個人研究に限定する。
守る事項の全体は [data-pipeline.md「法的・倫理的配慮」](data-pipeline.md#法的倫理的配慮)にある。

### 停止を求められたとき

netkeiba から停止を求められた場合、または利用規約の改訂を確認した場合は、ただちに次の手順で停止する。

1. 画面から停止するか、`POST /api/scraper/stop` を実行する
2. 実行中の CLI を Ctrl-C で停止し、タスク スケジューラの登録を解除する（1 の操作では停止しないため）
3. 規約の内容を確認し、対応を検討する（廃止、取得先の変更、公式 API の利用など）

停止するのは新しい取得のみで、手元のデータとモデルは保持してよい。

### 定期的な確認

- 月に 1 回、再学習に合わせて利用規約と `robots.txt` を確認する
- サイトの構造の変更を検知した場合は、取得を停止して修正する
