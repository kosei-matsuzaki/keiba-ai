# 記録 — Set Transformer（Edge への移行前のモデル）

2026-12 まで使用していたニューラルネットワークの仕様と学習方法である。2026-12-25 に [Edge](../ai-model.md) へ完全に移行し、
画面と API からは除いた。学習・評価の CLI（`ai/training`、`ai/evaluation`、`features/`）は残している。
学習済みモデル（`data/models/<日時>-nn/`）は 2026-12-27 に削除したため、評価の CLI を使用するには再学習が必要である。
以下の本文は移行前の記述であり、画面、API、設定に関する説明は現在の実装には当てはまらない。

## Edge との比較

同じ期間（2024-10-28〜2026-12-13）の回収率を比較した。Set Transformer の値は 2026-12-17 に再計測した。
95% 区間は、Edge では開催日単位、Set Transformer ではレース単位のブートストラップで求めた。

| モデル | 買い方 | 複勝 | 単勝 |
|---|---|---|---|
| **Edge** | 期待値が基準以上の馬 | **1.162** [1.047–1.271] | **1.270** [1.078–1.480] |
| Set Transformer | 本命を毎レース購入 | 0.923 [0.897–0.949] | 0.904 [0.851–0.960] |
| 参考: 1 番人気 | 毎レース購入 | 0.855 | 0.788 |

## 2 モデルの役割分担

| 役割 | 設定 | 損失 | 用途 |
|---|---|---|---|
| **買い目を決める** | `model_runs.is_active` | 二段階（`plackett_luce` → `multi`） | どの馬・どの組を買うか |
| **確からしさを出す** | `settings.probability_model_path` | `plackett_luce`（`--pl-top-k 5`） | 複勝を買うかの判定、点数、連系の確率 |

**active の確率は、確率として機能していない。** 本命の `win_prob` と勝敗の相関は 0.073 で、市場の 0.354 を大きく下回る。
`multi` は回収率を直接最適化する損失で、順序は学習するが、スコアの大きさに確率としての意味を持たせる方向には
学習が進まないためである。そのため、確からしさは proper scoring rule で学習した別のモデルで算出する。

**確率モデルに馬を選ばせてはいけない。** 的中率は上がるが、人気馬に偏るため回収率が下がる（単勝 0.824 / 複勝 0.881）。
確率モデルが未設定でも動作し、その場合は複勝を全レースで買い、連系の確率は active から算出する。

## 推奨ベットルール

買い目は、オッズを取得できるものを、券種の優先度（単勝 → 複勝 → 連系）、的中確率の順に、
予算の範囲内で選ぶ（`ai/betting/strategy.py::assign_flat_stakes`）。

| 券種 | 買い条件 |
|---|---|
| **単勝** | **モデル 1 位の馬**を `odds_win > win_min_odds`（既定 1.1）のとき買う |
| **複勝** | **モデル 1 位の馬**を買う。確率モデルがあれば、3 着内率が `place_min_hit_prob`（既定 0.60）未満のレースは見送る |
| **連系** | 上位 3 頭から組み、**的中確率が `combo_min_hit_prob`（券種ごと）以上の買い目のみ**を確率の高い順に買う。点数の上限は無い |

- **賭け金**: 1 点 100 円で固定し、金額の差は点数で表す。単勝・複勝の点数は確信度から決まり（`base 5 × (確信度 / 基準)^2`）、
  連系の点数は下限を超えた買い目の数になる。予算は上限であり、使い切る目標ではない
- **確信度**: 確率モデルがその買い目に付けた的中確率である。active の確率は使用しない
- **枠連**: 予測しない。オッズと払戻は取得するが、買い目は生成しない
- **履歴の無いレース**: 初出走馬が 5 割以上のレースは除外せず、判断材料が少ないことを画面に表示する（`features/race_info.py`）。
  除外しても回収率は上がらない

これらの方針を決めた検証は [archive/2026-betting-rules.md](2026-betting-rules.md) を参照。

### EV を使用しない理由

**Set Transformer では、どの券種でも、EV（期待値）を買う/買わないの判定に使用しない。** 期待値で選ぶのは割安度モデルのみである。

EV は `確率 × オッズ` であるため、確率の大きさが正しくなければ意味を持たない。active の確率は勝敗と概ね無相関で、
EV の順は実質的に「オッズの高い順」になる。EV で選んでいたときの回収率は、本命を買う場合より低かった
（単勝 0.698 → 0.931、複勝 0.654 → 0.887。test 19 ヶ月・5,390 レース）。較正済みの確率を使用しても改善しなかった。

`min_ev` / `win_ev_threshold` は設定に存在しない。backtest の `LEGACY_WIN_EV_THRESHOLD` / `LEGACY_PLACE_EV_THRESHOLD` は、
旧ルールと比較する分析にのみ使用する。

## モデルの構造

モデルは **ability（馬の実力）** と **value（市場のオッズ）** を分離したアーキテクチャを採用している。馬個別の処理（`HorseEncoderWithEmb`、オッズを含まない）と馬同士の相互作用（Set Transformer）で ability を算出し、最後のスコア head でオッズを合成する。学習目的（損失）は `--loss` で切り替える。

```mermaid
flowchart TD
    HF[馬個別の特徴量<br/>例: 体重・連対率<br/>※オッズは含めない] --> HE
    HIST[過去走系列<br/>1 走ずつのトークン列] --> GRU[履歴エンコーダ<br/>GRU]
    GRU --> HE
    RF[レース全体の特徴量<br/>距離・コース・天候 等] --> BC[各馬にコピー]
    BC --> HE[HorseEncoderWithEmb<br/>カテゴリ埋め込み + 全結合]
    HE --> EMB[馬ごとの ability<br/>埋め込みベクトル 32 次元]
    EMB --> RM[RaceTransformerModel<br/>Set Transformer<br/>多層 TransformerEncoder]
    MASK[マスク<br/>有効馬 vs パディング] --> RM
    RM --> AB[attended ability]
    AB --> HEAD[スコア head<br/>LayerNorm ability ⊕ 標準化オッズ → MLP]
    ODDS[標準化オッズ<br/>odds_win・人気] --> HEAD
    HEAD --> S[スコア]
    S --> SM[内レース<br/>ソフトマックス /T] --> WP[単勝確率]
    S --> PLM[Plackett-Luce<br/>モンテカルロ]
    PLM --> PP[複勝確率]
    PLM --> CR[連系確率<br/>解析的 PL・外部校正なし]
```

| ブロック | 種類 | 役割 |
|---|---|---|
| 履歴エンコーダ | GRU | 各馬の過去走を「1 走ずつのトークン列」として時系列に要約する。集約スカラー（連対率など）では失われる「その日のレース内容ごとの情報」を保つ。過去走 0 件の馬は zero ベクトルとする。リーク防止のため、レース日より厳密に過去の情報のみを参照する |
| HorseEncoderWithEmb | カテゴリ埋め込み + 全結合 | 各馬を独立に **実力（ability）** として処理し、32 次元の埋め込みに変換する。カテゴリ特徴は `nn.Embedding` で変換し、レース全体の特徴は全馬にコピーして連結し、履歴 GRU の出力も連結する。**オッズ（市場予想）は入力に含めない** |
| RaceTransformerModel | 多層 TransformerEncoder + スコア head | 馬同士の相互作用を self-attention（GELU・pre-norm・FFN）で表現する。「16 頭立てで突出した強い馬がいるレース」と「8 頭立ての横一線レース」でスコアの解釈が変わる効果を反映する。スコア head は、ability を LayerNorm したものに **標準化済みオッズを連結** して MLP に入力する（ability→value 分離） |
| マスク | bool 行列 | 異なる頭数のレースを一つのバッチにまとめるため、最大頭数までゼロ埋めしたパディング部分を attention から除外する |

> **オッズの扱い**: `odds_win` / `popularity` は ability エンコーダではなくスコア head で使用する（馬の実力評価に市場予想を混合しない）。`KEIBA_EXCLUDE_ODDS_FEATURES=1` のときはオッズ次元が 0 となり、head は ability のみを入力に取る（オッズ未確定時の検証用）。`history_feat_dim` / `odds_feat_dim` は *次元* で、0 ならその入力は無い。旧 v1/v2 アーキテクチャと gated フラグ（`use_history` / `use_odds_head` / `arch_version`）は 2026-06 に全廃し、この構成が唯一の正規アーキテクチャである。

## 学習（既定は ROI 志向 = decision-focused）

PyTorch Lightning の `Trainer` で学習する。既定の損失は **`multi`** で、単複の賭けリターン `log_growth` と連系校正 `combo_nll` の加重和により、全馬券を 1 モデルで扱う本番用の目的関数である。モデル選択（early-stopping）も検証 ROI（`valid_tansho_roi`）で行う。これは「ランキング精度を上げても +EV の馬券に直結しない」という隔たりを埋めるためである。回収率は 1 番人気を買う場合を上回るが、1.0 には届かない（→ [ai-model.md「OOS 実測」](../ai-model.md#oos-実測)）。

`--loss` で切り替える。

| 損失 | 種別 | 概要 |
|---|---|---|
| `multi`（**既定・本番**） | 全馬券 | `log_growth`（単複の賭け）+ `combo_weight`·`combo_nll`（連系の校正）の加重和。**全馬券を 1 モデルで**扱う。`combo_nll` が ~10× 大きいため `--combo-weight` は既定 0.01、`--combo-bet-type` は既定 馬連（CUDA上では `all` は三連の解析計算で遅い） |
| `log_growth` | ROI志向（単勝） | 各レースを単勝ポートフォリオとみなし、`W = 1 + cash_fraction·(p_winner·odds_winner − 1)` の `−mean(log W)` を最小化する log-growth 損失。**実オッズ**を使用し、「賭けて資金が増えるか」を直接学習する。`cash_fraction`（0.25 固定）は**賭け金の Kelly ではなく、odds を勾配に残すための cash 項**で、1.0 にすると勾配が勝ち馬クロスエントロピーと完全に一致し、ROI 志向でなくなる（下記）|
| `combo_nll` | 校正（連系） | 当たり combo 確率の **NLL**（proper scoring rule）`−log P_PL(当たりcombo)`。連系の combo 確率を **NN 内部で校正**する（解析的 PL・微分可・払戻不要）。`--combo-bet-type all` で全連系を合算する |
| `flat_ev` | ROI志向（単勝・**デプロイ整合**） | **当時の**賭け方（EV 閾値超えに 1 点定額）を微分可能にしたもの。**その賭け方は既に廃止済み**のため、この損失は現在のデプロイとは整合しない。`gate_i = sigmoid((p_i·o_i − τ)/T)` を「買う/買わない」の連続化とみなし、1 レースの損益 `gate_winner·o_winner − Σ gate_i` の期待値を最大化する。定額配分には複利が無いため、**log-growth ではなく期待損益**を目的関数とする。`--flat-ev-threshold`（既定 1.1）/ `--flat-ev-temp`（既定 0.05）/ `--flat-ev-max-bets`（0=無制限）で調整する。**何も買わなければ損失は 0** となるため、単体では順位の学習が成り立たない。`plackett_luce` 事前学習からの fine-tune を前提とする |
| `plackett_luce` | 順位（事前学習用） | 着順の起こりやすさを直接モデル化する PL 尤度損失。**二段階学習の事前学習**に使用する（下記） |

実験用に `kelly_deploy`（デプロイ整合 Kelly）もあるが、A/B で本番 tansho ROI が log_growth を下回る（−0.06）と判明しているため、本番では採用していない（着順精度は高い。[archive/2026-betting-rules.md](2026-betting-rules.md)「実験ノブ」）。

> **Kelly は賭け金の決定からも評価からも廃止した**（2026-08-23。`backtest.py` は 1 点定額のみで、
> `kelly_bet_size` / `--bet-sizing` / `--bankroll` は存在しない）。ただし **`log_growth` の内部定数
> `cash_fraction`（旧 `kelly_fraction`）は Kelly ではない**。`W = 1 + c·(p·o − 1)` の `c` にあたり、
> `c=1` にすると勾配が勝ち馬クロスエントロピーと一致し、ROI 志向でなくなる。本来の意味での Kelly 係数は
> `kelly_deploy` の `kelly_fraction` のみである（実験用・本番非採用）。廃止の経緯と回帰テスト名は
> [archive/2026.md](2026.md) を参照。

**`--monitor`（モデル選択指標、すべて最大化）**

| 指標 | 概要 |
|---|---|
| `valid_tansho_roi`（**既定**） | 検証セットでの実オッズ top-1 単勝 ROI。賭けリターン損失と整合 |
| `valid_fukusho_roi` | 同・複勝 ROI |
| `valid_ndcg3` | 旧来のランキング指標（legacy） |

実オッズ `odds_win` は特徴量として標準化される一方、`log_growth` 損失と ROI の計測には **標準化前の生値**が必要なため、`odds_win_raw` を非特徴列として dataset/collate に渡している。`combo_nll`（連系校正）は払戻を必要とせず、当たり combo の着順のみから NLL を計算する。

### 推奨レシピ：二段階学習（PL 事前学習 → multi fine-tune）

**本番モデルは二段階で学習する。** まず `plackett_luce` で表現を学習し、その重みを `--init-from <model_dir>` で読み込んで `multi` に fine-tune する。これにより、ランキング能力を保ったまま単複の賭けリターンを最大化し、連系も校正できる。

コマンドは下記「学習 CLI」を正本とする（ここに書き写すと、引数の既定値を変えたときに片方のみ古くなる）。

> **学習時とバックテストで定義の異なる指標がある。** 複勝的中率は、0.503（予想 1 位が 3 着以内）と
> 0.885（上位 3 頭のうち 1 頭以上）で別の指標である。数値を示すときは必ず出所を書く。世代ごとの実測値と、
> 9 モデルの test 窓がそれぞれ異なり横並びで比較できない件は
> [archive/2026.md](2026.md) を参照。

> **推論時は `predict_race(..., session=...)` を必ず渡す。** `session=None` では履歴 GRU の
> 入力系列が zero になり、着順精度は大きく変わらないのに単勝回収率が 0.912 → 0.823 に低下する
> （順位ではなく確率の校正が損なわれる）。経緯は [archive/2026.md](2026.md) を参照。

> **ability-overlay に edge は無い**（最良 0.880 < 本番 0.912、CI [0.58, 1.20]）。odds を除くと
> スコアが概ね平坦になり、見かけ上の EV を大量に生むのみだった。実測値は [archive/2026.md](2026.md) を参照。

## 単勝確率・複勝確率・連系確率の算出方法

- **単勝確率**: スコアをレース内でソフトマックスする（`softmax(score / T)`）
- **複勝確率**: スコアの Plackett-Luce モンテカルロで求める（同じ `T` を使用する）
- **連系確率**: スコアの Plackett-Luce（解析 / モンテカルロ）で求める。`multi`/`combo_nll` で校正済みのため、外部 isotonic は不要

> **PL を使用せず組合せ単位で直接学習すると、当たり組合せの NLL は改善する**（馬連 −0.10 / 馬単 −0.11 / ワイド −0.06 / 三連複 −0.03、拡大窓の交差適合・6,000 レース）。ただし、**市場に劣る点は変わらず**、NN を再学習するたびに交差適合も再実行する運用が必要なため、採用していない。実験は `backend/scripts/combo_direct_vs_pl_production.py`、数値は [archive/2026.md](2026.md) を参照。

`T` は **勝ち馬の NLL 最小化**で決める（`TemperatureScaler.fit_calibration`）。単勝の softmax と
複勝の PL に**同じ T** を使用するため、「単勝は 100% なのに複勝は概ね一様」という矛盾が
構造的に起きない。旧実装は payback のグリッド探索で T を選んでいたため、`T_win=0.133` とグリッドの端の値が選ばれ、
本命の確率が 0.999999 になっていた（経緯は [archive/2026.md](2026.md)）。

## 特徴量カタログ

実装は `features/` 配下の各モジュールと `features/builder.py` の `FEATURE_COLUMNS` / `CATEGORICAL_FEATURES` に集約されている。NN ではレース全体に共通する列（`distance`, `surface`, `course`, `weather`, `track_condition`, `race_class`, `n_runners`）を「レース特徴量」として馬個別の列と分離して使用する。

合計 46 列。2026-06 の特徴量監査で、他列と相関 r≥0.94 の冗長列（`post_position_ratio` / `log_odds_win` / `odds_win_rank` / `odds_win_diff_from_favorite` / `jockey_recent_win_rate_vs_field`）は削除済み。**欠損値の扱い**: imputation は行わない。NN では、数値列はそのまま使用し（NaN→標準化後 0）、カテゴリ列はラベル符号化してから tensor 化する。

### レース・馬番

| カラム名 | モジュール | 内容 |
|---|---|---|
| `distance` | `features/extractors/course.py` | 距離 (m) |
| `n_runners` | `features/extractors/course.py` | 出走頭数 |
| `post_position` | `features/extractors/course.py` | 馬番 |
| `age` | `features/extractors/course.py` | 馬齢 |
| `horse_weight` | `features/extractors/course.py` | 馬体重 (kg) |
| `horse_weight_diff` | `features/extractors/course.py` | 馬体重増減 |

### オッズ・市場

| カラム名 | モジュール | 内容 |
|---|---|---|
| `odds_win` | `features/extractors/odds.py` | 単勝オッズ |
| `popularity` | `features/extractors/odds.py` | 人気順位 |

### 馬の過去成績

| カラム名 | モジュール | 内容 |
|---|---|---|
| `recent_avg_finish` | `features/extractors/horse_history.py` | 直近 5 走の平均着順 |
| `recent_n_starts` | `features/extractors/horse_history.py` | 総出走回数 |
| `starts_same_distance` | `features/extractors/horse_history.py` | 同距離での出走回数 |
| `starts_same_course` | `features/extractors/horse_history.py` | 同競馬場での出走回数 |
| `recent_avg_agari_3f` | `features/extractors/horse_history.py` | 直近 5 走の上がり 3F 平均 |
| `days_since_last_race` | `features/extractors/horse_history.py` | 前走からの経過日数 |
| `wins_same_course` | `features/extractors/horse_history.py` | 同競馬場での勝利数 |
| `recent_finish_1` / `_2` / `_3` | `features/extractors/horse_history.py` | 1〜3 走前の着順 |
| `recent_avg_class_weight` | `features/extractors/horse_history.py` | クラス重み付き直近成績 |
| `high_class_starts` | `features/extractors/horse_history.py` | 上位クラスでの出走回数 |
| `high_class_places` | `features/extractors/horse_history.py` | 上位クラスでの 3 着以内回数 |
| `recent_avg_margin` | `features/extractors/horse_history.py` | 直近 5 走の着差（秒）の平均 |
| `recent_avg_finish_time_norm` | `features/extractors/horse_history.py` | 直近 5 走の走破タイム / 距離 の平均 |
| `recent_best_margin_in_top3` | `features/extractors/horse_history.py` | 直近 3 着以内に入ったときの最良着差 |
| `recent_avg_position_change` | `features/extractors/horse_history.py` | 通過順 → 着順の差の平均（末脚指標） |
| `recent_passing_volatility` | `features/extractors/horse_history.py` | 通過順位の標準偏差 |
| `recent_early_position_ratio` | `features/extractors/horse_history.py` | 平均（第 1 コーナー位置 / 頭数）。低 = 逃げ・先行、高 = 追い込み（脚質指標） |
| `recent_late_position_ratio` | `features/extractors/horse_history.py` | 平均（最終コーナー位置 / 頭数）。勝負所での位置取り |
| `recent_best_agari_3f` | `features/extractors/horse_history.py` | 直近の最速上がり 3F（瞬発力のピーク） |
| `class_change` | `features/builder.py`（horse_history の raw 値から算出） | 今走 class weight − 前走（昇級 + / 降級 −） |
| `weight_carried_diff` | `features/builder.py`（horse_history の raw 値から算出） | 今走 斤量 − 前走 斤量 |

### 騎手・調教師

| カラム名 | モジュール | 内容 |
|---|---|---|
| `jockey_recent_win_rate` | `features/extractors/jockey.py` | 直近 30 日の騎手勝率 |
| `jockey_recent_place_rate` | `features/extractors/jockey.py` | 直近 30 日の騎手複勝率 |
| `jockey_course_place_rate` | `features/extractors/jockey.py` | 同競馬場での騎手複勝率 |
| `trainer_course_place_rate` | `features/extractors/trainer.py` | 同競馬場での調教師複勝率 |

### カテゴリ特徴量

| カラム名 | モジュール | 内容 |
|---|---|---|
| `surface` | `features/extractors/course.py` | 馬場種別（芝 / ダ） |
| `course` | `features/extractors/course.py` | 競馬場名 |
| `weather` | `features/extractors/course.py` | 天候 |
| `track_condition` | `features/extractors/course.py` | 馬場状態 |
| `race_class` | `features/extractors/course.py` | レースクラス |
| `sex` | `features/extractors/course.py` | 性別 |

### 同レース内 相対特徴量

レース内の他馬との相対値を計算した列（`features/extractors/relative_features.py`）。

| カラム名 | 内容 |
|---|---|
| `horse_weight_pct` | 馬体重の percentile |
| `weight_carried_pct` | 斤量の percentile |
| `course_place_rate_vs_field` | 同コース複勝率 − レース平均 |

### 血統

| カラム名 | モジュール | 内容 |
|---|---|---|
| `sire_progeny_win_rate` | `features/extractors/pedigree.py` | 父の産駒勝率 |
| `dam_progeny_win_rate` | `features/extractors/pedigree.py` | 母の産駒勝率 |

> 父系・母系の **ID** 自体（`sire_id` / `dam_sire_id`）は、ユニーク値が数万に及ぶ高基数カテゴリで過学習の原因になりやすいため、学習特徴量には含めない方針である（`HIGH_CARDINALITY_ID_FEATURES` 定数とリグレッションテストで混入を防止）。代わりに集約値（産駒勝率）を使用する。

### リーク防止の実装保証

すべての特徴量関数は `before_date` を必須引数として受け取り、SQL の where 句で `Race.date < before_date.isoformat()` による行レベルフィルタを適用する。時系列 shift による事後計算は行わず、DB クエリの段階で保証する。

## 評価

### 時系列分割（リーク防止）

実装は `ai/core/splits.py` の `time_split`。

```text
基準日（train_end 引数 or データ最終日）
├── テスト開始: 基準日 - test_months（既定 6 ヶ月）
├── 検証開始:   テスト開始 - valid_months（既定 12 ヶ月）
│
├── 学習データ: [min_date, 検証開始)
├── 検証データ: [検証開始, テスト開始)  ← 早期停止・指標評価
└── テストデータ: [テスト開始, **フレームの最後**]  ← ホールドアウト、最終評価のみ
```

> **`--train-end` は「学習の終了日」ではない。** 基準日であり、実際に学習が終わるのは
> **`基準日 - test_months - valid_months`** である。`--train-end 2024-04-28 --valid-months 6
> --test-months 19` と指定すると、学習は 2022-03-27 で打ち切られる（2 年分を失う）。
> D まで学習する場合は、`--train-end` に **D + valid_months + test_months** を指定する。
> 例: active（学習 〜2024-04-28 / valid 6ヶ月 / test 6ヶ月）は `--train-end 2025-04-30`。
>
> **テストデータに上限は無い。** `test = frame[date >= テスト開始]` のため、フレームに
> 含まれる限り何年分でもテストに入る。異なる `--train-end` で学習したモデルの
> `test_*` 指標は**対象期間が異なるため、直接比較できない**。比較するときは
> 同じ窓で再計測すること（`backend/scripts/strategy_signal_dump.py --model <dir>`）。

### 評価指標

| 指標 | 内容 |
|---|---|
| NDCG@1 | 1 着予想の精度 |
| NDCG@3 | 上位 3 着予想の精度（メイン指標） |
| Top-1 ヒット率 | モデル 1 位予想が実際に 1 着になった割合 |
| 複勝的中率 | モデル上位 3 頭のうち 1 頭以上が実際に 3 着以内に入った割合 |
| 単勝 回収率（`payback_win`） | **モデル 1 位**に 1 点定額（`--win-bet-rule top1` が既定、オッズ下限 `win_min_odds`）での `払戻金合計 / 賭け金合計`。**1.00 が損益分岐点** |
| 複勝 回収率（`payback_place`） | **モデル上位 `--place-top-k` 頭**（既定 1）に 1 点定額での回収率 |

> **回収率の定義**: 日本競馬の慣習に合わせて「総払戻 / 総投資」で表す。1.00 が損益分岐、1.10 = 10% プラス、0.80 = 20% マイナス。

### ベースライン比較（`--baseline favorite`）

各レースで `odds_win` が最低の馬（1 番人気）に単勝・複勝を常に賭ける単純な戦略と比較する。`delta = model − baseline` が正であれば、モデルがベースラインを上回っている。

### ラベル設計（NDCG 評価用 relevance）

| 着順 | relevance ラベル |
|---|---|
| 1 着 | 4 |
| 2 着 | 3 |
| 3 着 | 2 |
| 4〜5 着 | 1 |
| 6 着以下 / 競走中止 | 0 |

実装は `ai/core/labels.py` の `assign_relevance`。**学習損失は生の着順 (1, 2, 3, ...) を直接使用し**、この relevance は NDCG 評価指標の計算にのみ使用する。

### 前進検証

Set Transformer の分割は単一のみで、前進検証の機能は無い。1 fold の学習に 29 分かかり（特徴量構築の約 60 分は
`train_nn(prebuilt_frame=...)` で 1 回に省ける）、CPU 環境では年ごとの検証に時間がかかるためである。
一段目の出力から二段目のモデルを学習するときは、fold ごとに未学習の区間のみを予測した出力を使用する。

## 学習 CLI

```bash
# 既定（ROI志向: multi 損失 + valid_tansho_roi 監視、CPU）
uv run python -m ai.training.train_nn

# 推奨：二段階（PL 事前学習 → multi fine-tune）
uv run python -m ai.training.train_nn --loss plackett_luce --monitor valid_ndcg3   # 1)
uv run python -m ai.training.train_nn --loss multi --combo-weight 0.01 --monitor valid_tansho_roi \
    --init-from data/models/<上で保存されたPLモデル> --learning-rate 1e-4 --max-epochs 30  # 2)

# 連系の校正（外部 combo_calibrators を撤廃）: combo_nll で全連系を NN 内部校正
uv run python -m ai.training.train_nn --loss combo_nll --combo-bet-type all

# 隠れ層・埋め込み次元・ヘッド数の調整
uv run python -m ai.training.train_nn \
    --hidden-dim 128 --embed-dim 64 --n-heads 8

# 学習エポック・バッチサイズ・学習率
uv run python -m ai.training.train_nn \
    --max-epochs 50 --batch-size 64 --learning-rate 5e-4

# GPU
uv run python -m ai.training.train_nn --device cuda
```

### 評価 CLI

```bash
# 学習済みモデルをバックテスト評価する
uv run python -m ai.evaluation.backtest --model data/models/20260101T120000-nn

# 1 番人気常時投票ベースラインと比較する
uv run python -m ai.evaluation.backtest --model data/models/... --baseline favorite

# 評価結果を model_runs.metrics_json にマージ保存する
uv run python -m ai.evaluation.backtest --model data/models/... --persist
```

既定の単勝ルール（`--win-bet-rule top1`）が使用する `--win-min-odds`（未指定なら settings.json の `win_min_odds`・既定 1.1）は
**オッズの下限**で、EV 閾値ではない。metrics にも `win_min_odds` として記録される。

backtest は回収率と併せて、**`log_loss` / `market_log_loss`**（本命についての二値 NLL と、
同じレース集合で市場の 1/オッズ から求めた同じ指標）と **評価窓 `eval_start` / `eval_end`** を記録する。
確率の質はこれらの指標で確認する。実測では active（`multi`）の 0.574 に対し市場は 0.483 で、
**回収率では上回っていても、確率としては市場に劣っている**。確率が必要な用途に別モデルを
用意しているのはこのためである。

学習完了後、モデルは `data/models/<YYYYMMDDTHHMMSS>-nn/` に自動保存され、`model_runs` テーブルに `is_active=0` で登録される（アクティブ化は `registry.set_active_by_id` / 管理画面）。

## 再学習の手順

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
  [学習 CLI](#学習-cli) とする
- **学習の直後に、必ず `--persist` を付けて評価する。** 学習時に保存される指標は、対象のレースも定義もアプリの画面と異なる。
  `--persist` は、アプリと同じ買い方で計測した値に置き換える
- 評価の期間は、省略するとモデルが学習に使用していない期間になる。学習期間と重なる期間を指定した場合、`--persist` は保存しない
- 評価と切り替えは、Model 画面のモデル一覧の「⋯」メニューからも実行できる。5,000 レースの評価に 10 分前後かかる
- 回収率は再計測するたびに変わる。現在の値は [ai-model.md「OOS 実測」](../ai-model.md#oos-実測)を参照する

### モデルの保存先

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

## 今後の課題

**再学習。** 学習は 2024-04-28 までで、以降の約 7,400 レースが未使用である。CPU 環境では全期間の 1 エポックに約 14 分かかる。

試して採用しなかった改善（特徴量、損失、オッズの入力方法、レース選別、券種ごとの専用目的）は
[archive/2026.md](2026.md) と [archive/2026-betting-rules.md](2026-betting-rules.md) に記録している。
**同じ仮説を検証する前に確認する。**
