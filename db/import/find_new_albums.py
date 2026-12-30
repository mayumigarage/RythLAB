#!/usr/bin/env python3
"""確定したアーティストが参加している「Various Artists」のアルバムを iTunes Search API で探す。

使い方:
  python3 db/import/find_new_albums.py ids     # アーティスト名 → Apple の ID を apple_artists.json に追記
  python3 db/import/find_new_albums.py albums  # 新しいアルバムを raw_local/new_albums.md に出力
      --since YYYY-MM-DD  この日以降の発売分を対象にする（省略時は1年前から）
      --max N             1回で曲目を取るアルバム数の上限（省略時 40。残りは次回）

対象アーティストは docs/artist-candidates.md の [x]。割合の計算に raw_local/artist_counts.csv を使う
（先に count_artists.py を実行する）。
ids で自動で決まらなかったアーティストは、apple_artists.json の ids を手で埋める。
負荷をかけないため 1 リクエストごとに 4 秒待つ。失敗したら再試行せずに止まる（取得済みの分は残る）。
"""
import argparse
import csv
import datetime
import json
import pathlib
import re
import subprocess
import time
import urllib.parse

from count_artists import norm, rows, split_artists

HERE = pathlib.Path(__file__).parent
CANDIDATES = HERE.parent.parent / "docs" / "artist-candidates.md"
IDS = HERE / "apple_artists.json"
OUT = HERE / "raw_local"
CACHE = OUT / "albums_cache.json"
REPORT = OUT / "new_albums.md"
COUNTS = OUT / "artist_counts.csv"

WAIT = 4
# Apple 側が別の表記で登録しているアーティスト
ALIASES = {"かめりあ": ["Camellia"], "モリモリあつし": ["Morimori Atsushi"], "大谷智哉": ["Tomoya Ohtani"]}
RECOMMEND = 0.5  # 参加者のうち対象曲があるアーティストの割合がこれ以上なら「おすすめ」（仮）
VARIOUS = {norm(s) for s in ("Various Artists", "ヴァリアス・アーティスト", "V.A.")}
SOUNDTRACK = re.compile(r"sound\s*tracks?|サウンドトラック|sound collection|\bOST\b", re.I)


def api(path, **params):
    time.sleep(WAIT)
    url = f"https://itunes.apple.com/{path}?{urllib.parse.urlencode({**params, 'country': 'JP'})}"
    run = subprocess.run(["curl", "-sSf", "--max-time", "30", url], capture_output=True)
    if run.returncode:
        raise SystemExit("取得に失敗したので中止: " + run.stderr.decode("utf-8", "replace").strip())
    return json.loads(run.stdout.decode("utf-8"))["results"]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def write_json(path, data):
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")


def confirmed():
    names = []
    for line in CANDIDATES.read_text(encoding="utf-8-sig").splitlines():
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line)]
        if len(cells) > 3 and cells[1].lower() == "[x]":
            names.append(cells[2].replace("\\", ""))
    return names


def title_key(title):
    """括弧書きや「 - Single」などの後ろを除いて、曲名を比べられる形にする。"""
    return norm(re.split(r"\s*[(\[（【]|\s+-\s+", title)[0] or title)


def game_titles():
    titles = {}
    for _, title, artist, _ in rows():
        for a in split_artists(artist):
            titles.setdefault(norm(a), set()).add(title_key(title))
    return titles


def resolve_ids():
    """名前が一致する ID の曲名を音ゲーの曲名と照らし、一致があるものを採用する。"""
    table = read_json(IDS)
    titles = game_titles()
    todo = [n for n in confirmed() if n not in table]
    print(f"未登録 {len(todo)} 組")
    for name in todo:
        spellings = [name] + ALIASES.get(name, [])
        keys = {norm(s) for s in spellings}
        candidates = {}
        for spelling in spellings:
            for r in api("search", term=spelling, media="music", entity="musicArtist", limit=10):
                if "artistId" in r:
                    candidates[r["artistId"]] = {"id": r["artistId"], "name": r["artistName"],
                                                 "genre": r.get("primaryGenreName", ""),
                                                 "url": r.get("artistLinkUrl", "").split("?")[0]}
        exact = [c for c in candidates.values() if norm(c["name"]) in keys][:5]
        known = set().union(*(titles.get(k, set()) for k in keys))
        for c in exact:
            songs = api("lookup", id=c["id"], entity="song", limit=200)
            c["matched"] = sorted({s["trackName"] for s in songs
                                   if s.get("wrapperType") == "track" and title_key(s["trackName"]) in known})[:3]
        matched = [c for c in exact if c["matched"]]
        if matched:
            table[name] = {"ids": [c["id"] for c in matched], "status": "曲名一致", "matches": matched}
        elif len(exact) == 1:
            table[name] = {"ids": [exact[0]["id"]], "status": "名前のみ（要確認）", "matches": exact}
        else:
            table[name] = {"ids": [], "status": "未定", "candidates": exact or list(candidates.values())[:5]}
        write_json(IDS, table)
        print(table[name]["status"], name, len(table[name]["ids"]), sep="	", flush=True)
    for status in ("曲名一致", "名前のみ（要確認）", "未定"):
        found = [n for n, v in table.items() if v["status"] == status]
        print(f"{status}: {len(found)} 組", found if status != "曲名一致" else "")


def is_various(track):
    return norm(track.get("collectionArtistName", "")) in VARIOUS


def participants(tracks):
    """曲のアーティスト欄を分割した一覧。feat. より後ろ（歌など）は数えない。"""
    found = {}
    for t in tracks:
        main = re.split(r"[(\[]?\s*\b(?:feat|ft)\.", t["artist"], flags=re.I)[0]
        for a in split_artists(main):
            found.setdefault(norm(a), a)
    return found


def find_albums(since, limit):
    ids = read_json(IDS)
    names = confirmed()
    targets = [(n, i) for n in names for i in ids.get(n, {}).get("ids", [])]
    if not targets:
        raise SystemExit("ID が1件もありません。先に ids を実行してください。")
    if not COUNTS.exists():
        raise SystemExit("raw_local/artist_counts.csv がありません。先に count_artists.py を実行してください。")
    with open(COUNTS, encoding="utf-8-sig", newline="") as f:
        originals = {norm(r["アーティスト"]) for r in csv.DictReader(f) if int(r["対象曲数"]) > 0}

    # 1. アーティストごとの新しい順の曲から、Various Artists のアルバムを集める
    albums = {}
    print(f"{len(targets)} 件の ID を確認")
    for name, artist_id in targets:
        results = api("lookup", id=artist_id, entity="song", sort="recent", limit=200)
        for t in results:
            if t.get("wrapperType") != "track" or not is_various(t):
                continue
            a = albums.setdefault(str(t["collectionId"]), {"name": t["collectionName"], "date": "", "via": []})
            a["date"] = max(a["date"], t.get("releaseDate", "")[:10])
            if name not in a["via"]:
                a["via"].append(name)
    albums = {k: v for k, v in albums.items() if v["date"] >= since}

    # 2. 曲目をまだ取っていないアルバムを新しい順に取る
    cache = read_json(CACHE)
    today = datetime.date.today().isoformat()
    # 曲目が空で返ったアルバムは保存せず、次回も取り直す
    cache = {k: v for k, v in cache.items() if v["tracks"]}
    todo = sorted((k for k in albums if k not in cache), key=lambda k: albums[k]["date"], reverse=True)
    print(f"{since} 以降: {len(albums)} 枚、未取得 {len(todo)} 枚のうち {min(limit, len(todo))} 枚を取得")
    for key in todo[:limit]:
        tracks = [{"title": t["trackName"], "artist": t["artistName"]}
                  for t in api("lookup", id=key, entity="song", limit=200) if t.get("wrapperType") == "track"]
        cache[key] = {"first_seen": today, "tracks": tracks}
        write_json(CACHE, cache)

    # 3. 出力
    confirmed_keys = {norm(n) for n in names}
    rows = []
    for key, album in albums.items():
        if key not in cache:
            continue
        people = participants(cache[key]["tracks"])
        if not people:
            continue
        hit = sum(k in originals or k in confirmed_keys for k in people)
        rows.append({**album, "id": key, "tracks": len(cache[key]["tracks"]), "hit": hit, "people": len(people),
                     "ratio": hit / len(people), "new": cache[key]["first_seen"] == today,
                     "confirmed": sorted({v for k, v in people.items() if k in confirmed_keys} | set(album["via"]))})
    rows.sort(key=lambda r: r["date"], reverse=True)

    def table(title, items):
        lines = [f"## {title}（{len(items)} 枚）", "",
                 "| 発売日 | アルバム | 曲数 | 該当/参加 | 確定アーティスト | 今回 |", "|---|---|---|---|---|---|"]
        for r in items:
            cell = r["name"].replace("|", "\\|").replace("*", "\\*")
            who = "、".join(r["confirmed"]).replace("*", "\\*")
            lines.append(f"| {r['date']} | [{cell}](https://music.apple.com/jp/album/{r['id']}) | {r['tracks']} "
                         f"| {r['hit']}/{r['people']} | {who} | {'新規' if r['new'] else ''} |")
        return lines + [""]

    soundtracks = [r for r in rows if SOUNDTRACK.search(r["name"])]
    others = [r for r in rows if r not in soundtracks]
    pending = sum(not cache.get(k, {}).get("tracks") for k in albums)
    REPORT.write_text("\n".join(
        [f"# アルバム候補（{today} 作成、{since} 以降の発売）", "",
         f"「該当」は参加者のうち、対象曲（ポップス系・ボカロ系を除く曲）があるか確定済みのアーティストの数。曲目が未取得: {pending} 枚。", ""]
        + table(f"おすすめ（該当 {RECOMMEND:.0%} 以上）", [r for r in others if r["ratio"] >= RECOMMEND])
        + table("その他", [r for r in others if r["ratio"] < RECOMMEND])
        + table("サウンドトラックらしいもの", soundtracks)), encoding="utf-8")
    print(f"出力: {REPORT}（未取得 {pending} 枚）")


def main():
    year_ago = (datetime.date.today() - datetime.timedelta(days=365)).isoformat()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["ids", "albums"])
    parser.add_argument("--since", default=year_ago)
    parser.add_argument("--max", type=int, default=40)
    args = parser.parse_args()
    if args.command == "ids":
        resolve_ids()
    else:
        find_albums(args.since, args.max)


if __name__ == "__main__":
    main()
