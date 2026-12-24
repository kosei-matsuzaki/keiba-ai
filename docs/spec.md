# KEIBA AI — 技術仕様書

関連ドキュメント: [design.md](design.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md) / [set-transformer.md](set-transformer.md) / [operations.md](operations.md)

---

## 技術スタック

### バックエンド（Python）

| 項目 | 内容 |
|---|---|
| 言語 | Python 3.12 以上 |
| パッケージ管理 | uv |
| Web フレームワーク | FastAPI 0.111 以上 |
| ASGI サーバ | Uvicorn |
| ORM | SQLAlchemy 2.x（非同期対応） |
| マイグレーション | Alembic |
| DB | SQLite 3 |
| AI / ML | PyTorch 2.x + Lightning（NN, optional extra）, pandas 2.x, numpy 1.26 以上, scikit-learn 1.4 以上 |
| スクレイピング | httpx（非同期 HTTP）, BeautifulSoup4 |

### フロントエンド（TypeScript）

| 項目 | 内容 |
|---|---|
| 言語 | TypeScript 5.x |
| フレームワーク | React 18.3 |
| ルーティング | react-router-dom 6.x |
| ビルドツール | Vite 5.x |
| UI コンポーネント | shadcn/ui（手書き配置）+ Tailwind CSS 3.x |
| データフェッチ | TanStack Query (React Query) v5 |
| 状態管理 | Zustand 4.x |
| HTTP クライアント | ky 1.x |
| フォーム | react-hook-form 7.x + @hookform/resolvers + zod 3.x |
| Toast 通知 | sonner 1.x |
| Radix UI | @radix-ui/react-{dialog,select,label,slot,tabs} |
| チャート | Recharts 2.x |
| テスト | Vitest 2.x + @testing-library/react + @testing-library/user-event |
| リンター | ESLint v9 flat config |
| パッケージ管理 | pnpm 9.x |

> **shadcn/ui 配置方針**: CI の安定性を保つため、`shadcn` CLI は実行せず、button / card / table / tabs / badge / skeleton を `src/components/ui/` に手書きで配置する。`components.json` は Tailwind 設定（baseColor: slate、cssVariables: true）の記録のみに使用する。`badge.tsx` は、形を表す `variant` と意味を表す `tone` の 2 軸で構成する（[ui-style.md](ui-style.md)「Badge の組み方」）。色は Tailwind クラスをハードコードせず、この 2 軸で指定する。

> **Web フォント**: `index.html` が Google Fonts から **Inter** / **JetBrains Mono** / **Noto Sans JP** を `display=swap` で読み込む。`globals.css` の `--font-sans` / `--font-mono` の先頭に指定し、フォールバックにはシステムフォントスタックを使用する。読み込むウェイトと、和欧混植をフォールバックの順序のみで実現する仕組みは、[ui-style.md](ui-style.md)「デザイントークン」を正本とする。

---

## ディレクトリ構成

```text
.
├── backend/                   # FastAPI + AI + スクレイパー（Python）
│   ├── pyproject.toml         # uv 管理 (Python 依存関係)
│   ├── src/
│   │   ├── main.py        # FastAPI app エントリポイント・Uvicorn 起動
│   │   ├── api/           # ルーター群（races, predictions, models, scraper, settings 等）
│   │   ├── core/          # 設定（Settings）・ロギング・DB セッション管理
│   │   ├── db/            # SQLAlchemy モデル定義・Alembic マイグレーション
│   │   ├── scraper/       # netkeiba スクレイパー実装
│   │   │   └── parsers/
│   │   │       ├── race_calendar.py   # 開催日カレンダー
│   │   │       ├── race_result.py     # レース結果
│   │   │       ├── payout.py          # 払戻金
│   │   │       ├── horse_detail.py    # 馬詳細 (name/sex/birth_date)
│   │   │       └── horse_pedigree.py  # 馬血統 (sire/dam)
│   │   ├── features/      # 特徴量エンジニアリング
│   │   │   ├── builder.py         # FEATURE_COLUMNS (46 列) 定義・build_training_frame / build_inference_frame（レース単位バッチ処理）
│   │   │   ├── history_sequence.py # 履歴 GRU 用の過去走トークン列生成
│   │   │   ├── race_info.py       # レース単位の情報量判定（新馬戦など「履歴が無いレース」の検出）
│   │   │   └── extractors/        # ドメイン別抽出器
│   │   │       ├── course.py          # レース・馬番・馬体重系特徴量
│   │   │       ├── horse_history.py   # 馬の過去成績（直近平均着順・上がり3F・脚質 等）
│   │   │       ├── jockey.py          # 騎手成績統計
│   │   │       ├── odds.py            # オッズ・人気系特徴量
│   │   │       ├── pedigree.py        # 血統特徴量（父/母の産駒勝率）
│   │   │       ├── relative_features.py # 同レース内相対特徴量（馬体重 percentile 等）
│   │   │       └── trainer.py         # 調教師成績統計
│   │   ├── ai/            # NN 学習・推論・評価（依存関係の層ごとに、機能別のサブパッケージに分割）
│   │   │   ├── core/       # types / labels / splits / temperature / probabilities（最下層）
│   │   │   ├── model/      # registry / _artifacts_nn + NN 実装 (net / loss / dataset / preprocess)
│   │   │   ├── training/   # train_nn
│   │   │   ├── inference/  # predict（bundle-aware 推論）
│   │   │   ├── betting/    # odds / strategy
│   │   │   ├── simulation/ # engine / persistence
│   │   │   ├── evaluation/ # backtest
│   │   │   └── edge/       # 割安度モデル（market / features / model / train / service）
│   │   ├── services/      # 買い目の決済と集計（bet_settlement / bet_analytics）
│   │   └── jobs/          # 取り込み・運用 CLI（ingest / ingest_range / ingest_odds / backup_db 等）
│   ├── tests/                 # pytest テスト群
│   └── scripts/               # 実験・診断スクリプト 36 本（1 検証につき 1 ファイル。共通化はしない）
│
├── frontend/                  # React + Vite + TypeScript
│   ├── package.json
│   ├── vite.config.ts
│   ├── tailwind.config.ts
│   ├── components.json        # shadcn/ui 設定（CLI 不使用・手書き配置の記録用）
│   ├── eslint.config.js       # ESLint v9 flat config
│   ├── .prettierrc
│   ├── public/
│   │   ├── favicon.svg        # ブランド favicon（馬蹄モノグラム・タイル版、HSL 直書き）
│   │   └── logo.svg           # アプリ外（README / 資料）用の単体グリフ。アプリ内では BrandMark.tsx を使用する
│   ├── src/
│   │   ├── main.tsx           # React + QueryClient + Router マウント
│   │   ├── App.tsx            # Outlet レイアウト（Topbar 含む）
│   │   ├── router.tsx         # createBrowserRouter（6 画面、開発用の /style、`/` の転送、旧 URL のリダイレクト 5 本。`/races*` のみ loader で ?date= と race_id を引き継ぐ）
│   │   ├── globals.css        # Tailwind ベース + CSS 変数（デザイントークン）
│   │   ├── routes/            # ページコンポーネント（1 画面 1 ファイル）
│   │   │   ├── Races.tsx            # `/race`（最初に表示される画面）。買い候補 + レース一覧 + RaceCalendar + DayIngestPanel
│   │   │   ├── Models.tsx           # `/models`。割安度モデルの検証結果 + これまでのモデル（回収率、一覧、学習、役割の割り当て）
│   │   │   ├── RaceDetail.tsx       # 買い候補 + 出馬表 + 払戻 + これまでのモデルの予想
│   │   │   ├── Ledger.tsx           # 購入記録と収支（回収率・的中率・損益推移）
│   │   │   ├── ModelDetail.tsx      # モデル 1 件の詳細 + ModelSimulationPanel
│   │   │   ├── Settings.tsx         # react-hook-form + zod バリデーション
│   │   │   └── StyleGuide.tsx       # `/style`。デザインルールを実際のコードで描画し、値を計測する（開発用）
│   │   ├── components/        # 共通コンポーネント。以下には、存在を知らないと探しにくいもののみを挙げる
│   │   │   ├── Topbar.tsx           # 上部ナビ（全画面共通）。サイドバーはない
│   │   │   ├── BrandMark.tsx        # ブランドマーク（馬蹄）。inline SVG + currentColor でテーマ追従
│   │   │   ├── EdgeBoard.tsx        # 出馬表。市場と AI の見立ての差を 1 頭 1 レーンで描く
│   │   │   ├── PickList.tsx         # 買い候補の一覧（レース画面とレース詳細で共用）
│   │   │   ├── EdgeValidation.tsx   # 割安度モデルの検証結果
│   │   │   ├── EdgeExplainer.tsx    # 割安度モデルの解説（モデル画面の「このモデルについて」）
│   │   │   ├── PageHeader.tsx       # ページ見出し共通コンポーネント
│   │   │   ├── MetricCard.tsx       # 画面の答えになる指標（枠で囲む。1 画面に 1〜3 個）
│   │   │   ├── Figures.tsx          # 補足として並べる指標（枠で囲まない）。答えになる MetricCard 1 枚に添える
│   │   │   ├── ModelSimulationPanel.tsx # 期間と 1 レースの予算を指定してバックテストを実行する
│   │   │   ├── ProfitChart.tsx      # 0 を起点とする累計損益（資産残高ではない）
│   │   │   ├── PurchaseTable.tsx    # 買い目を流し / ボックス / フォーメーションにまとめた購入用の表
│   │   │   └── ui/                  # shadcn 手書き配置（CLI 不使用）
│   │   ├── hooks/             # TanStack Query のラッパ。1 エンドポイントにつき 1 フック
│   │   ├── store/             # Zustand（useAppStore / useScraperStore）
│   │   ├── lib/               # API クライアント（api.ts / ky）・formatters・買い目の組み立て・toast
│   │   └── types/api.ts       # API レスポンス型定義
│   └── src/__tests__/         # Vitest + @testing-library/react（画面ごと + lib のユニット）
│
├── data/                      # ローカルデータ（.gitignore 対象）
│   ├── raw/                   # HTML キャッシュ（<yyyy>/<mm>/<race_id>.html）
│   ├── keiba.db               # SQLite DB 本体
│   ├── odds.db                # オッズ DB（race_odds / race_odds_snapshots、keiba.db と分離）
│   └── models/                # 学習済みモデル（<YYYYMMDDTHHMMSS>-nn/{model.pt, meta.json, ...}）
│
└── scripts/                   # 運用スクリプト
    └── dev.sh                 # FastAPI と Vite をまとめて起動 (処理内容は operations.md「開発サーバ起動」)
```

---

## DB スキーマ

SQLite を使用する。ORM は SQLAlchemy 2.x DeclarativeBase + naming_convention で実装し、データベースの初期化は `alembic upgrade head` で行う。マイグレーションファイルは `migrations/versions/` に格納しており、現在は 15 ファイル（`0001`〜`0015`）がある。

| ファイル | revision | 内容 |
|---|---|---|
| `0001_initial.py` | 0001 | 初期スキーマ（8 テーブル作成） |
| `0002_add_agari_passing.py` | 0002 | entries テーブルに `agari_3f` / `passing` 列を追加 |
| `0003_add_scrape_log_fetched_at_index.py` | 0003 | `scrape_log.fetched_at` に単一カラムインデックスを追加（`recent_activity` エンドポイントのフルスキャンを防止） |
| `0004_add_bet_records.py` | 0004 | `bet_records` テーブル追加（購入記録） |
| `0005_add_race_name.py` | 0005 | races テーブルに `name` 列（レース名）を追加 |
| `0006_add_live_odds.py` | 0006 | `live_odds` テーブル追加（後に 0010 で廃止） |
| `0007_add_simulation_runs.py` | 0007 | `simulation_runs` テーブル追加（バックテスト履歴） |
| `0008_add_model_type.py` | 0008 | model_runs テーブルに `model_type` 列を追加 |
| `0009_add_simulation_model_run_id.py` | 0009 | simulation_runs に `model_run_id` 列を追加 |
| `0010_drop_live_odds.py` | 0010 | `live_odds` テーブル廃止（オッズは odds.db に分離） |
| `0011_model_type_default_nn.py` | 0011 | `model_type` のデフォルトを `"nn"` に変更（NN 専用化） |
| `0012_add_horses_sire_dam_index.py` | 0012 | horses の `sire` / `dam` にインデックス追加（血統特徴量の集計高速化） |
| `0013_simulation_run_conditions.py` | 0013 | simulation_runs に `conditions_json` を追加（実行条件を記録し、設定を変更して再実行しても後から区別できるようにする） |
| `0014_bet_record_conditions.py` | 0014 | bet_records に `conditions_json` を追加（買い目を決めた条件を購入記録に残す） |
| `0015_simulation_profit.py` | 0015 | simulation_runs を「資産」から「1 レース予算と累計損益」に置き換え（`budget`→`race_budget` / `final_bankroll`→`final_profit` ほか、`strategy` 削除） |

### ID 型の方針

`race_id` / `horse_id` / `jockey_id` / `trainer_id` はすべて `TEXT` で扱う。理由:

- netkeiba の race_id は 12 桁（例: `202406010101` = 年 + 開催回 + 競馬場 + 開催日 + R）で **構造化された識別子**。算術演算の対象ではない
- horse_id 等は先頭ゼロを含むケースがあり、INTEGER に変換すると情報が失われる
- パースせず文字列のまま扱うと、スクレイパーとの整合性を保ちやすい

整数として扱える列（年齢・出走頭数・斤量・払戻金等）に限り、`INTEGER` を採用する。

### FK CASCADE 方針

| FK | ondelete | 理由 |
|---|---|---|
| entries.race_id → races | CASCADE | レース削除時に出走記録も連動削除 |
| entries.horse_id → horses | RESTRICT | 馬の履歴を保持するため、馬より先に entries を削除する必要がある |
| entries.jockey_id → jockeys | SET NULL | 騎手の引退後も出走記録を残す |
| entries.trainer_id → trainers | SET NULL | 調教師も同様 |
| payouts.race_id → races | CASCADE | レースに付随する払戻情報は連動削除 |

### 複合インデックス一覧

| インデックス名 | テーブル | カラム | 用途 |
|---|---|---|---|
| ix_entries_race_id_horse_id | entries | race_id, horse_id | レース × 馬の検索 |
| ix_entries_horse_id_finish_position | entries | horse_id, finish_position | 馬の着順統計（特徴量計算） |
| ix_payouts_race_id_bet_type | payouts | race_id, bet_type | レース × 券種別払戻参照 |
| ix_scrape_log_url_status | scrape_log | url, status | 再試行対象の検索 |
| ix_scrape_log_fetched_at | scrape_log | fetched_at | `recent_activity` の `WHERE fetched_at >= cutoff` 高速化（migration 0003） |
| uq_entries_race_id_horse_id | entries | race_id, horse_id | 同一レース内の馬重複防止（UNIQUE） |

### スキーマ定義

keiba.db の 10 テーブルはすべて ORM で定義している（`races` / `horses` / `jockeys` / `trainers` / `entries` / `payouts` / `scrape_log` / `model_runs` / `bet_records` / `simulation_runs`）。オッズは別ファイルの `data/odds.db` に保存する。定義は `db/odds_db.py` にあり、Alembic の管理対象外である。`race_odds` には (race, 券種) ごとの最新値を保存する。ライブと確定値は `is_confirmed` 列で区別し、ライブの値は確定値で上書きされる。発走前の時系列は上書きされない `race_odds_snapshots`（主キーは race, 券種, `fetched_at`。`post_time` 列を持つ）に残す。以下に主要テーブルのスキーマを抜粋する。

```sql
-- レース基本情報
CREATE TABLE races (
    race_id         TEXT PRIMARY KEY,   -- netkeiba レース ID（例: 202406010101）
    date            TEXT NOT NULL,      -- 開催日 (YYYY-MM-DD)
    course          TEXT NOT NULL,      -- 競馬場名（東京・中山 等）
    surface         TEXT NOT NULL,      -- 馬場種別: '芝' | 'ダ'
    distance        INTEGER NOT NULL,   -- 距離 (m)
    weather         TEXT,               -- 天候
    track_condition TEXT,               -- 馬場状態（良・稍重・重・不良）
    race_class      TEXT,               -- クラス（G1・G2・G3・条件戦 等）
    n_runners       INTEGER,            -- 出走頭数
    payout_win      INTEGER,            -- 単勝払戻金 (円)
    payout_place    TEXT                -- 複勝払戻金 JSON（着順→金額）
);

-- 出走・着順記録（agari_3f・passing 列を含む）
CREATE TABLE entries (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    race_id             TEXT NOT NULL REFERENCES races(race_id),
    horse_id            TEXT NOT NULL,
    post_position       INTEGER,        -- 馬番
    jockey_id           TEXT,
    trainer_id          TEXT,
    weight_carried      REAL,           -- 斤量
    age                 INTEGER,
    sex                 TEXT,           -- 牡・牝・セ
    horse_weight        INTEGER,        -- 馬体重 (kg)
    horse_weight_diff   INTEGER,        -- 馬体重増減
    odds_win            REAL,           -- 単勝オッズ
    popularity          INTEGER,        -- 人気順
    finish_position     INTEGER,        -- 着順（完走できなかった場合は NULL）
    finish_time         REAL,           -- タイム (秒)
    margin              TEXT,           -- 着差
    agari_3f            REAL,           -- 上がり3ハロンタイム
    passing             TEXT            -- 通過順（"2-2-3-3" 等の生文字列）
);

-- 馬マスタ
-- name は nullable。race_result HTML から取得し COALESCE upsert する
-- 新規 horse に限り sex / birth_date / sire / dam を馬詳細・血統ページから取得する
-- 既存 horse（name IS NOT NULL）はスキップし追加フェッチを行わないため、
-- 過去取り込み分の sire/dam は NULL のままになる場合がある
CREATE TABLE horses (
    horse_id    TEXT PRIMARY KEY,
    name        TEXT,
    sex         TEXT,
    birth_date  TEXT,
    sire        TEXT,                   -- 父馬名
    dam         TEXT                    -- 母馬名
);

-- 騎手マスタ
-- name は nullable。race_result HTML から取得し COALESCE upsert する
CREATE TABLE jockeys (
    jockey_id   TEXT PRIMARY KEY,
    name        TEXT
);

-- 調教師マスタ
-- name は nullable。race_result HTML から取得し COALESCE upsert する
CREATE TABLE trainers (
    trainer_id  TEXT PRIMARY KEY,
    name        TEXT
);

-- 払戻詳細
CREATE TABLE payouts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    race_id     TEXT NOT NULL REFERENCES races(race_id),
    bet_type    TEXT NOT NULL,          -- '単勝' | '複勝' | '馬連' 等
    combo       TEXT NOT NULL,          -- 馬番の組み合わせ。netkeiba の表記に由来し、区切りの前後に空白が入る
                                        --（"3" / "1 - 10" / "7 → 1"）。買い目側（bet_records.combo）は
                                        -- 空白を含まないため、照合時は必ず core.bet_types.normalize_combo を使用する
    amount      INTEGER NOT NULL,       -- 払戻金 (円)
    popularity  INTEGER                 -- 払戻人気
);

-- スクレイピングログ
CREATE TABLE scrape_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    url          TEXT NOT NULL,
    fetched_at   TEXT NOT NULL,         -- ISO 8601
    status       TEXT NOT NULL,         -- 'ok' | 'error' | 'skipped'
    etag         TEXT,
    content_hash TEXT                   -- SHA-256 ハッシュ
);

-- モデル学習履歴
CREATE TABLE model_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT NOT NULL,          -- ISO 8601
    model_path  TEXT NOT NULL,          -- data/models/<YYYYMMDDTHHMMSS>-nn/  （ディレクトリパス）
    params_json TEXT,                   -- 学習ハイパーパラメータ JSON
    train_range TEXT,                   -- 学習期間（例: "2022-01-01/2024-01-01"）
    valid_range TEXT,                   -- 検証期間
    metrics_json TEXT,                  -- 評価指標 JSON
    notes       TEXT,
    is_active   INTEGER DEFAULT 0,      -- 推論に使用する active モデルフラグ (0/1)
    model_type  TEXT NOT NULL DEFAULT 'nn'  -- 常に "nn"（NN 専用化済み。履歴互換のため残置）
);
```

---

## API エンドポイント仕様

ベース URL: `http://127.0.0.1:${KEIBA_API_PORT}`

バインド先は必ず `127.0.0.1` のみとする。CORS は Vite dev サーバのオリジンのみを許可する。

### ヘルスチェック

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/health` | 200 | サーバ稼働確認 |

```json
// GET /api/health レスポンス例
{ "status": "ok", "version": "0.1.0" }
```

### レース

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/races/calendar?year=&month=` | 200 | 月カレンダー。日ごとの開催の有無と取り込み状況 |
| GET | `/api/races/by_date?date=` | 200 | 指定日のレース一覧 |
| GET | `/api/races/coverage` | 200 | 取り込み済みデータの期間カバレッジ |
| GET | `/api/races/this_weekend` | 200 | 今週末のレース一覧 |
| GET | `/api/races/upcoming?days=7` | 200 | 直近 N 日の出馬表一覧 |
| GET | `/api/races/recent?days=7` | 200 | 直近 N 日の結果確定済みレース一覧 |
| GET | `/api/races/{race_id}` | 200 / 404 | レース詳細（出走馬・オッズ・天候・全券種の払戻） |
| GET | `/api/horses/{horse_id}/history?before=&limit=` | 200 | その馬の過去走。`before` より**厳密に前**の結果のみを返す（当日の結果は根拠にできないため）。未知の馬でも 404 にせず、空の結果を返す |

```json
// GET /api/races/upcoming レスポンス例（抜粋）
{
  "races": [
    {
      "race_id": "202406010101",
      "date": "2024-06-01",
      "course": "東京",
      "surface": "芝",
      "distance": 2400,
      "race_class": "G1",
      "n_runners": 18
    }
  ]
}
```

### 予想

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/predictions/{race_id}` | 200 / 404 / 503 | 全馬の単勝・複勝予想確率 |
| GET | `/api/predictions/bulk?race_ids=` | 200 / 503 | 複数レース分をまとめて予想（一覧画面用） |

- active モデルが存在しない場合は **503** を返す
- `top_features` は特徴量寄与表示用フィールドだが、寄与計算は廃止済みのため常に空配列を返す（API 互換のため残置）
- `info_coverage` は、レースの判断材料がどの程度あるかを表す（`features/race_info.py`）。
  出走馬のうち過去走のない馬の割合が 0.5 以上の場合は `is_low_information: true` になり、UI は
  新馬戦などで「情報が少ない」という注意書きを表示する

```json
// GET /api/predictions/{race_id} レスポンス例（抜粋）
{
  "race_id": "202406010101",
  "model_id": 3,
  "predictions": [
    {
      "horse_id": "2019100001",
      "post_position": 5,
      "win_prob": 0.183,
      "place_prob": 0.452,
      "rank_score": 2.41,
      "top_features": ["odds_win", "recent_avg_finish", "jockey_recent_win_rate"]
    }
  ]
}
```

### 割安度

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/edge/days/{date}` | 200 | その日の全レースの割安度。オッズが揃っていないレースは含まない |
| GET | `/api/edge/races/{race_id}` | 200 / 404 | 1 レースの割安度。オッズが揃っていない場合は 404 |
| GET | `/api/edge/report` | 200 / 404 | 前進検証の結果。未学習の場合は 404 |

`source` が `walkforward` の場合は、そのレースより前の年のみで学習した予測である。過去のレースに
運用モデル（`model`）を適用すると、学習に使用したレースを予測することになり、実力より良く見えるためである。

### モデル管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/models` | 200 | 学習済みモデル一覧 |
| GET | `/api/models/{id}` | 200 / 404 | モデル詳細（パラメータ・評価指標） |
| POST | `/api/models/train` | 202 | 再学習ジョブをバックグラウンドで起動（JobAccepted を即時返却） |
| POST | `/api/models/{model_id}/evaluate` | 202 | **実運用の賭けルールで再評価し**、結果を `metrics_json` に書き戻すジョブを起動。学習時の指標とは別の値である。`log_loss` は学習側に存在しないため、この評価でのみ記録される。確率モデルと確信度のしきい値は settings から取得する（CLI と条件をそろえないと、画面の数値が実運用とずれるため） |
| POST | `/api/models/{id}/activate` | 200 / 404 | 指定モデルを active に設定 |
| PATCH | `/api/models/{id}` | 200 / 404 | 表示名の変更 |
| DELETE | `/api/models/{id}` | 204 / 404 / 409 | モデル削除。**active のモデルと、確率モデルとして使用中のモデルは 409**（設定が存在しないパスを指したまま、気づかないうちに推論が旧挙動に戻ることを防ぐ） |
| POST | `/api/models/compact` | 204 | 不要なモデル成果物を削除して容量を回収 |

非同期ジョブ（`POST /api/models/train`）は `asyncio.create_task` でバックグラウンド起動し、以下を即時返却する。

```json
// POST /api/models/train レスポンス例（202 Accepted）
{ "job_id": "train-20260428-120000", "status": "accepted", "started_at": "2026-04-28T12:00:00Z" }
```

ジョブの進捗状態は JobRegistry がインメモリで管理する。プロセスを再起動すると、ジョブの状態は失われる。

### メトリクス

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/metrics/summary` | 200 | モデル評価指標サマリ |
| GET | `/api/metrics/timeseries` | 200 | 時系列メトリクス。**現在、フロントエンドは参照していない**（評価窓がモデルごとに異なり、時系列に並べても比較できないため、モデル画面は比較表に変更した） |

**`GET /api/metrics/summary` の指標ソース**: `backtest --persist` を実行済みであれば、すべての指標を **同じ 1 回の評価**（同じレース集合・アプリと同じ賭けルール）から取得する。複数の評価を混在させると「valid の NDCG と test の回収率」のように出所の異なる数値が 1 枚のカードに並ぶため、`ndcg*` も backtest の値を優先する。

レスポンスは `source`（`"backtest"` / `"training"`）と `eval_start` / `eval_end` を持つ。**同じ名前の指標でも、出所によって表す量が異なる**。複勝的中率は backtest では「上位 3 頭のうち 1 頭以上が 3 着以内」、学習時の指標では「予想 1 位が 3 着以内」の割合を表し、実測値はそれぞれ 0.885 と 0.503 である。画面は `source` に応じてラベルを切り替える。`log_loss` / `market_log_loss` は backtest でのみ算出されるため、値がない場合は fallback せず null を返す。

backtest が未実行の場合に限り、学習時の指標に fallback する。ただし、**fallback 先の指標は同じ量ではない**ため、注意が必要である。

| API のキー | backtest（優先） | 学習時 fallback | 一致するか |
|---|---|---|---|
| `top1_hit` | 予想1位が1着 | `test_tansho_hit` | ほぼ同義 |
| `place_hit` | **上位3頭のうち1頭以上**が3着以内 | `test_fukusho_hit`（予想1位が3着以内）| **別物**（実測 0.885 vs 0.503）|
| `payback_win` | 予想1位に1点定額（`--win-bet-rule top1` が既定）| `test_tansho_roi`（top-1 に賭け続ける）| ほぼ同義（差はオッズ下限とレース集合）|

フロントエンドのヒントは backtest 側の定義で記載しているため、fallback 中の値とは定義が一致しない。正確な値が必要な場合は、`--persist` を付けて backtest を実行すること。

### スクレイパー管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/scraper/status` | 200 | スクレイパー稼働状況・最終取得日・未取得日数 |
| GET | `/api/scraper/recent_activity?minutes=N` | 200 | scrape_log 直近 N 分の集計（status 内訳・rate_per_min・最新 race_id） |
| POST | `/api/scraper/run` | 202 | 手動スクレイピング実行（非同期・JobAccepted 即時返却） |
| POST | `/api/scraper/run_shutuba` | 202 | 指定日の出馬表のみを取り込む（未来日・当日） |
| POST | `/api/scraper/run_results` | 202 | 指定日の結果・払戻のみを取り込む（過去日・当日） |
| GET | `/api/scraper/discover_today_race_ids` | 200 | 当日開催の race_id を列挙（取り込み対象の事前確認） |
| GET | `/api/scraper/discover_this_weekend_race_ids` | 200 | 今週末開催の race_id を列挙 |
| POST | `/api/scraper/stop` | 200 | スクレイピング即時停止（緊急停止スイッチ） |

`ScraperStatus.missing_dates_count`: `?range=N` クエリで対象の日数を指定し（デフォルトは 30 日）、そのうち ok ログが 0 件の日数を返す。開催カレンダーは参照せず、単純に日数を数える。

`ScraperRecentActivity`（`GET /api/scraper/recent_activity?minutes=N`）: scrape_log を直近 N 分で絞り込み、ok / error / skipped の件数、1 分あたりのフェッチ数（rate_per_min）、最新の race_id を返す。CLI で取り込みを実行している間も、UI から進捗をリアルタイムに確認するために使用する。

`POST /api/scraper/run` も `POST /api/models/train` と同様に JobAccepted（202）を即時返却し、バックグラウンドで実行する。

### ジョブ管理

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/jobs` | 200 | ジョブ一覧（インメモリ管理） |
| GET | `/api/jobs/{job_id}` | 200 / 404 | 指定ジョブの状態取得 |

ジョブ状態は JobInfoSchema（`job_id` / `status` / `created_at` / `updated_at` / `detail`）で返却する。ジョブ情報はインメモリで管理しているため、プロセスを再起動すると失われる。

### 推奨買目

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/recommendations/{race_id}` | 200 / 404 / 503 | 予算内に収まる買い目一覧 |

候補 1 件のフィールド名は**画面の用語に対応させている**。2026-09-05 に統一したもので、それ以前は名前が入れ違っていた。

| フィールド | 画面の列 | 中身 |
|---|---|---|
| `confidence` | 確信度 | その買い目が的中する確率で、買う順序を決める値。単勝は 1 着、複勝は 3 着以内、連系は組み合わせの的中確率を指す。単複の値は active、連系の値は確率モデルに由来する |
| `probability_model_confidence` | 確率モデル | 同じ確率を確率モデルで算出した値。複勝を買うかどうかと点数は、この値で決める。連系は `confidence` と同値のため、画面には「同じ」と表示する。未設定の場合は null |

レスポンス直下には `place_probability_model_confidence`（確率モデルが AI の本命に与えた 3 着内率）と `place_confidence_threshold`（複勝を買う下限）も含まれる。確率モデルが未設定の場合は null になる。**現在の UI はこの 2 つを表示していない。**

主なクエリ: `top_k`（券種ごとの候補上限）/ `race_budget` / `bet_types`（カンマ区切り）。未指定の場合に Settings の値を使用するのは `race_budget` のみで、`bet_types` は全券種、`top_k` は定数 `DEFAULT_TOP_K_COMBINATIONS`（50）になる。この定数は**シミュレーションと共有する**。値が異なると連系の候補が変わり、同じ買い方を再現できないためである。
連系の買い目を組む上位頭数は固定（`TOP_N_HORSES` = 3）とし、選択肢にしていない。頭数を増やしても、的中確率の下限に届かない候補が増えるのみで、買い目は変わらないためである。

買い方は券種ごとに異なる（実装は `ai/betting/strategy.py`、根拠は `docs/set-transformer.md`）:

- **単勝**: モデル 1 位の 1 頭のみ。買うかどうかはオッズ下限 `win_min_odds` のみで決まる
- **複勝**: モデル 1 位の 1 頭のみ。確率モデルがあれば、3 着内率が `place_min_hit_prob` 未満の場合は見送る
- **単複の点数**: 確信度から決まる（1〜15 点）。式と基準は
  [set-transformer.md](set-transformer.md)「推奨ベットルール」を正本とする（ここにも記載すると、片方の更新が漏れるため）
- **連系**（馬連 / ワイド / 馬単 / 三連複 / 三連単）: 上位 3 頭から組み、的中確率が `combo_min_hit_prob`（券種ごと）以上の買い目のみを確率の高い順に買う。券種ごとの点数上限は設けない（2026-09-01 に廃止）。点数はレースごとに変わる。根拠は [set-transformer.md](set-transformer.md) に記載している

買い方の設定（確率モデル・`place_min_hit_prob`・`combo_min_hit_prob`・`win_min_odds`）の取得には、`core/settings_store.py` の `resolve_betting_settings` のみを使用する。推奨買目・シミュレーション・モデル評価・backtest CLI が同じ買い方を再現するためである。新しい処理を追加する場合も、settings を直接読まずにこの関数を使用する。

**Set Transformer では、EV（期待値）をいずれの券種でも買うかどうかの判定に使用しない。** 期待値で選ぶのは割安度モデルのみである。

賭け金は **単勝 → 複勝 → 連系** の順に、同じ券種内では的中確率の高い順に割り当てる。
金額は 100 円 × 点数で、単複の点数は確信度から決まり、連系は 1 組み合わせにつき 1 点とする。`race_budget` を超えたら割り当てを打ち切る。

### シミュレーション

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| POST | `/api/simulation/start` | 202 | バックテストをバックグラウンド起動（`job.result.run_id` に結果 id）|
| GET | `/api/simulation/active_model` | 200 / 503 | active モデルで同期実行（短い期間用）|
| GET | `/api/simulation/runs` | 200 | 保存済み run 一覧 |
| GET | `/api/simulation/runs/{run_id}` | 200 / 404 | run 詳細（損益推移・券種別内訳）|
| DELETE | `/api/simulation/runs/{run_id}` | 200 / 404 | run 削除 |

主なクエリ: `start` / `end` / `race_budget`（1 レースに使用する上限額。使い切ることを目標とする値ではない）/
`model_id` / `bet_types`。

**RACE 画面と同じ仕組みで実行する**（2026-09-01 に統一）。初期資産・賭け金の決め方（定額/複利）・
戦略プリセット・狙い方・履歴のないレースの除外は廃止した。賭け金が残高に依存しないため
破産は発生せず、評価は途中で止まらない。結果は資産残高ではなく 0 から始まる累計損益で表す
（`final_profit` / `peak_profit` / `trough_profit` / `profit_timeseries`）。
確率モデルが設定されていれば、複勝の確信度フィルタと連系の確率にも、そのモデルの値を使用する。
実行条件は結果に記録されるため（`conditions`）、設定を変更して再実行しても後から区別できる。
買い方と賭け金の配分は推奨買目 API と同じ処理（`ai/simulation/engine.py` → `strategy.py`）で決まる。

### 購入記録（Ledger）

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/bets` | 200 | 購入記録一覧 |
| POST | `/api/bets` | 201 | 1 件登録 |
| POST | `/api/bets/bulk` | 201 | 推奨買目からまとめて登録 |
| POST | `/api/bets/bulk_delete` | 200 | まとめて削除 |
| GET / PUT | `/api/bets/{bet_id}` | 200 / 404 / 409 | 1 件の取得・更新（更新は notes のみ。**確定済みは 409**）|
| DELETE | `/api/bets/{bet_id}` | 204 / 404 | 1 件削除 |
| GET | `/api/bets/summary` | 200 | 投資額・払戻・回収率・的中率 |
| GET | `/api/bets/breakdown` | 200 | 券種別の内訳 |
| GET | `/api/bets/timeseries` | 200 | 損益推移（グラフ用）|
| GET | `/api/bets/export.csv` | 200 | CSV 書き出し |

**`from` / `to` は、すべての bets 系エンドポイントで「確定日」（`settled_at`）を基準に絞り込む**。
未確定の買い目は記録日（`created_at`）を基準とする。`to` は日付のみで渡されるため、`T23:59:59` を
付加してから比較する。付加しないと `2026-09-07T04:21` は `2026-09-07` より大きいと判定され、
**その日に記録した分が必ず除外される**。以前は `GET /api/bets` のみ `created_at` をそのまま
比較していたため、同じ画面の同じ日付フィルタで、サマリは 118 件、明細は 0 件になっていた。

登録時の条件は購入記録の `conditions` に残る。買い目を決めたモデル・確率モデルの有無・`place_min_hit_prob`・`win_min_odds`・券種別の金額を、クライアントの申告によらず**サーバ側で記録する**。条件を取得できない場合も、購入記録自体は残す。

### 設定

| メソッド | パス | ステータス | 概要 |
|---|---|---|---|
| GET | `/api/settings` | 200 | 現在の設定値取得 |
| PUT | `/api/settings` | 200 | 設定値更新（User-Agent・レート制御値・買い方のパラメータ等）。`place_min_hit_prob` と `combo_min_hit_prob` の各値は 0〜1 |

設定値は `data/settings.json` に永続化される（`core/settings_store.py`）。主なキー:

| キー | 概要 | デフォルト |
|---|---|---|
| `user_agent` | スクレイパーの User-Agent | 研究用 UA 文字列 |
| `rate_min_seconds` / `rate_max_seconds` | リクエスト間隔（秒） | 3.0 / 6.0 |
| `night_min_seconds` | 深夜帯の最小間隔（秒） | 5.0 |
| `scraper_stopped` | 緊急停止フラグ | `false` |
| `win_min_odds` | 単勝で買うオッズ下限（EV 条件の代替） | 1.1 |
| `probability_model_path` | 確率モデルのディレクトリ（`data/` からの相対も可）。null で無効 | null |
| `place_min_hit_prob` | 複勝を買う 3 着内率の下限 | 0.60 |
| `combo_min_hit_prob` | 連系を買う的中確率の下限（券種ごと）。**連系の点数はこの値のみで決まる**（下限以上の買い目をすべて買う） | 馬連 0.075 / ワイド 0.26 / 馬単 0.025 / 三連複 0.024 / 三連単 0.019 |
| `race_budget` | 1 レースに使う上限（円） | 5000 |

- 枠連は AI が買い目を生成しないため、選択肢に表示しない（`core/bet_types.py` の
  `supported_bet_types()` が保存済みの設定からも除外する）
- **EV 閾値は全券種で廃止**（`place_ev_threshold` 2026-08-24 / `win_ev_threshold` 2026-08-28 に削除）。
  買い目の選び方と廃止の理由は [set-transformer.md](set-transformer.md) に記載している
- `probability_model_path` の割り当ては **モデル画面 (`/models`) の一覧**から行う（Settings にはない）。
  設定すると、複勝の確信度フィルタと連系の確率に、そのモデルの値を使用する
- 保存済みの JSON に廃止済みのキーが残っていても、読み込み時に除外する（`SettingsStore.load`）
- `data/settings.json` は `.gitignore` 対象。手動で削除すると、すべてのキーが既定値に戻る
- 旧 Kelly 設定（`bankroll` / `kelly_fraction` / `max_stake_per_race_pct`）は、読み込み時に
  `race_budget` へ読み替えて破棄する（`_migrate_legacy`）。移行のために手動で削除する必要はない

---

## セキュリティ

- バインドは `127.0.0.1` のみ（外部アクセス不可）
- 認証なし（ローカル単体起動前提）
- CORS 許可オリジン:
  - `http://localhost:5173` / `http://127.0.0.1:5173`（Vite dev サーバ）
  - 環境変数 `KEIBA_CORS_EXTRA` にカンマ区切りで追加可能

---

## 環境変数

| 変数名 | デフォルト値 | 適用対象 | 概要 |
|---|---|---|---|
| `KEIBA_API_PORT` | `8765` | バックエンド | FastAPI バインドポート。任意のポートを手動指定してよい |
| `KEIBA_CORS_EXTRA` | （なし） | バックエンド | 追加 CORS 許可オリジン（カンマ区切り） |
| `KEIBA_DATA_DIR` | `<repo root>/data/` | バックエンド | データベース・モデル・settings.json の保存ルート。既定は `core/paths.py` の `_repo_root()`（`.git` を持つ階層）を基準とし、**cwd には依存しない** |
| `KEIBA_KEEP_MISC_CACHE` | `0` | バックエンド（ingest_range） | `1` に設定すると `ingest_range` が各日完了後の `data/raw/misc/` 自動削除をスキップする。デバッグ用 opt-out フラグ |
| `KEIBA_INCLUDE_NAR` | `0` | バックエンド（ingest） | `1` に設定すると地方競馬（NAR）の全レースも ingest 対象に含める。デフォルトは中央（JRA）と地方の交流重賞 |
| `KEIBA_ODDS_DB` | `<data>/odds.db` | バックエンド | オッズ用データベースのパスを上書き |
| `KEIBA_LOG_DIR` | （なし） | バックエンド | 設定するとファイルログを `<dir>/<name>-<ts>.log` に出力する（opt-in）|
| `KEIBA_SCRAPER_STOP` | `0` | バックエンド（scraper） | `1` でスクレイピングを停止（UI / API と並ぶ 3 経路目）|
| `KEIBA_USER_AGENT` / `KEIBA_RATE_MIN_SECONDS` / `KEIBA_RATE_MAX_SECONDS` / `KEIBA_NIGHT_MIN_SECONDS` | settings.json の値 | バックエンド（scraper） | スクレイパー設定の環境変数上書き |
| `KEIBA_TLS_RELAX_STRICT` | `0` | バックエンド（scraper） | TLS 検証の緩和を明示的に opt-in（既定は厳格）|
| `KEIBA_PLACE_PROB_METHOD` | `plackett_luce` | バックエンド（推論） | 複勝確率の算出方式 |
| `KEIBA_DISABLE_FRAME_CACHE` | `0` | バックエンド（特徴量） | `1` で特徴量フレームのキャッシュを無効化 |
| `KEIBA_DEBUG_SIM_MISSES` | `0` | バックエンド（シミュレーション） | `1` で外れ買い目の内訳をログ出力 |
| `KEIBA_EXCLUDE_ODDS_FEATURES` | `0` | バックエンド（学習・推論） | `1` でオッズ系特徴量を除外（オッズ未確定時の検証用）|
| `KEIBA_MISSING_INDICATORS` / `KEIBA_LOG_FEATURES` / `KEIBA_SPEED_FIGURE` / `KEIBA_PACE_FEATURES` / `KEIBA_RELATIVE_FORM` | `0` | バックエンド（学習・推論） | 実験用の特徴量ノブ。A/B テストで本番の回収率が改善しなかったため、**既定ではすべて無効**（`docs/archive/2026-betting-rules.md`「実験ノブ」）。有効にする場合は、学習と推論で必ず設定をそろえ、`KEIBA_DISABLE_FRAME_CACHE=1` も指定する |
| `KEIBA_LOG_FEATURE_COLS` | （組み込みの候補列） | バックエンド（学習） | `KEIBA_LOG_FEATURES` が対象にする列をカンマ区切りで上書きする（`ai/model/preprocess.py`）|
| `VITE_KEIBA_API_BASE_URL` | `http://127.0.0.1:8765` | フロントエンド | `src/lib/api-base.ts` の `getApiBaseUrl()` が返すベース URL を上書き |

---

## ビルド手順

### ローカル開発

ブラウザ確認用の dev サーバ（uvicorn :8765 + Vite :5173）は、`bash scripts/dev.sh` でまとめて起動する。
手順・個別起動・初回セットアップ・テストの実行は [operations.md](operations.md) を正本とする
（コマンドをここにも記載すると、片方の更新が漏れるため）。

---

## 開発環境の前提

| ツール | バージョン目安 | 備考 |
|---|---|---|
| Python | 3.12 以上 | |
| uv | 0.4 以上 | `uv sync` / `uv run keiba-ingest` が動作すること |
| FastAPI / uvicorn | pyproject.toml 経由で導入 | `uv run uvicorn main:app --port 8765` で起動確認 |
| PyTorch (extra `nn`) | 2.x 以上 | `uv sync --extra nn` で導入 |
| Alembic | pyproject.toml 経由で導入 | `uv run alembic upgrade head` で動作確認 |
| Node.js | 20 LTS 以上 | フロントエンド実装に必要 |
| pnpm | 9.x 以上 | `pnpm test`・`pnpm build`・`pnpm lint` が成功すること |

### AI 学習・評価 CLI

コマンドと引数は [set-transformer.md](set-transformer.md)「学習 CLI」、実行するタイミングと `--persist` の意味は
[operations.md](operations.md)「再学習サイクル」を参照。最良の構成は**二段階学習**で、
`plackett_luce` で事前学習した後、`--init-from <model_dir>` を指定して `multi` に fine-tune する。
