# KEIBA AI 運用ガイド

このドキュメントは KEIBA AI の運用に必要な手順をまとめたガイドです。
日常的なデータ取り込みとモデル管理を行う運用者・開発者の双方が使えるよう、章立てを目的別に整理しています。

関連ドキュメント: [spec.md](spec.md) / [design.md](design.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md) / [set-transformer.md](set-transformer.md) / [README.md](README.md)

---

## クイックスタート

1. `bash scripts/dev.sh` を実行して FastAPI と Vite を起動する
2. ブラウザで `http://localhost:5173` を開く
3. Settings 画面で User-Agent と取り込みレート（秒）を設定する
4. Race 画面のカレンダーで日を選び、取込パネルから初回データ取り込みを実行する
5. Model 画面 (`/models`) で初回学習を実行し、生成されたモデルを active に切り替える
6. Race 画面でレース一覧を確認し、Race Detail 画面で馬ごとの予想を確認する

動作には [uv](https://docs.astral.sh/uv/) / Node.js 20+ / pnpm が必要です。スクレイピング済みデータと
学習済みモデルはリポジトリに含まれないため、初回は空の状態で起動します
（手順 4 でデータを取得します）。`dev.sh` の処理内容、個別起動、別ポートでの起動については、
下記の「開発サーバ起動」を正本とします。

---

## 日常運用

このセクションはデータ取り込み・モデル学習・設定管理の日常的な操作を行う運用者向けです。

### データ取り込み

単日の取り込みは UI、CLI、API の 3 通りで実行できます。期間を指定した連続取り込みには `ingest_range` を使用します。

```bash
cd backend

# 単日（CLI）
uv run keiba-ingest --date 2024-12-28

# 単日・先頭 N レースのみ（動作確認用）
uv run keiba-ingest --date 2024-12-28 --limit 3

# 単日（API — 202 Accepted を即時返却、バックグラウンド実行）
curl -X POST http://127.0.0.1:8765/api/scraper/run \
     -H "Content-Type: application/json" \
     -d '{"start_date": "2024-01-01", "end_date": "2024-12-31"}'

# 期間指定（CLI）
uv run python -m jobs.ingest_range \
    --start 2021-01-01 --end 2025-12-31

# 期間指定・1 日あたりのレース数制限（負荷低減用）
uv run python -m jobs.ingest_range \
    --start 2021-01-01 --end 2021-01-31 --limit-per-day 3
```

取り込み結果は `data/keiba.db`（SQLite）に保存されます。HTML キャッシュは `data/raw/<yyyy>/<mm>/` に配置されます。中断した場合も、同じコマンドを再実行すれば続きから再開できます（`scrape_log` に `status='ok'` が記録されている日は自動でスキップされます）。

### 確定オッズの取り込み（別ジョブ）

**`keiba-ingest` / `ingest_range` では実オッズは取り込まれません。** これらが取り込むのは
着順と払戻で、`keiba.db` に保存します。券種ごとの全組合せのオッズは、別ジョブの `ingest_odds` で
別ファイルの `odds.db` に取り込みます。`odds.db` が空のままでは、連系の買い目も
backtest の実オッズ評価も動作しません。

```bash
# keiba.db にあるレース全部（新しい順）
uv run python -m jobs.ingest_odds

# 期間を切る（両端を含む）
uv run python -m jobs.ingest_odds --start 2024-01-01 --end 2024-12-31

# 動作確認（先頭 N レースだけ）
uv run python -m jobs.ingest_odds --limit 100

# 古い順に回す
uv run python -m jobs.ingest_odds --oldest-first
```

| 項目 | 中身 |
|---|---|
| リクエスト先 | `race.netkeiba.com/api/api_get_jra_odds.html`（JSON API） |
| リクエスト数 | 1 レース 7 回（type 1/3/4/5/6/7/8）。2015 年以降で約 26 万回 |
| 所要時間 | レート制御は取り込みと同じ `AsyncRateLimiter`。**数日かかる**見込み |
| 再開の単位 | 券種単位。`race_odds` に確定行があれば、その券種は完了とみなしてスキップする |
| 停止方法 | `Ctrl-C` / `KEIBA_SCRAPER_STOP=1` / UI の停止スイッチ。いずれの方法で停止しても安全に再開できる |
| keiba.db への影響 | 読み取り（レース一覧の SELECT）のみ。書き込まないため、破損の恐れはない |

オッズが 1 件も返らないレース（中止・非 JRA）には `__none__` を記録するため、
次回以降に 7 種類を再取得することはありません。発走前のライブ行（`is_confirmed=0`）は
完了扱いにせず、確定値で上書きします。

### 発走前オッズの記録（開催日に自動）

`race_odds` は確定値で上書きされるため、買う時点のオッズは別ジョブで記録します。
`jobs.capture_odds` が当日の全レースについて、発走 30 / 10 / 5 / 3 分前の単複と、
5 分前の全券種を `odds.db` の `race_odds_snapshots` に追記します。記録が必要な理由は
[ai-model.md「OOS 実測」](ai-model.md#oos-実測)を参照してください。

```bash
# 予定だけ見る（取得しない）
KEIBA_TLS_RELAX_STRICT=1 uv run python -m jobs.capture_odds --dry-run
# 今日の分を取る。最終レースの 3 分前まで常駐する
KEIBA_TLS_RELAX_STRICT=1 uv run python -m jobs.capture_odds
```

開催のない日はレース一覧を 1 回取得して終了するため、タスク スケジューラで毎朝起動してかまいません。
ログは `data/logs/capture-odds-YYYYMMDD.log` に出力されます。次のコマンドの `<repo>` は、このリポジトリの絶対パスに置き換えてください。

```powershell
# 登録（毎朝 9:00。PC が起きていてログオン中でないと取れない）
schtasks /Create /TN keiba-capture-odds /SC DAILY /ST 09:00 /F /TR "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File <repo>\scripts\capture-odds.ps1"
# 今日の分を止める（実行中のジョブを終了する）
schtasks /End /TN keiba-capture-odds
# 解除
schtasks /Delete /TN keiba-capture-odds /F
```

**画面・API の停止スイッチでは、このジョブを停止できません。** 停止フラグはプロセスごとに保持されるため、
別プロセスの uvicorn で有効にしても、このジョブには反映されません。停止するには `schtasks /End` を
実行します。手動で起動した場合は Ctrl-C で停止します。

| 項目 | 中身 |
|---|---|
| リクエスト数 | 1 レース 10 回（単複 4 回 + 5 分前に残り 6 券種）。1 日 36 レースで 360 回 |
| 遅れて起動したとき | 予定を 60 秒以上過ぎた時点のオッズは取得しない（別の時点の値になるため） |
| 発走時刻の取得元 | 朝に 1 回読み込むレース一覧の時刻欄（失敗した場合は 5 分おきに 3 回まで）。出馬表の確定前は空のため、**前日以前に実行しても取得できない**。当日に発走時刻が変わっても反映されない |
| keiba.db への影響 | なし |
| odds.db への影響 | 開催日は終日書き込む。**同じ日に WSL から `ingest_odds` を実行しない**（/mnt/c 経由で、2 つの OS から同じ SQLite に同時に書き込むことになる） |

蓄積した snapshot と確定値の差は `uv run python -m scripts.odds_timing_gap` で計測します。
その日の結果を `ingest_range` で取り込むまで、そのレースは集計に含まれません。

### 即時停止

実行中のスクレイピングは UI、API、環境変数の 3 通りで停止できます。

```bash
# API 経由で停止
curl -X POST http://127.0.0.1:8765/api/scraper/stop

# 環境変数でプロセス起動前に停止フラグを立てる
KEIBA_SCRAPER_STOP=1 uv run keiba-ingest --date 2024-12-28
```

UI では Race 画面のスクレイパー状態カードにある即時停止ボタンで停止できます。

内部では `scraper/stop_flag.py` の `is_stopped()` がループのたびに環境変数とプロセス内フラグを検査します。

### 進捗確認

```bash
# 未取得日数を確認（直近 30 日）
curl http://127.0.0.1:8765/api/scraper/status

# 直近 N 日で確認
curl "http://127.0.0.1:8765/api/scraper/status?range=60"

# 直近 10 分の fetch 件数・rate・最新 race_id を確認（CLI ingest 監視用）
curl "http://127.0.0.1:8765/api/scraper/recent_activity?minutes=10"

# ジョブ一覧
curl http://127.0.0.1:8765/api/jobs

# 特定ジョブの状態
curl http://127.0.0.1:8765/api/jobs/{job_id}
```

この集計を表示する画面は現在ありません。CLI 実行中の進捗は、上の `recent_activity` にリクエストを送って確認します。

UI の Model / Race 画面では、JobProgressCard が API ジョブ（`POST /api/models/train`、`POST /api/scraper/run`）の進捗を 2 秒間隔でポーリングします。ジョブが終了状態（completed / failed）になると、ポーリングは自動で停止します。

### モデル学習

損失・監視指標・引数の一覧は [set-transformer.md](set-transformer.md)「学習 CLI」を正本とします。
ここで決めるのは窓のみです。`--train-end` を分割の基準日とし、そこから
`--test-months`、`--valid-months` の順に遡って学習終了日が決まります。

```bash
cd backend

# 二段階学習（推奨）: PL 事前学習 → multi で fine-tune
uv run python -m ai.training.train_nn --loss plackett_luce --monitor valid_ndcg3 \
    --train-end 2025-12-31 --valid-months 12 --test-months 6
uv run python -m ai.training.train_nn --loss multi --monitor valid_tansho_roi \
    --init-from data/models/<事前学習ts>-nn \
    --train-end 2025-12-31 --valid-months 12 --test-months 6
```

学習後はバックテスト評価で指標を確認します。

```bash
# バックテスト評価（payback_win / payback_place / top1_hit / place_hit / log_loss / NDCG）
uv run python -m ai.evaluation.backtest --model data/models/20260501T120000-nn

# 評価結果を model_runs.metrics_json に保存する（Model 画面の指標に反映させる場合は必須）
uv run python -m ai.evaluation.backtest --model data/models/20260501T120000-nn --persist

# 1 番人気常時投票ベースラインとの比較（delta = model - baseline を追加出力）
uv run python -m ai.evaluation.backtest --model data/models/20260501T120000-nn \
    --baseline favorite
```

> 画面からも、Model 画面のモデル一覧の「計測」で実行できます（API は `POST /api/models/{id}/evaluate`）。
> CLI と同じく、確率モデルと確信度のしきい値を settings から取得するため、同じ数値になります。
>
> **`--persist` を使う理由**: 学習時に `model_runs.metrics_json` に保存されるのは、学習ループで計測した valid / test の指標です。対象のレースも指標の定義も、アプリの画面とは一致しません。`--persist` を付けて backtest を実行すると、**アプリと同じ賭けルール**（単勝・複勝ともモデルの本命 1 点）で再計測した `top1_hit` / `place_hit` / `payback_win` / `payback_place` / `n_races` と、同じレース集合で計算した `ndcg*` が上書き保存されます。その結果、Model 画面には「利用者が実際に得る数字」が表示されます。
>
> 再計測すると数値は変わります。以下は test 19ヶ月の窓で計測した例で、現在の実測値ではありません（最新の値は [ai-model.md](ai-model.md) の「OOS 実測」を参照）。単勝回収率は、学習時の `test_tansho_roi` 0.930 に対し backtest では 0.931 とほぼ一致します（いずれも本命 1 点）。一方、複勝的中率は 0.503 から 0.885 に大きく変わります。これは改善ではなく、定義の違いによるものです。前者は「予想 1 位が 3 着以内」、後者は「上位 3 頭のうち 1 頭以上が 3 着以内」の割合を表します。**学習直後に必ず `--persist` 付きで評価してください。**

評価指標は API からも確認できます。

```bash
curl http://127.0.0.1:8765/api/metrics/summary
```

Model 画面では同じ値を単勝回収率のカードとモデル比較表に、出所・レース数・評価窓とともに表示します。

### 割安度モデルの学習

画面の「市場との差」と買い目の候補には、`ai/edge` のモデルを使います。`lightgbm` が必要です
（optional の `edge`）。実オッズを取り込んだレースだけが学習の対象になるため、
先に「確定オッズの取り込み」を済ませてください。

```bash
cd backend

# 2018 年以降の前進検証と、運用に使うモデルの学習をまとめて行う
uv run python -m ai.edge.train

# 検証を省き、前回の検証結果を引き継いで学習だけやり直す
uv run python -m ai.edge.train --skip-validation
```

結果は `data/models/edge/<日時>/` に保存され、すべて保存できた時点で `current.txt` の指す先が新しいモデルに変わります。
途中で止まった場合は、それまでのモデルがそのまま使われます。

検証は年ごとに別のプロセスで行い、1 つにつき約 2GB のメモリを使います。既定では 1 年ずつ順に進みます。
メモリに余裕があるときだけ、`--workers 2` のように同時に進める数を増やしてください。

### active モデルの切り替え

新しいモデルの評価指標が既存の active モデルより改善していれば、active に切り替えます。

```bash
# API 経由（{id} は GET /api/models で確認した model_runs テーブルの id）
curl -X POST http://127.0.0.1:8765/api/models/{id}/activate
```

UI では Model 画面のモデル一覧にある Activate ボタンで切り替えられます。

### モデル世代管理

学習済みモデルは以下の構造で `data/models/` に保存されます（`.gitignore` 対象）。

```text
data/models/          # リポジトリ直下（backend/ の下ではない。core/paths.py の data_dir()）
├── 20260501T120000-nn/
│   ├── model.pt         # PyTorch state_dict
│   ├── meta.json        # params / train_range / valid_range / metrics / feature_columns / loss_type
│   ├── preprocessor.pkl # NNPreprocessor（標準化・カテゴリ符号化、optional）
│   ├── temperature_scaler.pkl  # win_prob 温度スケーリング（optional）
│   ├── history_norm.pkl        # 履歴 GRU トークンの正規化統計（optional）
│   └── speed_figure.pkl        # タイム指数の par-time 統計（KEIBA_SPEED_FIGURE 有効時のみ）
├── 20260601T090000-nn/
│   └── ...
```

- ディレクトリ名は UTC 時刻 `%Y%m%dT%H%M%S` にサフィックス `-nn` を付けて生成します
- active モデルはシンボリックリンクではなく、`model_runs` テーブルの `is_active=1` で管理します
- 古いモデルは自動では削除されず、手動で削除するまで保持されます
- ディスク容量の目安: 1 モデルあたり数 MB 程度（NN のパラメータ数による）

モデル一覧・詳細は `GET /api/models[/{id}]`、UI の Model 画面でも確認できます。

### 設定の永続化

`PUT /api/settings` で変更した設定値は `data/settings.json` に自動保存されます。設定はサーバの再起動後も保持されます。
キー・既定値・廃止キーの扱い（settings.json を削除したときの挙動、旧 Kelly 設定の読み替え、
確率モデルの割り当て先）は、[spec.md](spec.md) の「設定」節を正本とします。ここに書き写すと、
既定値を変更したときに片方のみ古くなります。


### バックアップ方針

データベースのバックアップは `keiba-backup` コマンドで取得します。SQLite の online backup API
を使用するため、取り込みの実行中でも一貫したスナップショットを安全に取得できます。`cp` は WAL の
途中の状態をコピーする恐れがあるため使用しません。出力先は `data/backups/<name>-<YYYYMMDD-HHMMSS>.db` です。
データベースごとに最新 N 世代（既定 7）を保持し、古いものは自動で削除します。

```bash
cd backend
uv run keiba-backup                 # keiba.db + odds.db、各 7 世代
uv run keiba-backup --db keiba      # keiba.db のみ
uv run keiba-backup --keep 14       # 保持世代数を変更
```

SQLite ファイルを `cp` でコピーする場合は、書き込みプロセスが停止していることを確認してから行ってください。

| 対象 | 推奨頻度 | 備考 |
|---|---|---|
| `data/keiba.db`（SQLite） | 取り込み完了直後 + 週次 | `keiba-backup` で `data/backups/keiba-*.db` に保存。スキーマは Alembic 管理 |
| `data/odds.db`（オッズ） | 取り込み完了直後 + 開催日の後 | `keiba-backup` で `data/backups/odds-*.db` に保存。確定オッズは再度スクレイピングできるが、**`race_odds_snapshots`（発走前の値）はレース後に再取得できない** |
| `data/models/`（モデルファイル） | 月次再学習後 + 重要モデル随時 | active モデルを失うと再学習が必要になる |
| `data/raw/<yyyy>/<mm>/`（レース結果 HTML） | 任意 | 再取得できるため優先度は低い。misc/ は ingest_range が自動で削除するため、バックアップの対象外 |

長時間ジョブのログを残すには、`KEIBA_LOG_DIR=data/logs` を設定して実行します
（`data/logs/<script>-<ts>.log` に出力されます）。未設定の場合は、コンソールにのみ出力されます。


---

## 本番運用フロー（実 netkeiba データ）

このセクションでは実際の netkeiba データを使用して本番品質のモデルを構築・運用する手順を示します。

### 前提確認

取り込みを開始する前に、以下を確認します。

- netkeiba の利用規約（https://www.netkeiba.com/）および `robots.txt` を読み、スクレイピングが現時点で禁止されていないことを確認する
- User-Agent に個人研究目的と連絡先を含めて設定する（Settings 画面または `data/settings.json`）
- ディスク容量の目安は、レース結果 HTML（`data/raw/<yyyy>/<mm>/`）と SQLite DB の合計で約 1 GB（5 年分）。misc キャッシュ（馬詳細・血統・カレンダー）は、`ingest_range` で各日の処理が完了すると自動で削除されるため蓄積しない。余裕を見て 5 GB 以上の空きを確保してから開始する
- misc キャッシュを残してデバッグしたい場合は `KEIBA_KEEP_MISC_CACHE=1` を設定して実行する（デフォルトは自動削除）

### 過去データの取り込み

```bash
cd backend
uv run python -m jobs.ingest_range \
    --start 2021-01-01 \
    --end 2025-12-31
```

推定所要時間は、デフォルト（中央と交流重賞）では約 5 年 × 270 開催日 × 36 レース × 4 秒平均（レート制御込み）で **3〜5 時間 / 1 開催日** に相当します。総計では数日程度の連続稼働を想定しています。`KEIBA_INCLUDE_NAR=1`（地方込み）の場合は 1 開催日あたり最大 92 レースとなり、**8〜12 時間 / 1 開催日** に増加します。非開催日はスキップされるため、実際の所要時間はこれより短くなります。中断した場合も、同じコマンドを再実行すれば続きから再開できます（`scrape_log` に ok のログがある日は自動でスキップされます）。

初回の取り込みでは、新規の馬の情報を取得する時間も加わります。馬ごとに詳細ページと血統ページの 2 ページを追加で取得するため、1 頭あたり 6〜12 秒（3〜6 秒 × 2 リクエスト）が加算されます。5 年分の初回取り込みでは数千頭の新規の馬が登場するため、総所要時間は数時間単位で増加します。同じ馬が複数のレースに出走する場合、2 回目以降の取得はスキップされるため、実際の増加は延べ頭数から見積もった時間より小さくなります。

### 本番モデル学習

十分なデータ（目安は 1〜2 年以上の実データ）が蓄積されてから、本番パラメータで学習します。
コマンドは上の「モデル学習」と同じです（二段階学習 → `--persist` 付きバックテスト）。
本番で変更するのは、`--train-end` / `--valid-months` / `--test-months` で指定する窓のみです。

`multi` は log_growth（単勝の資金成長率）と combo_nll（連系の校正）の重み付き和で、
単勝から三連単までを一つのモデルで扱えます。

### 月次再学習

毎月 1 日を目安に、以下の手順で再学習します。

1. 最新データを取り込む（Race 画面の取込パネルまたは `keiba-ingest`）
2. `uv run python -m ai.training.train_nn --loss multi --monitor valid_tansho_roi --init-from <事前学習ts>-nn --train-end $(date +%Y-%m-%d)` で再学習する
3. バックテスト評価で指標を確認する
4. 旧モデルより改善していれば active に切り替える
5. netkeiba の利用規約と robots.txt を確認する（月次の再学習に合わせた確認を推奨）

---

## 開発者向けセットアップ（コードを修正する場合）

このセクションはバックエンド・フロントエンドのコードを修正する開発者向けです。

### 前提ツール

| ツール | インストール方法 |
|---|---|
| Python 3.12 以上 | python.org または pyenv |
| uv | `pip install uv` または `curl -LsSf https://astral.sh/uv/install.sh \| sh` |
| Node.js 20 LTS 以上 | nodejs.org または nvm |
| pnpm | `npm install -g pnpm` |

### 初回セットアップ

```bash
# バックエンド
cd backend
uv sync
uv run alembic upgrade head  # 現在の最新: 0015_simulation_profit

# フロントエンド（別ターミナル）
cd frontend
pnpm install
```

`uv sync` を実行すると、SQLAlchemy / Alembic / pandas / numpy / scikit-learn / FastAPI / uvicorn / pydantic-settings を含むすべての依存関係がインストールされます。NN の学習・推論を行う場合は、`uv sync --extra nn` で torch / lightning を追加します。`alembic upgrade head` を実行すると、`data/keiba.db` に全 10 テーブル（races / horses / jockeys / trainers / entries / payouts / scrape_log / model_runs / bet_records / simulation_runs）が作成されます。オッズ用の `data/odds.db`（race_odds / race_odds_snapshots）は Alembic の管理外で、初回アクセス時に `db/odds_db.py` が自動で作成します。

既存のデータベースがある場合（途中のリビジョンまで適用済みのものを使い続けている場合など）も、同じコマンドで差分のみが適用されます。

```bash
cd backend
uv run alembic current   # 適用済みリビジョンを確認
uv run alembic upgrade head  # 未適用のリビジョン（最新: 0015）を差分適用
```

### 開発サーバ起動

ブラウザで確認するための開発サーバ（uvicorn + Vite）は、次のコマンドでまとめて起動します。

```bash
bash scripts/dev.sh
# → http://localhost:5173 (Vite) / http://127.0.0.1:8765 (FastAPI)
# Ctrl-C で全プロセス停止
```

PR を取り込んだ直後でもこのスクリプトのみで動作するように、`scripts/dev.sh` は毎回次の処理を行います。

| 手順 | 挙動 |
|---|---|
| `uv sync --extra nn` | **失敗しても警告を表示して続行**する（既存の `.venv` のまま起動する） |
| `alembic upgrade head` | 毎回実行する。失敗した場合はそこで停止する |
| `pnpm install` | `pnpm-lock.yaml` が `node_modules/.modules.yaml` より新しいときのみ実行する。毎回実行すると、Windows でファイルロックによる `EACCES` が発生するため |
| uvicorn + Vite | 並列で起動し、Ctrl-C を押すと `trap 'kill 0' EXIT` ですべての子プロセスを停止する |

個別に起動する場合は、次のコマンドを実行します。

```bash
# バックエンドのみ（ポート 8765）
cd backend
uv run uvicorn main:app --host 127.0.0.1 --port 8765 --reload

# 別ポートを使う場合
KEIBA_API_PORT=9000 uv run python -m main

# フロントエンドのみ（http://localhost:5173）
cd frontend
pnpm dev
```

環境変数の一覧は [spec.md](spec.md)「環境変数」を参照してください。

### テスト

```bash
# バックエンドテスト（pytest）
cd backend
uv run pytest

# フロントエンドテスト（Vitest）
cd frontend
pnpm test

# リント
uv run ruff check src tests
pnpm lint
```

---

## 画面キャプチャの再撮影

README の画像 (`docs/images/`) は `frontend/scripts/screenshots.mjs` で再撮影します。

```bash
cd frontend
node scripts/screenshots.mjs             # 全部
node scripts/screenshots.mjs race-detail # 1 枚だけ
```

**Vite と FastAPI が起動していること**が前提です。取り込み済みのデータベースと学習済みモデルも必要で、
ない場合は空の画面が撮影されます。playwright は導入せず、Windows に既にインストールされている
Chrome / Edge を CDP で操作します。撮影前にクリック操作を実行できるため、レース詳細では「予想を見る」を
押してから撮影します。押さずに撮影すると、AI の列が空のままになります。撮影する日付とレースは
スクリプト冒頭の `SHOTS` に固定しているため、データが変わった場合はそこを修正してください。

`dashboard.png` のみ、対応する画面がないため撮影の対象外です。

## 障害対応（トラブルシューティング）

このセクションでは症状別に原因・確認方法・対処を示します。

### UI に表示されるエラーメッセージの意味

フロントエンドでは、`lib/api.ts` の `formatErrorMessage` が HTTP ステータスコードを以下の日本語メッセージに変換し、toast 通知で表示します。

| HTTP ステータス | UI 表示メッセージ（日本語） |
|---|---|
| 400 | リクエストが不正です |
| 404 | データが見つかりません |
| 422 | 入力値が正しくありません |
| 503 | サービスが利用できません。しばらく待ってから再試行してください |
| 5xx（上記以外） | サーバーエラーが発生しました |
| その他 / ネットワーク系 | エラーが発生しました |

FastAPI が `HTTPException` の `detail` フィールドに文字列を返している場合は、ステータスマッピングより `detail` の内容が優先されます。

### API 起動失敗

**症状**: `uv run uvicorn main:app --port 8765` がエラーで起動しない

| 原因 | 確認・対処 |
|---|---|
| `uv sync` が未実施または不完全 | `cd backend && uv sync` を再実行する |
| `data/keiba.db` が存在しない | `uv run alembic upgrade head` で DB を初期化する |
| ポート 8765 が既に使用されている | `KEIBA_API_PORT=<別ポート>` を指定して起動するか、競合プロセスを停止する |

### CORS エラー

**症状**: ブラウザの開発ツールに CORS エラーが表示される

デフォルトで `http://localhost:5173` / `http://127.0.0.1:5173`（Vite dev サーバ）は許可済みです。それ以外のオリジンを使用する場合は、環境変数 `KEIBA_CORS_EXTRA=http://localhost:<port>` を設定してサーバを再起動してください。

### 推論リクエストで 503

**症状**: `GET /api/predictions/{race_id}` が 503 を返す。レスポンスの detail は `No active model. Train and activate a model first.`

active モデルが存在しません。`GET /api/models` でモデル一覧を確認し、`POST /api/models/{id}/activate` で active モデルを設定してください。モデルがなければ `uv run python -m ai.training.train_nn` で学習します。

### pnpm install 失敗

**症状**: `pnpm install` が失敗する、または `pnpm dev` が起動しない

| 原因 | 確認・対処 |
|---|---|
| Node.js バージョン不足 | `node -v` で 20 LTS 以上であることを確認する。古い場合は nvm 等でアップグレードする |
| pnpm 未インストール | `npm install -g pnpm` でインストールする |
| `node_modules` が壊れている | `rm -rf frontend/node_modules && pnpm install` を再実行する |

### フロントが API に接続できない

**症状**: `pnpm dev` で開いたブラウザで「ネットワークエラー」が表示される

| 原因 | 確認・対処 |
|---|---|
| バックエンドが起動していない | 別ターミナルで `cd backend && uv run uvicorn main:app --host 127.0.0.1 --port 8765 --reload` を実行する |
| ポートが異なる | `VITE_KEIBA_API_BASE_URL=http://127.0.0.1:<port> pnpm dev` で正しいポートを指定する |

### NN 学習エラー

**症状**: `uv run python -m ai.training.train_nn` がエラーまたは異常終了する

| 原因 | 確認・対処 |
|---|---|
| `ModuleNotFoundError: No module named 'torch'` | NN 用のパッケージは任意の依存関係（optional dep）のため。`uv sync --extra nn`（または `uv pip install -e ".[nn]"`）で torch / lightning を導入する |
| valid_df のみが空になる（`--valid-months 0` など） | early stopping の監視指標を計算できず、最大エポックまで学習する。test セットは独立して保持されるためスコアは正常。ただし、過学習のリスクがあるため本番では非推奨 |
| `RuntimeError: No training data found in the database.` | `data/keiba.db` が存在しないか races / entries テーブルが空。`uv run keiba-ingest --date <YYYY-MM-DD>` でデータを取り込んでから再実行する |
| `--loss multi` の学習が極端に遅い | combo 項をレースごとの Python ループで計算するため。`--combo-bet-type 馬連`（デフォルト・ペアのみ）が高速で、`all`（三連系を含む）は数倍遅くなる |
| valid_tansho_roi が NaN | バリデーション期間に、勝ち馬の確定オッズがあるレースがない。`--valid-months` を増やすか、実オッズが揃った期間で評価する |

### DB マイグレーション失敗

**症状**: `uv run alembic upgrade head` がエラーになる

| 原因 | 確認・対処 |
|---|---|
| `alembic.ini` の `sqlalchemy.url` が未設定 | `alembic.ini` の `sqlalchemy.url` が `sqlite:///%(here)s/../data/keiba.db` になっているか確認する |
| `data/` ディレクトリが存在しない | `mkdir -p backend/../data` で作成する |
| 古い inline DDL で作成した DB | 既存の `keiba.db` を削除してから `alembic upgrade head` を再実行する |
| `agari_3f` / `passing` 列が存在しないエラー | 古い DB を継続使用している場合は `uv run alembic upgrade head`（`0002_add_agari_passing` が適用される）を実行する |
| `ix_scrape_log_fetched_at` インデックスが存在しないエラー | `uv run alembic upgrade head`（`0003_add_scrape_log_fetched_at_index` が適用される）を実行する |

```bash
cd backend
uv run alembic current

# ダウングレードして再適用
uv run alembic downgrade -1
uv run alembic upgrade head
```

### スクレイピング失敗

**症状**: 取込パネルにエラーが多発する / データが取得できない

| 原因 | 確認・対処 |
|---|---|
| netkeiba のサイト構造変更 | `scrape_log` でエラーの URL を確認し、HTML セレクタを修正する |
| 429 Too Many Requests が連続する | 自動で 60 秒ペナルティ待機が入る。それでも続く場合は手動停止して数時間〜半日置いてから再開する |
| robots.txt の Disallow 変更 | 対象 URL が robots.txt で Disallow されていないかを確認する |

### CLI の `--help` が UnicodeEncodeError で異常終了する

**症状**: `uv run python -m ai.evaluation.backtest --help` が
`UnicodeEncodeError: 'cp932' codec can't encode character '—'` で異常終了する

原因は、ヘルプの文字列に含まれる `—`（em dash）を Windows の cp932 コンソールが出力できないことです。
引数に問題はありません。`PYTHONIOENCODING=utf-8` を付けると正常に表示されます。

```bash
PYTHONIOENCODING=utf-8 uv run python -m ai.evaluation.backtest --help
```

### Dialog が閉じない / Settings のバリデーションエラーが残る

**症状**: TrainModelDialog が閉じない、または Settings フォームにエラーが残る

| 原因 | 確認・対処 |
|---|---|
| mutation の `isPending` フラグが true のまま | API が応答を返すまで待つ。応答がなければバックエンドのログを確認する |
| `rate_min > rate_max` になっている | rate_min ≤ rate_max を満たす必要がある。値を修正してから再送信する |
| `PUT /api/settings` が 422 を返す | バックエンドのログで Pydantic バリデーションエラーの詳細を確認する |

### Vitest / jsdom で ResizeObserver エラー

**症状**: `pnpm test` 実行時に `ResizeObserver is not defined` エラーが発生する

`frontend/src/__tests__/setup.ts` に `vi.stubGlobal('ResizeObserver', ...)` スタブが定義されているか確認します。Recharts が ResizeObserver を使用するため、jsdom 環境ではスタブが必要です。

## 規約上の注意

### 停止手順

netkeiba からスクレイピングの停止要請を受けた場合、または利用規約の改訂を確認した場合は、直ちに以下を実行します。

1. Race 画面のスクレイパー状態カードで即時停止するか、`POST /api/scraper/stop` を実行する
2. 既存のローカルデータ・モデルはそのまま保持してよい（停止するのは新規取得のみ）
3. 規約内容を確認し、対応方針を検討する（完全廃止・URL 変更・公式 API の利用など）

### 定期確認

- 月次再学習のタイミングで netkeiba の robots.txt と利用規約を確認する
- サイト構造変更（HTML セレクタ変更）を検知した場合はスクレイパーを停止して修正する
- 本ツールは個人研究目的のみ。取得データ・学習済みモデルの第三者提供・公開は行わない
