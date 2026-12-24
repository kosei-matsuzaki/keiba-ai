# docs — KEIBA AI

作品としての説明（概要・見どころ・技術解説）は、リポジトリ直下の [README.md](../README.md) にあります。
直下の README のうち `<!-- portfolio:begin -->` から `<!-- portfolio:end -->` までは、ポートフォリオサイト
（`portfolio-site/src/data/projects.ts`）から生成しているため、直接編集しないでください。

**回収率の正本は [ai-model.md](ai-model.md) の「OOS 実測」です。** 回収率は再計測するたびに窓
（期間・レース数）とともに変わるため、95% 区間つきの数値は「OOS 実測」を参照してください。直下の README にも
同じ値を記載していますが、ポートフォリオサイトから生成したものです。正本と食い違う場合は、
README ではなくポートフォリオサイト側を修正してください。

以下は開発者向けの案内です。

| ファイル | 内容 | いつ読むか |
| --- | --- | --- |
| [spec.md](spec.md) | 技術仕様（技術スタック・ディレクトリ構成・DB スキーマ・API エンドポイント・開発ビルド手順） | API を追加する前 / スキーマを変更する前 |
| [design.md](design.md) | 設計方針（非機能要件・アーキテクチャ図・AI モジュール責務分離・UI 画面構成・状態管理・拡張ポイント） | 画面や層をまたぐ変更を加える前 |
| [ui-style.md](ui-style.md) | デザインルール（方向・色の 3 層・トークン・字の尺度・余白・角丸・状態・部品の形） | 画面を追加・修正する前。画面には、ここに記載した値のみを使用する |
| [data-pipeline.md](data-pipeline.md) | スクレイピング・取り込み仕様（対象 URL・レート制御・robots.txt 遵守・HTML キャッシュ・増分取得・失敗時のレジューム・法的配慮） | スクレイパーを変更する前。レート制御と robots.txt の項目は必ず読む |
| [ai-model.md](ai-model.md) | 割安度モデルの仕組みと回収率の実測（市場の見立て・AI の見立て・買う条件・弱点・今後の課題） | モデルの考え方を知りたいとき / 割安度モデルを変更する前 |
| [set-transformer.md](set-transformer.md) | これまでのモデル（NN）の仕様（構造・損失・特徴量・買い方・学習と評価の CLI） | 連系の買い目、賭けルールの設定、NN の学習を変更する前 |
| [operations.md](operations.md) | 運用（セットアップ・データ取り込み・再学習サイクル・モデル世代管理・バックアップ・トラブルシューティング） | 起動・運用するとき / 不具合が発生したとき |
| [archive/](archive/README.md) | 記録（打ち切った系統・過去の設計メモ）。[2026.md](archive/2026.md)、[2026-betting-rules.md](archive/2026-betting-rules.md)、[2026-edge-validation.md](archive/2026-edge-validation.md)、[design-review-2026-08-23.md](archive/design-review-2026-08-23.md) | 現在の仕様や設計になった理由を調べるとき。**現在の仕様としては読まない** |
| [explainer/](explainer/README.md) | モデルの計算過程を manim で可視化した解説動画とそのソース。書き出し手順も記載している | 人に説明するとき / 動画を再度書き出すとき |
| `images/` | 画面キャプチャ。直下の README とポートフォリオサイトの両方から参照している | 画面を再撮影したとき |

## 起動方法

`bash scripts/dev.sh` で FastAPI (:8765) と Vite (:5173) が起動します。
前提ツール、初回の手順、問題が発生したときの対処は [operations.md](operations.md) を参照してください。

## アーキテクチャサマリ

ブラウザ（Vite :5173）→ FastAPI（uvicorn :8765）→ スクレイパー / AI 推論 / SQLite。
外部へのネットワーク通信を行うのはスクレイパーのみです。図と層の依存方向は、
[design.md](design.md) の「アーキテクチャ図」と「依存方向」が正本です。

## 重要な制約

個人研究限定・商用利用禁止・レート制御（最低 3 秒 + ジッター）・robots.txt の fail-closed・
即時停止の 3 経路・規約変更時の対応は、[data-pipeline.md](data-pipeline.md) の「法的・倫理的配慮」が
正本です。スクレイパーを変更する前に必ず読んでください。
