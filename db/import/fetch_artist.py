#!/usr/bin/env python3
"""1組のアーティストの曲を、なるべく全部集めて曲データ（catalog.db）に足す。アプリがアーティストを開いたときに呼ぶ。

使い方:
  python db/import/fetch_artist.py "アーティスト名" [--data データの場所]
      --find               取らずに、名前で見つかった候補だけを出す（手動で追加するとき、本人を選ぶため）
      --apple ID,ID        人が選んだ ID で取る（--mb も同じ）。曲データに無い人でもよい。選んだ ID は覚えておき、
      --mb ID,ID           次に取り直すときも使う

取り方（collect_artist_songs.py は1組200曲まで。全員分をこの方法で取ると数日かかるので、選んだ人だけにする）:
- Apple: 曲の lookup は 200 曲で打ち切られるので、届いたら新しい順・アルバム・参加盤の曲目からも集める。
  合作や、同じ人の別の ID の曲は lookup に出ないので、名前での検索も足す。
- MusicBrainz: Apple で配信されていない曲（CD だけの曲など）を足す。
どちらも同名の別人がいるので、曲データにある曲名と一致する ID だけを採用する（collect_artist_songs.py と同じ考え方）。
ただし、ほかにもっと一致する ID があるのに1曲しか一致しない ID は、偶然か登録の間違いなので使わない。
Apple は 4 秒、MusicBrainz は 2 秒の間隔をあける。曲の多い人で2〜3分かかる。

出力: <データの場所>/artist_full/<ID>.json。続けて catalog.db を作り直す（build_app_db.py）。
標準出力は途中経過で、最後の1行だけが結果の JSON（アプリが読む）。
"""
import argparse
import datetime
import json
import pathlib
import re
import sqlite3
import sys
import tempfile
import time

import build_app_db
import collect_artist_songs
import find_circle_albums as mb
from build_app_db import artist_file, same_title
from collect_artist_songs import LIMIT, OUT as COLLECTED, songs_of
from count_artists import norm, split_artists
from find_new_albums import ALIASES, IDS, WAIT, read_json, title_key

ALBUMS_AT_ONCE = 40   # 1回の lookup で曲目を取るアルバム数
MB_MAX = 2000         # これより曲が多い人（初音ミクなど）は途中で打ち切る
CANDIDATES = 5        # 同名の ID を調べる数


def spaced(api, host, wait):
    """取得と候補探しが同時に動いても、相手から見た間隔が wait 秒を切らないように、順番を取ってから呼ぶ。"""
    def call(*args, **params):
        con = sqlite3.connect(pathlib.Path(tempfile.gettempdir()) / "rythlab-turns.db", timeout=60, isolation_level=None)
        con.execute("CREATE TABLE IF NOT EXISTS turns (host TEXT PRIMARY KEY, next REAL)")
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT next FROM turns WHERE host=?", (host,)).fetchone()
        now = time.time()
        turn = max(now, min(row[0], now + 60)) if row else now
        con.execute("INSERT OR REPLACE INTO turns VALUES (?,?)", (host, turn + wait))
        con.execute("COMMIT")
        con.close()
        time.sleep(turn - now)
        return api(*args, **params)   # この中でも wait 秒待つ
    return call


api = collect_artist_songs.api = spaced(collect_artist_songs.api, "apple", WAIT)
mb.api = spaced(mb.api, "musicbrainz", mb.WAIT)


def say(text):
    print(text, flush=True)


def known_titles(catalog, keys):
    """曲データにある、この人の曲名。収録曲・同人曲があればそれだけ、無ければ関連曲も使う。"""
    if not catalog.exists():
        return set()
    con = sqlite3.connect(catalog, timeout=30)
    rows = con.execute("SELECT a.name, s.title, s.kind FROM song_artists a JOIN songs s ON s.key = a.key").fetchall()
    con.close()
    mine = [(title, kind) for name, title, kind in rows if norm(name) in keys]
    return {title_key(t) for t, k in mine if k != "related"} or {title_key(t) for t, _ in mine}


def related_keys(catalog):
    if not catalog.exists():
        return set()
    con = sqlite3.connect(catalog, timeout=30)
    keys = {k for k, in con.execute("SELECT key FROM songs WHERE kind = 'related'")}
    con.close()
    return keys


def apple_ids(name, keys):
    for table in (read_json(COLLECTED), read_json(IDS)):
        if table.get(name, {}).get("status") == "曲名一致":
            return table[name]["ids"]
    found = []
    for spelling in [name] + ALIASES.get(name, []):
        for r in api("search", term=spelling, media="music", entity="musicArtist", limit=10):
            if "artistId" in r and norm(r["artistName"]) in keys and r["artistId"] not in found:
                found.append(r["artistId"])
    return found[:CANDIDATES]


def tracks_of_albums(ids):
    out = []
    ids = list(ids)
    for i in range(0, len(ids), ALBUMS_AT_ONCE):
        say(f"Apple のアルバムを調べています {i + 1}〜{min(i + ALBUMS_AT_ONCE, len(ids))} / {len(ids)}枚")
        part = ",".join(str(x) for x in ids[i:i + ALBUMS_AT_ONCE])
        out += [t for t in api("lookup", id=part, entity="song", limit=LIMIT) if t.get("kind") == "song"]
    return out


def matches(titles, known):
    return len({title_key(t) for t in titles} & known)


def is_same_person(n, best):
    """n 曲一致した ID を本人とみなすか。best はほかの ID も含めた最大の一致数。"""
    return n >= 2 or n == best == 1


def credits(track):
    return {norm(a) for a in split_artists(track["artistName"])}


def songs_of_id(artist_id, first, names):
    """この ID の曲。200曲に届いたら、ほかの経路でも集める。"""
    mine = {t["trackId"]: t for t in first}
    if len(first) < LIMIT:
        return mine

    def add(tracks):
        for t in tracks:
            if t.get("artistId") == artist_id or names & credits(t):
                mine.setdefault(t["trackId"], t)
    recent = api("lookup", id=artist_id, entity="song", limit=LIMIT, sort="recent")
    mine.update((t["trackId"], t) for t in recent if t.get("kind") == "song")
    albums = [a["collectionId"] for a in api("lookup", id=artist_id, entity="album", limit=LIMIT)
              if a.get("wrapperType") == "collection"]
    add(tracks_of_albums(albums))
    others = {t["collectionId"] for t in mine.values() if "collectionId" in t} - set(albums)
    add(tracks_of_albums(sorted(others)))   # 参加盤には、ほかの曲も入っていることがある
    return mine


def from_apple(name, keys, known, picked):
    """(採用した ID, 曲)。picked は人が選んだ ID で、曲名の一致を確かめずに使う。"""
    say("Apple で探しています")
    chosen, songs, names, searched, strangers = [], {}, set(keys), set(), set()
    todo, terms = [(i, songs_of(i)) for i in picked or apple_ids(name, keys)], []
    tried = {i for i, _ in todo}
    best = max((matches((t["trackName"] for t in first), known) for _, first in todo), default=0)
    while todo or terms:
        if todo:
            artist_id, first = todo.pop(0)
            if artist_id not in picked and not is_same_person(matches((t["trackName"] for t in first), known), best):
                strangers |= {n for t in first if t.get("artistId") == artist_id for n in credits(t)}
                continue
            chosen.append(artist_id)
            # Apple での名前（削除 → Sakuzyo など）でも探す
            for t in first:
                if t.get("artistId") == artist_id and len(credits(t)) == 1 and norm(t["artistName"]) not in searched:
                    searched.add(norm(t["artistName"]))
                    names |= credits(t)
                    terms.append(t["artistName"])
            songs.update(songs_of_id(artist_id, first, names))
            known = known | {title_key(t["trackName"]) for t in songs.values()}
            continue
        # 合作の曲や、同じ人の別の ID の曲は、ID の lookup では出てこない
        found = [t for t in api("search", term=terms.pop(0), media="music", entity="song", attribute="artistTerm",
                                limit=LIMIT) if t.get("kind") == "song" and names & credits(t)]
        for t in found:
            if len(credits(t)) == 1 and t.get("artistId", 0) not in tried | {0} and len(tried) < 2 * CANDIDATES:
                tried.add(t["artistId"])
                todo.append((t["artistId"], songs_of(t["artistId"])))   # 同名の別人かもしれないので、曲名で確かめる
        songs.update((t["trackId"], t) for t in found if len(credits(t)) > 1)
    # 同名の別人がいる名前は、合作の欄だけではどちらか分からないので、ID で決まったものだけにする
    sure = names - strangers
    out = [t for t in songs.values() if t.get("artistId") in chosen or not names & credits(t) or sure & credits(t)]
    return chosen, [{"title": t["trackName"], "artist": t["artistName"], "date": t.get("releaseDate", "")[:10],
                     "from": "apple"} for t in out]


def mb_ids(name, keys):
    saved = read_json(mb.ARTIST_IDS).get(name, {}).get("ids")
    if saved:
        return saved
    found = []
    for spelling in [name] + ALIASES.get(name, []):
        q = mb.quote(spelling)
        for r in mb.api("artist", query=f"artist:{q} OR alias:{q}", limit=10)["artists"]:
            names = {r["name"], r.get("sort-name", "")} | {a["name"] for a in r.get("aliases") or []}
            if keys & {norm(n) for n in names} and r["id"] not in found:
                found.append(r["id"])
    return found[:CANDIDATES]


def from_musicbrainz(name, keys, known, picked):
    """(採用した ID, 曲, 打ち切ったか)"""
    found = []
    say("MusicBrainz で探しています")
    for artist_id in picked or mb_ids(name, keys):
        mine, offset = [], 0
        while True:
            d = mb.api("recording", artist=artist_id, inc="artist-credits", limit=mb.PAGE, offset=offset)
            mine += [r for r in d["recordings"] if not r.get("video")]
            offset += mb.PAGE
            total = d["recording-count"]
            if offset >= min(total, MB_MAX):
                break
            say(f"MusicBrainz の曲を調べています {offset} / {min(total, MB_MAX)}曲")
        found.append((artist_id, mine, total > MB_MAX, matches((r["title"] for r in mine), known)))
    best = max((f[3] for f in found), default=0)
    found = [f for f in found if f[0] in picked or is_same_person(f[3], best)]
    songs = [{"title": r["title"], "artist": mb.credit(r["artist-credit"]), "date": r.get("first-release-date", ""),
              "from": "musicbrainz"} for f in found for r in f[1]]
    return [f[0] for f in found], songs, any(f[2] for f in found)


def merge(songs):
    """同じ曲（シングルとアルバム、Apple と MusicBrainz）を1つにする。表記は先にあるほう、日付は早いほう。"""
    out = {}
    for s in songs:
        cur = out.setdefault(same_title(s["title"]), s)
        if s["date"] and (not cur["date"] or s["date"] < cur["date"]):
            cur["date"] = s["date"]
    return list(out.values())


def find(name):
    """名前で見つかった候補。同名の別人を見分けられるように、Apple は曲名の例、MusicBrainz は説明を付ける。"""
    say("Apple で探しています")
    apple = [{"id": r["artistId"], "name": r["artistName"], "genre": r.get("primaryGenreName", ""), "songs": []}
             for r in api("search", term=name, media="music", entity="musicArtist", limit=10) if "artistId" in r]
    if apple:
        by_id, current = {a["id"]: a for a in apple}, None
        # 複数の ID を渡すと、アーティストごとに「本人の行、曲の行…」の順で返る
        for r in api("lookup", id=",".join(str(i) for i in by_id), entity="song", limit=3):
            if r.get("wrapperType") == "artist":
                current = by_id.get(r["artistId"])
            elif current and r.get("kind") == "song":
                current["songs"].append(r["trackName"])
    say("MusicBrainz で探しています")
    q, note = mb.quote(name), ""
    try:
        people = mb.api("artist", query=f"artist:{q} OR alias:{q}", limit=10)["artists"]
    except SystemExit:
        people, note = [], "MusicBrainz は混雑などで探せませんでした"
    return {"apple": apple, "note": note, "musicbrainz": [
        {"id": r["id"], "name": r["name"], "area": r.get("area", {}).get("name", ""),
         "detail": r.get("disambiguation", "")} for r in people]}


def collect(name, catalog, old, picked):
    keys = {norm(s) for s in [name] + ALIASES.get(name, [])}
    known = known_titles(catalog, keys)
    if not known and not picked:
        raise SystemExit(f"曲データに「{name}」の曲がありません")
    chosen = picked or {"apple": [], "musicbrainz": []}
    # おすすめから取る、曲データに無い人: MusicBrainz の曲名を手がかりに、Apple の本人も探す
    early = None
    if chosen.get("auto_apple") and not chosen["apple"]:
        early = from_musicbrainz(name, keys, known, chosen["musicbrainz"])
        known = known | {title_key(s["title"]) for s in early[1]}
        if not known:
            raise SystemExit(f"「{name}」の曲が見つかりませんでした")
    search_apple = not picked or chosen["apple"] or chosen.get("auto_apple")
    apple, songs = from_apple(name, keys, known, chosen["apple"]) if search_apple else ([], [])
    notes = [] if apple or picked else ["Apple では見つかりませんでした"]
    try:
        mbids, more, cut = [], [], False
        if early:
            mbids, more, cut = early
        elif not picked or chosen["musicbrainz"]:
            mbids, more, cut = from_musicbrainz(name, keys, known | {title_key(s["title"]) for s in songs},
                                                chosen["musicbrainz"])
        if not mbids and not picked:
            notes.append("MusicBrainz では見つかりませんでした")
        if cut:
            notes.append(f"曲が多いので、MusicBrainz は{MB_MAX}曲で打ち切りました")
    except SystemExit as e:   # Apple の分は使う。前に取れていた分も残す
        say(str(e))
        mbids, more = [], [s for s in old.get("songs", []) if s["from"] == "musicbrainz"]
        notes.append("MusicBrainz は混雑などで取れませんでした。取り直すと増えることがあります")
    return {"name": name, "fetched": datetime.date.today().isoformat(), "note": "。".join(notes),
            "picked": picked, "apple_ids": apple, "musicbrainz_ids": mbids, "songs": merge(songs + more)}


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("name")
    ap.add_argument("--data", type=pathlib.Path, default=build_app_db.RAW_LOCAL)
    ap.add_argument("--find", action="store_true")
    ap.add_argument("--apple", default="")
    ap.add_argument("--mb", default="")
    ap.add_argument("--auto-apple", action="store_true", help="--mb の曲名と一致する Apple の ID も使う")
    args = ap.parse_args()
    name = re.sub(r"\s+", " ", args.name).strip()
    catalog, path = args.data / "catalog.db", artist_file(args.data, name)
    if args.find:
        return print(json.dumps(find(name), ensure_ascii=False))
    old = read_json(path)
    picked = old.get("picked")
    if args.apple or args.mb:
        picked = {"apple": [int(x) for x in args.apple.split(",") if x], "musicbrainz": [x for x in args.mb.split(",") if x]}
        if args.auto_apple:
            picked["auto_apple"] = True
    data = collect(name, catalog, old, picked)
    path.parent.mkdir(exist_ok=True)
    tmp = path.with_suffix(".tmp")   # 途中で止まっても、壊れたファイルを残さない
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    tmp.replace(path)
    say("曲データに足しています")
    before = related_keys(catalog)
    built = build_app_db.build(catalog)
    print(json.dumps({"name": name, "fetched": data["fetched"], "note": data["note"], "songs": built.full[name],
                      "gone": sorted(before - built.songs.keys())}, ensure_ascii=False))   # gone: 取り直して消えた曲


if __name__ == "__main__":
    main()
