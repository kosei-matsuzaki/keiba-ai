# スマートフォンでの使用

> **2026-12-25 から更新を停止している。** データの取得元を JRA-VAN に替えたため、閲覧できるのは契約者本人のみになる
> （[条件](jra-van-migration.md#費用と条件)）。閲覧用のパスワードを無効にしてから、`jobs/publish.py` の送信を再開する。
> 以下の `jobs.raceday` に関する説明は、停止前の構成のものである。


予想と購入記録を Cloudflare に保存し、PC の電源が切れている間もスマートフォンから閲覧できるようにする。
閲覧にはパスワードが必要である。費用は Cloudflare の無料枠に収まり、0 円である。

## 仕組み

```mermaid
flowchart LR
    NK["netkeiba"] -->|出馬表・オッズ| PC["この PC<br/>jobs.raceday"]
    PC -->|予想を送信| CF["Cloudflare<br/>Worker + D1"]
    CF -->|購入記録を取得| PC
    CF <-->|パスワード| SP["スマートフォン"]
    GH["GitHub<br/>main"] -->|画面と Worker を自動で公開| CF
```

- 予想は PC で計算する。計算結果のみを Cloudflare に送信し、公開用の画面に表示する
- 画面と Worker は、GitHub の main に push すると Cloudflare が自動でビルドして公開する。公開中のバージョンは main と一致する
- **PC が停止している間も画面は閲覧できるが、予想は更新されない。** 開催日に 90 分以上更新がないときは、画面上部にその旨を表示する
- 購入記録はスマートフォンでも PC でも追加・削除できる。次に PC が同期した時点で、両方に反映される
- 払戻は、翌朝に PC が結果を取り込んだ後に表示される

### 開催日の動き

| 時刻 | 処理 |
|---|---|
| 前日 20:00 | 翌日の出馬表とオッズを取り込み、予想を送信する |
| 当日 7:30 | 前日までの結果を取り込み、当日の全レースを更新して送信する |
| 各レースの 60 分前と 12 分前 | 馬体重とオッズを再取得し、予想を更新して送信する |
| 各レースの 5 分前 | 購入候補があれば、最新のオッズを記録する（1 日 5 回まで） |

**表示されるオッズは、締切直前の値ではない。** netkeiba で無料で取得できるオッズは約 1 時間ごとに更新される値で、最新の値を取得できるのは 1 日 5 回までである。
購入候補には計算に使用したオッズの時刻を表示する。オッズの変動が回収率に与える影響は
[ai-model.md「締切までのオッズの変動」](ai-model.md#締切までのオッズの変動)にある。

## パスワード

パスワードは管理者用と閲覧用の 2 種類で、いずれも管理者が設定する。

| | 管理者用（`ADMIN_PASSWORD`） | 閲覧用（`VIEW_PASSWORD`） |
|---|---|---|
| 使用する人 | 管理者のみ | 管理者がパスワードを伝えた人 |
| 閲覧できる内容 | すべて | 購入候補、レース、モデルの説明 |
| 購入記録と収支 | 閲覧、追加、削除 | 閲覧できない |
| 長さ | 12 文字以上 | 8 文字以上 |
| 省略 | 不可 | 可。省略すると管理者のみが使用できる |

- 一度ログインすると、その端末では 30 日間ログイン状態が保持される
- パスワードの入力を 5 回続けて誤ると、同じ回線からは 15 分間ログインできない
- **閲覧を終了させる場合は、閲覧用のパスワードを変更する。** 閲覧用のパスワードでログインしている人は全員ログアウトされる。管理者には影響しない

### 閲覧用パスワードを伝えるときの注意

**閲覧用のパスワードを伝える相手は、家族やごく親しい友人に限定する。** 画面にはオッズ、出馬表、過去走など netkeiba から取得したデータが含まれる。
netkeiba の[利用規約](https://www.netkeiba.com/info/kiyaku.html)第 14 条は、私的利用の範囲を超える利用を禁じており、
データを「不特定または多数の者が知りうる状態におく行為」は、目的を問わず私的利用の範囲を超えるとしている。
SNS への掲載、会員の募集、料金の受け取りはできない。

## 設置

Cloudflare のアカウント（無料）が必要である。コマンドは `cloud/` で実行する。
以下は Windows の Git Bash で実行する場合の例で、PowerShell では 1 行目を `$env:NODE_OPTIONS = "--use-system-ca"` とする。
**WSL では実行しない。** `node_modules` が Linux 用に置き換わり、Windows で動作しなくなるためである。

```bash
export NODE_OPTIONS=--use-system-ca   # 通信を検査するウイルス対策ソフトがある PC で必要
pnpm install
pnpm wrangler login                   # ブラウザで許可する
pnpm wrangler d1 create keiba-ai      # 表示された database_id を wrangler.jsonc の d1_databases に記入し、コミットする
```

PC と Cloudflare の間の認証に使用するトークンを生成し、パスワードとともに登録する。**いずれもリポジトリには保存しない。**

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # トークンを生成する
pnpm wrangler secret put SYNC_TOKEN        # 上で生成したトークン
pnpm wrangler secret put ADMIN_PASSWORD    # 管理者用のパスワード
pnpm wrangler secret put VIEW_PASSWORD     # 閲覧用のパスワード（必要な場合のみ）
pnpm run deploy                            # 画面のビルド、テーブルの作成、公開（初回のみ）
```

`https://keiba-ai.<アカウント名>.workers.dev` の形式の URL が表示される。PC 側では、同じトークンと URL を `data/publish.json` に保存する。

```json
{ "url": "https://keiba-ai.<アカウント名>.workers.dev", "token": "<SYNC_TOKEN と同じ値>" }
```

```bash
cd ../backend
uv run python -m jobs.publish --dry-run   # 送信する件数とサイズのみ表示する
uv run python -m jobs.publish             # 1 回送信する
uv run python -m jobs.publish --archive   # 過去のレースも送信する（最初の 1 回のみ。約 30 分）
```

URL をスマートフォンで開いてログインし、ブラウザのメニューから「ホーム画面に追加」を選ぶと、ホーム画面のアイコンから開ける。

### 自動公開の設定

初回の公開が済んだ後、Cloudflare の管理画面で GitHub のリポジトリを接続する。以後は、main に push するたびに公開される。

1. Workers & Pages で `keiba-ai` を選び、Settings → Builds → Connect を押す
2. GitHub で許可するリポジトリは、このリポジトリのみにする（Only select repositories）
3. 次の値を入力する

| 項目 | 値 |
|---|---|
| Production branch | `main` |
| Path（Advanced settings） | `/cloud` |
| Build command | `pnpm run ci` |
| Deploy command | `pnpm wrangler deploy` |
| Enable Preview Builds | 無効 |
| Build watch paths（Include） | `cloud/*, frontend/*` |

- Advanced settings の変数の欄は空欄にする。パスワードとトークンは `secret put` で登録したものを使用する
- `pnpm run ci` は、Worker のテストと画面のビルドを行う。いずれかが失敗した場合は公開されず、公開中のバージョンが残る
- **テーブルは自動では変更されない。** `cloud/migrations/` を追加した場合は、push の前に PC で `pnpm wrangler d1 migrations apply DB --remote` を実行する
- 予想のデータは GitHub を経由せず、PC から直接送信する。送信する内容の形式を変更した場合は、`jobs.raceday` も再起動する

### 自動更新の登録

```powershell
.\scripts\raceday.ps1 -Register     # 毎日 7:30 と 20:00 に実行する。解除は -Unregister
schtasks /Delete /TN keiba-capture-odds /F   # 以前の記録用タスクを登録している場合は削除する
```

- PC は電源を切らず、スリープの状態にする。スリープ中は予定の時刻に自動で復帰する。電源が切れていた場合は、次に起動した時点で実行する
- Windows にログオンした状態を保つ
- 開催のない日はレース一覧を 1 回取得して終了する
- 実行ログは `data/logs/raceday-YYYYMMDD.log` に残る
- `keiba-capture-odds` を残すと、1 日 5 回までの最新オッズの取得回数を使い切り、自動更新で最新のオッズを取得できなくなる

## 更新と確認

| やりたいこと | 方法（`cloud/` で実行） |
|---|---|
| 画面や Worker の変更を反映する | GitHub の main に push する。結果は Cloudflare の管理画面（`keiba-ai` の Deployments）で確認する |
| パスワードを変更する | `pnpm wrangler secret put ADMIN_PASSWORD`（または `VIEW_PASSWORD`） |
| テストを実行する | `pnpm test` |
| PC 上で動作を確認する | `.dev.vars` に 3 つの値を記入し、`pnpm build`、`pnpm wrangler d1 migrations apply DB --local`、`pnpm dev` |
| 公開を終了する | `pnpm wrangler delete`、`pnpm wrangler d1 delete keiba-ai`、`data/publish.json` を削除 |

### 動作しない場合の対処

| 症状 | 原因と対処 |
|---|---|
| 「〇〇を設定してください」と表示される | パスワードまたはトークンが未設定、または文字数が不足している。`secret put` で再登録する |
| 送信が 401 で失敗する | `data/publish.json` のトークンが `SYNC_TOKEN` と異なる。同じ値に修正する |
| 記録した馬券が PC に表示されない | PC の次の同期を待つか、`jobs.publish` を実行する |
| 公開を終了して再設置した後、予想が一部しか表示されない | `data/publish-state.json` を削除して `jobs.publish --archive` を実行し、すべて再送信する |

## 送信する内容と上限

| 対象 | 内容 | 大きさ |
|---|---|---|
| 直近の分（`snapshots`） | 今後 7 日の開催日と直近 4 開催日のレース、予想、出走馬の過去走、カレンダー、検証結果 | 約 6 MB |
| 過去の分（`archive`） | 2015 年以降の全レースの出馬表、結果、予想と、全出走馬の過去走。圧縮して保存する | 約 330 MB（2026-12-25 の実測）。1 年に約 25 MB 増える |
| 購入記録（`bets`） | 全件 | ごくわずか |

- D1 の無料枠は、1 つのデータベースで 500 MB、1 日 10 万行の書き込みである。過去の分をすべて送信すると約 5.4 万行になる
- 前回からの変更分のみを送信する。過去の分は、最初に `jobs.publish --archive` を 1 回実行すると、以後は `jobs.raceday` が新しい結果を自動で追加する
- 運用モデルを切り替えると、全期間の予想を自動で送信し直す
- 学習済みモデルとデータベースは送信しない
- 公開用の画面では、取り込みは使用できない
