# KEIBA AI — 技術仕様書

関連ドキュメント: [design.md](design.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md) / [set-transformer.md](set-transformer.md) / [operations.md](operations.md)

データベース、API、設定、環境変数などの正確な一覧である。全体の構成と、そうなっている理由は [design.md](design.md) にある。

## 概要

| 調べたいこと | 節 |
|---|---|
| 使用しているライブラリ、ファイルの場所 | [技術スタック](#技術スタック)、[ディレクトリ構成](#ディレクトリ構成) |
| テーブルと列 | [DB スキーマ](#db-スキーマ) |
| URL、引数、応答 | [API エンドポイント仕様](#api-エンドポイント仕様) |
| 画面から変更できる値と既定値 | [設定](#設定) |
| 起動時に指定する値 | [環境変数](#環境変数) |
| 画面のキャッシュの単位 | [フロントエンドのデータ取得](#フロントエンドのデータ取得) |
| 必要なツール、ビルド | [開発環境とビルド](#開発環境とビルド) |

## 技術スタック

| バックエンド | 内容 |
|---|---|
| 言語 / パッケージ管理 | Python 3.12 以上 / uv |
| Web | FastAPI 0.111 以上、Uvicorn |
| データベース | SQLite 3、SQLAlchemy 2.x（同期エンジン）、Alembic |
| データ処理 | pandas 2.x、numpy 1.26 以上、scikit-learn 1.4 以上 |
| 割安度モデル（extra `edge`） | LightGBM 4.3 以上、SciPy 1.12 以上 |
| Set Transformer（extra `nn`） | PyTorch 2.x、Lightning 2.x |
| スクレイピング | httpx（非同期）、BeautifulSoup4、lxml |
| テスト / リンター | pytest、Ruff |

| フロントエンド | 内容 |
|---|---|
| 言語 / パッケージ管理 | TypeScript 5.x / pnpm 9.x |
| フレームワーク | React 18.3、react-router-dom 6.x |
| ビルド | Vite 5.x |
| スタイル | Tailwind CSS 3.x、shadcn/ui 形式の部品（手書き）、Radix UI（dialog / select / label / slot / tabs）、lucide-react |
| データ取得 / 状態 | TanStack Query v5、ky 1.x / Zustand 4.x |
| フォーム / 通知 / グラフ | react-hook-form 7.x + zod 3.x / sonner 1.x / Recharts 2.x |
| テスト / リンター | Vitest 2.x、Testing Library / ESLint 9（flat config） |

- **`shadcn` の CLI は使用しない。** 部品は `src/components/ui/` に手書きで配置し、`components.json` は設定の記録としてのみ残す
- 書体は `index.html` が Google Fonts から読み込む（Barlow / Barlow Semi Condensed / BIZ UDPゴシック）。
  色、字、`Badge` の使い方は [ui-style.md](ui-style.md) を正本とする

## ディレクトリ構成

```text
.
├── backend/
│   ├── pyproject.toml           # 依存関係と CLI の登録
│   ├── migrations/versions/     # Alembic のマイグレーション
│   ├── src/
│   │   ├── main.py              # FastAPI の生成、起動処理、CORS
│   │   ├── api/                 # routers/ のほか、schemas.py（応答の型）、deps.py（DI）、jobs.py（JobRegistry）
│   │   ├── core/                # 設定、パス、ログ、券種、競馬場コード、TLS
│   │   ├── db/                  # models/（keiba.db）、odds_db.py（odds.db）、session.py
│   │   ├── scraper/             # 取得、間隔の制御、robots.txt、キャッシュ、停止フラグ
│   │   │   └── parsers/         # レース結果、出馬表、払戻、オッズ、開催日、馬詳細、血統
│   │   ├── features/            # Set Transformer の特徴量
│   │   │   ├── builder.py       # FEATURE_COLUMNS（46 列）と、学習・推論用の表の生成
│   │   │   ├── history_sequence.py  # 過去走の並び
│   │   │   ├── speed_figure.py  # 走破時計の補正（実験用）
│   │   │   ├── race_info.py     # 過去走の少ないレースの判定
│   │   │   └── extractors/      # コース、馬、騎手、調教師、血統、オッズ、レース内の比較
│   │   ├── ai/
│   │   │   ├── core/            # 型、ラベル、期間の分割、確率の計算
│   │   │   ├── model/           # NN の実装、損失、前処理、保存と読み込み
│   │   │   ├── training/        # 学習（train_nn）
│   │   │   ├── inference/       # 推論（predict）、確信度（confidence）
│   │   │   ├── betting/         # オッズの取得、買い目と賭け金
│   │   │   ├── simulation/      # シミュレーションと結果の保存
│   │   │   ├── evaluation/      # backtest
│   │   │   └── edge/            # 割安度モデル
│   │   ├── services/            # 購入記録の決済（bet_settlement）、集計（bet_analytics）、同期（cloud_sync）
│   │   └── jobs/                # 取り込み、オッズの記録、開催日の自動更新（raceday）、公開用への送信（publish）、バックアップの CLI
│   ├── tests/
│   └── scripts/                 # 実験と診断（1 検証につき 1 ファイル）
├── frontend/
│   └── src/
│       ├── router.tsx           # 画面の URL と、旧 URL の転送
│       ├── globals.css          # デザイントークン
│       ├── routes/              # 1 画面 1 ファイル
│       │                        #   Buy / Races / RaceDetail / Ledger / Models / ModelDetail / Settings / StyleGuide
│       ├── components/          # 部品。ui/ は基本部品
│       ├── hooks/               # API の取得と更新
│       ├── lib/                 # API クライアント、表示の整形、買い目の組み立て
│       ├── store/app.ts         # Zustand
│       ├── types/api.ts         # API の応答の型
│       └── __tests__/
├── cloud/                       # 公開用の画面のサーバ（Cloudflare Worker）。src/、migrations/、test/
├── data/                        # .gitignore 対象
│   ├── keiba.db / odds.db
│   ├── settings.json
│   ├── raw/                     # HTML キャッシュ（data-pipeline.md「HTML キャッシュ戦略」）
│   ├── cache/                   # 特徴量などの計算結果
│   └── models/                  # Set Transformer は <日時>-nn/、割安度モデルは edge/<日時>/ と edge/current.txt
├── docs/
└── scripts/                     # dev.sh（起動）、raceday.ps1（開催日の自動更新）、capture-odds.ps1（発走前オッズの記録）
```

画面と部品の対応は [design.md](design.md#ui-画面構成) にある。

## DB スキーマ

| ファイル | 内容 | 定義と更新 |
|---|---|---|
| `data/keiba.db` | レース、購入記録、モデルなど 10 テーブル | `db/models/`。Alembic（`alembic upgrade head`）で更新する |
| `data/odds.db` | 全券種のオッズ 2 テーブル | `db/odds_db.py`。Alembic の対象外で、起動時に作成する |

- `keiba.db` は WAL、`odds.db` は TRUNCATE で開く。`odds.db` は Windows と WSL の両方から開くことがあり、WAL では破損するおそれがあるためである
- API の起動時に、不足しているテーブルは作成されるが、既存のテーブルへの列の追加は行われない。列を変更した場合はマイグレーションが必要である

### ID 型の方針

`race_id`、`horse_id`、`jockey_id`、`trainer_id` は、すべて `TEXT` で扱う。先頭に 0 を含む場合があり、整数にすると情報が失われるためである。

`race_id` は 12 桁で、年（4 桁）、競馬場コード、開催回、開催日目、レース番号（各 2 桁）の順に並ぶ。**開催日の年月日は含まない。**
競馬場コードが 01〜10 のレースが中央である（`core/tracks.py`）。

### スキーマ定義

SQLAlchemy の `String` を `TEXT`、`Float` を `REAL` と表記している。日時は ISO 8601 の文字列で保存する。

```sql
-- レース。地方の交流重賞も含むため、対象を選ぶクエリには is_central_race() を付ける
CREATE TABLE races (
    race_id         TEXT PRIMARY KEY,
    date            TEXT NOT NULL,      -- 開催日 (YYYY-MM-DD)
    course          TEXT NOT NULL,      -- 競馬場名
    surface         TEXT NOT NULL,      -- '芝' | 'ダ' | '障'
    distance        INTEGER NOT NULL,   -- 距離 (m)
    weather         TEXT,
    track_condition TEXT,               -- 良 / 稍重 / 重 / 不良
    race_class      TEXT,               -- G1 / G2 / G3 / Listed / OP / 1勝クラス など
    n_runners       INTEGER,
    payout_win      INTEGER,            -- 単勝の払戻 (100 円あたり)
    payout_place    TEXT,               -- 複勝の払戻。JSON (着順 → 金額)
    name            TEXT,               -- レース名
    post_time       TEXT                -- 発走時刻。日本時間の ISO 8601。出馬表を取り込むまでは NULL
);

-- 出走馬。1 レースの 1 頭が 1 行
CREATE TABLE entries (
    id                INTEGER PRIMARY KEY,
    race_id           TEXT NOT NULL REFERENCES races,
    horse_id          TEXT NOT NULL REFERENCES horses,
    post_position     INTEGER,          -- 馬番
    jockey_id         TEXT REFERENCES jockeys,
    trainer_id        TEXT REFERENCES trainers,
    weight_carried    REAL,             -- 斤量
    age               INTEGER,
    sex               TEXT,             -- 牡 / 牝 / セ
    horse_weight      INTEGER,          -- 馬体重 (kg)
    horse_weight_diff INTEGER,
    odds_win          REAL,             -- 単勝オッズ
    popularity        INTEGER,
    finish_position   INTEGER,          -- 着順。結果の確定前と、完走しなかった場合は NULL
    finish_time       REAL,             -- 走破時計 (秒)
    margin            TEXT,             -- 着差
    agari_3f          REAL,             -- 上がり 3F (秒)
    passing           TEXT              -- 通過順 ("2-2-3-3")
);

-- 馬。sire / dam が NULL の馬もある（補完の条件は data-pipeline.md「馬の情報の補完」）
CREATE TABLE horses (
    horse_id   TEXT PRIMARY KEY,
    name       TEXT,
    sex        TEXT,
    birth_date TEXT,
    sire       TEXT,                    -- 父の馬名
    dam        TEXT                     -- 母の馬名
);

CREATE TABLE jockeys  (jockey_id  TEXT PRIMARY KEY, name TEXT);
CREATE TABLE trainers (trainer_id TEXT PRIMARY KEY, name TEXT);

-- 払戻。combo は "1 - 10" "7 → 1" のように空白を含むことがあり、買い目との照合には normalize_combo を使用する
CREATE TABLE payouts (
    id         INTEGER PRIMARY KEY,
    race_id    TEXT NOT NULL REFERENCES races,
    bet_type   TEXT NOT NULL,           -- 単勝 / 複勝 / 枠連 / 馬連 / ワイド / 馬単 / 三連複 / 三連単
    combo      TEXT NOT NULL,
    amount     INTEGER NOT NULL,        -- 100 円あたりの払戻 (円)
    popularity INTEGER
);

-- 購入記録。1 点が 1 行
CREATE TABLE bet_records (
    id                INTEGER PRIMARY KEY,
    created_at        TEXT NOT NULL,
    race_id           TEXT NOT NULL REFERENCES races,
    bet_type          TEXT NOT NULL,
    combo             TEXT NOT NULL,
    stake             INTEGER NOT NULL, -- 賭け金 (円)
    source            TEXT NOT NULL,    -- 'recommendation' | 'manual'
    recommendation_id INTEGER,          -- 予約。外部キーではない
    settled_at        TEXT,             -- 確定した日時。NULL は未確定
    payout            INTEGER,          -- 払戻 (円)。外れは 0
    profit            INTEGER,          -- payout - stake
    notes             TEXT,
    conditions_json   TEXT,             -- 登録時のモデルと買い方。記録がない行は NULL
    client_uid        TEXT              -- 公開用の画面と照合する番号。最初に同期するまでは NULL
);

-- Set Transformer の学習履歴
CREATE TABLE model_runs (
    id           INTEGER PRIMARY KEY,
    created_at   TEXT NOT NULL,
    model_path   TEXT NOT NULL,         -- data/models/<日時>-nn/
    params_json  TEXT,
    train_range  TEXT,                  -- "2022-01-01/2024-01-01"
    valid_range  TEXT,
    metrics_json TEXT,
    notes        TEXT,
    is_active    INTEGER NOT NULL DEFAULT 0,
    model_type   TEXT NOT NULL DEFAULT 'nn'  -- 常に 'nn'
);

-- シミュレーションの結果。50 件を超えると古い順に削除する
CREATE TABLE simulation_runs (
    id                     INTEGER PRIMARY KEY,
    created_at             TEXT NOT NULL,
    model_run_id           INTEGER NOT NULL REFERENCES model_runs,
    race_budget            INTEGER NOT NULL, -- 1 レースの上限 (円)
    window_start           TEXT,
    window_end             TEXT,
    model_path             TEXT NOT NULL,
    n_races                INTEGER NOT NULL,
    n_settled_races        INTEGER NOT NULL,
    final_profit           INTEGER NOT NULL, -- 0 から始まる累計損益
    peak_profit            INTEGER NOT NULL,
    summary_json           TEXT NOT NULL,
    by_bet_type_json       TEXT NOT NULL,
    by_race_class_json     TEXT NOT NULL,
    by_course_json         TEXT NOT NULL,
    profit_timeseries_json TEXT NOT NULL,
    conditions_json        TEXT              -- 実行条件。記録がない行は NULL
);

-- 取得の記録
CREATE TABLE scrape_log (
    id           INTEGER PRIMARY KEY,
    url          TEXT NOT NULL,
    fetched_at   TEXT NOT NULL,
    status       TEXT NOT NULL,         -- 'ok' | 'error' | 'skipped'
    etag         TEXT,
    content_hash TEXT                   -- SHA-256
);
```

```sql
-- odds.db: 最新のオッズ。発走前の値は確定値で上書きされる
CREATE TABLE race_odds (
    race_id           TEXT,
    bet_type          TEXT,
    official_datetime TEXT,             -- netkeiba が示すオッズの時点
    n_combos          INTEGER NOT NULL,
    data              BLOB NOT NULL,    -- 全組み合わせのオッズ。JSON を gzip で圧縮したもの
    fetched_at        TEXT NOT NULL,
    is_confirmed      INTEGER NOT NULL DEFAULT 1,  -- 1: 確定 / 0: 発走前
    PRIMARY KEY (race_id, bet_type)
);

-- odds.db: 発走前のオッズの推移。上書きせず、後から再取得できない
CREATE TABLE race_odds_snapshots (
    race_id           TEXT,
    bet_type          TEXT,
    fetched_at        TEXT,             -- UTC
    post_time         TEXT,             -- 発走時刻 (日本時間)
    official_datetime TEXT,
    n_combos          INTEGER NOT NULL,
    data              BLOB NOT NULL,
    PRIMARY KEY (race_id, bet_type, fetched_at)
);
```

### 外部キー

| 列 | 参照先を削除したとき | 理由 |
|---|---|---|
| `entries.race_id`、`payouts.race_id` | 一緒に削除（CASCADE） | レースに付随する情報である |
| `entries.horse_id` | 削除を拒否（RESTRICT） | 馬の過去走を残す |
| `entries.jockey_id`、`entries.trainer_id` | NULL にする（SET NULL） | 出走の記録を残す |
| `bet_records.race_id` | 削除を拒否（RESTRICT） | 購入記録を残す |
| `simulation_runs.model_run_id` | 一緒に削除（CASCADE）。ID の変更にも追従する | モデルに付随する結果である |

### インデックス

| 名前 | 対象 | 用途 |
|---|---|---|
| `uq_entries_race_id_horse_id` | `entries (race_id, horse_id)` | 同じ馬の重複を防ぐ（UNIQUE） |
| `ix_entries_race_id_horse_id` | `entries (race_id, horse_id)` | レースと馬の検索 |
| `ix_entries_horse_id_finish_position` | `entries (horse_id, finish_position)` | 馬の過去成績 |
| `ix_horses_sire`、`ix_horses_dam` | `horses (sire)`、`horses (dam)` | 血統の集計 |
| `ix_payouts_race_id_bet_type` | `payouts (race_id, bet_type)` | 払戻の検索 |
| `ix_bet_records_race_id`、`_created_at`、`_settled_at` | `bet_records` の各列 | 購入記録の絞り込み |
| `ix_bet_records_client_uid` | `bet_records (client_uid)` | 公開用の画面との照合（UNIQUE） |
| `ix_simulation_runs_created_at`、`_model_run_id` | `simulation_runs` の各列 | 実行結果の一覧 |
| `ix_scrape_log_url_status` | `scrape_log (url, status)` | 取得済みの判定 |
| `ix_scrape_log_fetched_at` | `scrape_log (fetched_at)` | 直近の取得状況の集計 |

## API エンドポイント仕様

ベース URL は `http://127.0.0.1:8765` で、JSON を返す。応答の型は `api/schemas.py` と各ルーターに定義している。
引数の形式が誤っている場合は 422 を返すため、表には記載していない。

### ヘルスチェック

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/health` | 200 | `status`、`version`、`db_path` を返す |

### レース

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/races/calendar?from=&to=` | 200 | 日ごとの取り込み状況と重賞。取り込んだレースがない日は含まない |
| GET | `/api/races/by_date?date=` | 200 | その日のレース一覧。レースがない場合は空 |
| GET | `/api/races/coverage` | 200 | 取り込み済みデータの期間と件数 |
| GET | `/api/races/this_weekend` | 200 | 今週の土日のレース一覧 |
| GET | `/api/races/upcoming?days=7` | 200 | 今日から N 日後までのレース一覧 |
| GET | `/api/races/recent?days=30&limit=100&from=&to=` | 200 | 過去のレース一覧。`from` と `to` を両方指定すると `days` より優先する（最長 365 日） |
| GET | `/api/races/{race_id}` | 200 / 404 | 出走馬、オッズ、天候、全券種の払戻 |
| GET | `/api/horses/{horse_id}/history?before=&limit=6` | 200 | 馬の過去走。`before` を指定すると、その日を含まず、それより前に限る。未知の馬は空 |

一覧と集計は中央のレースのみを対象とする。レースの `post_time` は、出馬表を取り込んだレースに限り値がある。

### 割安度

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/edge/days/{date}` | 200 | その日の全レースの割安度。オッズが揃っていないレースは含まない |
| GET | `/api/edge/races/{race_id}` | 200 / 404 | 1 レースの割安度。オッズが揃っていない場合は 404 |
| GET | `/api/edge/report` | 200 / 404 | 前進検証の結果。未学習の場合は 404 |

レースごとに次の値を返す。

| 項目 | 値 |
|---|---|
| `source` | `walkforward`: そのレースより前の年のみで学習した予測 / `model`: 運用モデルの予測 |
| `variant` | `full`: 全券種のオッズを使用 / `win_place`: 単勝と複勝のみを使用 |
| `odds` | `confirmed`: 確定オッズ / `live`: 発走前のオッズ |
| `odds_at` | 発走前のオッズの時点（日本時間）。確定オッズの場合は `null` |
| `runners[]` | 馬番、馬名、着順、払戻（`return_*`）、オッズ、市場の見立て（`market_*`）、AI の見立て（`p_*`）、払戻の見込み、期待値（`ev_*`）、買い候補か（`pick_*`）、理由（`reasons`、最大 4 件） |
| `trio[]` | 三連複の買い候補（試験中）。馬番の組（`numbers`）、オッズ、的中確率（`p`）、期待値（`ev`）、払戻（`paid`）。全券種のオッズが揃っていないレースでは空 |

### 予想

Set Transformer の確率を返す。

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/predictions/{race_id}?include_combinations=true&top_k=` | 200 / 404 / 503 | 全馬の確率と、券種ごとの組み合わせの確率。active モデルがない場合は 503 |
| GET | `/api/predictions/bulk?race_ids=&top_n=3` | 200 | 複数レースの上位馬（最大 100 レース）。active モデルがない場合は、空の結果を返す |

- `predictions[]` は `horse_id`、`score`、`win_prob`、`place_prob`、`top_features` を持つ。`top_features` は常に空である（互換のために残している）
- `info_coverage` は、過去走がある馬の多さを表す。過去走のない馬が 5 割以上の場合は `is_low_information` が `true` になり、画面に注意書きを表示する

### 推奨買目

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/recommendations/{race_id}?race_budget=&bet_types=&top_k=50` | 200 / 404 / 503 | Set Transformer の買い目と賭け金 |

`race_budget` を省略すると設定値を、`bet_types`（カンマ区切り）を省略すると全券種を使用する。
`top_k` は券種ごとに残す組み合わせの数で、シミュレーションと同じ定数 `DEFAULT_TOP_K_COMBINATIONS` を既定値とする。値が異なると、同じ買い方を再現できないためである。

| `candidates[]` の項目 | 内容 |
|---|---|
| `bet_type`、`combo`、`pattern`、`post_positions` | 券種と買い目 |
| `confidence` | 画面の「確信度」。買い目が的中する確率で、買う順を決める。単複は active、連系は確率モデルの値である |
| `probability_model_confidence` | 画面の「確率モデル」。同じ確率を確率モデルで計算した値。未設定の場合、単複は null |
| `est_odds`、`est_odds_source` | 推定オッズと出所（`confirmed` / `scraped` / `implied` / `unknown`） |
| `ev` | 参考の期待値。買う判定には使用しない |
| `stake` | 賭け金（円）。`stake_unit`（100 円）の倍数 |

レスポンス直下の `place_probability_model_confidence`（本命の 3 着内率）と `place_confidence_threshold`（複勝を買う下限）は、現在の画面には表示していない。

買う条件、点数、賭け金の順は [set-transformer.md](set-transformer.md#推奨ベットルール) を正本とする。連系を組む頭数は 3 頭で固定している（`TOP_N_HORSES`）。

### モデル管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/models` | 200 | 一覧 |
| GET | `/api/models/{model_id}` | 200 / 404 | 詳細 |
| POST | `/api/models/train` | 200 | 学習ジョブを開始する。`train_end`、`valid_months`、`test_months` を指定できる |
| POST | `/api/models/{model_id}/evaluate?start=&end=` | 200 / 404 | 実際の買い方で評価し、`metrics_json` に保存するジョブを開始する。期間を省略すると、学習に使用していない期間を対象とする |
| POST | `/api/models/{model_id}/activate` | 200 / 404 | active に切り替える |
| PATCH | `/api/models/{model_id}` | 200 / 404 | 表示名を変更する |
| DELETE | `/api/models/{model_id}` | 204 / 404 / 409 | ファイルごと削除する。active と、確率モデルとして使用中のモデルは 409 |
| POST | `/api/models/compact` | 204 | ID の欠番を詰め、作成順に 1 から振り直す。モデルのファイルは削除しない |

### メトリクス

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/metrics/summary` | 200 | active モデルの評価指標（active がない場合は最新のモデル） |
| GET | `/api/metrics/timeseries?metric=ndcg3` | 200 | モデルごとの指標を作成順に返す。画面では使用していない |

`range` も受け付けるが、結果には影響しない。

**同じ名前の指標でも、出所によって意味が異なる。** `backtest --persist` または画面の「計測」を実行済みの場合は、すべて同じ評価から取得する。
未実行の場合は学習時の指標を返す。どちらかは `source`（`backtest` / `training`）で、評価した期間は `eval_start` と `eval_end` で判別する。

| 項目 | `backtest` | `training` | 同じ意味か |
|---|---|---|---|
| `top1_hit` | 予想 1 位が 1 着 | `test_tansho_hit` | ほぼ同じ |
| `place_hit` | 上位 3 頭のうち 1 頭以上が 3 着以内 | `test_fukusho_hit`（予想 1 位が 3 着以内） | **異なる**（実測で 0.885 と 0.503） |
| `payback_win` | 予想 1 位に 1 点ずつ賭ける | `test_tansho_roi` | ほぼ同じ（オッズの下限と対象レースが異なる） |
| `log_loss`、`market_log_loss` | 本命の log-loss | null | 学習時には計算しない |

### シミュレーション

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| POST | `/api/simulation/start?start=&end=&race_budget=5000&model_id=&bet_types=` | 200 / 400 / 404 / 503 | ジョブとして実行する（最長 366 日）。完了後、`result.run_id` に結果の ID が入る |
| GET | `/api/simulation/active_model?start=&end=&race_budget=5000&model_id=` | 200 / 400 / 404 / 503 | 応答を待って実行する（最長 186 日） |
| GET | `/api/simulation/runs?limit=50&model_id=` | 200 | 保存済みの結果の一覧 |
| GET | `/api/simulation/runs/{run_id}` | 200 / 404 | 結果の詳細 |
| DELETE | `/api/simulation/runs/{run_id}` | 200 / 404 | 結果の削除 |

- `model_id` を省略すると active モデルを使用する。`race_budget` は 1 レースの上限で、使い切る目標ではない
- 期間の指定が誤っている場合は 400 を返す
- 買い目と賭け金は、推奨買目と同じ処理で決める。実行条件は `conditions` に保存する
- `trough_profit` と `required_capital` は保存されないため、`/runs/{run_id}` では常に 0 になる

### 購入記録

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/bets?race_id=&race_ids=&from=&to=&source=&settled=` | 200 | 一覧 |
| POST | `/api/bets` | 201 / 404 | 1 点を登録する。レースが未登録の場合は 404 |
| POST | `/api/bets/bulk` | 201 / 404 | 1 レース・1 券種の複数の点をまとめて登録する（最大 1,000 点） |
| POST | `/api/bets/bulk_delete` | 200 | まとめて削除する（最大 2,000 件） |
| GET | `/api/bets/{bet_id}` | 200 / 404 | 1 件の取得 |
| PUT | `/api/bets/{bet_id}` | 200 / 404 / 409 | メモの更新。確定済みは 409 |
| DELETE | `/api/bets/{bet_id}` | 204 / 404 | 1 件の削除 |
| GET | `/api/bets/summary` | 200 | 投資、払戻、回収率、的中率 |
| GET | `/api/bets/breakdown?group_by=bet_type` | 200 | 内訳。`bet_type` / `race_class` / `month` / `source` |
| GET | `/api/bets/timeseries?bucket=day` | 200 | 損益の推移。`day` / `week` / `month` |
| GET | `/api/bets/export.csv?limit=10000` | 200 / 400 | CSV。期間を省略すると直近 1 年分、最長 366 日 |

- `race_ids` は、カンマ区切りで複数のレースを指定する
- 登録時に払戻と照合し、結果が確定していればその場で決済する
- 集計と CSV は、`from`、`to`、`bet_type`、`source` で絞り込める
- **`from` と `to` は確定日（`settled_at`）で絞り込む。** 未確定の買い目は、一覧では記録日で絞り込み、集計では期間を指定すると除外する。`to` の日は含む
- 登録時のモデル、買う下限、予算は、サーバが `conditions` に記録する。取得に失敗した場合も、購入記録は保存する

### スクレイパー管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/scraper/status?range=30` | 200 | 停止中か、最後に取得した日時、未取得の日数、実行中のジョブ |
| GET | `/api/scraper/recent_activity?minutes=10` | 200 | 直近 N 分の取得件数。CLI で実行した分も含む |
| POST | `/api/scraper/run` | 200 | 指定日の結果を取り込むジョブを開始する（`date`、`limit`） |
| POST | `/api/scraper/run_shutuba` | 202 | 出馬表と発走前のオッズを取り込むジョブを開始する（`date` または `race_ids`、`limit`） |
| POST | `/api/scraper/run_results` | 202 | 結果と確定オッズのうち、未取得の分を取り込むジョブを開始する（`from` と `to`、または直近の日数 `days`、既定 14）。当日は除外する |
| GET | `/api/scraper/discover_today_race_ids?date=` | 200 / 502 | 指定日（省略時は当日）の `race_id` を netkeiba から取得する |
| GET | `/api/scraper/discover_this_weekend_race_ids?refresh=false` | 200 / 502 | 今週末の `race_id` を netkeiba から取得する |
| POST | `/api/scraper/stop` | 200 | 停止フラグを有効にする |

- **停止フラグは API のプロセス内に保持し、解除する API はない。** 取り込みを再開するには、API を再起動する
- `missing_dates_count` は `race_id` の先頭 8 桁を日付とみなして数えるため、実際の未取得日数とは一致しない。画面では使用していない

### ジョブ管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/jobs` | 200 | ジョブの一覧 |
| GET | `/api/jobs/{job_id}` | 200 / 404 | ジョブの状態 |

ジョブを開始する API は、`job_id`、`status`、`started_at` をすぐに返す。`job_id` は UUID である。
ジョブの状態は `job_id`、`type`、`status`（`running` / `completed` / `failed`）、`started_at`、`finished_at`、`error`、`result` からなる。
メモリ上にのみ保持し、API を再起動すると失われる。

### 設定値の取得と更新

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/settings` | 200 | すべての設定値 |
| PUT | `/api/settings` | 200 | 送信した項目のみを更新する。null を送ると値を消去できる |

## 設定

`data/settings.json` に保存する（`core/settings_store.py`）。ファイルを削除すると、すべて既定値に戻る。

| キー | 内容 | 既定値 |
|---|---|---|
| `race_budget` | 1 レースに使う上限（円、100 以上） | 5000 |
| `win_min_odds` | 単勝を買うオッズの下限 | 1.1 |
| `place_min_hit_prob` | 複勝を買う 3 着内率の下限（0〜1） | 0.60 |
| `combo_min_hit_prob` | 連系を買う的中確率の下限（券種ごと、0〜1）。連系の点数はこの値のみで決まる | 馬連 0.075 / ワイド 0.26 / 馬単 0.025 / 三連複 0.024 / 三連単 0.019 |
| `probability_model_path` | 確率モデルの場所（`data/` からの相対パスも可）。モデル画面で割り当てる | null（使用しない） |
| `user_agent` | スクレイパーの User-Agent | 研究用の文字列 |
| `rate_min_seconds` / `rate_max_seconds` | リクエスト間隔の下限と上限（秒） | 3.0 / 6.0 |
| `night_min_seconds` | 22 時〜翌 5 時の間隔の下限（秒） | 5.0 |
| `scraper_stopped` | 停止の設定 | `false` |

- **`user_agent`、間隔の 3 項目、`scraper_stopped` は、保存しても実際の取得には反映されない。** スクレイパーは環境変数とその既定値のみを参照し、
  停止の判定には API のプロセス内のフラグを使用するためである
- 買い方の設定は `resolve_betting_settings` を通して取得する。推奨買目、シミュレーション、モデルの評価、backtest CLI の条件をそろえるためである
- 割安度モデルが買う基準は設定に含まれず、`ai/edge/train.py` の `RULES` と、`ai/edge/trio.py` の `RULE`・`MAX_ODDS` で決まる
- 廃止したキーがファイルに残っていても、読み込み時に無視する
- 項目を追加する場合は、`api/schemas.py` と `api/routers/settings.py` の `_dict_to_response` にも追加する。追加しないと、画面には保存した値が反映されない

## 環境変数

| 変数名 | 既定値 | 対象 | 内容 |
|---|---|---|---|
| `KEIBA_API_PORT` | `8765` | API | `python -m main` で起動するときのポート。`uvicorn` で起動する場合は `--port` で指定する |
| `KEIBA_CORS_EXTRA` | なし | API | 追加で許可するオリジン（カンマ区切り） |
| `KEIBA_DATA_DIR` | リポジトリの `data/` | 全体 | データベース、モデル、設定の保存先。既定値は `.git` のある階層を基準とし、実行した場所には左右されない |
| `KEIBA_ODDS_DB` | `<data>/odds.db` | 全体 | オッズ用データベースの場所 |
| `KEIBA_LOG_DIR` | なし | 全体 | 指定すると `<dir>/<name>-<日時>.log` にもログを出力する |
| `KEIBA_USER_AGENT` | 研究用の文字列 | 取得 | User-Agent |
| `KEIBA_RATE_MIN_SECONDS` / `KEIBA_RATE_MAX_SECONDS` | `3.0` / `6.0` | 取得 | リクエスト間隔の下限と上限（秒） |
| `KEIBA_NIGHT_MIN_SECONDS` | `5.0` | 取得 | 夜間の間隔の下限（秒） |
| `KEIBA_SCRAPER_STOP` | なし | 取得 | `1` で停止する |
| `KEIBA_TLS_RELAX_STRICT` | 無効 | 取得 | `1` で証明書の追加検査を緩和し、OS の証明書を使用する。証明書チェーン、ホスト名、有効期限の検証は維持する |
| `KEIBA_INCLUDE_NAR` | `0` | 取り込み | `1` で地方の全レースも対象にする。既定は中央と地方の交流重賞 |
| `KEIBA_KEEP_MISC_CACHE` | `0` | 取り込み | `1` で `data/raw/misc/` を削除せずに残す |
| `KEIBA_PLACE_PROB_METHOD` | `plackett_luce` | 推論 | 複勝確率の計算方法。`heuristic` も指定できる |
| `KEIBA_DISABLE_FRAME_CACHE` | `0` | 特徴量 | `1` で特徴量のキャッシュを使用しない |
| `KEIBA_DEBUG_SIM_MISSES` | `0` | シミュレーション | `1` で外れた買い目の内訳をログに出力する |
| `KEIBA_EXCLUDE_ODDS_FEATURES` | 無効 | 学習・推論 | `1` でオッズ系の特徴量を除外する |
| `KEIBA_MISSING_INDICATORS` / `KEIBA_LOG_FEATURES` / `KEIBA_SPEED_FIGURE` / `KEIBA_PACE_FEATURES` / `KEIBA_RELATIVE_FORM` | 無効 | 学習・推論 | 実験用の特徴量。回収率が改善しなかったため使用していない（[記録](archive/2026-betting-rules.md#実験ノブ)） |
| `KEIBA_LOG_FEATURE_COLS` | 組み込みの列 | 学習 | `KEIBA_LOG_FEATURES` の対象とする列（カンマ区切り） |
| `VITE_KEIBA_API_BASE_URL` | `http://127.0.0.1:8765` | 画面 | API のベース URL |
| `VITE_KEIBA_REMOTE` | なし | 画面 | `1` で公開用の画面としてビルドする。`pnpm build:cloud` が指定する |

**特徴量を変える変数は、学習と推論でそろえ、`KEIBA_DISABLE_FRAME_CACHE=1` も指定する。** 指定しないと、以前の特徴量のまま学習が正常に終了する場合がある。

## フロントエンドのデータ取得

取得は `src/hooks/` にまとめている。失敗時の再試行は 1 回、画面に戻ったときの自動再取得は行わない（`lib/query-client.ts`）。

| クエリキー | フック / 部品 | API | 更新 |
|---|---|---|---|
| `['races', 'calendar', from, to]` | `useRacesCalendar` | `/api/races/calendar` | 5 分間キャッシュ |
| `['races', 'by_date', date]` | `useRacesByDate` | `/api/races/by_date` | 5 分間キャッシュ |
| `['races', 'this_weekend']` | `useThisWeekendRaces` | `/api/races/this_weekend` | 5 分間キャッシュ |
| `['races', 'coverage']` | `useDataCoverage` | `/api/races/coverage` | 5 分間キャッシュ |
| `['races', raceId]` | `useRaceDetail` | `/api/races/{race_id}` | 画面を開いたとき |
| `['horse-history', horseId, before, limit]` | `HorsePastRuns` | `/api/horses/{horse_id}/history` | 行を開いたとき。5 分間キャッシュ |
| `['edge', 'day', date]` / `['edge', 'race', raceId]` | `useEdgeDay` / `useEdgeRace` | `/api/edge/days/{date}` / `/api/edge/races/{race_id}` | 画面を開いたとき |
| `['races', 'upcoming']` | `Buy` | `/api/races/upcoming` | 画面を開いたとき。「買う」画面では、その日のレースと割安度も 1 分ごとに読み直す |
| `['health']` | `useHealth` | `/api/health` | 公開用のみ。1 分ごと |
| `['edge', 'report']` | `useEdgeReport` | `/api/edge/report` | 1 時間キャッシュ |
| `['predictions', raceId]` | `usePredictions` | `/api/predictions/{race_id}` | ボタンを押したとき |
| `['recommendations', raceId, params]` | `useRecommendations` | `/api/recommendations/{race_id}` | ボタンを押したとき、条件を変えたとき |
| `['bets', ...]` | `useBetList` / `useBetSummary` / `useBetBreakdown` / `useBetTimeseries` | `/api/bets*` | 1 分間キャッシュ。登録と削除で更新 |
| `['metrics', 'summary', range]` | `useMetricsSummary` | `/api/metrics/summary` | 10 分間キャッシュ |
| `['models']` / `['models', modelId]` | `useModels` / `ModelDetail` | `/api/models` / `/api/models/{model_id}` | 画面を開いたとき、モデルの操作後 |
| `['simulation-runs', modelId]` | `ModelSimulationPanel` | `/api/simulation/runs` | 実行後と削除後 |
| `['settings']` | `useSettings` | `/api/settings` | 画面を開いたとき、保存後 |
| `['scraper', 'status']` | `useScraperStatus` | `/api/scraper/status` | 30 秒ごと。取り込み中は 5 秒ごと |
| `['job', jobId]` / `['simulation-job', jobId]` | `useJobStatus` / `ModelSimulationPanel` | `/api/jobs/{job_id}` | 終了するまで 2 秒ごと |

| Zustand のストア | 保持する値 |
|---|---|
| `useScraperStore` | `isRunning`（確認の間隔の切り替え）、`trackedJobId`（進捗を表示する取り込みジョブ） |
| `useTrainingStore` | `trackedJobId`（進捗を表示する学習・計測ジョブ） |
| `useAppStore` | `sidebarOpen`。現在は使用していない |

## セキュリティ

- 認証がないため、API は `127.0.0.1` でのみ待ち受ける
- 公開用の画面は、アイコンとログイン画面を除くすべてをパスワードで保護する。PC との同期には、別のトークンを使用する（[cloud.md](cloud.md)）
- CORS で許可するオリジンは `http://localhost:5173` と `http://127.0.0.1:5173` である。追加する場合は `KEIBA_CORS_EXTRA` を使用する

## 開発環境とビルド

| ツール | バージョン |
|---|---|
| Python | 3.12 以上 |
| uv | 0.4 以上 |
| Node.js | 20 LTS 以上 |
| pnpm | 9.x 以上 |

- 開発サーバは `bash scripts/dev.sh` で起動する。初回の準備、個別の起動、テストは [operations.md](operations.md) を正本とする
- 画面のビルドは `cd frontend && pnpm build` で行い、`frontend/dist/` に出力する
- `lightgbm` と `torch` は任意の依存関係で、それぞれ extra の `edge` と `nn` に含まれる。両方を使用する場合は `uv sync --extra edge --extra nn` で導入する
- 学習と評価のコマンドは、Set Transformer が [set-transformer.md](set-transformer.md#学習-cli)、割安度モデルが
  [operations.md](operations.md#割安度モデルの学習) にある

廃止した API や設定の経緯、マイグレーションの一覧は [archive/2026-design-notes.md](archive/2026-design-notes.md) に記録している。
