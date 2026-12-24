"""Parser for netkeiba's ``api_get_jra_odds.html`` JSON odds feed.

The endpoint returns *confirmed* (post-close) odds for **every** combination of a
race — not just the winning combo that the ``payouts`` table stores. One request
fetches one ``type``; the response groups results by bet-type code:

    type=1 -> groups "1" (単勝) + "2" (複勝)        # bundled
    type=3 -> "3" 枠連                              (these single-type calls
    type=4 -> "4" 馬連                               return only their own group)
    type=5 -> "5" ワイド
    type=6 -> "6" 馬単
    type=7 -> "7" 三連複
    type=8 -> "8" 三連単

Raw value per combo is ``[v1, v2, popularity]`` (all strings, big numbers carry a
thousands comma e.g. ``"4,002.6"``):
  - single-odds types (単勝/枠連/馬連/馬単/三連複/三連単): v1=odds, v2="0.0"
  - range types (複勝/ワイド): v1=min odds, v2=max odds

Combo keys are concatenated zero-padded 馬番 (枠番 for 枠連): ``"0102"`` / ``"010203"``.

:func:`parse_odds_payload` normalises everything into the **same combo string
format the rest of the app uses** (see ``compute_past_race_odds`` /
``predict_race_with_combinations``), so the ingested data drops straight into
``compute_race_odds_with_sources`` without further translation:

  - 単勝 / 複勝 / 枠連 単穴: ``"3"``
  - 馬連 / ワイド / 三連複: ``"3-7"`` / ``"3-5-7"``  (ascending, "-" 区切り)
  - 馬単 / 三連単:          ``"3→7"`` / ``"3→5→7"`` (着順そのまま, "→" 区切り)
  - 枠連:                   ``"1-2"``                (枠番昇順)
"""

from __future__ import annotations

# odds group code (= netkeiba ``type`` for single-type calls) -> 券種名
_GROUP_TO_BET_TYPE: dict[str, str] = {
    "1": "単勝",
    "2": "複勝",
    "3": "枠連",
    "4": "馬連",
    "5": "ワイド",
    "6": "馬単",
    "7": "三連複",
    "8": "三連単",
}

# 着順を保持する（ordered）券種。それ以外は昇順にソートし、"-" で連結する。
_ORDERED_BET_TYPES = frozenset({"馬単", "三連単"})


def _to_float(raw: str) -> float | None:
    """"4,002.6" / "7.2" -> float。"---.-" 等の未確定値や非数値は None。"""
    if raw is None:
        return None
    cleaned = raw.replace(",", "").strip()
    try:
        return float(cleaned)
    except ValueError:
        return None


def _split_numbers(key: str) -> list[int] | None:
    """"0102" -> [1, 2], "010203" -> [1, 2, 3]。2 桁ずつに分割する。

    桁数が奇数の場合、数値でない場合、"00"（無効な馬番）を含む場合は None。
    """
    if not key or len(key) % 2 != 0:
        return None
    try:
        nums = [int(key[i : i + 2]) for i in range(0, len(key), 2)]
    except ValueError:
        return None
    if any(n <= 0 for n in nums):
        return None
    return nums


def _format_combo(numbers: list[int], bet_type: str) -> str:
    """正規化した combo 文字列を返す（区切り文字と順序は券種ごとに異なる）。"""
    if len(numbers) == 1:
        return str(numbers[0])
    if bet_type in _ORDERED_BET_TYPES:
        return "→".join(str(n) for n in numbers)
    return "-".join(str(n) for n in sorted(numbers))


def parse_live_win_odds(
    payload: dict,
) -> dict[int, tuple[float | None, int | None]]:
    """type=1 の odds payload から、馬番ごとの単勝オッズと人気を取り出す。

    :func:`parse_odds_payload` は確定オッズ専用 (``status=="result"``) で、combo
    文字列を odds.db 用に整形する。この関数は **ライブ (発走前) スナップショット**
    (``status=="middle"``) も受理し、出馬表 ingest が ``entries.odds_win`` /
    ``popularity`` を補完するための馬番ごとの辞書を返す。出馬表ページではオッズと人気を
    JS で後から挿入するため、静的 HTML にはプレースホルダ ("---.-"/"**") しかない。

    Returns:
        ``{馬番: (単勝オッズ or None, 人気 or None)}``。status が result でも
        middle でもない場合、または単勝グループが空の場合は空 dict。
    """
    if not isinstance(payload, dict) or payload.get("status") not in ("result", "middle"):
        return {}

    data = payload.get("data")
    if not isinstance(data, dict):
        return {}

    win_group = (data.get("odds") or {}).get("1")
    if not isinstance(win_group, dict):
        return {}

    out: dict[int, tuple[float | None, int | None]] = {}
    for raw_key, raw_val in win_group.items():
        try:
            umaban = int(str(raw_key))
        except ValueError:
            continue
        if umaban <= 0 or not isinstance(raw_val, (list, tuple)) or not raw_val:
            continue

        win_odds = _to_float(str(raw_val[0]))
        pop: int | None = None
        if len(raw_val) > 2:
            try:
                pop = int(str(raw_val[2]).replace(",", ""))
            except ValueError:
                pop = None
            if pop is not None and pop <= 0:
                pop = None
        out[umaban] = (win_odds, pop)

    return out


def parse_odds_payload(
    payload: dict,
    *,
    accept_live: bool = False,
) -> tuple[str | None, dict[str, dict[str, list[float | int]]]]:
    """netkeiba odds JSON (1 リクエスト分) を正規化する。

    Args:
        payload: ``json.loads`` 済みのレスポンス dict。
        accept_live: True のとき発走前のライブスナップショット (``status=="middle"``) も
            受理する。確定オッズの backfill では False（確定値のみ odds.db に登録する）、
            当日のライブ取り込みでは True（市場の現在のオッズを取得する）を指定する。

    Returns:
        ``(official_datetime, odds)``:
          - official_datetime: ``data.official_datetime`` 文字列（なければ None）。
            確定スナップショットかどうかの判定に使用する。
          - odds: ``{bet_type: {combo: [v1, v2, popularity]}}``。
            v1/v2 は float（オッズに幅のある券種は min/max、それ以外は v2=0.0）、
            popularity は int。status が受理対象外か、odds が空なら ``{}``。
    """
    _accepted = {"result", "middle"} if accept_live else {"result"}
    if not isinstance(payload, dict) or payload.get("status") not in _accepted:
        return None, {}

    data = payload.get("data") or {}
    official_datetime = data.get("official_datetime")
    raw_odds = data.get("odds") or {}

    result: dict[str, dict[str, list[float | int]]] = {}
    for group_code, combos in raw_odds.items():
        bet_type = _GROUP_TO_BET_TYPE.get(str(group_code))
        if bet_type is None or not isinstance(combos, dict):
            continue

        parsed: dict[str, list[float | int]] = {}
        for raw_key, raw_val in combos.items():
            numbers = _split_numbers(str(raw_key))
            if numbers is None:
                continue
            if not isinstance(raw_val, (list, tuple)) or len(raw_val) < 1:
                continue

            v1 = _to_float(str(raw_val[0]))
            if v1 is None:  # 未確定/欠損の odds は除外する（呼び出し側では combo なしとして扱う）
                continue
            v2 = _to_float(str(raw_val[1])) if len(raw_val) > 1 else 0.0
            try:
                pop = int(str(raw_val[2]).replace(",", "")) if len(raw_val) > 2 else 0
            except ValueError:
                pop = 0

            parsed[_format_combo(numbers, bet_type)] = [v1, v2 or 0.0, pop]

        if parsed:
            result[bet_type] = parsed

    return official_datetime, result
