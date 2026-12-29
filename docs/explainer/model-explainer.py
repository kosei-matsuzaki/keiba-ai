"""Edge model explainer (manim, 3Blue1Brown style). All on-screen text is English.

Seven acts that follow docs/ai-model.md, from the reason the model exists to its
out-of-sample record. The list is in :class:`ModelMath`.

Every number on screen is either an aggregate from docs/ai-model.md (variable counts,
tree counts, the Kelly settings and worked example, forward-validation ROI) or is
labelled as illustrative. No real race, horse or odds of a specific race appear:
JRA-VAN data may not be distributed.

Pacing and text (an earlier cut was too fast to follow and carried too much text):

  * a caption is one short line; ``cap()`` refuses one that does not fit on one line
  * ``cap()`` holds each caption long enough to read it, and ``play()`` / ``wait()`` are
    stretched by ``PACE`` / ``HOLD`` so every act runs at the same, slower pace
  * text inside the figures is limited to short labels; the explanation is carried by
    the caption and by motion (squares filling, values flowing into an average, ...)

Layout discipline (an earlier cut drifted left and left stray arrows behind):

  * an act builds **all** of its mobjects first, then ``fit()`` scales and centres
    the whole group into one content box -- no per-act nudges, nothing off-frame
  * ``clear_stage()`` fades everything that is not the title, the caption or an
    explicitly carried mobject, so nothing can survive into the next act
  * every string goes through ``jt()``, which typesets with LaTeX rather than
    Pango -- manim's ``Text`` swaps typeface mid-sentence here (ManimCommunity/manim#2844)

Palette (consistent throughout):
  horse features=emerald / people=pink / race=violet / odds and market price=amber /
  expected value and the model=rose / market probability=slate / AI probability=cyan /
  bought=lime / stage 2=blue

Render (any working directory -- nothing outside this file is read):
  manim -ql docs/explainer/model-explainer.py ModelMath                      # preview
  manim -r 1920,1080 --fps 30 docs/explainer/model-explainer.py ModelMath    # 1080p30 final

Needs ``manim``, its dependencies and a LaTeX install (every caption is typeset by LaTeX).
"""
from manim import *
import numpy as np

C_AGG     = "#34d399"   # a horse's own features (emerald)
C_HIST    = "#60a5fa"   # stage 2 / correction (blue)
C_RACE    = "#a78bfa"   # race conditions (violet)
C_ODDS    = "#fbbf24"   # odds / market price (amber)
C_Q       = "#22d3ee"   # the AI's probability (cyan)
C_V       = "#a3e635"   # bought / returned to bettors (lime)
C_SCORE   = "#fb7185"   # expected value / the model (rose)
C_MARKET  = "#94a3b8"   # the market's own probability (slate)
C_PEOPLE  = "#f9a8d4"   # jockeys, trainers, owners (pink)
C_DIM     = "#9aa4b2"
BG        = "#0c1420"

N_ACTS = 7

# すべてを 1 つの箱に入れ、fit() で収める。act ごとの個別調整は行わない
# (以前は個別に shift していて、要素を足すたびに片側へ寄っていた)。
CONTENT_W = 12.8
CONTENT_H = 4.9
CONTENT_C = np.array([0.0, -0.05, 0.0])
CAP_W = 12.4
MAX_GROW = 1.25

# 全体の速さ。play() の run_time と wait() の秒数に掛ける。字幕の表示時間は cap() が字数から決める
PACE = 1.4
HOLD = 1.6

# 字の大きさはこの 6 段のみ。画面のどこに表示するかではなく、役割で選ぶ
T_END = 26      # 締めのカード
T_CAP = 19      # 字幕 (1 行に収める)
T_HEAD = 20     # 図の見出し
T_LABEL = 16    # 図中のラベル
T_NOTE = 15     # 補足
T_MICRO = 13    # 目盛り・縮小図

# 例示用の 5 頭 (実在のレースではない)。幕 1・4・5 で同じ値を使い、同じ馬だと分かるようにする。
# 市場の確率は 1/オッズ を合計 1 に換算した値、AI の確率は 期待値 ÷ オッズ
HORSES = ["A", "B", "C", "D", "E"]
ODDS = [2.0, 4.0, 5.0, 10.0, 20.0]
EV = [0.80, 0.84, 1.20, 0.70, 0.76]

#: LaTeX で組むと Pango より一回り小さく表示されるため、字数の設計は変えずに倍率で合わせる
TEX_SIZE = 1.45

_TEX_ESCAPE = {
    "\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$", "#": r"\#",
    "_": r"\_", "{": r"\{", "}": r"\}", "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def _escape(s):
    """LaTeX の特殊文字をエスケープし、`"` を LaTeX の開き/閉じの引用符に変換する。"""
    out, opening = [], True
    for ch in s:
        if ch == '"':
            out.append("``" if opening else "''")
            opening = not opening
        else:
            out.append(_TEX_ESCAPE.get(ch, ch))
    return "".join(out)


def _tex_body(s):
    """バッククォートで囲んだ部分を等幅にする (`odds_win` のような識別子用)。"""
    parts = []
    for i, chunk in enumerate(s.split("`")):
        if not chunk:
            continue
        parts.append(r"\texttt{" + _escape(chunk) + "}" if i % 2 else _escape(chunk))
    return "".join(parts)


def jt(s, size=22, color=WHITE, weight=NORMAL, caps=False):
    """On-screen text, typeset by LaTeX rather than Pango.

    manim の `Text` は Pango を経由するため、**1 つの文の中で書体が入れ替わり**
    (単語ごとに serif と等幅が混在する)、字間も揃わない
    (ManimCommunity/manim#2844)。数式は既に Computer Modern なので、
    文字も LaTeX で組めば書体が 1 つに揃い、Pango を経由する必要もなくなる。

    バッククォートで囲んだ部分は等幅になる: ``jt("`odds_win` and popularity")``。
    `--` は LaTeX が en ダッシュに変換する (等幅の中では 2 本のハイフンのまま)。
    """
    body = _tex_body(s)
    if caps:
        # 差し込み図の見出し用。通常の小文字では本文の書きかけに見えるため、
        # スモールキャップスにしてラベルだと分かるようにする
        body = r"\textsc{" + body + "}"
    if weight == BOLD:
        body = r"\textbf{" + body + "}"
    # mbox で折り返しを防ぐ。standalone は既定幅で改行するため、そのままでは
    # 長い注記だけが 2 行になり、1 行を前提とした fit() の見積もりが合わなくなる
    return Tex(r"\mbox{" + body + "}", color=color, font_size=size * TEX_SIZE)


def mt(tex, color=WHITE, s=0.6):
    return MathTex(tex, color=color).scale(s)


def arr(start, end, color, sw=3.0, buff=0.1):
    return Arrow(start, end, buff=buff, color=color, stroke_width=sw,
                 tip_length=0.16, max_tip_length_to_length_ratio=0.28)


def chip(s, color, size=19, width=None, pad=0.55, caps=False):
    """Rounded label box. Fixed `width` keeps a column of chips aligned."""
    t = jt(s, size, color=color, caps=caps)
    box = RoundedRectangle(width=width or (t.width + pad), height=t.height + 0.36,
                           corner_radius=0.12, stroke_color=color, stroke_width=2,
                           fill_color=color, fill_opacity=0.10)
    t.move_to(box)
    return VGroup(box, t)


def tree_icon(color, s=1.0):
    """One decision tree: a root, two splits, four leaves.

    ノードは四角で描く。前の動画で「1 つの数」を四角で表していたのと揃え、
    木の葉が値を返すことを形で示す。
    """
    pos = [(0, 0.34), (-0.26, 0.0), (0.26, 0.0),
           (-0.38, -0.34), (-0.14, -0.34), (0.14, -0.34), (0.38, -0.34)]
    pts = [np.array([x, y, 0.0]) * s for x, y in pos]
    lines = VGroup(*[Line(pts[a], pts[b], stroke_color=color, stroke_width=1.6,
                          stroke_opacity=0.7)
                     for a, b in [(0, 1), (0, 2), (1, 3), (1, 4), (2, 5), (2, 6)]])
    nodes = VGroup(*[Square(0.10 * s, stroke_width=1.2, stroke_color=color,
                            fill_color=color, fill_opacity=0.25 if i < 3 else 0.8).move_to(p)
                     for i, p in enumerate(pts)])
    return VGroup(lines, nodes)


def fit(group, w=CONTENT_W, h=CONTENT_H, center=None, grow=MAX_GROW):
    """Scale a finished act to fill the content box, then centre it.

    拡大も許可するのは、act ごとに図の大きさがばらつくため (小さく組んだ act だけ
    画面の 1/3 しか使わない)。上限を設けるのは、字が主役の act で文字だけが巨大に
    なるのを防ぐため。
    """
    if group.width > 0 and group.height > 0:
        s = min(w / group.width, h / group.height, grow)
        if abs(s - 1.0) > 0.01:
            group.scale(s)
    group.move_to(CONTENT_C if center is None else center)
    return group


class ModelMath(Scene):
    """Seven acts: why the model exists, what goes in, what it learns, how, and the record.

        1 the problem    the takeout, and expected value with 1.00 as break-even
        2 inputs         186 variables in two stages; jockeys etc. as "result - odds"
        3 the target     LightGBM learns d = log EV from payouts, final odds only a weight
        4 two stages     boosting from a common EV, then a correction by odds movement
        5 market vs AI   two probabilities per horse; undervalued where AI > market
        6 the stake      Kelly sizing, the cap and rounding, and the EV each price needs
        7 validation     forward validation 2009-2026, and the weaker recent years

    The five horses A-E are illustrative and keep the same odds and EV in acts 1, 4 and 5,
    so horse C -- the one the model buys -- can be followed from act to act. Act 6 uses the
    worked example from docs/ai-model.md (EV 1.20 at odds 5, 20 and 50).
    """

    # ============================================================ scaffolding
    def play(self, *animations, run_time=None, **kwargs):
        """Every animation at the same, slower pace (PACE)."""
        super().play(*animations, run_time=(1.0 if run_time is None else run_time) * PACE,
                     **kwargs)

    def wait(self, duration=1.0, **kwargs):
        """Every pause stretched by HOLD, so a finished figure stays up long enough."""
        super().wait(duration * HOLD, **kwargs)

    def construct(self):
        self.camera.background_color = BG
        self._cap = None

        title = jt("Edge -- Finding Horses the Odds Undervalue", 34, weight=BOLD)
        sub = jt("Inside the model -- from a horse's record to a stake", T_CAP + 3, color=C_DIM)
        VGroup(title, sub).arrange(DOWN, buff=0.30).move_to(ORIGIN)
        self.play(Write(title), FadeIn(sub, shift=UP * 0.2))
        self.wait(1.1)
        self.play(FadeOut(sub),
                  title.animate.scale(0.46).set_opacity(0.55).to_corner(UL, buff=0.38),
                  run_time=0.9)
        self.title = title
        self._act_head = None

        for act in (self.act1_problem, self.act2_inputs, self.act3_target,
                    self.act4_stages, self.act5_market, self.act6_stake,
                    self.act7_validation):
            act()
            # 尺を調整するとき、勘で削ると機構の説明から先に短くなる。どの幕に
            # 時間がかかっているかを確認してから削るための実測値 (--dry_run で確認できる)
            print(f"[timing] {act.__name__:16s} -> {self.renderer.time:7.1f}s")

        self.play(FadeOut(self._cap), FadeOut(self.title), FadeOut(self._act_head),
                  run_time=0.7)
        end = VGroup(
            jt("Learn the payout, not just the winner.", T_END),
            jt("Then bet only where the odds are wrong -- and keep measuring.", T_END, C_DIM),
        ).arrange(DOWN, buff=0.36).move_to(ORIGIN)
        self.play(FadeIn(end[0], shift=UP * 0.2))
        self.play(FadeIn(end[1], shift=UP * 0.2), run_time=0.9)
        self.wait(2.0)
        self.play(FadeOut(end), run_time=1.0)

    def set_act(self, n, name, color):
        """Corner header: which act this is, in that act's colour.

        どの幕も同じ枠のため、見出しが無いと、現在どの幕なのかが画面から分からない。
        色は、その幕が説明している対象の色をそのまま使用する。
        """
        num = jt(f"{n:02d}", 30, color)
        of = jt(f"/ {N_ACTS:02d}", T_MICRO, C_DIM)
        nm = jt(name, T_LABEL + 2, color, caps=True)
        line = VGroup(num, of, nm).arrange(RIGHT, buff=0.24, aligned_edge=DOWN)
        rule = Line(ORIGIN, RIGHT * (line.width + 0.1), stroke_color=color, stroke_width=3)
        block = VGroup(rule, line).arrange(DOWN, buff=0.16, aligned_edge=LEFT)
        block.next_to(self.title, DOWN, buff=0.26).align_to(self.title, LEFT)
        if self._act_head is None:
            self._act_head = block
            self.play(FadeIn(block, shift=RIGHT * 0.15), run_time=0.5)
        else:
            self.play(FadeOut(self._act_head, shift=LEFT * 0.12),
                      FadeIn(block, shift=RIGHT * 0.12), run_time=0.45)
            self._act_head = block

    def cap(self, s, color=WHITE):
        """Bottom caption: one short line, held long enough to read.

        2 行の字幕は読み終える前に次の場面へ移っていた。1 行に収まらない字幕は
        縮めずにエラーにし、文を短くする。表示時間は字数から決める。
        """
        new = jt(s, T_CAP, color=color)
        if new.width > CAP_W:
            raise ValueError(f"caption does not fit on one line ({new.width:.1f} > {CAP_W}): {s}")
        new.to_edge(DOWN, buff=0.5)
        if self._cap is None:
            self.play(FadeIn(new), run_time=0.6)
        else:
            self.play(FadeOut(self._cap, shift=DOWN * 0.12),
                      FadeIn(new, shift=DOWN * 0.12), run_time=0.5)
        self._cap = new
        # 字数に比例して待つ。HOLD は掛けない (読む速さは場面の速さと別に決まる)
        Scene.wait(self, 1.2 + 0.045 * len(s))

    def clear_stage(self, keep=(), run_time=0.7):
        """Fade everything except title / caption / carried mobjects.

        走査するのは self.mobjects なので、グループに入れ忘れた矢印も必ず消える
        (以前は isinstance(Arrow) で判定していて、グループ内の矢印が次の act に残っていた)。
        """
        spared = {id(self.title), id(self._cap), id(self._act_head)}
        spared |= {id(m) for m in keep}
        doomed = [m for m in self.mobjects if id(m) not in spared]
        if doomed:
            self.play(*[FadeOut(m, shift=LEFT * 0.18) for m in doomed], run_time=run_time)

    # ============================================================ 1. the problem
    def act1_problem(self):
        """The takeout, then expected value on a line with 1.00 marked.

        控除の帯を先に見せる。期待値の定義から始めると、なぜ 1.00 が基準なのかが
        伝わらない。
        """
        self.set_act(1, "the problem", C_ODDS)
        self.cap("Every pool loses 20% or more to the takeout.", C_ODDS)

        W, H = 9.0, 0.62
        stake = Rectangle(width=W, height=H, stroke_width=0, fill_color=C_DIM, fill_opacity=0.40)
        stake_t = jt("100 yen staked", T_LABEL, BG, weight=BOLD)
        back = Rectangle(width=W * 0.8, height=H, stroke_width=0, fill_color=C_V,
                         fill_opacity=0.80)
        cut = Rectangle(width=W * 0.2, height=H, stroke_width=0, fill_color=C_SCORE,
                        fill_opacity=0.80)
        split = VGroup(back, cut).arrange(RIGHT, buff=0).next_to(stake, DOWN, buff=1.0)
        back_t = jt("80 yen or less back", T_LABEL, BG, weight=BOLD)
        cut_t = jt("takeout", T_LABEL, BG, weight=BOLD)
        flow = VGroup(*[arr(stake.get_bottom() + RIGHT * dx, split.get_top() + RIGHT * dx,
                            C_DIM, sw=2.0, buff=0.12) for dx in (-3.0, 0.0, 3.0)])
        fit(VGroup(stake, split, flow))
        stake_t.move_to(stake)
        back_t.move_to(back)
        cut_t.move_to(cut)

        self.play(FadeIn(stake), FadeIn(stake_t), run_time=0.6)
        self.play(LaggedStart(*[GrowArrow(f) for f in flow], lag_ratio=0.1),
                  GrowFromEdge(back, LEFT), GrowFromEdge(cut, LEFT), run_time=0.9)
        self.play(FadeIn(back_t), FadeIn(cut_t), run_time=0.5)
        # 控除の分だけを持ち去り、払い戻されない分だと形で示す
        self.play(VGroup(cut, cut_t).animate.shift(RIGHT * 0.6 + DOWN * 0.5).set_opacity(0.45),
                  run_time=0.9)
        self.wait(0.6)
        self.cap("So betting on favourites still loses over time.", C_SCORE)
        self.clear_stage()

        # --- 期待値の数直線 -------------------------------------------------
        self.cap("Expected value (EV): the payout per yen staked.", C_SCORE)
        lo, hi, L = 0.6, 1.4, 10.0

        def X(v):
            return -L / 2 + (v - lo) / (hi - lo) * L

        axis = Line([X(lo), 0, 0], [X(hi), 0, 0], stroke_color=C_DIM, stroke_width=2.5)
        ticks = VGroup()
        for v in (0.6, 0.8, 1.0, 1.2, 1.4):
            t = Line([X(v), -0.09, 0], [X(v), 0.09, 0], stroke_color=C_DIM, stroke_width=2)
            ticks.add(VGroup(t, jt(f"{v:.2f}", T_MICRO, C_DIM).next_to(t, DOWN, buff=0.14)))
        lose = Rectangle(width=X(1.0) - X(lo), height=0.9, stroke_width=0,
                         fill_color=C_SCORE, fill_opacity=0.10)
        lose.move_to([(X(lo) + X(1.0)) / 2, 0, 0])
        win = Rectangle(width=X(hi) - X(1.0), height=0.9, stroke_width=0,
                        fill_color=C_V, fill_opacity=0.12)
        win.move_to([(X(1.0) + X(hi)) / 2, 0, 0])
        lose_l = jt("loses", T_LABEL, C_SCORE).next_to(lose, DOWN, buff=0.55)
        win_l = jt("profits", T_LABEL, C_V).next_to(win, DOWN, buff=0.55)
        be = DashedLine([X(1.0), 0.0, 0], [X(1.0), 1.25, 0], stroke_color=WHITE,
                        stroke_width=2, dash_length=0.08)
        be_l = jt("1.00", T_LABEL, WHITE).next_to(be, UP, buff=0.12)
        dots = VGroup()
        for name, v in zip(HORSES, EV):
            c = C_V if v > 1.0 else C_SCORE
            d = Dot([X(v), 0, 0], radius=0.10, color=c)
            lb = jt(name, T_LABEL, c).next_to(d, UP, buff=0.14)
            dots.add(VGroup(d, lb))
        # 1.20 の意味を、100 円が 120 円になる 2 本の棒で示す
        k = 0.016
        b100 = Rectangle(width=0.36, height=100 * k, stroke_width=0, fill_color=C_DIM,
                         fill_opacity=0.6)
        b120 = Rectangle(width=0.36, height=120 * k, stroke_width=0, fill_color=C_V,
                         fill_opacity=0.85)
        pair = VGroup(b100, b120).arrange(RIGHT, buff=0.2, aligned_edge=DOWN)
        pair_l = VGroup(jt("100", T_MICRO, C_DIM).next_to(b100, UP, buff=0.08),
                        jt("120", T_MICRO, C_V).next_to(b120, UP, buff=0.08))
        bars = VGroup(pair, pair_l)
        illus = jt("illustrative", T_MICRO, C_DIM)
        body = VGroup(lose, win, axis, ticks, be, be_l, lose_l, win_l, dots)
        bars.next_to(body, RIGHT, buff=0.7).align_to(axis, DOWN).shift(DOWN * 0.45)
        illus.next_to(body, DOWN, buff=0.30)
        fit(VGroup(body, bars, illus))

        self.play(Create(axis), FadeIn(ticks), run_time=0.8)
        self.play(Create(be), FadeIn(be_l), FadeIn(lose), FadeIn(win),
                  FadeIn(lose_l), FadeIn(win_l), run_time=0.8)
        self.wait(0.5)
        self.cap("Below 1.00 loses money; above 1.00 makes it.", WHITE)
        self.play(LaggedStart(*[FadeIn(d, scale=0.6) for d in dots], lag_ratio=0.15),
                  FadeIn(illus), run_time=1.2)
        self.wait(0.5)
        self.cap("Edge buys only horses with EV above 1.00.", C_V)
        others = VGroup(*[dots[i] for i in (0, 1, 3, 4)])
        self.play(Indicate(dots[2], color=C_V, scale_factor=1.4),
                  others.animate.set_opacity(0.35), run_time=0.9)
        self.play(GrowFromEdge(b100, DOWN), FadeIn(pair_l[0]), run_time=0.6)
        self.play(TransformFromCopy(b100, b120), FadeIn(pair_l[1]), run_time=0.8)
        self.wait(1.0)
        self.clear_stage()

    # ============================================================ 2. inputs
    def act2_inputs(self):
        """The 186 variables as squares coloured by kind, then what "jockey" means."""
        self.set_act(2, "inputs", C_AGG)
        self.cap("186 inputs in two stages: 144, then 42.", C_AGG)

        # docs/ai-model.md の分類表を 5 種類にまとめた数。1 段目: 馬 (過去の成績・適性・血統・
        # 調教・馬の状態・脚質・評価の履歴) 98、人 (騎手・厩舎・馬主・生産者) 24、レース 14、
        # オッズ 3、JRA-VAN の予想 5。2 段目: オッズの推移・売上・オッズ 40、レース 2
        kinds = {"horse": C_AGG, "people": C_PEOPLE, "race": C_RACE, "odds": C_ODDS,
                 "JRA-VAN picks": C_HIST}
        s1 = [("horse", 98), ("people", 24), ("race", 14), ("odds", 3), ("JRA-VAN picks", 5)]
        s2 = [("odds", 40), ("race", 2)]

        def grid(spec, cols):
            cells = VGroup()
            for kind, n in spec:
                for _ in range(n):
                    cells.add(Square(0.22, stroke_width=0, fill_color=kinds[kind],
                                     fill_opacity=0.85))
            cells.arrange_in_grid(cols=cols, buff=0.06)
            return cells

        g1 = grid(s1, 12)
        g2 = grid(s2, 6)
        h1 = jt("stage 1 -- 144", T_HEAD, C_AGG)
        h2 = jt("stage 2 -- 42", T_HEAD, C_ODDS)
        p1 = VGroup(h1, g1).arrange(DOWN, buff=0.3)
        p2 = VGroup(h2, g2).arrange(DOWN, buff=0.3)
        panels = VGroup(p1, p2).arrange(RIGHT, buff=1.4, aligned_edge=UP)
        legend = VGroup(*[VGroup(Square(0.2, stroke_width=0, fill_color=c, fill_opacity=0.85),
                                 jt(k, T_NOTE, C_DIM)).arrange(RIGHT, buff=0.12)
                          for k, c in kinds.items()]).arrange(RIGHT, buff=0.45)
        legend.next_to(panels, DOWN, buff=0.45)
        fit(VGroup(panels, legend))

        self.play(FadeIn(h1), FadeIn(legend), run_time=0.6)
        # 種類ごとに順にマスが埋まる
        i = 0
        for kind, n in s1:
            self.play(LaggedStart(*[FadeIn(c, scale=0.5) for c in g1[i:i + n]],
                                  lag_ratio=0.6 / max(n, 1)), run_time=0.5 + n * 0.008)
            i += n
        self.wait(0.5)
        self.cap("Stage 2 adds how the odds and sales moved.", C_ODDS)
        self.play(FadeIn(h2), LaggedStart(*[FadeIn(c, scale=0.5) for c in g2],
                                          lag_ratio=0.02), run_time=1.0)
        self.wait(1.2)
        self.clear_stage()

        # --- 騎手の特徴量 = 結果 − オッズの確率 ------------------------------
        self.cap("Jockeys are rated against the odds, not by win rate.", C_PEOPLE)
        res = [1, 0, 0, 1, 0]
        imp = [0.30, 0.10, 0.20, 0.45, 0.05]
        xs = [-3.6, -1.6, 0.6, 3.0]
        diff_h = VGroup(jt("won", T_LABEL, C_PEOPLE), mt("-", C_PEOPLE, 0.55),
                        jt("odds", T_LABEL, C_PEOPLE)).arrange(RIGHT, buff=0.12)
        heads = VGroup(jt("ride", T_LABEL, C_DIM), jt("won?", T_LABEL, WHITE),
                       jt("odds said", T_LABEL, C_ODDS), diff_h)
        for h, x in zip(heads, xs):
            h.move_to([x, 1.3, 0])
        rows = VGroup()
        for i, (r, p) in enumerate(zip(res, imp)):
            y = 0.75 - i * 0.48
            d = r - p
            cells = VGroup(jt(f"{i + 1}", T_LABEL, C_DIM).move_to([xs[0], y, 0]),
                           jt(str(r), T_LABEL, WHITE).move_to([xs[1], y, 0]),
                           jt(f"{p:.2f}", T_LABEL, C_ODDS).move_to([xs[2], y, 0]),
                           jt(f"{d:+.2f}", T_LABEL, C_AGG if d > 0 else C_SCORE)
                           .move_to([xs[3], y, 0]))
            rows.add(cells)
        rule = Line([xs[0] - 0.8, -1.75, 0], [xs[3] + 0.8, -1.75, 0], stroke_color=C_DIM,
                    stroke_width=1.5)
        mean = VGroup(jt("average", T_LABEL, C_DIM).move_to([xs[0], -2.15, 0]),
                      jt("+0.18", T_HEAD, C_AGG, weight=BOLD).move_to([xs[3], -2.15, 0]))
        illus = jt("illustrative", T_MICRO, C_DIM)
        table = VGroup(heads, rows, rule, mean)
        fit(VGroup(table, illus).arrange(DOWN, buff=0.40))

        self.play(FadeIn(heads[:3]), LaggedStart(*[FadeIn(r[:3]) for r in rows], lag_ratio=0.15),
                  FadeIn(illus), run_time=1.2)
        self.wait(0.4)
        self.cap("Each ride: the result minus what the final odds implied.", C_PEOPLE)
        self.play(FadeIn(heads[3]), run_time=0.5)
        # 1 行ずつ、結果とオッズから差が出てくる
        for r in rows:
            self.play(TransformFromCopy(VGroup(r[1], r[2]), r[3]), run_time=0.45)
        self.wait(0.4)
        # 差の値が平均の欄に集まる
        self.play(Create(rule), FadeIn(mean[0]), run_time=0.5)
        self.play(TransformFromCopy(VGroup(*[r[3] for r in rows]), mean[1]), run_time=1.0)
        self.cap("+0.18: the odds have underrated this jockey.", C_AGG)
        self.play(Indicate(mean[1], color=C_AGG, scale_factor=1.2), run_time=0.8)
        self.wait(0.8)
        self.clear_stage()

    # ============================================================ 3. the target
    def act3_target(self):
        """What LightGBM is trained on, then why that and not probability x odds."""
        self.set_act(3, "the target", C_SCORE)
        self.cap("LightGBM learns log EV directly from past payouts.", C_SCORE)
        head = mt(r"d=\log\,\mathrm{EV}", C_SCORE, 0.9)
        eq = MathTex(r"\frac{\text{payout}}{O_{\text{final}}}", r"\;\sim\;",
                     r"\mathrm{Poisson}\!\left(\frac{\mathrm{EV}}{O_{\text{final}}}\right)",
                     r"\qquad", r"\mathrm{EV}=e^{d}").scale(0.95)
        eq[0].set_color(WHITE)
        eq[2].set_color(C_SCORE)
        eq[4].set_color(C_SCORE)

        # 確定オッズの行き先: 入力の箱には入らず、重みの箱に入る
        slot_in = chip("inputs", C_AGG, T_LABEL, width=2.6)
        slot_w = chip("weight", C_ODDS, T_LABEL, width=2.6)
        slots = VGroup(slot_in, slot_w).arrange(RIGHT, buff=2.2)
        token = chip("final odds", C_ODDS, T_LABEL)
        block = VGroup(head, eq, slots).arrange(DOWN, buff=0.6)
        # 札は式と箱のあいだに出す。式に重ならないよう、箱を一段下げておく
        slots.shift(DOWN * 0.7)
        token.next_to(slot_in, UP, buff=0.3)
        fit(VGroup(block, token), grow=1.1)
        no = mt(r"\times", C_SCORE, 1.2).move_to(slot_in)
        ok = mt(r"\checkmark", C_V, 1.0).next_to(slot_w, RIGHT, buff=0.2)

        self.play(FadeIn(head, shift=UP * 0.1), run_time=0.7)
        self.play(Write(eq), run_time=1.4)
        self.wait(0.6)
        self.cap("Final odds are only a weight -- never an input.", C_ODDS)
        self.play(FadeIn(slots), FadeIn(token, shift=DOWN * 0.1), run_time=0.7)
        self.play(token.animate.move_to(slot_in), run_time=0.6)
        self.play(FadeIn(no, scale=1.4), run_time=0.4)
        self.play(FadeOut(no), token.animate.next_to(slot_w, UP, buff=0.35), run_time=0.8)
        self.play(token.animate.move_to(slot_w).set_opacity(0.0), slot_w[0].animate.set_fill(
            opacity=0.30), FadeIn(ok), run_time=0.7)
        self.wait(1.0)
        self.clear_stage()

        # --- なぜ確率 × オッズではないのか -----------------------------------
        self.cap("Bets use the 6-minute odds; payouts use the final odds.", C_ODDS)
        x0, x1, x2 = -4.2, 0.6, 4.2
        line = Arrow([-5.4, 0, 0], [5.6, 0, 0], buff=0, color=C_DIM, stroke_width=2.5,
                     tip_length=0.18)
        marks = VGroup()
        for x, top, bottom, c in [(x0, "6 min", "bet", C_Q),
                                  (x1, "1 min", "close", C_DIM),
                                  (x2, "final", "payout", C_ODDS)]:
            t = Line([x, -0.14, 0], [x, 0.14, 0], stroke_color=c, stroke_width=3)
            marks.add(VGroup(t, jt(top, T_LABEL, c).next_to(t, DOWN, buff=0.16),
                             jt(bottom, T_NOTE, C_DIM).next_to(t, DOWN, buff=0.55)))
        wiggle = VMobject(stroke_color=C_ODDS, stroke_width=2.5)
        wx = np.linspace(x0, x2, 40)
        wiggle.set_points_smoothly([np.array([x, 1.15 + 0.18 * np.sin(2.3 * x)
                                              - 0.05 * (x - x0), 0]) for x in wx])
        price = Dot(wiggle.get_start(), radius=0.09, color=C_ODDS)
        old = chip("old: probability x odds", C_MARKET, T_LABEL)
        new = chip("Edge: EV from payouts", C_SCORE, T_LABEL)
        boxes = VGroup(old, new).arrange(RIGHT, buff=0.9)
        tl = VGroup(line, marks, wiggle)
        boxes.next_to(tl, DOWN, buff=0.6)
        fit(VGroup(tl, boxes))
        strike = Line(old.get_left(), old.get_right(), stroke_color=C_SCORE, stroke_width=3)

        self.play(GrowArrow(line), FadeIn(marks[0]), FadeIn(price), run_time=0.8)
        # オッズは決めた後も動き続ける。点を確定まで動かす
        self.play(Create(wiggle), MoveAlongPath(price, wiggle), FadeIn(marks[1]),
                  FadeIn(marks[2]), run_time=2.2, rate_func=linear)
        self.wait(0.5)
        self.cap("Payouts already include those late price moves.", C_SCORE)
        self.play(FadeIn(old, shift=UP * 0.1), run_time=0.6)
        self.play(Create(strike), old.animate.set_opacity(0.4), run_time=0.6)
        self.play(FadeIn(new, shift=UP * 0.1), run_time=0.6)
        self.play(Indicate(new, color=C_SCORE, scale_factor=1.06), run_time=0.8)
        self.wait(1.0)
        self.clear_stage()

    # ============================================================ 4. two stages
    def act4_stages(self):
        """Boosting shown as trees adding to every horse's EV, twice.

        木を 1 本ずつ足すたびに右の棒が動く。「決定木を 200 本」と数だけ示しても、
        何が足されているのかは伝わらない。
        """
        self.set_act(4, "two stages", C_SCORE)
        self.cap("Stage 1 starts every horse at one common EV.", C_AGG)

        def row(label, start, start_sub, color, n_icons, count, inputs):
            name = jt(label, T_HEAD, color)
            st = mt(start, color, 0.75)
            st_l = jt(start_sub, T_MICRO, C_DIM)
            trees = VGroup(*[tree_icon(color, 0.9) for _ in range(n_icons)])
            trees.arrange(RIGHT, buff=0.34)
            plus = [mt("+", WHITE, 0.6) for _ in range(n_icons + 1)]
            more = mt(r"\cdots", WHITE, 0.6)
            seq = VGroup(st)
            for p, t in zip(plus, trees):
                seq.add(p, t)
            seq.add(plus[-1], more)
            seq.arrange(RIGHT, buff=0.22)
            st_l.next_to(st, DOWN, buff=0.20)
            cnt = jt(count, T_NOTE, color).next_to(VGroup(*trees, more), DOWN, buff=0.20)
            inp = jt(inputs, T_MICRO, C_DIM).next_to(VGroup(*trees, more), UP, buff=0.18)
            r = VGroup(name, VGroup(seq, st_l, cnt, inp)).arrange(RIGHT, buff=0.6)
            return r, seq, st_l, trees, cnt, inp

        r1, seq1, st1, trees1, cnt1, inp1 = row(
            "stage 1", r"d_0", "common EV", C_AGG, 3, "200 trees", "144 variables")
        r2, seq2, st2, trees2, cnt2, inp2 = row(
            "stage 2", r"d_1", "stage-1 EV", C_HIST, 2, "100 trees", "42 variables")
        rows = VGroup(r1, r2).arrange(DOWN, buff=0.9, aligned_edge=LEFT)
        link = arr(r1[1][2].get_bottom() + DOWN * 0.05, seq2[0].get_top() + UP * 0.05,
                   C_HIST, sw=2.0, buff=0.05)

        # --- 右: 3 頭の期待値の棒 -------------------------------------------
        pick = [0, 2, 4]                      # A, C, E
        base_y, k = -1.4, 2.2

        def bars(vals):
            g = VGroup()
            for j, (i, v) in enumerate(zip(pick, vals)):
                c = C_V if v > 1.0 else C_SCORE
                b = Rectangle(width=0.5, height=v * k, stroke_width=0, fill_color=c,
                              fill_opacity=0.80)
                b.move_to([j * 0.95, base_y + v * k / 2, 0])
                t = jt(f"{v:.2f}", T_NOTE, c).next_to(b, UP, buff=0.08)
                g.add(VGroup(b, t))
            return g

        steps1 = [[0.80, 0.80, 0.80], [0.82, 0.90, 0.81], [0.83, 0.98, 0.84],
                  [0.84, 1.04, 0.83], [0.84, 1.08, 0.82]]
        steps2 = [[0.82, 1.14, 0.79], [0.81, 1.17, 0.77], [0.80, 1.20, 0.76]]
        bar_g = bars(steps1[0])
        names = VGroup(*[jt(HORSES[i], T_LABEL, C_DIM).move_to([j * 0.95, base_y - 0.28, 0])
                         for j, i in enumerate(pick)])
        floor = Line([-0.45, base_y, 0], [2.35, base_y, 0], stroke_color=C_DIM, stroke_width=1.5)
        one = DashedLine([-0.45, base_y + k, 0], [2.35, base_y + k, 0], stroke_color=WHITE,
                         stroke_width=1.5, dash_length=0.07)
        one_l = jt("1.00", T_MICRO, WHITE).next_to(one, RIGHT, buff=0.10)
        ev_h = jt("EV (illustrative)", T_NOTE, C_DIM).move_to([0.95, base_y + 1.20 * k + 0.75, 0])
        right = VGroup(floor, one, one_l, bar_g, names, ev_h)
        # 途中の棒は組んだときの座標で作り、fit が掛けた倍率と移動をそのまま当てはめる。
        # 2 点の目印を一緒に動かして、その倍率と移動を読み取る
        marks = VGroup(Dot(ORIGIN, radius=0.001), Dot(RIGHT, radius=0.001))
        right.add(marks)
        right.next_to(rows, RIGHT, buff=0.9)
        fit(VGroup(rows, link, right))
        # 組んだ座標 p は、画面上で sc * p + off に移っている
        sc = np.linalg.norm(marks[1].get_center() - marks[0].get_center())
        off = marks[0].get_center()
        right.remove(marks)

        def bars_at(vals):
            return bars(vals).scale(sc, about_point=ORIGIN).shift(off)

        self.play(FadeIn(r1[0]), FadeIn(seq1[0]), FadeIn(st1), FadeIn(floor), FadeIn(one),
                  FadeIn(one_l), FadeIn(names), FadeIn(ev_h), FadeIn(bar_g), run_time=0.9)
        self.wait(0.4)
        self.cap("Each tree adds a small correction to every horse.", C_AGG)
        # 1 段目: 木を 1 本足すたびに 3 頭の値が動く
        for t in range(3):
            self.play(FadeIn(seq1[1 + 2 * t]), FadeIn(seq1[2 + 2 * t], shift=DOWN * 0.1),
                      *([FadeIn(inp1)] if t == 0 else []),
                      Transform(bar_g, bars_at(steps1[t + 1])), run_time=0.8)
            self.wait(0.2)
        self.play(FadeIn(seq1[-2]), FadeIn(seq1[-1]), FadeIn(cnt1),
                  Transform(bar_g, bars_at(steps1[4])), run_time=0.9)
        self.wait(0.6)

        self.cap("Stage 2 corrects stage 1 by how the odds moved.", C_HIST)
        self.play(GrowArrow(link), FadeIn(r2[0]), FadeIn(seq2[0]), FadeIn(st2), run_time=0.8)
        for t in range(2):
            self.play(FadeIn(seq2[1 + 2 * t]), FadeIn(seq2[2 + 2 * t], shift=DOWN * 0.1),
                      *([FadeIn(inp2)] if t == 0 else []),
                      Transform(bar_g, bars_at(steps2[t])), run_time=0.8)
            self.wait(0.2)
        self.play(FadeIn(seq2[-2]), FadeIn(seq2[-1]), FadeIn(cnt2),
                  Transform(bar_g, bars_at(steps2[2])), run_time=0.9)
        self.play(Indicate(bar_g[1], color=C_V, scale_factor=1.15), run_time=0.8)
        self.wait(0.6)

        self.cap("Each stage averages two models with different seeds.", C_DIM)
        tags = VGroup()
        for r, c in [(r1, C_AGG), (r2, C_HIST)]:
            tg = jt("x2 seeds", T_NOTE, c)
            tg.next_to(r[0], DOWN, buff=0.14).align_to(r[0], LEFT)
            tags.add(tg)
        self.play(LaggedStart(*[FadeIn(t, shift=UP * 0.1) for t in tags], lag_ratio=0.3),
                  run_time=0.8)
        self.wait(0.4)
        self.cap("Stage 2 learns from stage 1 on years it never saw.", C_HIST)
        self.play(Indicate(VGroup(link, seq2[0], st2), color=C_HIST, scale_factor=1.1),
                  run_time=0.8)
        self.wait(0.8)
        self.clear_stage()

    # ============================================================ 5. market vs AI
    def act5_market(self):
        """Two probabilities per horse from the same 6-minute odds."""
        self.set_act(5, "market vs ai", C_Q)
        self.cap("The market's probability comes from the odds alone.", C_MARKET)
        inv = [1 / o for o in ODDS]
        market = [v / sum(inv) for v in inv]
        ai = [e / o for e, o in zip(EV, ODDS)]

        eq_m = VGroup(jt("market", T_LABEL, C_MARKET),
                      mt(r"p=\frac{1/O}{\sum 1/O}", C_MARKET, 0.62)).arrange(RIGHT, buff=0.25)
        eq_a = VGroup(jt("AI", T_LABEL, C_Q),
                      mt(r"p=\frac{\mathrm{EV}}{O}", C_Q, 0.62)).arrange(RIGHT, buff=0.25)
        eqs = VGroup(eq_m, eq_a).arrange(RIGHT, buff=1.6)

        xs = [-5.0, -3.8, -2.6]
        heads = VGroup(jt("horse", T_LABEL, C_DIM), jt("odds", T_LABEL, C_ODDS),
                       jt("EV", T_LABEL, C_SCORE))
        for h, x in zip(heads, xs):
            h.move_to([x, 1.2, 0])
        unit = 9.0
        rows = VGroup()
        for i in range(5):
            y = 0.65 - i * 0.62
            cells = VGroup(jt(HORSES[i], T_LABEL, WHITE).move_to([xs[0], y, 0]),
                           jt(f"{ODDS[i]:.1f}", T_LABEL, C_ODDS).move_to([xs[1], y, 0]),
                           jt(f"{EV[i]:.2f}", T_LABEL, C_SCORE).move_to([xs[2], y, 0]))
            bm = Rectangle(width=market[i] * unit, height=0.20, stroke_width=0,
                           fill_color=C_MARKET, fill_opacity=0.85)
            bm.move_to([-1.7 + market[i] * unit / 2, y + 0.12, 0])
            ba = Rectangle(width=ai[i] * unit, height=0.20, stroke_width=0,
                           fill_color=C_Q, fill_opacity=0.85)
            ba.move_to([-1.7 + ai[i] * unit / 2, y - 0.12, 0])
            tm = jt(f"{market[i]:.0%}", T_MICRO, C_MARKET).next_to(bm, RIGHT, buff=0.10)
            ta = jt(f"{ai[i]:.0%}", T_MICRO, C_Q).next_to(ba, RIGHT, buff=0.10)
            rows.add(VGroup(cells, VGroup(bm, tm), VGroup(ba, ta)))
        bar_h = VGroup(jt("market", T_LABEL, C_MARKET), jt("AI", T_LABEL, C_Q))
        bar_h.arrange(RIGHT, buff=0.5).move_to([-1.7, 1.2, 0], aligned_edge=LEFT)
        axis = Line([-1.7, 0.95, 0], [-1.7, 0.65 - 4 * 0.62 - 0.3, 0], stroke_color=C_DIM,
                    stroke_width=1.5)
        table = VGroup(heads, bar_h, axis, rows)
        box = SurroundingRectangle(rows[2], color=C_V, buff=0.10, corner_radius=0.06)
        verdict = jt("undervalued", T_LABEL, C_V)
        illus = jt("illustrative", T_MICRO, C_DIM)
        eqs.next_to(table, UP, buff=0.45)
        illus.next_to(table, DOWN, buff=0.25)
        verdict.next_to(box, RIGHT, buff=0.3)
        fit(VGroup(eqs, table, box, verdict, illus))

        self.play(FadeIn(heads), LaggedStart(*[FadeIn(r[0]) for r in rows], lag_ratio=0.1),
                  FadeIn(illus), run_time=1.0)
        self.play(FadeIn(eq_m), FadeIn(bar_h[0]), Create(axis),
                  LaggedStart(*[AnimationGroup(GrowFromEdge(r[1][0], LEFT), FadeIn(r[1][1]))
                                for r in rows], lag_ratio=0.12), run_time=1.4)
        self.wait(0.6)
        self.cap("The AI's probability is EV divided by the odds.", C_Q)
        self.play(FadeIn(eq_a), FadeIn(bar_h[1]),
                  LaggedStart(*[AnimationGroup(GrowFromEdge(r[2][0], LEFT), FadeIn(r[2][1]))
                                for r in rows], lag_ratio=0.12), run_time=1.4)
        self.wait(0.6)
        self.cap("Where the AI is above the market, the horse is undervalued.", C_V)
        others = VGroup(*[rows[i] for i in (0, 1, 3, 4)])
        self.play(Create(box), FadeIn(verdict, shift=LEFT * 0.1),
                  others.animate.set_opacity(0.35), run_time=0.9)
        self.wait(1.4)
        self.clear_stage()

    # ============================================================ 6. the stake
    def act6_stake(self):
        """Kelly sizing on the doc's worked example, then the EV each price needs."""
        self.set_act(6, "the stake", C_V)
        self.cap("The stake follows the Kelly criterion.", C_V)
        eq = mt(r"\text{stake}=\text{base}\times\frac{\mathrm{EV}-1}{\text{odds}-1}", WHITE, 0.9)
        rules = VGroup(chip("base 10,000 yen", C_DIM, T_NOTE),
                       chip("cap 500 yen", C_DIM, T_NOTE),
                       chip("100-yen steps", C_DIM, T_NOTE),
                       chip("under 50 yen: skip", C_DIM, T_NOTE)).arrange(RIGHT, buff=0.3)
        exs = VGroup()
        for odds, calc, out, c in [
                ("odds 5", r"10{,}000\times0.20\div4=500", "500 yen", C_V),
                ("odds 20", r"10{,}000\times0.20\div19=105", "100 yen", C_V),
                ("odds 50", r"10{,}000\times0.20\div49=41", "skip", C_SCORE)]:
            a = jt(odds, T_LABEL, C_ODDS)
            b = mt(calc, WHITE, 0.6)
            r = mt(r"\rightarrow", C_DIM, 0.6)
            o = chip(out, c, T_LABEL, width=2.0)
            exs.add(VGroup(a, b, r, o))
        for i, e in enumerate(exs):
            e[0].move_to([-4.2, -i * 0.62, 0])
            e[1].move_to([-3.4, -i * 0.62, 0], aligned_edge=LEFT)
            e[2].move_to([1.0, -i * 0.62, 0])
            e[3].move_to([2.4, -i * 0.62, 0])
        block = VGroup(eq, rules, exs).arrange(DOWN, buff=0.55)
        fit(block)
        self.play(Write(eq), run_time=1.2)
        self.wait(0.4)
        self.cap("Capped at 500 yen and rounded to 100 yen.", C_DIM)
        self.play(LaggedStart(*[FadeIn(r, shift=UP * 0.1) for r in rules], lag_ratio=0.2),
                  run_time=1.0)
        self.wait(0.4)
        self.cap("One horse at EV 1.20, at three prices.", C_SCORE)
        for e in exs:
            self.play(FadeIn(e[0]), Write(e[1]), run_time=0.8)
            self.play(GrowFromEdge(e[2], LEFT), FadeIn(e[3], shift=LEFT * 0.1), run_time=0.6)
            self.wait(0.3)
        self.wait(0.8)
        self.clear_stage()

        # --- 価格ごとに必要な期待値 -----------------------------------------
        self.cap("Longer odds need a bigger edge to be bought.", C_V)

        def P(o, e):
            return np.array([-4.0 + o * 0.15, -1.6 + (e - 1.0) * 10.0, 0])

        ax_x = Line(P(0, 1.0), P(56, 1.0), stroke_color=C_DIM, stroke_width=2)
        ax_y = Line(P(0, 1.0), P(0, 1.31), stroke_color=C_DIM, stroke_width=2)
        tx = VGroup(*[jt(str(o), T_MICRO, C_DIM).next_to(P(o, 1.0), DOWN, buff=0.14)
                      for o in (1, 10, 20, 30, 40, 50)])
        ty = VGroup(*[jt(f"{e:.2f}", T_MICRO, C_DIM).next_to(P(0, e), LEFT, buff=0.14)
                      for e in (1.0, 1.1, 1.2, 1.3)])
        xl = jt("odds", T_LABEL, C_ODDS).next_to(ax_x, DOWN, buff=0.50)
        yl = jt("EV needed", T_LABEL, C_SCORE).next_to(ax_y, UP, buff=0.18)

        def need(o):
            return 1.0 + 50.0 * (o - 1.0) / 10000.0

        ln = Line(P(1, need(1)), P(55, need(55)), stroke_color=C_V, stroke_width=3.5)
        area = Polygon(P(1, need(1)), P(55, need(55)), P(55, 1.31), P(1, 1.31),
                       stroke_width=0, fill_color=C_V, fill_opacity=0.10)
        area_l = jt("bought", T_LABEL, C_V).move_to(P(14, 1.24))
        pts = VGroup()
        for o, lab in [(5, "1.02"), (20, "1.095"), (50, "1.245")]:
            d = Dot(P(o, need(o)), radius=0.08, color=WHITE)
            t = jt(lab, T_NOTE, WHITE).next_to(d, UP if o == 5 else UL, buff=0.14)
            pts.add(VGroup(d, t))
        plot = VGroup(area, ax_x, ax_y, tx, ty, xl, yl, ln, area_l, pts)
        fit(plot)
        self.play(Create(ax_x), Create(ax_y), FadeIn(tx), FadeIn(ty), FadeIn(xl), FadeIn(yl),
                  run_time=0.9)
        self.play(Create(ln), FadeIn(area), FadeIn(area_l), run_time=1.2)
        self.play(LaggedStart(*[FadeIn(p, scale=0.7) for p in pts], lag_ratio=0.4),
                  run_time=1.6)
        self.wait(1.4)
        self.clear_stage()

    # ============================================================ 7. validation
    def act7_validation(self):
        """Forward validation as a staircase, then ROI with 95% intervals by period."""
        self.set_act(7, "validation", C_V)
        self.cap("Each year is predicted using only earlier years.", C_V)

        def X(y):
            return -4.6 + (y - 2004) * 0.40

        years = [2009, 2010, 2011, None, 2026]
        rows = VGroup()
        for i, y in enumerate(years):
            yy = 1.0 - i * 0.52
            if y is None:
                rows.add(mt(r"\vdots", C_DIM, 0.6).move_to([X(2015), yy, 0]))
                continue
            train = Rectangle(width=X(y) - X(2004.6), height=0.30, stroke_width=0,
                              fill_color=C_DIM, fill_opacity=0.45)
            train.move_to([(X(2004.6) + X(y)) / 2, yy, 0])
            test = Rectangle(width=X(y + 1) - X(y), height=0.30, stroke_width=0,
                             fill_color=C_V, fill_opacity=0.9).move_to([(X(y) + X(y + 1)) / 2,
                                                                         yy, 0])
            lab = jt(str(y), T_NOTE, C_V).next_to([X(2004), yy, 0], LEFT, buff=0.3)
            rows.add(VGroup(train, test, lab))
        axis = Line([X(2004), -1.45, 0], [X(2027), -1.45, 0], stroke_color=C_DIM,
                    stroke_width=1.5)
        ticks = VGroup(*[jt(str(y), T_MICRO, C_DIM).move_to([X(y) + 0.2, -1.72, 0])
                         for y in (2004, 2009, 2018, 2023, 2026)])
        legend = VGroup(
            VGroup(Square(0.2, stroke_width=0, fill_color=C_DIM, fill_opacity=0.45),
                   jt("trained on", T_NOTE, C_DIM)).arrange(RIGHT, buff=0.15),
            VGroup(Square(0.2, stroke_width=0, fill_color=C_V, fill_opacity=0.9),
                   jt("predicted", T_NOTE, C_V)).arrange(RIGHT, buff=0.15),
        ).arrange(RIGHT, buff=0.7)
        stair = VGroup(rows, axis, ticks)
        legend.next_to(stair, UP, buff=0.40)
        note = jt("62,182 races", T_LABEL, WHITE).next_to(stair, DOWN, buff=0.40)
        fit(VGroup(legend, stair, note))
        self.play(FadeIn(legend), Create(axis), FadeIn(ticks), run_time=0.8)
        # 1 年ずつ、学習の範囲が伸びて次の年を予測する
        for r in rows:
            if isinstance(r, VGroup) and len(r) == 3:
                self.play(GrowFromEdge(r[0], LEFT), FadeIn(r[2]), run_time=0.5)
                self.play(FadeIn(r[1], shift=RIGHT * 0.1), run_time=0.35)
            else:
                self.play(FadeIn(r), run_time=0.3)
        self.play(FadeIn(note, shift=UP * 0.1), run_time=0.5)
        self.wait(1.0)
        self.clear_stage()

        # --- 回収率と 95% 区間 ----------------------------------------------
        self.cap("2009--2026: win bets return 1.126, place bets 1.135.", C_V)

        def Y(r):
            return -1.7 + (r - 0.88) * 9.0

        periods = [("2009--2026", (1.126, 1.075, 1.180), (1.135, 1.093, 1.176)),
                   ("2018--2026", (1.115, 1.048, 1.188), (1.054, 0.984, 1.129)),
                   ("2023--2026", (1.080, 0.980, 1.186), (1.019, 0.909, 1.135))]
        gx = [-3.0, 0.4, 3.8]
        ax = Line([-4.6, Y(0.88), 0], [5.0, Y(0.88), 0], stroke_color=C_DIM, stroke_width=1.5)
        ay = Line([-4.6, Y(0.88), 0], [-4.6, Y(1.22), 0], stroke_color=C_DIM, stroke_width=1.5)
        yt = VGroup(*[jt(f"{r:.2f}", T_MICRO, C_DIM).next_to([-4.6, Y(r), 0], LEFT, buff=0.14)
                      for r in (0.90, 1.00, 1.10, 1.20)])
        be = DashedLine([-4.6, Y(1.0), 0], [5.0, Y(1.0), 0], stroke_color=WHITE,
                        stroke_width=1.8, dash_length=0.08)
        be_l = jt("break-even", T_MICRO, WHITE).next_to(be, RIGHT, buff=0.12)
        groups = VGroup()
        for (name, w, p), x in zip(periods, gx):
            g = VGroup()
            for (r, lo, hi), dx, c in [(w, -0.45, C_SCORE), (p, 0.45, C_V)]:
                whisk = Line([x + dx, Y(lo), 0], [x + dx, Y(hi), 0], stroke_color=c,
                             stroke_width=3)
                caps_ = VGroup(*[Line([x + dx - 0.12, Y(v), 0], [x + dx + 0.12, Y(v), 0],
                                      stroke_color=c, stroke_width=3) for v in (lo, hi)])
                d = Dot([x + dx, Y(r), 0], radius=0.09, color=c)
                t = jt(f"{r:.3f}", T_NOTE, c).next_to(d, RIGHT if dx > 0 else LEFT, buff=0.16)
                g.add(VGroup(whisk, caps_, d, t))
            g.add(jt(name, T_LABEL, WHITE).move_to([x, Y(0.88) - 0.32, 0]))
            groups.add(g)
        legend = VGroup(
            VGroup(Dot(radius=0.08, color=C_SCORE), jt("win", T_NOTE, C_SCORE)).arrange(RIGHT,
                                                                                    buff=0.12),
            VGroup(Dot(radius=0.08, color=C_V), jt("place", T_NOTE, C_V)).arrange(RIGHT,
                                                                              buff=0.12),
            jt("bars: 95% interval", T_NOTE, C_DIM),
        ).arrange(RIGHT, buff=0.6)
        chart = VGroup(ax, ay, yt, be, be_l, groups)
        legend.next_to(chart, UP, buff=0.35)
        fit(VGroup(legend, chart))

        def grow(g):
            # 区間の線が点から上下に伸びる
            return AnimationGroup(*[AnimationGroup(FadeIn(b[2], scale=0.5), GrowFromCenter(b[0]),
                                                   FadeIn(b[1]), FadeIn(b[3]))
                                    for b in g[:2]], FadeIn(g[2]))

        self.play(Create(ax), Create(ay), FadeIn(yt), Create(be), FadeIn(be_l), FadeIn(legend),
                  run_time=0.9)
        self.play(grow(groups[0]), run_time=1.0)
        self.wait(1.0)
        self.cap("Since 2018: 1.115 on win, 1.054 on place.", C_ODDS)
        self.play(grow(groups[1]), run_time=1.0)
        self.wait(1.0)
        self.cap("Since 2023, both intervals cross 1.00.", C_SCORE)
        self.play(grow(groups[2]), run_time=1.0)
        self.play(Indicate(be, color=C_SCORE, scale_factor=1.0),
                  Indicate(VGroup(groups[2][0][0], groups[2][1][0]), color=WHITE,
                           scale_factor=1.1), run_time=1.0)
        self.wait(1.6)
        self.clear_stage()
