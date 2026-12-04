#!/usr/bin/env python3
"""太鼓の達人 / SOUND VOLTEX / DDR の公式曲一覧を取得して raw_local/ に JSON で保存する。

使い方: python3 db/import/fetch_other_games.py [taiko|sdvx|ddr ...]
負荷をかけないため 1 リクエストごとに 2 秒待つ。出力はコミットしない。
"""
import html
import json
import pathlib
import re
import subprocess
import sys
import time

OUT = pathlib.Path(__file__).parent / "raw_local"
WAIT = 2


def get(url):
    time.sleep(WAIT)
    return subprocess.run(
        ["curl", "-sSf", "--max-time", "60", "-H", "Accept-Language: ja", url],
        check=True, capture_output=True,
    ).stdout.decode("utf-8")


def text(s):
    s = re.sub(r"<[^>]+>", "", s)
    return " ".join(html.unescape(s).split())


def taiko():
    genres = {
        "pops": "ポップス", "kids": "キッズ", "anime": "アニメ", "vocaloid": "ボーカロイド曲",
        "game": "ゲームミュージック", "variety": "バラエティ", "classic": "クラシック",
        "namco": "ナムコオリジナル",
    }
    songs = []
    for page, genre in genres.items():
        body = get(f"https://taiko.namco-ch.net/taiko/songlist/{page}.php")
        n = len(songs)
        for th in re.findall(r"<tr>\s*<th>(.*?)</th>", body, re.S):
            th = re.sub(r'<span class="new">.*?</span>', "", th, flags=re.S)
            artist = re.search(r"<p>(.*?)</p>", th, re.S)
            songs.append({
                "title": text(re.sub(r"<p>.*?</p>", "", th, flags=re.S)),
                "artist": text(artist.group(1)) if artist else "",
                "genres": [genre],
            })
        print(f"taiko {genre}: {len(songs) - n}", flush=True)
    return songs


def sdvx():
    url = "https://p.eagate.573.jp/game/sdvx/vii/music/index.html?page={}"
    first = get(url.format(1))
    select = re.search(r'<select id="search_page".*?</select>', first, re.S).group(0)
    last = max(int(v) for v in re.findall(r'value="(\d+)"', select))
    songs = []
    for page in range(1, last + 1):
        body = first if page == 1 else get(url.format(page))
        for block in re.split(r'<div class="music">', body)[1:]:
            info = re.search(r'<div class="info">\s*<p>(.*?)</p>\s*<p>(.*?)</p>', block, re.S)
            head = block.split('<div class="cat">')[0]
            genres = [text(g) for g in re.findall(r'<div class="genre [^"]*">(.*?)</div>', head)]
            songs.append({
                "title": text(info.group(1)),
                "artist": text(info.group(2)),
                "genres": [g for g in genres if g],
            })
        print(f"sdvx {page}/{last}: {len(songs)}", flush=True)
    return songs


def ddr():
    url = ("https://p.eagate.573.jp/game/ddr/ddrworld/music/index.html"
           "?offset={}&filter={}&filtertype=0&playmode=2")
    # filter=7 が全曲。1〜6 はジャンル
    names = {7: None, 1: "FIRST STEP", 2: "POP MUSIC", 3: "VIRTUAL POP",
             4: "ANIME & GAME", 5: "TOUHOU", 6: "FOR MUSIC GAMERS"}
    songs = {}
    for f, genre in names.items():
        first = get(url.format(0, f))
        last = max([int(v) for v in re.findall(r"offset=(\d+)&(?:amp;)?filter=", first)] or [0])
        for offset in range(last + 1):
            body = first if offset == 0 else get(url.format(offset, f))
            rows = re.findall(
                r'<div class="music-title">(.*?)</div>\s*<div class="artist">(.*?)</div>', body, re.S)
            for title, artist in rows:
                key = (text(title), text(artist))
                song = songs.setdefault(key, {"title": key[0], "artist": key[1], "genres": []})
                if genre and genre not in song["genres"]:
                    song["genres"].append(genre)
            print(f"ddr filter={f} {offset + 1}/{last + 1}: {len(songs)}", flush=True)
    return list(songs.values())


def main():
    OUT.mkdir(exist_ok=True)
    funcs = {"taiko": taiko, "sdvx": sdvx, "ddr": ddr}
    for name in sys.argv[1:] or funcs:
        songs = funcs[name]()
        if not songs:
            sys.exit(f"{name}: 0 件。ページ構造が変わった可能性がある")
        (OUT / f"{name}.json").write_text(
            json.dumps(songs, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{name}: {len(songs)} 曲を保存")


if __name__ == "__main__":
    main()
