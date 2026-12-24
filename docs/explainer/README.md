# 解説動画 (manim)

モデルの計算過程を 3Blue1Brown 風に可視化した動画と、その manim ソースを収録している。
コードとビルド生成物であり、文章のドキュメントとは性質が異なるため、`docs/` 直下とは
分けて管理している。

| ファイル | 中身 |
| --- | --- |
| [model-explainer.py](model-explainer.py) | manim のシーン定義 (`ModelMath`)。8 幕の内容は同クラスの docstring に記載している |
| `model-explainer.mp4` | `ModelMath` を 1080p30 で書き出した動画 (12 MB・2分34秒)。リポジトリ直下の [README.md](../../README.md) からリンクしている |

ポスター画像は `docs/images/model-explainer-poster.png` で、書き出した動画の能力エンコーダの
場面から 1 フレームを抜き出したものである。

## 書き出し

外部ファイルを読み込まないため、どのディレクトリからでも実行できる。

```bash
manim -ql docs/explainer/model-explainer.py ModelMath                      # プレビュー
manim -r 1920,1080 --fps 30 docs/explainer/model-explainer.py ModelMath    # 1080p30 本番
```

書き出しには `manim` とその依存パッケージに加えて **LaTeX** が必要である。数式だけでなく、
字幕とラベルもすべて LaTeX で組版している (`jt()`)。そのため、LaTeX が無い環境では
1 フレームも書き出せず、`latex failed but did not produce a log file` というエラーで停止する。
`[nn]` extra (torch / lightning) は必要ない。

**manim の `Text` (Pango) は使用しない。** 一つの文の中で単語ごとに serif と等幅の書体が
混在し、字間もそろわないためである
([manim#2844](https://github.com/ManimCommunity/manim/issues/2844))。LaTeX の特殊文字は
`jt()` がエスケープするため、呼び出し側は通常の文字列をそのまま渡してよい。
バッククォートで囲んだ部分 (`` `odds_win` ``) のみ等幅になる。

シーンを変更したら、本番の書き出しの前に、プレビューの動画で内容が枠に収まっているかを
確認する。各幕はすべての要素を配置したあとに `fit()` で一つの枠に収める設計になっている。
そのため、要素を追加すると**エラーにならずに全体が縮小される**。

```bash
ffmpeg -i media/videos/model-explainer/480p15/ModelMath.mp4 -vf 'fps=1/3,scale=640:-1' /tmp/f/%03d.png
ffmpeg -start_number 1 -i /tmp/f/%03d.png -vf tile=4x6 -frames:v 1 /tmp/sheet.png
```

動画を短縮するときは、`--dry_run` で幕ごとの秒数を計測してから、削る箇所を決める。
秒数は各幕が終わるたびに `[timing]` の行に出力される。勘で削ると、仕組みの説明が先に
削られてしまう。実際に時間を占めていたのは説明ではなく、同じ図を 1 頭ずつ・1 ステップずつ
再生する部分だった。

```bash
manim -ql --dry_run docs/explainer/model-explainer.py ModelMath 2>&1 | tr '\r' '\n' | grep timing
```
