# KEIBA AI — 設計方針書

関連ドキュメント: [spec.md](spec.md) / [data-pipeline.md](data-pipeline.md) / [ai-model.md](ai-model.md) / [operations.md](operations.md)

---

## 設計の出発点

### ユーザー要件

- 今週末の出走予定レースを一覧表示し、馬ごとの単勝・複勝予想確率を確認したい
- モデルの成績（回収率・的中率・確率の質）を、出所と評価窓つきで把握したい
- 手元の PC 上ですべての処理を完結させ、外部サービスへデータを送信しない

### 非機能要件

| 項目 | 方針 |
|---|---|
| 動作形態 | ローカル dev サーバ（`scripts/dev.sh` で uvicorn :8765 + Vite :5173 を起動）+ ブラウザアクセス |
| データプライバシー | 全データをローカル保持。クラウド同期なし |
| 停止容易性 | スクレイピングを任意のタイミングで即時停止できるスイッチを設ける |
| レート制御 | netkeiba へのリクエストは最低 3 秒間隔（詳細は [data-pipeline.md](data-pipeline.md)）|
| 拡張性 | モデルの差し替え・特徴量追加が最小限の変更で可能な設計 |
| 保守性 | バックエンド・フロントエンド・AI モジュールの責務を明確に分離 |

---

## アーキテクチャ図

```mermaid
flowchart TD
    B["ブラウザ<br/>Vite dev :5173"] -->|HTTP| API["FastAPI backend<br/>uvicorn :8765"]
    API --> SC["Scraper<br/>netkeiba"]
    API --> AI["AI 推論<br/>NN"]
    API --> DB[("SQLite<br/>keiba.db + odds.db")]
    MF["モデルファイル<br/>data/models/[run-id]/"] --> AI
```

ブラウザから backend へは `http://127.0.0.1:8765/api/*` でアクセスする。

`scripts/dev.sh` で FastAPI (uvicorn :8765) と React 管理画面 (Vite :5173) を並列起動し、ブラウザでアクセスする。外部へのネットワーク通信を行うのはスクレイパーのみである。

---

## AI モジュール設計

各モジュールの責務を明確に分離し、独立してテスト・置き換えができるようにする。

```text
backend/src/
├── main.py       FastAPI app factory (create_app) + lifespan + CORS + uvicorn __main__
├── scraper/      スクレイピング専用。HTML 取得・パース・DB 保存のみ。AI には依存しない
├── features/     DB から生データを読み取り、学習・推論用の特徴量 DataFrame を生成
│                 （リーク防止のため「予測時点での情報のみ使用する」制約を適用する）
│                 race_info.py がレース単位の情報量（新馬戦などの「履歴が無いレース」）を判定する
├── ai/           特徴量を受け取り NN の学習・評価・推論を実行。features には依存しない
│                 依存 DAG の層に基づき、機能別のサブパッケージに分割している:
│                 ├── core/       types / labels / splits / temperature / probabilities（最下層）
│                 ├── model/      registry / _artifacts_nn + NN 実装（net / loss / dataset / preprocess）
│                 ├── training/   train_nn（学習 CLI）
│                 ├── inference/  predict — bundle-aware 推論（predict_race / *_with_combinations）
│                 ├── betting/    odds / strategy（ベット選定・賭け金配分）
│                 ├── simulation/ engine / persistence（バックテストシミュレーション）
│                 └── evaluation/ backtest — NDCG@k・ヒット率・ROI 計算
├── services/     買い目の決済と集計。`bet_settlement` が payouts と買い目を照合して
│                 bet_records を確定し（連系は `core.bet_types.normalize_combo` を通す）、
│                 `bet_analytics` が回収率・的中率を集計する（DB / HTTP 非依存の純関数）
├── core/         設定（Settings）・ロギング・settings_store（JSON 永続化）・bet_types。
│                 買い方の設定の解決は `settings_store.resolve_betting_settings` に一本化している
├── api/          FastAPI ルーター群（schemas / deps / routers/*）
│                 ビジネスロジックは持たず、上記モジュールを呼び出すのみ
└── jobs/         取り込み・運用 CLI（ingest / ingest_range / ingest_odds / backup_db 等）。上記モジュールを呼び出す
```

### 依存方向

```mermaid
flowchart LR
    APP["api / jobs"] --> DOM["ai / features / services"]
    APP --> SC["scraper"]
    DOM --> DB[("db<br/>SQLAlchemy models")]
    SC --> DB
```

`scraper` を呼び出すのは `api` / `jobs` のみである。`core` は層を横断するモジュールで、どの層からも呼び出してよい。

循環依存は禁止する。`ai` は `scraper` を直接呼び出さない。`ai` / `features` / `services` は
同じ層に属するため、この 3 つの間に依存の順序は定めていない。

フロントエンドの依存も同じ方向にそろえる。

```mermaid
flowchart LR
    RT["routes / App / router"] --> CP["components"]
    CP --> LB["lib / hooks / store / types"]
```

`hooks` から `components` は呼び出さない。

以前は sonner の `toast` を `components/ui/` に配置しており、逆方向の import が 5 本あった。
`toast` はコンポーネントではなく関数であるため、`lib/toast.ts` へ移した。

### DI 構成

FastAPI の依存注入（`api/deps.py`）で次のオブジェクトを提供する。

| DI 関数 | 提供するオブジェクト | 概要 |
|---|---|---|
| `get_engine` | `Engine` | SQLAlchemy 同期エンジン |
| `get_session` | `Session` | リクエストスコープの DB セッション（yield / finally で close） |
| `get_settings_store` | `SettingsStore` | `core/settings_store.py` の JSON 永続化オブジェクト |
| `get_job_registry` | `JobRegistry` | バックグラウンドジョブのインメモリ管理オブジェクト |

### JobRegistry の性質

- `asyncio.create_task` でバックグラウンドジョブを起動し、`JobInfo` をインメモリで保持する
- **プロセスを再起動するとジョブの状態は失われる**（永続化なし）

---

## UI 画面構成

デザインルール（方向・色・字の尺度・余白・角丸・状態・部品の形）は [ui-style.md](ui-style.md) を正本とする。
本節では、各画面で利用者が何を判断するかのみを扱う。

### 画面一覧と役割

| # | 画面名 | ルート | 役割 | 対応 API |
|---|---|---|---|---|
| 1 | Race | `/race` | **最初に表示する画面**（`/` からリダイレクト）。月カレンダーで日を選び、その日のレース一覧の確認と取り込み操作を行う | `GET /api/races/calendar`, `GET /api/races/by_date`, `POST /api/scraper/run_shutuba`, `POST /api/scraper/run_results` |
| 2 | Race Detail | `/race/:race_id` | レース概要 + 出走馬表（予想確率）+ 推奨買目（1 点ずつ / 購入用 / 答え合わせ の 3 タブ）| `GET /api/races/{race_id}`, `GET /api/predictions/{race_id}`, `GET /api/recommendations/{race_id}` |
| 3 | Ledger | `/ledger` | 購入記録と収支（回収率・的中率・券種別内訳・損益推移） | `GET /api/bets*` |
| 4 | Model | `/models` | モデルに関する表示と操作をまとめた画面。単勝回収率（実測・評価窓つき）+ 一覧 + 学習 + 計測 + 役割の割り当て | `GET /api/metrics/summary`, `GET /api/models`, `POST /api/models/train`, `POST /api/models/{id}/evaluate`, `POST /api/models/{id}/activate`, `PUT /api/settings` |
| 5 | Model Detail | `/models/:model_id` | モデル 1 件の詳細と、期間・予算を指定したバックテスト | `GET /api/models/{id}`, `POST /api/simulation/start`, `GET /api/simulation/runs/{run_id}` |
| 6 | Settings | `/settings` | 全レース共通の予想パラメータとスクレイパー設定（予算 / 券種ごとのしきい値 / 取り込み方 の 3 節） | `GET /api/settings`, `PUT /api/settings` |

このほかに `/style` がある。デザインルールを実際のコードで描画して確認するための開発用の画面で、
API は呼び出さず、Topbar にも表示しない（[ui-style.md](ui-style.md) から案内する）。

旧 `/upcoming` `/past` `/ingest` `/races` `/races/:race_id` は、すべて `/race*` へリダイレクトする。
これらは既存のブックマークとの互換性を保つためにのみ `router.tsx` に残している経路である。
`/races` 系に限り、`Navigate` ではなく **loader の `redirect`** を使用する。遷移先のみを渡した
`<Navigate>` では `?date=` と `race_id` が失われ、選択していた日とレースが分からなくなるためである。

**最初に表示する画面は Race で、Dashboard という名前の画面は設けない**。このツールを開く目的は
「その日のレースを見る」ことであり、モデルの成績を見るのは再学習したときに限られる。以前は、週次の運用
（取り込み → 予想 → 記録 → 収支）で最初の画面を一度も使用しない構成になっていたため、これを改めた。

同じ画面に 2 つの呼び名を付けないよう、Topbar に `DASHBOARD` は設けない。`/` にも画面を割り当てず、
`/race` へリダイレクトする。`/` と `/race` の両方が同じ画面を表示すると、どちらが正規の URL か
決まらないためである。

### 画面遷移図

```mermaid
flowchart LR
    Race["Race<br/>/race"] -->|レース行をクリック| RD["Race Detail<br/>/race/:race_id"]
    RD -->|推奨買目をまとめて記録| Ledger["Ledger<br/>/ledger"]
    Model["Model<br/>/models"] -->|一覧の行| MD["Model Detail<br/>/models/:model_id<br/>時間のかかるバックテストを実行"]
```

Topbar は全画面共通で、`RACE / LEDGER / MODEL / SETTINGS` の 4 項目を週次の作業順に並べる。
`/` は RACE（`/race`）へリダイレクトする。

ナビゲーションは画面上部の `Topbar` に配置し、左サイドバーは設けない。項目はアイコンも番号も付けない
等幅の英字ラベルとし、選択中の項目は背景を塗らずに色（primary）で示す。右端には light / dark の
トグルを配置する。トグルの実装は `hooks/useTheme.ts` にあり、既定値と保存先は
[ui-style.md](ui-style.md)「デザイントークン」に記載している。

### 各画面の主要コンポーネント

#### Race

上から順に、次の要素で構成する。

1. `DataCoverageBand` — データの取り込み範囲
2. 横に並べた 2 つの要素
   - `RaceCalendar`（左・2 列分の幅）— 月表示。日ごとの開催と取り込み状況を色で示す
   - `DayIngestPanel`（右）— 選択した日の取り込み操作。過去の日は結果、当日は両方、未来の日は出馬表を取り込む
3. 選択した日のレース一覧 — 行をクリックすると Race Detail へ遷移する

#### Race Detail

上から順に、次の要素で構成する。

1. **レース概要** — コース・距離・馬場・頭数
   - `LowInformationNotice` — 出走馬全員が初出走のレース（新馬戦など）で、判断材料が少ないことを明示する
2. **出走馬表**（スコア降順）
   - 馬番（`Umaban`・枠色）/ 馬名 / スコア / 1着確率 / 3着内率（数値のみで、背後のバーは設けない）
   - 行をクリックすると、その馬の過去走のうち**このレース日より前**のものを行の下に表示する（`HorsePastRuns`）。複数頭を同時に開ける
   - BUY バッジは表示しない。買うのは常にモデル 1 位の 1 頭であり、「1 位かどうか」を 1 列使用して重複して示すだけだったためである
   - 「本命」カードも表示しない。推奨買目の 1 行目が本命を示すためである
   - 判断に使用する数値は**的中確率**と**確信度**の 2 つとする。EV は参考列にのみ表示する
3. **`RecommendationParamsBar` + `RecommendationsCard`** — 予算と券種を切り替えて再計算する（1 点 = 100 円は固定）

| タブ | 中身 |
|---|---|
| 1「1 点ずつ」 | 買う順序のとおりに並べる（単勝 → 複勝 → 連系 → 的中確率の高い順。エンジンと同じ）。確信度の列は確率モデルから見た「その買い目が当たる確率」で、**どの券種でも同じ意味を持つ**（単勝 = 1着 / 複勝 = 3着以内 / 連系 = 組合せ）。EV は買う判定に使用しないため、「参考」列に移した |
| 2「購入用」 | 流し / ボックス / フォーメーションにまとめて表示する。まとめるのは、推奨と点数が一致する場合に限る。行を開くと 1 点ずつ確認できる。券種ごと、またはすべてまとめて購入記録に登録できる（`POST /api/bets/bulk`） |
| 3「答え合わせ」 | レースの確定後にのみ表示する。この買い目をすべて買った場合の収支と回収率を、券種ごとの内訳つきで示す（`payouts` と `combo` を照合） |

買い方の説明は一つの折り畳み（`BettingRuleDetails`）に集約する。

出走馬表は `components/EntryPredictionTable.tsx`、並べ替えの規則は `lib/entrySort.ts` に分割している。
`routes/RaceDetail.tsx` が 958 行に達したためである。出走馬表は props のみで描画し、画面側の状態は
参照しない。`LowInformationNotice` と `RunProgress` はこの画面固有のコンポーネントであるため、
`routes/RaceDetail.tsx` に残している。

#### Ledger

上から順に、次の要素で構成する。

1. 期間 — 選択肢は「全期間」と「カスタム」のみとし、日数の窓（直近 7 日 / 30 日）は設けない
2. 収支 — `MetricCard` 5 枚（累計投資 / 累計払戻 / 純利益 / 回収率 / 的中率）。
   並び順と表記はシミュレーションの結果とそろえる
3. 損益推移 — 0 を起点とし、シミュレーションと同じ `ProfitChart` を使用する
4. 内訳 — 馬券種別 / レース格別 / 月別を**タブで切り替える**。同じ構造の表を縦に並べると、
   画面が長くなるだけで比較できないためである。`source` は上の「全件 / AI推奨 / 手動」フィルタと
   同じ軸であり、2 か所から操作できると表示内容を読み取れなくなるため、タブに含めない
5. 購入記録テーブル — `AddBetDialog` での手動登録と CSV 書き出し

**日数の窓は設けない**。JRA は土日開催のため、7 日間では 1〜3 開催日分にしかならず、この画面の
中心である回収率を判断できない。実測（2025-09〜2026-02・7,006 点）では、直近 7 日が **1.073**、
全期間が **0.835** で、短い窓のみが黒字に見えた。複勝で 0.05 の差を判断するには 1.6 年分のデータが
必要であり（[ai-model.md](ai-model.md)「OOS 実測」）、日数の窓は誤解を招く結果にしかならない。
先週末のみを見たい場合は、カスタムで日付を指定する。

**買っていない日は損益推移の点に含めない**。これも土日開催によるもので、日次で点を取ると 8 割以上が
値を持ち越すだけの平日になり（12ヶ月 372 点中、買った日は 53 点）、線が階段状になって推移を
読み取れない。買っていない日を除くと、5 日の間隔と 1 日の間隔が同じ幅で表示される。それでも、累計損益は
買った回数の積み上げであるため、開催日を等間隔に並べるほうが曲線として読み取りやすい。

#### Model

画面は 2 つの領域に分ける。以前は帯と表が同じ重みで縦に並び、どこまでが一つのまとまりか
読み取れなかった。

**領域 1「いま予想に使っているモデル」** — `OperatingModels`。左右対称の 2 列で、左が「買う馬を決める」
（active）、右が「確からしさを答える」（確率モデル）である。どちらも同じ構成で、上から順に次の要素を
表示する。

1. 役割名（罫線つき見出し）
2. 役割を説明する本文
3. モデル（ID・学習期間）
4. `MetricCard` 1 枚 — 指標名 +「?」→ 値（`.text-kpi`）→ 出所 / 評価窓 / レース数
5. 補助の数値（ラベル +「?」）

モデルが未設定の列には、「未設定」バッジと、設定すると何が変わるかを表示する。

**領域 2「手持ちのモデル」** — 一覧と、一覧に対する操作を同じ領域にまとめる。

- 見出し行の右に `[ID を詰める]` `[再学習を実行]` を配置する。ページ見出しの横に配置すると、何に対する操作か読み取れないためである
- `ModelTable` — 評価窓つきの一覧。行の操作は Activate / 計測 / 確率に設定 / 名称編集 / 削除
  - 「計測」は、実運用の賭けルールで再計測する操作である。学習時の指標しかない行の「未算出」は、計測すると値が入る。所要時間は 10 分前後で、進捗は `JobProgressCard` に表示する
  - 推移グラフは表示しない。モデルごとに評価窓が異なり、時系列に並べても比較できないためである

**領域 1 で確認するのは、値の大きさではなく基準を超えているかどうかである**。基準は役割ごとに異なる。

| 役割 | 表示する値 | 基準 | 基準の表示方法 |
|---|---|---|---|
| 買う馬を決める | 単勝回収率 | `1.00`（控除率込みの収支トントン） | 指標名の「?」 |
| 確からしさを答える | log-loss | 同じレース集合の市場 | 指標名の「?」と、補助の数値に並べる市場の値 |

**基準を文で言い換えない**。以前は「トントン (1.00) に 6.9% 届かない」と表示していたが、値のすぐ下に
文があると、値より先に読まれてしまう。基準に対する良し悪しは `MetricCard` の色（左の帯と数字）で示し、
基準の定義は「?」に収める。市場の値が欠けていて比較できない場合は、色を付けず、比較対象も表示しない。
比較できないものを「良い」と見せないためである。

**比較対象の値は「?」に収めない**。log-loss は市場の値が見えないと評価できないため、補助の数値として
並べる。「?」に収めるのは定義のみで、値は常に表示する。市場の値は**値の右に括弧書き**で表示する
（`0.570 (市場 0.482)`）。下の行に表示すると、1 段増えて左右の列の高さがそろわず、どの値に対する
注記かも分かりにくくなる。

**目盛りも帯も描かない**。回収率を実尺（0〜1.2）で描くと 0.093 の差が幅の 8% にしかならず、
log-loss には自然な上下限がない。軸を途中で切ると、差を誇張することになる。

**左右対称にする**。以前は active にのみ KPI カードを 7 枚表示し、確率モデルは log-loss と順位精度の
2 枚のみだったため、確率モデルが付属品のように見えていた。実際には、active が馬を選び、確率モデルが
確からしさを答えることで、**2 つが揃って一つの仕組みになる**。そのため、どちらか一方を大きく表示しない。

**役割の境目は見出しの罫線**（`SectionHeading` の `rule`）で示す。罫線は列の幅で止まるため、どこまでが
一つの役割か読み取れる。縦罫は、左右の高さがそろわないと途中で切れて見える。確率モデル側は指標が 1 つ
少なく、必ず短くなる。罫線を引く条件は [ui-style.md](ui-style.md)「字の尺度」に記載している。

**役割の説明はホバーに収めない**。モデルが 2 つ必要な理由は、この領域で最も読まれにくい情報であり、
「?」に収めると気づかれないまま終わる。そのため、役割名の下に本文で書く。

#### Model Detail

上部にモデルの概要（学習条件・評価指標）を表示し、その下に `ModelSimulationPanel` を配置する。
`ModelSimulationPanel` は 5 つの領域に分ける。バックテストは `POST /simulation/start` で非同期に実行する。

| # | 領域 | 内容と、その配置にした理由 |
|---|---|---|
| 1 | 条件 | 期間 / 1 レースに使う上限 / 買う馬券 を横 1 列に並べる。使用するモデルは、この画面のモデルと Settings の確率モデルである。入力も買い方もそろえ、**RACE 画面と同じ仕組みで実行する**（初期資産・賭け金の決め方・戦略・狙い方は廃止） |
| 2 | 結果 | 累計損益 / 必要だった資金 / 回収率。実行条件もこの領域に表示する。最大益と最大損は表示しない（最大損は「必要だった資金」と符号が異なるだけの同じ数値で、最大値と最小値は 3 のグラフで読み取れる） |
| 3 | 損益推移 | `ProfitChart`（0 起点） |
| 4 | 内訳 | 馬券種別 / レース格別 / コース別を**タブで切り替える**（3 つの表を縦に並べると、画面が長くなるだけで比較できない） |
| 5 | 過去の実行 | 入力と結果の間に入らないよう、最後に配置する |

取り込みの手動実行・スクレイパーの稼働状況・緊急停止は `DayIngestPanel`（Race 画面）に集約する。

#### Settings

`PageHeader` の下に 3 つの節を並べる。どの節も「名前 / 何の値 / 設定」の 3 列で、券種ごとのしきい値の節に
限り、右に実測の 3 列（記録 / 回収率 / 的中率）が加わる。以下の表の**値は例**で、実際の値は API から取得する。

**予算**

| 名前 | 何の値 | 設定 |
|---|---|---|
| 1 レースに使う上限 | 使ってよい額 | `3,000` 円 |

**券種ごとのしきい値**（実測の 3 列は台帳に記録がある場合に限り表示する）

| 券種 | しきい値 | 設定 | 記録 | 回収率 | 的中率 |
|---|---|---|---|---|---|
| 単勝 | オッズ下限 | `1.10` | 312 | 0.907 | 37% |
| 複勝 | 3 着内率 | `60` % | 298 | 1.027 | 61% |
| 馬連 | 的中率 | `7.5` % | 41 | 0.68 | 12% |
| ワイド / 馬単 / 三連複 / 三連単 | 的中率 | 同じ形式の行が続く | | | |

**取り込み方**

| 名前 | 何の値 | 設定 |
|---|---|---|
| User-Agent | 名乗る文字列 | （固定幅にせず spacer 列まで広げる） |
| rate_min | 間隔の下限 | `3.0` 秒 |
| rate_max | 間隔の上限 | `10.0` 秒 |
| night_min | 夜間の最小 | `30.0` 秒 |

**節は、予算 / 券種ごとのしきい値 / 取り込み方 の 3 つである**。見出しの強さはいずれも同じにする。
券種は `単勝 → 複勝 → 連系` の順に並べる。これは、**推奨が予算を使用する順序と同じ**である
（`docs/ai-model.md`「推奨ベットルール」）。以前は 複勝 → 単勝 → 予算 → 連系 と並んでおり、
順序に基準がなかった。

**予算は券種の表に含めず、面にも載せない**。予算は券種ではないため、同じ列には並べられない。一方で
`.block-surface` に載せると、上限を定めるだけの予算が、7 行あるしきい値より目立ってしまう。見出しを持つ
独立した節にすれば、どちらの問題も起きない。しきい値の単位は券種によって異なる（オッズ / %）ため、
数値の後ろに表示し、列は 1 つに保つ。

**3 つの節は同じ列幅を共有する**（`SettingsForm` の `COL`）。表は `table-fixed w-full` で表示領域の幅
いっぱいに広げ、余った幅は幅を指定しない spacer 列に割り当てる。spacer 列がないと、`table-fixed` が
固定幅の列を比例配分で広げ、実測の列がある節とない節で入力欄の位置がずれる。

**単位は数値の後ろに表示し、単位のない行（単勝）にも同じ幅の枠を確保する**。確保しないと、`%` や `秒` が
付く行のみ入力欄が左へずれる。

**縦に見比べない入力に限り、固定幅にしない**。User-Agent は他の行と比較する値ではないため、spacer 列まで
広げる（`wide`）。幅をそろえると 20 文字ほどしか見えず、書き換える際に端から端までスクロールする必要が
ある。数値の入力欄はすべて同じ幅にそろえる。

**取り込み方は折り畳まない**。買い方とは異なり年単位で変更しない設定だが、隠すと、現在何秒間隔で
アクセスしているかを確認できなくなる。最後に配置することで、重要度の差は示せる。

Settings に **EV 閾値は設けない**。どの券種でも、期待値は買う/買わないの判定に使用せず、
「的中確率の高い順に予算まで」買う。EV 条件を加えると回収率が下がることを、実測で確認しているためである
（`docs/ai-model.md`）。券種ごとの 1 点あたり金額（旧 `stake_units`）とふだん買う券種
（旧 `enabled_bet_types`）は、2026-09-01 に設定から廃止した。枠連は `core/bet_types.py` の
`supported_bet_types()` が除外するため、画面の選択肢には表示されない。

**確率モデルは Settings ではなくモデル画面 (`/models`) の一覧で割り当てる**。モデルを比較している画面で
選べなければ意味がないためである。

タブ（SCRAPER / BETTING）は 2026-09-05 に廃止した。設定は合計 8 項目で、隠すほどの量ではない。また、
タブに分けると、「取り込み方」と「買い方」の両方を変更する際に、タブの切り替えと 2 回の保存が必要になる。

---

## 状態管理

### 基本方針

- **TanStack Query（React Query v5）**: サーバーデータのフェッチ・キャッシュ・再取得を管理。API 呼び出しは `src/hooks/` のカスタムフックに集約
- **Zustand**: ページをまたいで保持する UI 状態のみを管理。サーバーデータは保持しない
- **sonner**: Toast 通知ライブラリ。`toast` は関数であるため `src/lib/toast.ts`、画面に表示する `<Toaster />` は `src/components/ui/toaster.tsx` に配置し、`main.tsx` でマウントする
- **react-hook-form + zod**: SettingsForm / TrainModelDialog に共通のフォームバリデーション。`zodResolver` + `mode: 'onChange'` で inline error を表示し、submit ボタンを自動で無効化する。ダイアログは `open` のたびに `reset` で初期値を復元する。ライブラリは直接使用する。shadcn の `ui/form.tsx` ラッパは使用していなかったため、2026-09-02 に削除した
- **購入記録を変更する mutation は `useBetMutation` に集約**（`hooks/useBetMutation.ts`）。記録・まとめ記録・削除の 3 つは、成功トーストの文言以外が同じで、失敗時の扱いと無効化するキー `['bets']` は 3 つとも同時に変わる
- API クライアントは `src/lib/api.ts` の `ky` インスタンスに集約し、各フックから呼び出す

### React Query（TanStack Query）

| クエリキー | 対応フック | 対象 API | 更新間隔 |
|---|---|---|---|
| `['races', 'calendar', year, month]` | `useRacesCalendar` | `GET /api/races/calendar` | 5 分（staleTime） |
| `['races', 'by_date', date]` | `useRacesByDate` | `GET /api/races/by_date` | 5 分（staleTime） |
| `['races', raceId]` | `useRaceDetail` | `GET /api/races/{race_id}` | ユーザー操作時のみ（refetch） |
| `['predictions', raceId]` | `usePredictions` | `GET /api/predictions/{race_id}` | ユーザー操作時のみ（refetch） |
| `['metrics', 'summary']` | `useMetricsSummary` | `GET /api/metrics/summary` | 10 分 |
| `['scraper', 'status']` | `useScraperStatus` | `GET /api/scraper/status` | アイドル: 30 秒 / 実行中: 5 秒（refetchInterval を Zustand `isRunning` で切り替え） |
| `['models']` | `useModels` | `GET /api/models` | ユーザー操作時のみ |
| `['settings']` | `useSettings` | `GET /api/settings` | ユーザー操作時のみ |
| `['recommendations', raceId, params]` | `useRecommendations` | `GET /api/recommendations/{race_id}` | ユーザー操作時のみ |
| `['bets', ...]` | `useBetList` / `useBetSummary` / `useBetBreakdown` / `useBetTimeseries` | `GET /api/bets*` | 記録の追加・削除時に invalidate |
| `['jobs', jobId]` | `useJobStatus` | `GET /api/jobs/{job_id}` | 2 秒間隔でポーリング（終了状態で停止）|

### Zustand（`src/store/app.ts`）

| ストア | 保持する状態 |
|---|---|
| `useAppStore` | `sidebarOpen`（旧サイドバーで使用していた状態。ナビゲーションは Topbar に移行済み） |
| `useScraperStore` | `isRunning`（スクレイパー手動実行中のフラグ。ポーリング間隔の切り替えに使用）/ `trackedJobId`（JobProgressCard が追跡する取り込みジョブ） |
| `useTrainingStore` | `trackedJobId`（JobProgressCard が追跡する学習ジョブ） |

### フロント側 API クライアント（`src/lib/api.ts` + `src/lib/api-base.ts`）

- **HTTP ライブラリ**: `ky` 1.x
- **ベース URL 解決**: `src/lib/api-base.ts` の `getApiBaseUrl()` が `VITE_KEIBA_API_BASE_URL` 環境変数の値、またはデフォルトの `http://127.0.0.1:8765` を返す
- **lazy 初期化**: `api.ts` の ky インスタンスは最初の API 呼び出し時に初期化される

### テスト戦略

- `vi.mock('../lib/api')` で API モジュール全体を差し替える方式を採用する
- MSW + jsdom + ky の組み合わせが不安定だったため、MSW は使用しない
- フォームインタラクションのテストには `@testing-library/user-event` を使用する

---

## 拡張ポイント

| 拡張内容 | 設計上の配慮 |
|---|---|
| DL アンサンブル（TabNet / CatBoost 等との ensemble） | `ai/model/registry.py` の `ModelBundle` と `ai/inference/predict.py` の bundle-aware 推論が、呼び出し側からモデル実装の詳細を隠蔽する |
| Plackett-Luce モンテカルロによる複勝確率変換 | `ai/core/probabilities.py` の確率変換ロジックを差し替え可能な関数として分離 |
| 券種の追加 | 対応券種は `core/bet_types.py` に集約し、`ai/betting/strategy.py` と `combo_min_hit_prob`（買う下限）が同じ定義を参照する（現在、枠連は未対応で、UI の選択肢にも表示しない）|
| 週次自動取り込み・月次自動再学習 | `jobs/` の CLI（`ingest_range` 等）が冪等でレジューム可能なため、外部スケジューラ（cron / タスクスケジューラ）から定期実行するだけで自動化できる |
| データ可視化の高度化（オッズ動向チャート等） | Recharts コンポーネントを page 配下に追加するのみで対応可能 |

---
