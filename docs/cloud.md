# スマートフォンから使う

予想と購入記録を Cloudflare に置き、PC の電源が切れていても、パスワードを知っている人だけが開けるようにする。
費用は Cloudflare の無料枠に収まり、0 円である。

## 仕組み

```mermaid
flowchart LR
    NK["netkeiba"] -->|出馬表・オッズ| PC["この PC<br/>jobs.raceday"]
    PC -->|予想を送る| CF["Cloudflare<br/>Worker + D1"]
    CF -->|買った馬券を受け取る| PC
    CF <-->|パスワード| SP["スマートフォン"]
```

- 予想は PC で計算する。計算結果のみを Cloudflare に送信し、公開用の画面に表示する
- **PC が止まっている間も画面は開けるが、予想は更新されない。** 開催日に 90 分以上更新がないときは、画面上部にその旨を表示する
- 購入記録はスマートフォンでも PC でも追加・削除できる。次に PC が送受信したときに、両方の内容が一致する
- 払戻は、翌朝に PC が結果を取り込んだ後に表示される

### 開催日の動き

| 時刻 | 処理 |
|---|---|
| 前日 20:00 | 翌日の出馬表とオッズを取り込み、予想を送る |
| 当日 7:30 | 前日までの結果を取り込み、当日の全レースを更新して送る |
| 各レースの 60 分前と 12 分前 | 馬体重とオッズを再取得し、予想を更新して送る |
| 各レースの 5 分前 | 買い候補があれば、最新のオッズを記録する（1 日 5 回まで） |

**表示されるオッズは、締切直前の値ではない。** netkeiba で無料で取得できるオッズは約 1 時間ごとに更新される値で、最新の値を取得できるのは 1 日 5 回までである。
買い候補には計算に使用したオッズの時刻を表示する。オッズのずれが成績に与える影響は
[ai-model.md「締切までのオッズの動き」](ai-model.md#締切までのオッズの動き)にある。

## パスワード

パスワードは 2 つあり、どちらも管理者が決める。

| | 管理者用（`ADMIN_PASSWORD`） | 閲覧用（`VIEW_PASSWORD`） |
|---|---|---|
| 使う人 | 自分だけ | 見せたい人に教える |
| 見えるもの | すべて | 買い候補、レース、モデルの説明 |
| 購入記録と収支 | 見る、追加する、消す | 見えない |
| 長さ | 12 文字以上 | 8 文字以上 |
| 省略 | できない | できる。省略すると管理者だけが使える |

- 一度ログインすると、その端末では 30 日間ログイン状態を保つ
- パスワードを 5 回続けて間違えると、その回線からは 15 分間ログインできない
- **見せるのをやめたいときは、閲覧用のパスワードを変える。** 教えた人は全員ログアウトされ、新しいパスワードが必要になる。管理者には影響しない

### 人に見せるときの注意

**閲覧用のパスワードを教えるのは、家族やごく親しい友人までにする。** 画面にはオッズ、出馬表、過去走など netkeiba から取得したデータが含まれる。
netkeiba の[利用規約](https://www.netkeiba.com/info/kiyaku.html)第 14 条は、私的利用の範囲を超える利用を禁じており、
データを「不特定または多数の者が知りうる状態におく行為」は、目的を問わず私的利用の範囲を超えるとしている。
SNS への掲載、会員の募集、料金の受け取りはできない。

## 設置

Cloudflare のアカウント（無料）が必要である。コマンドは `cloud/` で実行する。

```bash
export NODE_OPTIONS=--use-system-ca   # 通信を検査するウイルス対策ソフトがある PC で必要
pnpm install
pnpm wrangler login                   # ブラウザが開くので許可する
pnpm wrangler d1 create keiba-ai      # 表示された database_id を wrangler.jsonc の d1_databases に書く
```

PC と Cloudflare の間の認証に使用するトークンを生成し、パスワードとともに登録する。**いずれもリポジトリには書かない。**

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # トークンを生成する
pnpm wrangler secret put SYNC_TOKEN        # 上で生成したトークン
pnpm wrangler secret put ADMIN_PASSWORD    # 管理者用のパスワード
pnpm wrangler secret put VIEW_PASSWORD     # 閲覧用のパスワード（見せる相手がいるときだけ）
pnpm run deploy                            # 画面のビルド、テーブルの作成、公開
```

`https://keiba-ai.<アカウント名>.workers.dev` の形の URL が表示される。PC 側には同じトークンと URL を `data/publish.json` に書く。

```json
{ "url": "https://keiba-ai.<アカウント名>.workers.dev", "token": "<SYNC_TOKEN と同じ値>" }
```

```bash
cd ../backend
uv run python -m jobs.publish --dry-run   # 送る件数と大きさだけを表示する
uv run python -m jobs.publish             # 1 回送る
```

URL をスマートフォンで開いてログインし、ブラウザのメニューから「ホーム画面に追加」を選ぶと、アプリのように開ける。

### 自動更新の登録

```powershell
.\scripts\raceday.ps1 -Register     # 毎日 7:30 と 20:00 に実行する。解除は -Unregister
schtasks /Delete /TN keiba-capture-odds /F   # 以前の記録用タスクを登録している場合は消す
```

- PC の電源を切らず、スリープにしておく。スリープなら予定の時刻に起きる。電源が切れていたときは、次に起動した時点で実行する
- Windows にログオンした状態にしておく
- 開催のない日はレース一覧を 1 回取得して終了する
- 実行ログは `data/logs/raceday-YYYYMMDD.log` に残る
- `keiba-capture-odds` を残すと、1 日 5 回までの最新オッズの取得回数を使い切り、自動更新で最新のオッズを取得できなくなる

## 更新と確認

| やりたいこと | 方法（`cloud/` で実行） |
|---|---|
| 画面や Worker を直した後に反映する | `pnpm run deploy` |
| パスワードを変える | `pnpm wrangler secret put ADMIN_PASSWORD`（または `VIEW_PASSWORD`） |
| テスト | `pnpm test` |
| 手元で動かす | `.dev.vars` に 3 つの値を書き、`pnpm build`、`pnpm wrangler d1 migrations apply DB --local`、`pnpm dev` |
| 公開をやめる | `pnpm wrangler delete`、`pnpm wrangler d1 delete keiba-ai`、`data/publish.json` を削除 |

### うまく動かないとき

| 症状 | 原因と対処 |
|---|---|
| 「〇〇を設定してください」とだけ表示される | パスワードかトークンが未設定、または短い。`secret put` で登録し直す |
| 送信が 401 で失敗する | `data/publish.json` のトークンが `SYNC_TOKEN` と違う |
| 記録した馬券が PC に出てこない | PC が次に送受信するまで待つか、`jobs.publish` を実行する |
| 公開をやめて再設置した後、予想が一部しか表示されない | `data/publish-state.json` を削除して `jobs.publish` を実行し、すべて再送信する |

## 送る内容と上限

- 今後 7 日の開催日と直近 4 開催日のレース、予想、出走馬の過去走、カレンダー、検証結果、購入記録の全件を送る。学習済みモデルとデータベースは送らない
- 前回からの変更分のみを送る。すべて送っても約 2 MB で、D1 の無料枠（1 つのデータベースで 500 MB、1 日 10 万行の書き込み）に対して十分に小さい
- 公開用の画面では、取り込み、学習、設定、Set Transformer の予想は使えない
