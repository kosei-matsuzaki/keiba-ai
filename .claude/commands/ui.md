---
description: 画面のデザインをそろえる。デザイン体系を選び、全ページを見て問題を探し、docs/design.md とデザイントークンにまとめてから直す
argument-hint: "[ページのパスかルート] [--check]"
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, AskUserQuestion, Agent, WebFetch
---

このプロジェクトの画面のデザインを、1 つの決まりにそろえる。5 工程に分け、順番を守る。

| 工程 | すること | 書き換えるもの |
|---|---|---|
| 体系を選ぶ | プロジェクトの位置づけと既存の UI から、借りるデザイン体系を決める | なし |
| 点検する | 全ページを複数の幅で撮って見て、余白・位置・文字・階層などの問題を挙げる | なし |
| 決まりを書く | フォント・配色・余白・角丸・影・グリッド・動き・レスポンシブの決まりを `design.md` に書く | `design.md` |
| トークンにする | 決まりの値をデザイントークンにし、CSS 変数や Tailwind の設定に入れる | トークンの定義 |
| 直す | 部品に直接書いた値をトークンに置き換え、点検で挙げた問題を直す | 部品とページ |

決まりより先に部品を直すと、ページごとに違う値で直すことになる。トークンより先に部品を直すと、同じ値を何か所にも書くことになる。

各体系の数値と決まり、動きのライブラリの使い分けは `.claude/ui-systems.md` にまとめてある。最初に読む。
無ければ止まらずに進めるが、報告の最後に `/claude-keeper:setup` で置き直すよう書く。

## 0. 引数を読む

- `$ARGUMENTS` にページのパスかルート(`/settings`、`src/app/dashboard/`)があれば、点検と直しをそのページに絞る。
  決まりとトークンはプロジェクト全体のものなので、絞っても全体を見て決める
- 空なら全ページを対象にする
- `--check` が付いていたら、1〜3 節だけを行い、問題の一覧を報告して終える。ファイルは書き換えない

## 1. プロジェクトを読む

読むもの:

- `README.md`、`CLAUDE.md`、`package.json`(依存と scripts)
- 既にある決まり: `docs/design.md`、`design.md`、`DESIGN.md`、`docs/**/design*.md`。見つかったものを `design.md` として扱う
- スタイルの置き場所。次のどれかを探す
  - Tailwind: v3 は `tailwind.config.*` の `theme`、v4 は CSS の `@theme`
  - CSS 変数: `:root` に `--` で始まる変数を並べた CSS
  - Sass・Less の変数、CSS Modules
  - CSS-in-JS とテーマ: styled-components・Emotion の `ThemeProvider`、MUI の `createTheme`、antd の `ConfigProvider` の `theme`、
    Fluent UI・Chakra・Mantine のテーマ
  - トークンの定義ファイル: `tokens.json`、`*.tokens.json`、Style Dictionary の設定
- UI ライブラリ(MUI、antd、Fluent UI、Carbon、Atlaskit、shadcn/ui、Radix など)と、動きのライブラリ(motion、number-flow、dnd-kit など)
- ページの一覧。ルーティングから集める
  - ファイルで決まるルーティング: `app/`、`pages/`、`src/routes/`、`src/pages/`
  - 設定で決まるルーティング: React Router、Vue Router、Angular の routes の定義
  - それ以外: `*.html`
  - `[id]` や `:id` のような動的なルートは、シードやテストのデータから値を 1 つ選ぶ。選べなければ 3 節の前に聞く
  - ログインが要るページは、ログインの方法を 3 節の前に聞く。分からなければそのページを外し、報告に書く

ページが 30 を超えるときは、件数と一覧を示し、全部を見るか、レイアウトの型ごとに代表を選ぶかを聞く。

## 2. デザイン体系を選ぶ

`.claude/ui-systems.md` の「選び方の目安」と、1 節で読んだことから選ぶ。見るものは 3 つ。

1. 使っている UI ライブラリ。あれば、その体系を第一の候補にする
2. プロジェクトの位置づけ。誰が何のために使う画面か(業務の管理画面、消費者向けのアプリ、Apple や Microsoft の製品に寄せるもの、など)
3. 既存の値。CSS とテーマで多く使われている余白の値が 4 の倍数か 8 の倍数か、ブレークポイントの値はいくつか

`design.md` に体系が書いてあれば、それを残す。変えたほうがよい理由が見つかったときだけ、変える案を出す。

AskUserQuestion で 1 問だけ聞く。候補は 2〜3 個で、勧めるものを最初に置き「(Recommended)」を付ける。
各候補の説明に、選ぶ理由と、既存の UI をどれくらい直すことになるかを 1 行で書く。

体系の部品を新しく入れることはしない。借りるのはスケール、ブレークポイント、レイアウトの型、決まりだけ。
`ui-systems.md` に「載っていない」と書いた項目は、その体系の別のページを WebFetch で読むか、既存の値から決める。

## 3. 点検する

### 撮る

開発サーバーを `package.json` の scripts(`dev`、`start`、`preview` など)で起動する。起動したサーバーは、終わったら自分で止める。
ページを撮る道具は、次の順に使えるものを選ぶ。

1. 使えるブラウザ操作のツール(Playwright の MCP、Claude in Chrome、組み込みのブラウザなど)
2. プロジェクトに入っている `playwright` か `@playwright/test`
3. どちらも無ければ、作業用の一時ディレクトリに playwright を入れる。プロジェクトの `package.json` には足さない

```bash
cd <一時ディレクトリ> && npm init -y >/dev/null && npm i playwright && npx playwright install chromium
```

撮る幅は 3 つ以上。選んだ体系のブレークポイントから、狭い幅・中くらいの幅・広い幅を 1 つずつ選ぶ
(体系に無ければ 375px、768px、1280px)。各ページを全体の高さで撮る。

撮るのと一緒に、表示されている要素の計算済みのスタイルを集める。値の種類が多すぎる所を、数で示すためだ。
道具が 3 のときは、次のスクリプトを一時ディレクトリに置いて使う。

```js
// shot.mjs: node shot.mjs <ベースURL> <出力先> <パス>...   幅は WIDTHS=375,768,1280 で変える
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const [base, out, ...paths] = process.argv.slice(2);
const widths = (process.env.WIDTHS ?? '375,768,1280').split(',').map(Number);
const keys = ['font-size', 'line-height', 'font-weight', 'font-family', 'color', 'background-color',
  'margin-top', 'margin-bottom', 'padding-top', 'padding-left', 'gap', 'border-radius', 'box-shadow',
  'transition-duration', 'transition-timing-function', 'animation-duration'];
const browser = await chromium.launch();
const stats = {};
for (const p of paths) for (const w of widths) {
  const page = await browser.newPage({ viewport: { width: w, height: 900 } });
  await page.goto(new URL(p, base).href, { waitUntil: 'networkidle' });
  const name = `${p.replace(/[^\w-]+/g, '_').replace(/^_|_$/g, '') || 'root'}@${w}`;
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  stats[name] = await page.evaluate((keys) => {
    const count = {};
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      for (const k of keys) {
        const v = cs.getPropertyValue(k);
        if (!v || ['0px', '0s', 'none', 'normal', 'auto'].includes(v)) continue;
        (count[k] ??= {})[v] = (count[k][v] ?? 0) + 1;
      }
    }
    const small = [...document.querySelectorAll('button, a, input, select, textarea, [role="button"]')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.width < 44 || r.height < 44); })
      .map((e) => e.outerHTML.slice(0, 80));
    return { count, overflowX: document.documentElement.scrollWidth > innerWidth, smallTargets: small };
  }, keys);
  await page.close();
}
await browser.close();
writeFileSync(`${out}/stats.json`, JSON.stringify(stats, null, 2));
```

撮った画像と `stats.json` は作業用の一時ディレクトリに置く。プロジェクトの中に置かない。
動きは静止画では見えないので、動きのある部品はコードで見る(`transition`、`animation`、`@keyframes`、動きのライブラリの呼び出し)。
`prefers-reduced-motion` を見ているかは、ブラウザの設定を reduce にしてもう一度開いて確かめる(Playwright なら `reducedMotion: 'reduce'`)。

### 見る

撮った画像は 1 枚ずつ Read で開いて見る。数だけで決めない。見るのは次の点。

| 観点 | 問題の例 |
|---|---|
| 余白 | スケールに無い値。同じ種類のまとまりなのに間隔が違う。関係の薄い要素が近く、関係の深い要素が遠い。ページ全体が詰まっている |
| 位置 | 左端や上端がそろっていない。同じ列の中で中央そろえと左そろえが混ざる。文字がパディングの上に乗っている |
| 文字 | サイズ・太さ・行の高さの種類が多すぎる。見出しの段の差が見分けられない。本文の 1 行が長すぎる(目安は全角で 40 字前後) |
| 階層 | いちばん大事な要素や主な操作が目立たない。同じ強さの要素が並びすぎて、どこから読むか分からない |
| 配色 | 同じ役割の色が何色もある。文字と背景のコントラストが WCAG の AA(本文 4.5:1、大きい文字と UI の部品 3:1)に届かない |
| 角丸と影 | 値の種類が多い。同じ高さにある部品で影の強さが違う |
| 操作の領域 | タップできる要素が 44 × 44 より小さい(Android 向けなら 48 × 48) |
| レスポンシブ | 狭い幅で横にはみ出す、重なる、切れる。ブレークポイントの間の幅で崩れる。狭い幅で大事な操作が隠れる |
| 動き | 時間とイージングの種類が多い。同じ種類の動き(開く、閉じる、出る)が部品ごとに違う。業務の画面に飾りの動きがある。`prefers-reduced-motion` を見ていない |

`stats.json` は見る所の手がかりに使う。値の種類が多い項目、`overflowX` が true の幅、`smallTargets` に出た要素から見る。
`smallTargets` には文の中のリンクも出るので、1 つずつ確かめる。

問題は 1 件ずつ、「ページ | 幅 | 場所 | 問題 | 当たる決まり」の形で控える。場所はセレクタか `ファイル:行` で書く。
同じ原因の問題(同じ部品の余白など)は 1 件にまとめ、出ているページを並べる。

`--check` のときは、ここで問題の一覧と選んだ体系を報告して終える。

## 4. 決まりを書く

`design.md` を書く。1 節で見つけたものがあればそれを直し、無ければ `docs/design.md` を作る(`docs/` が無ければ作る)。
既にある `design.md` の決まりは、コードと合っているものは残す。合わないものは、どちらに合わせるかを 7 節の報告の前に聞く。

値は、既存の UI でいちばん多く使われている値を、選んだ体系のスケールに寄せて決める。
新しい見た目を作るのではなく、今の見た目のばらつきを減らす。直す量が少ないほうの値を選ぶ。

書く節と中身:

| 節 | 書くこと |
|---|---|
| 位置づけ | 誰が何のために使う画面か。選んだ体系と、選んだ理由。体系から借りたものと借りなかったもの |
| トークン | トークンを定義したファイルの場所、名前の付け方、部品からの使い方。部品に値を直接書かないこと |
| 配色 | 役割ごとの色(背景、面、文字の主と副、枠線、主な操作、成功・警告・危険)。ダークモードがあれば両方の値。コントラストの基準 |
| フォント | 書体、サイズの段と役割(見出しの段、本文、補足)、行の高さ、太さ |
| 余白 | 基本単位、スケール、小・中・大の使い分け(どの部品のどこに使うか) |
| グリッドとレイアウト | ブレークポイント、列の数、ガター、マージン、本文の最大幅。使うレイアウトの型(一覧と詳細、補助のペインなど) |
| 角丸 | 段と、どの部品に使うか |
| 影 | 高さの段と、どの部品に使うか |
| 動き | 時間の段(短い・中くらい・長い)、イージングの `cubic-bezier()` の値、動きの種類ごとの使い分け(開く、閉じる、出る、移る)、使うライブラリと使う場面、`prefers-reduced-motion` のときの扱い |
| レスポンシブ | ブレークポイントごとに何を変えるか(並べ替え、大きさ、列の数、見せる量、組み替え) |
| 操作の領域 | タップできる要素の最小の大きさ |
| 例外 | トークンを使わずに値を書いてよい所(`1px` の枠線、`50%` のような割合、外部のライブラリに渡す値など) |

各節には、値の表と、使い分けを 1〜3 行で書く。体系から借りた値には体系の名前を添える。
動きのライブラリは `ui-systems.md` の「動きのライブラリ」の使い分けに沿って決める。既に入っているものを優先し、
新しく入れるのは CSS だけでは作れない動きに限る。

書いたら、主な値(体系、余白の基本単位、ブレークポイント、色の役割の数、文字の段の数)と、
直すことになる部品やページの数を示し、AskUserQuestion で次へ進んでよいか聞く。
選択肢は「この決まりで進める (Recommended)」「決まりを直してから進める」。直すと答えたら、何を直すかを聞いて `design.md` を直し、もう一度聞く。
新しく入れたいライブラリがあるときは、同じ問いの説明に名前と理由を書く。進めると答えたら入れてよい。

## 5. トークンにする

`design.md` の値を、1 か所で定義したトークンにする。**定義は 1 か所だけにする**。同じ値を 2 か所に書かない。

| 今のスタイルの置き場所 | トークンの置き場所 |
|---|---|
| トークンの定義ファイルが既にある | そのファイルに足す。2 つ目を作らない |
| Tailwind v4 | CSS の `@theme` に書く。CSS 変数としても使える |
| Tailwind v3 | CSS 変数を `:root` に書き、`tailwind.config.*` の `theme.extend` から `var(--...)` で参照する |
| CSS・Sass・CSS Modules | 1 つの CSS(例: `src/styles/tokens.css`)の `:root` に CSS 変数で書き、全体の入口で読み込む。Sass の変数は CSS 変数を参照させる |
| CSS-in-JS や UI ライブラリのテーマ | ライブラリのテーマ(`createTheme`、`ConfigProvider` の `theme` など)に書く。テーマの外で使う値は、テーマから CSS 変数を出して使う |

- トークンは 2 段にする。生の値の段(`--color-blue-600`、`--space-4`)と、役割の段(`--color-text-primary`、`--space-inset-md`)。
  部品は役割の段だけを使う。ダークモードは役割の段の値を切り替えて実現する
- 名前は選んだ体系の名前の付け方に寄せる。UI ライブラリのテーマに書くときは、ライブラリのキー名に合わせる
- 動きの時間とイージングもトークンにする(`--duration-fast`、`--ease-standard: cubic-bezier(...)`)。
  JS の動き(motion など)で同じ値が要るときは、同じ定義から読む。イージングの 4 つの数は JS 側に書き写さず、
  1 か所に置いた数を CSS と JS の両方に渡す(JS で曲線の関数が要るなら bezier-easing を使う)
- `prefers-reduced-motion: reduce` のときは、時間のトークンを 0 か短い値に切り替える。JS の動きもその値を読む
- Tailwind の既定のスケール(`p-4` など)を消して置き換えるのは、使っている所をすべて書き換えるときだけ。
  消すと、書き換えていないクラスが効かなくなる
- 4 節で決めたもののほかは、新しい依存を入れない。Style Dictionary のような変換の道具は、既に使っているときだけ使う

## 6. 直す

点検で挙げた問題を直し、部品に直接書いた値をトークンに置き換える。直すのは 0 節の範囲だけ。

- 置き換える値: 色(`#fff`、`rgb()`、`hsl()`)、`px`・`rem` の余白とサイズ、角丸、影、`ms`・`s` の時間、`cubic-bezier()`。
  Tailwind の任意の値(`p-[13px]`、`text-[#333]`)、`style` 属性の値、動きのライブラリに渡している時間とイージングも含む
- `design.md` の「例外」に当たる値は残す
- スケールに無い値は、近いほうのトークンに寄せる。寄せると見た目が大きく変わるときは、寄せずに報告に書く
- 直すのはデザインだけ。文言、操作の流れ、データ、部品の構造は変えない。レイアウトの直しに構造の変更が要るときは、変える前に聞く
- 共通の部品で直せる問題は、ページごとに直さず部品で直す
- 動きを足すのは、状態の変化が分かりにくい所(開閉、並べ替え、数値の更新など)だけ。飾りの動きは `design.md` で決めた場面にだけ使う

直したら次を確かめる。

1. 残った値を探す。残っていたら、トークンに置き換えるか、例外に当たる理由を報告に書く

   ```bash
   grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|cubic-bezier\(|[0-9.]+(px|rem|ms|s)\b|\[[0-9.#]+[a-z%]*\]' <直した範囲> \
     --include='*.css' --include='*.scss' --include='*.ts' --include='*.tsx' --include='*.jsx' \
     --include='*.vue' --include='*.svelte' --include='*.html'
   ```

   トークンの定義ファイルは除いて見る
2. `package.json` にある lint、型の検査、テスト、ビルドを実行する。落ちたら直す。直せなければ報告に書く
3. 3 節と同じページを同じ幅で撮り直し、直す前の画像と並べて見る。挙げた問題が直ったか、直していない所が変わっていないかを見る。
   `prefers-reduced-motion` を reduce にした状態でも開き、動きが止まるか短くなるかを確かめる。
   スナップショットのテストが落ちたら、変化が意図したものかを画像で確かめてから更新する

## 7. 報告する

- 選んだデザイン体系と、選んだ理由
- `design.md` の場所と節の構成。トークンを定義したファイル
- 新しく入れたライブラリと、入れた理由
- 直した問題: 「ページ | 幅 | 問題 | 直し方」の表
- 直さなかった問題と理由(構造の変更が要る、見た目が大きく変わる、ログインが要って見られなかった など)
- 残した直書きの値の数と、残した理由
- 実行した検査と結果
- 直す前と後の画像の場所(作業用の一時ディレクトリの絶対パス)
- 確かめ方: `git diff`。戻すときは `git restore <ファイル>`

## 範囲が広いとき

点検(3 節)は、ページが 10 を超えるとき、ページのまとまりごとにサブエージェントへ分けてよい。同時に動かすのは 4 本まで。
サブエージェントには 3 節の「見る」の表と、選んだ体系の `ui-systems.md` の節を渡し、問題を同じ形で返させる。
開発サーバーは 1 つだけ起動し、URL を渡す。

決まり・トークン・直し(4〜6 節)はサブエージェントに分けない。共通の部品とトークンを何本もの手で同時に直すと、値がまたばらつく。
