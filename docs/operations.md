# KEIBA AI — 運用ガイド

関連ドキュメント: [spec.md](spec.md) / [design.md](design.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md)

起動、データの取り込み、モデルの学習、障害への対応の手順をまとめる。

| やりたいこと | 節 |
|---|---|
| アプリを起動する | [起動](#起動) |
| 開催日の更新をすべて自動で行う | [開催日の自動更新](#開催日の自動更新) |
| スマートフォンから見る | [cloud.md](cloud.md) |
| 新しいデータでモデルを学習する | [Edge の学習](#edge-の学習) |
| 過去のデータをそろえる、データベースを作り直す | [過去のデータの取得](#過去のデータの取得) |
| データを失わないようにする | [バックアップ](#バックアップ) |
| 取り込みを停止する、進み具合を確認する | [停止と進捗の確認](#停止と進捗の確認) |
| エラーの原因を調べる | [困ったとき](#困ったとき) |
| 利用規約を確認する、解約する | [規約上の注意](#規約上の注意) |
| netkeiba から作成した以前のデータベースを使用する | [以前の取得方法（netkeiba）](#以前の取得方法netkeiba) |

コマンドは Git Bash の書き方で示す。**`uv run` で始まるものは、`backend/` に移動してから実行する。**

---

## 起動

### 初回セットアップ

[uv](https://docs.astral.sh/uv/)、Python 3.12 以上、Node.js 20 LTS 以上、pnpm（`npm install -g pnpm`）が必要である。

```bash
cd backend
uv sync --extra edge --extra nn --extra jravan   # edge: Edge の学習と予測、nn: 以前のモデルとテスト、jravan: JV-Link の呼び出し
uv run alembic upgrade head       # data/keiba.db を作成する

cd ../frontend
pnpm install
```

- **`alembic upgrade head` は、API や取り込みを初めて実行する前に行う。** 先に実行すると、API や取り込みがテーブルを作成し、
  マイグレーションが `table races already exists` で失敗する
- `data/odds.db`（オッズ）は Alembic の管理外で、初回アクセス時に自動で作成される
- 取り込んだデータと学習済みモデルはリポジトリに含まれないため、初回は空の画面が表示される。
  [過去のデータの取得](#過去のデータの取得)、[Edge の学習](#edge-の学習)の順に進める
- 取得には JRA-VAN データラボの契約と JV-Link が必要である（[jra-van-migration.md](jra-van-migration.md#接続の確認の手順)）

### 開発サーバ起動

```bash
bash scripts/dev.sh
# → http://localhost:5173 (画面) / http://127.0.0.1:8765 (API)。Ctrl-C ですべて停止する
```

`dev.sh` は、起動のたびに次の処理を行う。

| 手順 | 動作 |
|---|---|
| `uv sync --extra nn --extra edge --extra jravan` | 失敗しても警告を表示し、既存の `.venv` のまま続行する |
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
- アンチウイルスソフトなどが HTTPS 通信を検査する環境では、公開用の画面へ送信するコマンドに `KEIBA_TLS_RELAX_STRICT=1` を付ける。
  付けないと送信が失敗する。`scripts/raceday.ps1` は自動で指定する
- 別のポートを使用する場合は、API を `--port 9000` で、画面を `VITE_KEIBA_API_BASE_URL=http://127.0.0.1:9000 pnpm dev` で起動する
- 環境変数の一覧は [spec.md](spec.md#環境変数) にある

---

## 毎週の作業

出馬表、オッズ、結果、調教などは、次の「開催日の自動更新」が JRA-VAN から取得する。手作業が必要なのは、Edge を再学習するときのみである。

### 開催日の自動更新

Windows のタスク スケジューラで、毎日 2 回実行する。

| 時刻 | タスク | 動作 |
|---|---|---|
| 7:30 | `keiba-raceday` | 前日までの結果と当日の出馬表を取り込む。当日のレースがあれば、最終レースの結果が出るまで動作し続ける。予想は公開用の画面にも 3 分おき（発走まで 10 分以内のレースがある間は 1 分おき）に送信する |
| 20:00 | `keiba-raceday-prepare` | 確定した成績や調教などを反映し、翌日以降の出馬表と、前日発売のオッズを取り込んで、公開用の画面に送信する |

開催中は、出馬表の変更、馬体重、馬場、結果を 1 分おき、全券種のオッズを 5 分おき（発走 10 分前からは 1 分おき）に更新する。
予想は、画面を開いた時点のオッズで計算する。

```powershell
.\scripts\raceday.ps1 -Register      # 登録する。解除は -Unregister
schtasks /End /TN keiba-raceday       # 当日分を停止する
```

手動で実行する場合は、次のコマンドを使用する。

```bash
uv run python -m jobs.jravan_raceday           # 当日の更新。最終レースまで動作し続ける
uv run python -m jobs.jravan_raceday --once    # 取り込みを 1 回のみ行う
uv run python -m jobs.jravan_update            # 確定した成績、調教、新しい馬などを反映する
```

- 開催中は、PC が自動でスリープしないようにする
- 画面に取り込みの操作はない。PC が停止していた間の結果と確定オッズは、次に自動更新が動作したときに直近 7 日分を取得する
- 送信が 6 分で終わらない場合は打ち切り、すぐにやり直す。続けて打ち切った場合は、上限を 12 分、24 分と延ばす。打ち切ったことはログに残る
- 途中で異常終了した場合は 15 秒後に再起動し、過去の成績の取り込みと特徴量の計算を省いて、オッズの取得から再開する
- 送信には約 1.6 GB のメモリを使用する。空きが足りないと、オッズの取得と送信が遅れる
- 実行ログは、7:30 の分が `data/logs/raceday-YYYYMMDD.log`、20:00 の分が `raceday-prepare-YYYYMMDD.log` に残る
- PC が停止していて実行できなかったタスクは、次に起動してサインインした後に始まる。両方が同時に始まった場合、当日の更新は、準備が終わるまで最大 30 分待つ
- 速報の提供期間は 1 週間である。それより長く停止していた場合は、`jobs.jravan_update` で過去の成績を補う

---

## たまに行う作業

### Edge の学習

購入候補の選定に使用するモデル Edge（`ai/edge`）を学習する。`lightgbm`（`uv sync --extra edge --extra nn --extra jravan`）が必要である。
学習の対象は、確定オッズを取り込んだレースに限定される。

```bash
uv run python -m ai.edge.prerace early             # 2009〜2017 年の前進検証。最初に 1 回のみ実行する
uv run python -m ai.edge.prerace                   # 2018 年以降の前進検証と、全券種の学習
uv run python -m ai.edge.combo                     # 運用中のモデルの、連系の係数と検証結果のみを作り直す
uv run python -m ai.edge.train                     # 以前の方法のモデルも含めて学習する（方法の比較にのみ使用）
```

- 通常の再学習では `ai.edge.prerace` を使用する。所要時間は約 20 分（うち連系が約 8 分）、使用するメモリは最大で約 2.5GB である。
  特徴量のキャッシュがない場合はさらに約 3 分かかり、最大で約 3GB を使用する
- 特徴量のキャッシュは、2004 年からのデータを `data/jravan/cache/edge-2004` に、以前の方法で使用する 2015 年からのデータを
  `data/jravan/cache/edge` に保存する
- 連系の学習に使用する 6 分前の馬連のオッズは `data/jravan/cache/pairs.pkl` に保存し、次回からは新しいレースの分のみを加える
- `ai.edge.prerace early` の結果は `data/jravan/cache/edge-2004/value.pkl` に保存し、以後の学習でも使用する。
  特徴量や学習の設定を変えた場合は、再度実行する
- 学習には、時系列オッズ（`jobs.fetch_jravan_odds`）と `extra.db` が必要である。開催日の自動更新が、新しいレースの分を取得する
- 画面に表示する過去のレースの予想と成績は、発走の約 6 分前のオッズで計算した `prerace.pkl` と `prerace.json` から読み込む。
  このファイルがないモデルでは、予想を表示しない
- 結果は `data/models/edge/<日時>/` に保存し、すべて保存した後で `current.txt` を新しいモデルに切り替える。
  途中で停止した場合は、それまでのモデルを引き続き使用する
- `ai.edge.train --skip-validation` では、以前の方法の検証を省き、前回の結果を引き継ぐ。現在の方法の検証は常に行う

### 過去のデータの取得

初回の準備のときと、データベースを作り直すときに行う。受け取ったデータを `data/` に保存し、そこから予想と画面が使用するデータベースを作成する。
取得できる期間と所要時間は [jra-van-migration.md](jra-van-migration.md#過去のデータの一括取得) にある。

```bash
uv run python -m jobs.fetch_jravan_history --setup                            # 1986 年以降の成績、払戻、確定オッズ、血統、調教など
uv run python -m jobs.fetch_jravan_odds --all --start 2003-10-04 --quinella   # 時系列オッズ（単勝・複勝・馬連）
uv run python -m jobs.build_jravan_db                                         # keiba.db と odds.db を作成する
uv run python -m jobs.build_jravan_db --extra                                 # extra.db を作成する
```

- 取得は途中で停止しても、同じコマンドで続きから再開する
- 作り直す前に、API と開催日の自動更新を停止する
- **購入記録は JRA-VAN から取得できない。** `data/jravan/keiba.db` を失った場合は、[バックアップ](#バックアップ)から戻す

### バックアップ

別のドライブに、全体のバックアップを毎週火曜 10:00 に作成する。PC が起動していなければ、次に起動した後に実行する。

```powershell
.\scripts\backup.ps1               # 今すぐ保存する
.\scripts\backup.ps1 -Register     # 毎週の自動実行を登録する
.\scripts\backup.ps1 -Unregister   # 登録を解除する
```

`D:\keiba-ai-backup\<日時>\` に保存し、最新の 2 回分を残す。保存先は `-To` で変更できる。ログは `data/logs/backup.log` に出力する。
途中で失敗した場合は、以前の分を残す。

| 対象 | 失った場合 |
|---|---|
| `data/jravan.db` | 1 年以上前の時系列オッズは提供が保証されていない。**開催中に記録したオッズは再取得できない** |
| `data/jravan/` のデータベース | `data/jravan_raw.db` から作り直せる。購入記録は復元できない |
| `data/jravan_raw.db` | 契約中は再取得できる |
| `data/keiba.db`、`data/odds.db` | netkeiba からの取得を停止しているため、再取得できない |
| `data/models/edge/`、`data/publish.json`、`data/settings.json`、`data/backups/` | 再学習、再設定が必要になる |

復元するときは、API と取り込みをすべて停止し、`data/` の同じ場所にファイルを戻す。このとき、戻すデータベースと同じ名前の
`-wal`、`-shm`、`-journal` のファイルは削除する。

JRA-VAN のデータを含むため、解約時は保存先も削除する（[jra-van-migration.md](jra-van-migration.md#解約する場合)）。

取り込みの前などに、使用中の `keiba.db` と `odds.db` のみを同じドライブに保存する場合は、次のコマンドを使用する。

```bash
uv run keiba-backup                 # それぞれ最新の 7 世代を残す
uv run keiba-backup --db keiba      # keiba.db のみ
uv run keiba-backup --keep 14       # 残す世代数を変更する
```

`data/jravan/backups/<名前>-<YYYYMMDD-HHMMSS>.db` に保存する。取り込みの実行中でも安全に取得できる。
**`cp` は使用しない。** 書き込み途中の状態をコピーするおそれがあるためで、使用する場合は、書き込むプロセスをすべて停止する。

### 画面キャプチャの再撮影

`docs/images/` の画像は、`frontend/` で次のコマンドを実行して再撮影する。

```bash
node scripts/screenshots.mjs               # すべて
node scripts/screenshots.mjs race-detail   # 1 枚のみ（race-list / race-detail / race-detail-mobile / models / ledger）
```

**画面写真は架空のデータだけで撮る。** 取り込んだデータは JRA-VAN の規約により外部に見せられないためである（[jra-van-migration.md](jra-van-migration.md)）。
スクリプトはデモモードの Vite（ポート 5199）を自分で起動し、撮り終えると止める。API とデータベースは使用しない。

- デモモードは `pnpm dev:demo`（`vite --mode demo`、設定は `frontend/.env.demo`）で、画面だけを開いて確かめることもできる。
  ブラウザーの中の MSW が `frontend/src/demo/` の架空のデータを返し、`/api/*` の要求を実際の API へは流さない
- 時計は 2026-12-27（日）13:32 に合わせる。午前のレースは確定し、午後のレースは発走前の状態で、いつ撮っても同じ画面になる
- 馬名、騎手、レース名はすべて架空である。モデルの画面の成績の表は、[ai-model.md](ai-model.md) に載せた集計値に合わせてある
- 画面にデモモードの印（`<html data-demo="msw">`）がなければ撮影しない。起動済みのデモモードを使う場合は `KEIBA_UI_BASE` に URL を指定する

Windows の Chrome または Edge を使用するため、playwright は不要である。開くレースと押すボタンは、スクリプト冒頭の `SHOTS` で指定する。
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
| 開催日の自動更新 | `schtasks /End /TN keiba-raceday` |
| API | `curl -X POST http://127.0.0.1:8765/api/scraper/stop` |
| CLI | Ctrl-C |
| これから起動するもの | 環境変数 `KEIBA_SCRAPER_STOP=1`。設定して起動したプロセスは取得を行わない |

いずれの方法でも、保存済みのデータは残り、再実行すれば続きから再開できる。

API で停止した後に取り込みを再開するには、`POST /api/scraper/resume` を実行する。

進捗は、コンソールの表示か `data/logs/` のログで確認する。API が実行しているジョブは `curl http://127.0.0.1:8765/api/jobs` で確認できる（再起動すると消える）。

長時間の実行では、`KEIBA_LOG_DIR=../data/logs` を指定するとログをファイルにも出力する。

---

## 困ったとき

### 起動しない、画面が表示されない

| 症状 | 原因 | 対処 |
|---|---|---|
| API が起動しない | 依存関係が不足している | `uv sync --extra nn --extra edge --extra jravan` を実行する |
| | ポート 8765 を使用中 | 使用中のプロセスを停止するか、[別のポート](#開発サーバ起動)で起動する |
| `alembic` が `table races already exists` で失敗する | マイグレーションの前に API や取り込みがテーブルを作成した | テーブルを作成した後にコードを更新していなければ、`uv run alembic stamp head` で適用済みとして記録する。それ以外の場合は `keiba.db` を別の名前に変更してから `alembic upgrade head` を実行する。**`keiba.db` は削除しない** |
| 列やテーブルが存在しないというエラー | 未適用のマイグレーションがある | `keiba-backup` を実行してから `alembic upgrade head` を実行する。適用状況は `uv run alembic current` で確認する。`downgrade` は列ごとデータを失う場合があるため、先にバックアップを取得する |
| 画面に「ネットワークエラー」と表示される | API が起動していない、またはポートが異なる | API を起動し、`VITE_KEIBA_API_BASE_URL` を確認する |
| ブラウザに CORS エラーが表示される | 画面が 5173 以外のポートで起動した（5173 が使用中だと自動で変わる） | 5173 を空けるか、`KEIBA_CORS_EXTRA=http://localhost:<port>` を指定して API を起動する |
| `pnpm install` や `pnpm dev` が失敗する | Node.js が古い、または `node_modules` が壊れている | `node -v` で 20 以上であることを確認し、`frontend/node_modules` を削除して `pnpm install` を再実行する |

### 取り込みの失敗

| 症状 | 原因 | 対処 |
|---|---|---|
| JV-Link のエラー -211、-301、-303 | サービス `JVLink64Agent` が停止している、またはデータの保存先のフォルダがない | [jra-van-migration.md](jra-van-migration.md#接続の確認の手順)の手順で開始する |
| JV-Link のエラー -305 | 利用規約に同意していない | 表示された画面で内容を確認し、同意する |
| 「pywin32 が入っていません」と表示される | `jravan` が入っていない | `uv sync --extra nn --extra edge --extra jravan` を実行する |
| 結果やオッズが更新されない | 開催日の自動更新が動作していない | `data/logs/raceday-YYYYMMDD.log` を確認し、`jobs.jravan_raceday --once` を実行する。1 週間より前の分は `jobs.jravan_update` で補う |
| 停止した後、取り込みを開始しても進まない | 停止フラグが有効になっている | `POST /api/scraper/resume` を実行する。環境変数 `KEIBA_SCRAPER_STOP=1` で停止している場合は、変数を外して API を再起動する |
| 公開用の画面への送信が `CERTIFICATE_VERIFY_FAILED` で失敗する | HTTPS 通信を検査するソフトの証明書を検証できない | `KEIBA_TLS_RELAX_STRICT=1` を付けて実行する |

### 学習と予想の失敗

| 症状 | 原因 | 対処 |
|---|---|---|
| モデル画面に「Edge はまだ学習されていません」と表示される | 学習済みモデルがない | [Edge の学習](#edge-の学習)を行う |
| 購入候補が表示されない | 単勝・複勝のオッズが揃っていない | 発売開始後に自動で表示される。表示されない場合は、`data/logs/` の自動更新のログを確認する |
| `No module named 'lightgbm'` | `edge` が入っていない | `uv sync --extra nn --extra edge --extra jravan` を実行する。**`--extra` を省くと、省いた分は削除される** |
| `No module named 'torch'` | `nn` が入っていない（以前のモデルとテストで使用する） | 同上 |
| `No training data found in the database.` | レースが取り込まれていない | [過去のデータの取得](#過去のデータの取得)を行う |

---

## 規約上の注意

**取得したデータと学習済みモデルを第三者に提供・公開しない。** 本ツールの用途は個人研究に限定する。

- JRA-VAN のデータを閲覧できるのは契約者本人のみである。公開用の画面の閲覧用パスワードは設定しない（[cloud.md](cloud.md#閲覧用パスワードの停止)）
- JRA-VAN の利用規約は 2027 年 1 月に改定される予定である。改定後に内容を確認する
- 解約するときは、取得したデータをすべて削除する（[jra-van-migration.md](jra-van-migration.md#解約する場合)）
- netkeiba から取得したデータの扱いは [data-pipeline.md「法的・倫理的配慮」](data-pipeline.md#法的倫理的配慮)に従う

---

## 以前の取得方法（netkeiba）

**2026-12-25 に停止した。** JRA-VAN のデータベースを使用している間は、この章の取得のコマンドはエラーになる。
以前のデータベースを使用する場合に限り、`KEIBA_DB_DIR` に `data` の場所を指定して実行する（[spec.md](spec.md#環境変数)）。

取得間隔は `data/settings.json` で変更できる（[設定](spec.md#設定)）。3 秒未満を指定しても 3 秒になる。User-Agent には個人研究の目的を示す文字列が設定されており、
変更する場合は環境変数 `KEIBA_USER_AGENT` で指定する。取得の仕様と守る事項は [data-pipeline.md](data-pipeline.md) にある。

取り込みは二つ同時に実行しない。取得間隔はプロセスごとに管理しているため、API と CLI などの別のプロセスで同時に実行すると、間隔が守られなくなる。

### 出馬表とオッズの取得

```bash
uv run keiba-ingest-shutuba --date 2026-12-26
uv run keiba-ingest-shutuba --race-ids 202606050811,202606050812   # レースを指定する
```

取得したオッズは約 1 時間ごとに更新される値で、発走直前の値ではない。

### 発走前オッズの記録

発走前のオッズは後から取得できないため、開催日に記録する。`race_odds` には確定オッズのみが保存され、発走前の値は残らない。
`jobs.capture_odds` は、当日の全レースについて発走 30 / 10 / 5 / 3 分前の単勝・複勝と、5 分前の全券種を
`odds.db` の `race_odds_snapshots` に追記する。記録が必要な理由は
[ai-model.md「締切までのオッズの変動」](ai-model.md#締切までのオッズの変動)にある。

```bash
uv run python -m jobs.capture_odds --dry-run   # 予定のみ表示する（レース一覧は 1 回取得する）
uv run python -m jobs.capture_odds             # 当日分を記録する。最終レースの 3 分前まで動作し続ける
```

**netkeiba 版の自動更新（`jobs.raceday`）を使用する場合、この記録は登録しない。** 最新オッズの取得回数を取り合うためである。`jobs.raceday` も、
購入候補のあるレースに限り、5 分前の単勝・複勝を記録する。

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

```bash
uv run python -m jobs.ingest_results                                      # 直近 14 日のうち未取得の分
uv run python -m jobs.ingest_results --start 2026-12-01 --end 2026-12-21  # 期間を指定する（最大 90 日）
```

着順・払戻と確定オッズをまとめて取り込む。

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
`odds.db` が空の場合、Edge の学習と検証はできない。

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
| 対象の期間 | 前日までのレース。当日以降は確定オッズがないため対象にしない |
| `keiba.db` への影響 | 読み取りのみ |

### 取得の失敗

| 症状 | 原因 | 対処 |
|---|---|---|
| `robots.txt disallows race_list_sub URL` と表示され、1 件も取得できない | HTTPS 通信を検査するソフトの証明書を検証できず、`robots.txt` の取得に失敗している（取得できない場合はすべて拒否する） | `KEIBA_TLS_RELAX_STRICT=1` を付けて API や CLI を起動する。解消しない場合は、`robots.txt` の内容が変わっていないかを確認する |
| 結果が取り込まれない | 当日のレースである、または netkeiba に未掲載である | 翌日以降に `jobs.ingest_results` を実行する |
| 429 が続く | リクエストが多すぎる | 自動で 60 秒待機する。続く場合は手動で停止し、数時間〜半日空けてから再開する |
| `ParseError` が多発する | サイトの構造が変わった | 取得を停止し、`scrape_log` で対象の URL を確認してパーサーを修正する。修正が終わるまで全件を再取得しない |
| 発走前のオッズが途中から記録されない | 1 日 5 回の上限に達した | [発走前オッズの記録](#発走前オッズの記録)を参照する |
