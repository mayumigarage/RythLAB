#!/usr/bin/env python3
"""公式の曲一覧ページが無い（または使えない）タイトルの曲リストを、非公式データなどから取得して raw_local/ に保存する。

使い方: python3 db/import/fetch_unofficial_games.py [iidx|prsk|musedash|arcaea|phigros|cytus2|deemo|bof|osu ...]
取得元: textage (IIDX) / sekai-master-db-diff (プロセカ) / musedash.moe (Muse Dash) / BMS Search (BOF の曲)
        / osu! の Featured Artist (osu、オリジナル曲のみ) / Fandom wiki (ほか)
負荷をかけないため 1 リクエストごとに 2 秒待つ。出力はコミットしない。
robots.txt で拒否している remywiki.com と v-archive.net の /db/ /api/ は使わない。
"""
import html
import json
import re
import sys
import urllib.parse

from fetch_other_games import OUT, get, text


def song(title, artist, genre=None):
    return {"title": title, "artist": artist, "genres": [genre] if genre else []}


def unique(songs):
    return list({(s["title"], s["artist"]): s for s in songs}.values())


def iidx():
    # textage の曲名テーブル。家庭用の収録曲や削除曲も含む
    body = get("https://textage.cc/score/titletbl.js", encoding="cp932", errors="replace")
    body = body[body.index("titletbl={"):]
    body = re.sub(r"/\*.*?\*/", "", body[:body.index("\n};")], flags=re.S)
    string = r'"((?:[^"\\]|\\.)*)"'
    row = re.compile(
        rf"^'(\w+)'\s*:\s*\[\s*\w+\s*,\s*\w+\s*,\s*\w+\s*,\s*{string}\s*,\s*{string}\s*,\s*{string}"
        rf"(?:\.fontcolor\([^)]*\))?(?:\s*,\s*{string})?", re.M)
    songs = []
    for key, genre, artist, title, subtitle in row.findall(body):
        if key == "__dmy__":
            continue
        name = re.sub(r"<br\s*/?>", " ", f"{title} {subtitle}")
        songs.append(song(text(name), text(artist), text(genre)))
    return unique(songs)


def prsk():
    rows = json.loads(get("https://raw.githubusercontent.com/Sekai-World/sekai-master-db-diff/main/musics.json"))
    return [song(r["title"], "" if r["composer"] == "-" else r["composer"],
                 "書き下ろし" if r["isNewlyWrittenMusic"] else "既存曲") for r in rows]


def musedash():
    albums = json.loads(get("https://api.musedash.moe/albums"))
    return unique(song(m["name"], m["author"], a["title"])
                  for a in albums.values() for m in a["music"].values())


def fandom(wiki, **params):
    query = urllib.parse.urlencode({**params, "format": "json", "formatversion": 2})
    return json.loads(get(f"https://{wiki}.fandom.com/api.php?{query}"))


def wiki_tables(wiki, page):
    """ページ内の表のうち、見出しに Song と Artist がある表の (曲名, アーティスト) を返す。"""
    body = fandom(wiki, action="parse", page=page, prop="text")["parse"]["text"]

    def cell(c):
        c = re.sub(r"<br\s*/?>", " ", c)
        return " ".join(html.unescape(re.sub(r"<[^>]+>", "", c)).split())

    for table in re.findall(r"<table.*?</table>", body, re.S):
        head = None
        for tr in re.findall(r"<tr.*?</tr>", table, re.S):
            cells = [cell(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
            if head is None:
                if "Song" in cells and "Artist" in cells:
                    head = cells.index("Song"), cells.index("Artist")
            elif len(cells) > max(head) and cells[head[0]] not in ("", "Song"):
                yield cells[head[0]], cells[head[1]]


def arcaea():
    return unique(song(t, a) for t, a in wiki_tables("arcaea", "Songs_by_Level"))


def phigros():
    return unique(song(t, a) for t, a in wiki_tables("phigros", "Songs"))


def cytus2():
    return unique(song(t, a) for t, a in wiki_tables("cytus", "All_Cytus_II_Songs"))


def deemo_artist(page):
    """アーティスト名は infobox の Artist 欄。初代は欄が無いことが多く、カテゴリ「Songs by 名前」にある。"""
    src = re.sub(r"<!--.*?-->", "", page["content"], flags=re.S)
    src = src.replace("{{!}}", "|")
    src = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", src)
    field = re.search(r"^[ \t]*\|[ \t]*Artist[ \t]*=[ \t]*(.*?)[ \t]*(?:\}\}|\|[ \t]*\w+[ \t]*=.*)?$", src, re.M)
    artist = text(re.sub(r"<br\s*/?>", " ", field.group(1))).replace("'''", "") if field else ""
    if artist:
        return artist
    prefix = "Category:Songs by "
    return " & ".join(c[len(prefix):] for c in sorted(page["categories"]) if c.startswith(prefix))


def deemo():
    songs = []
    for category, game in (("Category:Songs", "DEEMO"), ("Category:DEEMO_II_Songs", "DEEMO II")):
        pages, cont = {}, {}
        while True:
            res = fandom("deemo", action="query", generator="categorymembers", gcmtitle=category,
                         gcmnamespace=0, gcmlimit=50, prop="revisions|categories", rvprop="content",
                         rvslots="main", cllimit="max", **cont)
            # 本文とカテゴリは別の応答に分かれて返ることがあるので、ページごとにまとめる
            for page in res.get("query", {}).get("pages", []):
                got = pages.setdefault(page["title"], {"content": "", "categories": set()})
                if "revisions" in page:
                    got["content"] = page["revisions"][0]["slots"]["main"]["content"]
                got["categories"].update(c["title"] for c in page.get("categories", []))
            print(f"{game}: {len(pages)}", flush=True)
            if "continue" not in res:
                break
            cont = res["continue"]
        for title, page in pages.items():
            title = re.sub(r" \((DEEMO( II)?|Deemo( II)?)\)$", "", title)
            songs.append(song(title, deemo_artist(page), game))
    return songs


# BOF（BMS OF FIGHTERS）の本戦の名前。G2R2014・G2R2018 と「大血戦」もその年の BOF なので含める
BOF = re.compile(r"BMS OF FIGHTERS|^BOF|^G2R")
# おまけ企画（ネタ曲部門の FOON、前哨戦、反省会など）は含めない
NOT_BOF = re.compile(r"FOON|preliminary|前夜祭|前哨戦|反省会|懺悔室|場外乱闘")


def bms_search(path):
    # BMS Search の API。上限は 100 件/回なので、空のページが返るまで offset を進める
    offset = 0
    while True:
        rows = json.loads(get(f"https://api.bmssearch.net/v1/{path}?limit=100&offset={offset}"))
        if not rows:
            return
        yield from rows
        offset += 100


def bof():
    # 大会の一覧から BOF の本戦を選び、大会ごとの曲を取る。ジャンル欄には大会名を入れる
    events = {e["id"]: e["name"] for e in bms_search("exhibitions/search")
              if BOF.search(e["name"]) and not NOT_BOF.search(e["name"])}
    songs = []
    for event_id, name in events.items():
        for r in bms_search(f"exhibitions/{event_id}/bmses"):
            title, artist = text(r["title"]).strip(), text(r["artist"]).strip()
            if title:
                songs.append(song(title, artist, name))
        print(f"bof: {name} まで {len(songs)} 件", flush=True)
    return unique(songs)


def osu():
    # osu! の Featured Artist（osu! が公認した、osu! 向けのオリジナル曲）だけを取る。
    # 一般の譜面（ライセンス曲・カバーを含む）は対象外。トラック一覧は 50 件ずつ、cursor_string で次のページへ進む。
    # title は "アーティスト - 曲名" の形が多い。前半に Featured Artist 名が入っていれば前半を外すだけ（共作曲は参加者ごとに 1 件ずつ載る）。
    # 入っていなければ、Featured Artist 欄はレーベル・コミュニティ名（osu! community music、Liquicity など）なので、前半を実際のアーティストにする
    songs, cursor = [], ""
    while True:
        url = "https://osu.ppy.sh/beatmaps/artists/tracks" + (f"?cursor_string={cursor}" if cursor else "")
        page = json.loads(get(url, accept="application/json"))
        for t in page["artist_tracks"]:
            artist, title = t["artist"]["name"], text(t["title"])
            head, sep, rest = title.partition(" - ")
            if sep:
                title = rest
                if artist.casefold() not in head.casefold() and head.casefold() not in artist.casefold():
                    artist = head.strip()
            songs.append(song(title, artist, t.get("genre")))
        cursor = page.get("cursor_string")
        if not page["artist_tracks"] or not cursor:
            break
        if len(songs) % 1000 < 50:
            print(f"osu: {len(songs)}", flush=True)
    return unique(songs)


def main():
    OUT.mkdir(exist_ok=True)
    funcs = {f.__name__: f for f in (iidx, prsk, musedash, arcaea, phigros, cytus2, deemo, bof, osu)}
    for name in sys.argv[1:] or funcs:
        songs = funcs[name]()
        if not songs:
            sys.exit(f"{name}: 0 件。ページ構造が変わった可能性がある")
        (OUT / f"{name}.json").write_text(
            json.dumps(songs, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{name}: {len(songs)} 曲を保存", flush=True)


if __name__ == "__main__":
    main()
