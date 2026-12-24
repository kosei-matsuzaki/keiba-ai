# KEIBA AI — データパイプライン仕様書

関連ドキュメント: [spec.md](spec.md) / [design.md](design.md) / [operations.md](operations.md)

---

## 対象 URL とパース対象

スクレイピングの対象は netkeiba の以下の URL である。

| 種別 | URL パターン | 取得対象 |
|---|---|---|
| 開催日カレンダー | `https://db.netkeiba.com/race/list/<YYYYMMDD>/` | 開催レース ID 一覧 |
| レース結果 | `https://db.netkeiba.com/race/<race_id>/` | 着順・タイム・払戻金・上がり3F・通過順・馬名・騎手名・調教師名 |
| 馬詳細 | `https://db.netkeiba.com/horse/<horse_id>/` | name / sex / birth_date（新規 horse のみ取得） |
| 馬血統 | `https://db.netkeiba.com/horse/ped/<horse_id>/` | sire（父馬名）/ dam（母馬名）（新規 horse のみ取得） |
| 確定オッズ API | `https://race.netkeiba.com/api/api_get_jra_odds.html?pid=api_get_jra_odds&race_id=<race_id>&type=<1|3|4|5|6|7|8>` | 全券種の確定オッズ（JSON）。`type=1` が単勝+複勝、3 枠連 / 4 馬連 / 5 ワイド / 6 馬単 / 7 三連複 / 8 三連単 |

確定オッズのみ、`db.netkeiba.com` ではなく `race.netkeiba.com` の JSON API から取得する。**取り込みは別ジョブ**（`jobs/ingest_odds`）で行い、保存先も `keiba.db` ではなく `odds.db` である。
レート制御・robots.txt の確認・停止フラグの検査は、他の取得と同じく `NetkeibaClient` で行う。実行方法は [operations.md](operations.md) の「確定オッズの取り込み」を参照。

同じ API から、発走前のオッズ（`status="middle"` のライブ値）も取得する。取得するのは出馬表の取り込みと `jobs/capture_odds` で、後者は開催日に発走 30 / 10 / 5 / 3 分前のオッズを取得し、`race_odds_snapshots` に記録する。発走時刻は `race.netkeiba.com/top/race_list_sub.html` の `span.RaceList_Itemtime` から、出馬表では `RaceData01` の「HH:MM発走」から取得する。いずれも出馬表の確定前は空である。

騎手・調教師の詳細ページの取得は現在未実装である。名前はレース結果の HTML から取得し、COALESCE upsert で保存している。

### 取得対象範囲

デフォルトでは、**中央競馬（JRA）のレースと、地方で行われる交流重賞**を取り込む。中央かどうかは race_id の 5-6 桁目の競馬場コードで判定し、`01`〜`10`（札幌〜小倉）が中央、`11` 以上（大井: 44、佐賀: 55 等）が地方である。判定とコード表は `core/tracks.py` にある。

交流重賞は、開催日カレンダーのレース名に付く格（`(JpnI)`〜`(JpnIII)` と、国際格の東京大賞典の `(GI)`）で見分ける。地方だけの重賞は `(重賞)` と表記されるため、対象にならない。`race_class` には中央と同じ `G1`〜`G3` を登録する。

**交流重賞は、馬の過去走としてだけ使用する。** 取り込まないと、地方で走った中央の馬が長期の休み明けに見え、予測確率が不当に下がる。予想・学習・評価・画面の一覧・オッズの取得と、騎手・調教師・血統の集計は中央だけを対象とし、`db/models/race.py` の `is_central_race()` で絞り込む。交流重賞に出走した地方所属馬の詳細ページは取得しない。

地方競馬の全レースを取り込む場合は、環境変数 `KEIBA_INCLUDE_NAR=1` を設定して `ingest_range` / `keiba-ingest` を実行する。この場合も、用途は馬の過去走に限られる。

| モード | race_id 5-6 桁目の範囲 | 1 開催日あたりのレース数（目安） | 想定 Phase 1 所要時間 |
|---|---|---|---|
| デフォルト（中央と交流重賞） | `01`〜`10` + 交流重賞 | 約 36 | 3〜5 時間 |
| NAR 含む（opt-in） | `01`〜`10` + 地方コード | 約 92 | 8〜12 時間 |

対象のレースが 0 件の日は `ParseError` が発生する。スキップした地方競馬のレース数は `INFO` ログに出力される。

### 主なパース対象（実装済みセレクタ）

| ページ | パース対象 | 実装セレクタ | 備考 |
|---|---|---|---|
| 開催日カレンダー | レース ID 一覧 | `<a href>` の `?race_id=<12桁>` または `/race/<12桁>` を正規表現で抽出し、競馬場コード（5-6 桁目 `01`〜`10`）と交流重賞の格でフィルタ。`KEIBA_INCLUDE_NAR=1` のとき地方の全レースを含める | `db.netkeiba.com/race/list/YYYYMMDD/` から取得 |
| レース結果ヘッダ | 距離・天候・馬場・競馬場 | ページ全文を正規表現で検索（class 名の変更に対応するため）。競馬場は race_id の 5-6 桁目から導出 | 実 HTML 検証済み |
| レース結果テーブル | 着順・タイム・馬体重・上がり3F・通過順・馬名・騎手名・調教師名 | `class` が `race_table_01` または `RaceTable` に一致する `<table>`、列名ヘッダを辞書で参照 | EUC-JP 強制デコード |
| 払戻金 | 単勝・複勝 | `class="pay_table_01"` の `<table>` 内、`class="txt_r"` の `<td>` から金額を抽出。複勝は 1 セル内 `<br>` 区切り | EUC-JP 強制デコード |
| レース結果ヘッダ（race_class） | レースクラス | `class="RaceData02"` の `<span>` 群 → `class="RaceName"` 要素 → ページ全文の順に fallback し、`_GRADE_RE`（GⅠ/GⅡ/GⅢ/G1/G2/G3/Listed/L/OP/重賞）をマッチ | 複数の経路で fallback するため、HTML 構造の変更の影響を受けにくい |
| 馬詳細 | name / sex / birth_date | `<title>` から馬名（正規表現）、`class="horse_title"` から性別、`class="db_prof_table"` の「生年月日」行から誕生日 | 実 HTML 検証済み |
| 馬血統 | sire / dam | `class` が `blood_table` に一致する `<table>` から最大 rowspan の TD 2 件を父馬・母馬として抽出 | 10 文字英数字対応 |

セレクタが実際の HTML と一致しない場合は、`ParseError` を発生させてログに記録する。これにより、破損したデータの混入を防ぐ。

---

## レート制御ポリシー

netkeiba へのアクセスでは以下のルールを厳守する。

| 項目 | 値 |
|---|---|
| 最小間隔 | 3 秒 |
| ジッター範囲 | 3〜6 秒（一様乱数で加算） |
| 夜間帯（22:00〜翌 5:00 JST）| 5 秒以上 |
| 並列リクエスト数 | 1（直列のみ）。例外は開催日の `capture_odds`（下記） |

```python
# レート制御の疑似コード（実装は scraper/rate_limiter.py）
import random, asyncio

async def rate_limited_get(url: str) -> str:
    wait = 3.0 + random.uniform(0, 3.0)
    if is_night_jst():  # 22:00〜翌 5:00 JST
        wait = max(wait, 5.0)
    await asyncio.sleep(wait)
    return await http_client.get(url)
```

`capture_odds` は別プロセスで動作し、独自にレート制御を行う。そのため、開催日に画面から出馬表を取得すると、
netkeiba へのリクエストが 2 系統で並行する。これを許容しているのは、リクエスト数が少ないためである。
1 日 360 回（平均 1 分に 1 回未満）で、連続して送るのは 5 分前の 7 回までに限られる。
**常駐する取得処理を増やすときは、この例外を広げず、プロセス間で共有するレート制御を先に実装する。**

### リトライポリシー

| 条件 | 動作 |
|---|---|
| 5xx / タイムアウト | 指数バックオフ: 4s → 8s → 16s → 30s（最大 4 回） |
| 429 Too Many Requests | 60 秒ペナルティ待機後にリトライ |
| 4xx（404 等） | リトライせずエラーとして `scrape_log` に記録 |

429 が繰り返し返る場合は、自動リトライに頼らず手動で停止し、数時間〜半日空けてから再開する（[operations.md](operations.md) のトラブルシューティング参照）。

---

## robots.txt 遵守ポリシー

1. スクレイピング実行前に対象ドメインの `robots.txt` を取得する
2. 取得結果をドメイン単位でインメモリキャッシュし、24 時間以内は再取得しない
3. `Disallow` に一致するパスへのリクエストは発行しない

`robots.txt` の取得に失敗した場合（ネットワーク障害等）は、警告ログを出力して**全リクエストを拒否する（fail-closed 動作）**。失敗の結果は成功時（24 時間）より短い 10 分の TTL でキャッシュする。これにより、一時的な障害からは自動で回復する（実装は `scraper/robots.py`）。

```python
# robots.txt フェッチ: fail-closed
try:
    rp.read()
except Exception as exc:
    logger.warning("Failed to fetch robots.txt: %s — denying all requests", exc)
    return None
# 失敗（None）をキャッシュしている間は is_allowed が False を返し、
# 10 分後の再取得で成功すれば通常判定に戻る
```

`User-Agent` は Settings 画面または `PUT /api/settings` で変更できる。

---

## HTML キャッシュ戦略

### キャッシュパス命名規則

```text
data/raw/<yyyy>/<mm>/<race_id>.html        — レース結果 HTML（race_id の年月から導出）
data/raw/misc/<sha256(url)[:16]>.html      — その他 HTML（馬詳細 / 馬血統 / 開催日カレンダー）
```

`cache.py` の `_cache_path()` は URL に 12 桁の race_id が含まれる場合は `<yyyy>/<mm>/` へ、それ以外の場合は `misc/` へ振り分ける。

### 同一性判定

- フェッチ後に `SHA-256(response_body)` を計算し、`scrape_log.content_hash` に記録する
- 次回、同一の URL を取得した際に既存のキャッシュファイルの content_hash と一致する場合は、パースをスキップする（HTTP ステータスが 200 でも変更なしとみなす）
- `ETag` ヘッダーが返却された場合は `scrape_log.etag` に保存する。次回は `If-None-Match` ヘッダーで送信し、変更がなければ 304 が返ることを想定する

### キャッシュの保持期間

- `data/raw/<yyyy>/<mm>/`（レース結果 HTML）: 手動で削除するまで保持する。パーサーの修正後に再解析できるよう、意図的に残している
- **取得したページに結果が掲載されていない場合は、キャッシュを迂回して 1 度だけ再取得する**。結果が未掲載のレースは `no_results` とし、ok を記録せずに次回の再取得の対象とする。しかし、発走前・確定前に取得したページがキャッシュに 30 日間残ると、再実行しても同じキャッシュを読み込むため、結果を取得できない。2026-08-22 の 15 レースはこの問題により 9 日間結果が欠けていた
- `data/raw/misc/`（馬詳細 / 馬血統 / カレンダー HTML）: `ingest_range` が各日の取り込みの完了直後に `clear_misc_cache()` で自動削除する。解析して DB に保存したあとは再利用の必要がないため、削除して長期の取り込みでのディスク使用量の増大を防ぐ
- 環境変数 `KEIBA_KEEP_MISC_CACHE=1` を設定すると、misc キャッシュを削除せずに残す（デバッグ用の opt-out）
- `data/raw/` は `.gitignore` 対象

### キャッシュからの DB 更新（retro-fill）

パーサーの修正後に、通信せずにキャッシュ済みの HTML を再解析して DB を更新するジョブが二つある。

```bash
uv run python -m jobs.refill_race_meta --start 2024-01-01 --end 2024-12-31   # name / race_class / 馬場 / 距離
uv run python -m jobs.refill_payouts   --limit 100                            # payouts テーブル
```

- 走査はいずれのジョブも `jobs/cache_scan.py` の `select_cached_races()` で行う。`data/raw/<yyyy>/<mm>/<race_id>.html` を列挙し、`races` に行のあるレースのみを対象とする。行が無いレースは FK 制約に違反するため、処理の前に除外し、件数のみを数える
- **期間は必ず `races.date` で判定し、race_id から日付を生成しない**。race_id は年+場+回+日+R の構造で、`race_id[4:6]` は月ではなく競馬場コードである。競馬場コードは 01〜10、回次は 1〜6 のため、`datetime.date()` に渡しても例外が発生せず、誤った日付になったことに気づけない。その日付で判定すると、`--start` / `--end` を指定したときにほとんどのレースが範囲外になる。以前は二つのジョブが同じ走査を別々に実装していたため、両方に同じバグがあった
- `--limit` は期間で絞り込んだあとに適用する。先に適用すると、範囲外のファイルだけで上限に達し、1 件も処理されないことがある（ファイルは race_id の順、つまり古い年から並ぶため）
- `refill_race_meta` は name / race_class を無条件で上書きし、surface / distance / track_condition は解析できたときに限り上書きする。修復のためのジョブが、解析漏れによって既存の値を空にすることを防ぐためである

---

## 増分取得アルゴリズム

毎回全件を再取得するのではなく、未取得のレース ID のみをフェッチする。

```text
1. 取得対象の日付リストを決定する（--start / --end で指定した範囲）
2. 各日付の開催日カレンダーページをフェッチし、レース ID の一覧を取得する
3. races テーブルに存在しないレース ID を「未取得」とみなす
4. 未取得のレース ID について、結果ページ・出馬表を順次フェッチする
5. 各ページから horse_id / jockey_id / trainer_id と馬名・騎手名・調教師名を抽出し、
   _ensure_masters で horses / jockeys / trainers に upsert する。
   name は取得できた場合のみ上書きし、既に保存済みの name は COALESCE で保持する
5a. 新規 horse（DB に存在しないか name IS NULL）の場合、追加で以下 2 ページを順次フェッチする。
    - https://db.netkeiba.com/horse/<horse_id>/ → name / sex / birth_date を取得
    - https://db.netkeiba.com/horse/ped/<horse_id>/ → sire / dam を取得
    フェッチ・パースが失敗した場合は warning を記録して続行する（レースの取り込み全体は停止しない）。
    既存 horse（horses.name IS NOT NULL）はスキップし、追加フェッチを行わない。
    COALESCE upsert は 5 列（name / sex / birth_date / sire / dam）に対応している。
6. パース結果を SQLAlchemy Session 経由で DB に保存し、scrape_log に成功ステータスを記録する
```

### `ingest_range` CLI

```bash
cd backend

# 指定期間を連続取り込み
uv run python -m jobs.ingest_range \
    --start 2021-01-01 \
    --end 2025-12-31

# 1 日あたりのレース取り込み上限を指定（動作確認・負荷低減用）
uv run python -m jobs.ingest_range \
    --start 2021-01-01 \
    --end 2021-01-31 \
    --limit-per-day 3
```

### 大規模取り込み時の運用ノート

- 数日〜数週間の連続稼働になるため、PC が安定して動作する環境で実行する
- サイトの負荷軽減のため、アクセスが集中する土日のレース時間帯（午前 10 時〜午後 5 時 JST）はなるべく避けて実行する。なお、夜間帯（22:00〜翌 5:00 JST）はレート制御の最小間隔が 5 秒に引き上げられる
- `scrape_log` を定期的に確認し、大量のエラーが発生していないか監視する
- ディスク容量の目安はレース結果 HTML（`data/raw/<yyyy>/<mm>/`）と SQLite の合計で約 1 GB（5 年分）である。misc キャッシュは各日の完了後に自動で削除されるため、5 GB 以上の空きがあれば十分である
- 初回の取り込みでは、新規 horse ごとに詳細ページ・血統ページの 2 ページを追加でフェッチするため、1 頭あたり 6〜12 秒（3〜6 秒 × 2 リクエスト）が加算される。5 年分の初回の取り込みでは数千頭の新規 horse が登場するため、総所要時間は数時間単位で増加する。なお、同一の horse が複数のレースに出走している場合、2 回目以降はスキップされる

---

## 失敗時のレジューム

- フェッチが失敗したレース ID は `scrape_log` に `status='error'` で記録する
- 次回実行時に `status='error'` かつ `fetched_at < (now - 1h)` のレコードを再試行対象に含める
- `status='ok'` かつ `content_hash` 一致のレコードはスキップする
- `ingest_range` は `races.date` と結果の有無から、日単位でスキップするかを判定する。中断した場合も、同じコマンドを再実行すれば続きから再開できる
- **race_id は日付ではない**（年+場+回+日+R の構造）。`race/YYYYMMDD%` の前方一致で判定すると別の日のレースに一致し、開催日全体がスキップされる。たとえば、2026-07-01 の判定では、2026-03-14 に開催された race_id=202607010101 が一致する。旧実装ではこの問題により、7〜8 月のデータに欠落が生じた
- 未取得日数は `GET /api/scraper/status?range=N`（デフォルト 30 日）の `missing_dates_count` で確認できる（ok のログが 0 件の日数を数える）
- `scrape_log` は監視にも使用する。`GET /api/scraper/recent_activity?minutes=N` は直近 N 分のレコードを集計し、status の内訳・rate_per_min・最新の race_id を返す。CLI 実行中の進捗確認に使用する。現在この集計を表示する画面は無いため、`curl` でリクエストを送って確認する
- `scrape_log.fetched_at` には `ix_scrape_log_fetched_at` インデックスが設定されている（migration 0003）。Phase 2 の大規模な取り込みで行数が数万に達しても、`recent_activity` の `WHERE fetched_at >= cutoff` でフルスキャンが発生しないようにするためである
- `recent_activity` エンドポイントは直近 N 分のレコードを最大 2000 行に制限して取得する（ピーク時のフェッチ量で約 3 時間分に相当）。返すのは集計値と最新の `latest_race_id` のみのため、この上限で実運用上の問題は生じない。フロントエンドにはこのエンドポイントを呼び出すフックは無い（未使用のまま残っていた `useScraperRecentActivity` は 2026-09-02 に削除した）。API クライアント `lib/api.ts` の `fetchScraperRecentActivity` は残しているため、画面を実装するときはこれを使用する

---

## 法的・倫理的配慮

本ツールは以下の原則に従う。

1. **個人研究限定**: 取得したデータ・学習済みモデルを第三者へ提供・公開しない
2. **商用利用禁止**: 本ツールを利用した収益活動は行わない
3. **レート制御徹底**: [レート制御ポリシー](#レート制御ポリシー) に定める間隔を必ず守る
4. **即時停止スイッチ（3 経路）**: ①Race 画面の取込パネル（`DayIngestPanel`）の停止ボタン、②`POST /api/scraper/stop`、③環境変数 `KEIBA_SCRAPER_STOP=1`。いずれの経路でも、スクレイピングのループは次の待機後に停止する（ループのたびに `scraper/stop_flag.py` の `is_stopped()` で確認するため）。なお、スクレイピングの手動実行は `POST /api/scraper/run` でも行える（202 を即時に返却し、バックグラウンドで実行する）
5. **robots.txt 遵守**: [robots.txt 遵守ポリシー](#robotstxt-遵守ポリシー) に従う
6. **規約変更時の対応**: netkeiba の利用規約の変更を検知した場合は即時停止し、対応を検討する（[operations.md 規約上の注意点](operations.md) 参照）

**データの完全性**: horse / jockey / trainer の `name` はレース結果の HTML から取得し、`_ensure_masters` で COALESCE upsert する。`birth_date`・`sex`・`sire`・`dam` は、中央のレース結果を取り込む際に、未取得の馬に限り、馬詳細ページ・血統ページから取得して upsert する。`sire` と `birth_date` の両方が NULL の馬は未取得とみなすため、出馬表や交流重賞で名前だけ登録された馬も、中央で次に走った時点で補完される。

**特徴量計算とデータ充足の関係**: 特徴量エンジニアリング（`features/` 配下）では、horse_id / jockey_id / trainer_id を参照して過去実績を集計する。これらの統計は実データが十分に蓄積されるまで意味のある値にならない。

- 馬の直近 5 走平均着順（`recent_avg_finish`）: 対象馬の過去レース記録が 1 件以上ないと `NaN` になる
- 騎手の直近 30 日勝率（`jockey_recent_win_rate`）: 直近 30 日間の騎手出走データが必要。取り込み期間が短いと大半が `NaN` になり、特徴量として機能しない
- 調教師の同競馬場複勝率（`trainer_course_place_rate`）: 同様に取り込み量に依存する
- 直近上がり 3F 平均（`recent_avg_agari_3f`）: entries テーブルの `agari_3f` 列を参照する。以前に取り込んだ分は `agari_3f = NULL` のまま残るため、初期段階では `NaN` になりやすい
- 血統特徴量（`sire_progeny_win_rate` / `dam_progeny_win_rate`）: horses テーブルの `sire` / `dam` に依存する。以前に取り込んだ馬のうち、sire/dam が NULL の馬は `NaN` になる

初回の学習・評価の段階（データの取り込み開始から数ヶ月程度）では、これらの特徴量が `NaN` になることが多い。欠損は NNPreprocessor が補完するが、精度が向上するのは本番データの蓄積後に再学習したときである。

---

## 運用上の注意

- スクレイピングが netkeiba の利用規約上グレーゾーンであることを認識した上で、節度ある利用を徹底する
- サイトの負荷軽減のため、アクセスが集中する土日のレース時間帯（午前 10 時〜午後 5 時 JST）はなるべく避けて実行する。なお、夜間帯（22:00〜翌 5:00 JST）はレート制御の最小間隔が 5 秒に引き上げられる
- `scrape_log` を定期的に確認し、大量のエラーが発生していないか監視する
- netkeiba のサイト構造が変更された場合（HTML セレクタが一致しなくなった場合等）は、スクレイパーを停止して修正する。修正が完了するまで、全件の取得を再実行しない

<!-- TODO: サイト構造変更の検知ロジック（パースエラー率の閾値アラート）は未実装 -->
