"""YouTube の検索結果から、曲の音源らしい動画を選ぶ（プレイ動画・譜面確認は使わない）。

判定は動画のタイトル・チャンネル名・長さだけで行う。曲名とアーティスト名は取り除いてから
プレイ動画の目印を探すので、曲名に含まれる語（"Hard" など）では外れない。
"""
import re
import unicodedata

# プレイ動画・譜面動画の目印。1つでも当たった動画は使わない。
GAMEPLAY = re.compile("|".join([
    r"譜面|プレイ動画|プレー動画|手元|直撮り|外部出力|実況|フルコン|理論値|全良|初見|叩いてみた",
    r"hand ?cam|hand ?shot|game ?play|play ?through|chart ?(preview|view)|full ?combo|all ?perfect|all ?justice|all ?critical|played by",
    # 難易度名とレベル: MAXIMUM(15) [14+ DX]
    r"(?<![a-z])(maximum|exhaust|advanced|novice|infinite|ultima|re: ?master) ?[\[(]? ?\d{1,2}",
    r"[\[(【] ?1[0-5]\+?( ?(dx|st|でらっくす))? ?[\])】]",
    # クリア結果の略号
    r"(?<![a-z])(puc|uc|ap\+?|fc\+?|ajc?|mfc|pfc|sss\+?)(?![a-z])",
    # 精度（99.73%）と星の数（11★）
    r"\d{2,3}\.\d+ ?%|\d ?[★☆⭐]|[★☆⭐] ?\d",
    # かっこで囲んだ難易度名: [Insane] (MXM) [XCD 17]
    r"[\[(【](easy|normal|hard|expert|master|insane|another|extra|exh|mxm|adv|nov|inf|grv|hvn|vvd|xcd|ultima"
    r"|re: ?master|ftr|byd|etr|future|beyond|eternal)[ +:]*(lv\.? ?)?\d{0,2}\+?[\])】]",
    # レベル表記
    r"(?<![a-z])(lv|level)\.? ?\d",
    r"(?<![a-z])(master|expert|future|beyond|eternal|ftr|byd|etr|mxm|exh|xcd|mas|exp) ?\d{1,2}\+?(?![\d.])",
    r"(?<![a-z])(spa|spl|sph|dpa|dpl)(?![a-z])|\d{1,2}k(hd|mx|nm)|osu!mania",
    r"達人 ?\d|名人 ?\d",
]))

# 音源ではあるが別物のもの。曲名に同じ語があれば問題にしない。
OTHER_VERSION = ["cover", "カバー", "歌ってみた", "弾いてみた", "remix", "bootleg", "nightcore", "instrumental",
                 "クロスフェード", "crossfade", "xfd", "試聴", "耐久", "1 hour", "reaction", "amv"]


def fold(text):
    return unicodedata.normalize("NFKC", text or "").casefold()


def squash(text):
    """記号と空白を落として、表記の違いがあっても部分一致するようにする。"""
    return "".join(ch for ch in fold(text) if ch.isalnum())


def contains(haystack, needle):
    n = squash(needle)
    if not n:  # 記号だけの曲名・アーティスト名
        n, haystack = fold(needle).strip(), fold(haystack)
        return bool(n) and n in haystack
    return n in squash(haystack)


def names_of(artist):
    """連名を分ける。どれか1人でも出てくればそのアーティストの動画とみなす。"""
    parts = re.split(r"(?i)\s*(?:feat\.?|ft\.|\bvs\.?|\bwith\b|[&+×,、/()（）])\s*", artist)
    return [p for p in parts if len(squash(p)) >= 2] or [artist]


def is_gameplay(video_title, title, artist):
    rest = fold(video_title)
    for known in [title, artist, *names_of(artist)]:
        if len(fold(known).strip()) >= 2:
            rest = rest.replace(fold(known).strip(), " ")
    return bool(GAMEPLAY.search(rest))


def score(entry, title, artist):
    """使えない動画は None。使える動画は点が高いほど音源らしい。"""
    video_title, channel = entry.get("title") or "", entry.get("channel") or ""
    if is_gameplay(video_title, title, artist):
        return None
    # "(Short ver.)" "-Grande-" "～上海紅茶館" のような副題を外した曲名
    base = re.sub(r"\s*[(（\[【].*?[)）\]】]\s*|\s+[-~～].*$", " ", title).strip() or title
    by_artist = any(contains(video_title, n) or contains(channel, n) for n in names_of(artist))
    if contains(video_title, title):
        s = 10
    elif contains(video_title, base):
        s = 8
    elif by_artist and not title.isascii():  # 漢字などの曲名は、動画側が英題のことがある
        s = 3
    else:
        return None  # 別の曲・無関係な動画
    v, t = fold(video_title), fold(title)
    exact_title = s > 3
    if by_artist:
        s += 4
    if channel.endswith(" - Topic"):  # YouTube が自動で作る公式音源
        s += 4
    if "official" in v or "公式" in v:
        s += 2
    if "音源" in v or "audio" in v:
        s += 2
    s -= 5 * sum(w in v and w not in t for w in OTHER_VERSION)
    if "autoplay" in v:  # BMS のオートプレイは音はきれいなので、他に無ければ使う
        s -= 2
    duration = entry.get("duration") or 0
    if duration and duration < 60:
        s -= 6
    if duration > 600:
        s -= 8
    if not exact_title and s < 7:  # 曲名が出てこない動画は、減点があれば使わない
        return None
    return s


def pick(entries, title, artist):
    """検索結果（上位順）から1件選ぶ。使える動画が無ければ None。"""
    scored = [(s - 0.3 * i, -i, e) for i, e in enumerate(entries)
              if (s := score(e, title, artist)) is not None]
    return max(scored, key=lambda x: x[:2])[2] if scored else None
