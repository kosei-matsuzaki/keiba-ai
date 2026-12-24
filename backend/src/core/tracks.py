"""競馬場コード (race_id の 5-6 桁目) の定義と、中央・地方の判定。

**予想・学習・評価・画面の対象は中央だけである。** 地方の交流重賞も DB に入れるが、
使うのは馬の過去走としてだけで、対象のレースには含めない。中央の馬が地方で走った分が
無いと、休み明けでもない馬が長期休養明けに見え、確率が不当に下がるため取り込む。
"""

from __future__ import annotations

CENTRAL_COURSES: dict[str, str] = {
    "01": "札幌", "02": "函館", "03": "福島", "04": "新潟", "05": "東京",
    "06": "中山", "07": "中京", "08": "京都", "09": "阪神", "10": "小倉",
}

LOCAL_COURSES: dict[str, str] = {
    "30": "門別", "35": "盛岡", "36": "水沢", "42": "浦和", "43": "船橋",
    "44": "大井", "45": "川崎", "46": "金沢", "47": "笠松", "48": "名古屋",
    "50": "園田", "51": "姫路", "54": "高知", "55": "佐賀",
}

COURSE_CODE_MAP: dict[str, str] = {**CENTRAL_COURSES, **LOCAL_COURSES}

# 中央以外のコードの範囲。LOCAL_COURSES に無いコード (帯広など) も地方とみなす。
LOCAL_CODE_MIN = "11"
LOCAL_CODE_MAX = "99"


def is_central_race_id(race_id: str) -> bool:
    """race_id が中央競馬場 (コード 01〜10) のレースなら True。"""
    return len(race_id) >= 6 and race_id[4:6] in CENTRAL_COURSES


def is_local_race_id(race_id: str) -> bool:
    """race_id が地方競馬場 (コード 11 以上) のレースなら True。"""
    return len(race_id) == 12 and LOCAL_CODE_MIN <= race_id[4:6] <= LOCAL_CODE_MAX
