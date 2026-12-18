#!/usr/bin/env python3
"""似ているアーティストを ListenBrainz から取る。アプリが「おすすめ」を出すときに呼ぶ。

使い方:
  python db/import/similar_artists.py [--data データの場所] "アーティスト名" ...

- 名前から MusicBrainz の ID を決める。保存済みの ID（mb_artists.json、全曲取得の結果）が無ければ名前で探し、
  曲データの曲名を持つ人だけを本人とする（同名の別人を避ける）。
- 似ている人は ListenBrainz の similar-artists（実験的な API。キー不要）。送るのはアーティストの ID だけ。
- 結果は <データの場所>/similar_artists.json に保存し、90日は取り直さない。通信の失敗は保存しない。

標準出力は途中経過で、最後の1行だけが結果の JSON: {名前: [{"name": 似ている人, "mbid": ID}, ...]}
"""
import argparse
import datetime
import json
import pathlib
import sqlite3
import subprocess
import sys
import time

import build_app_db
import fetch_artist  # MusicBrainz を呼ぶ間隔を、全曲取得と合わせる
import find_circle_albums as mb
from build_app_db import artist_file
from count_artists import norm
from find_new_albums import ALIASES, read_json

LB = "https://labs.api.listenbrainz.org/similar-artists/json"
ALGORITHM = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"
KEEP_DAYS = 90
CANDIDATES = 3   # 同名の人を調べる数
TITLES = 8       # 本人かを確かめるのに使う曲名の数


def say(text):
    print(text, flush=True)


def titles_of(catalog, keys):
    """曲データにある、この人の曲名（収録曲・同人曲を先に）。"""
    if not catalog.exists():
        return []
    con = sqlite3.connect(catalog, timeout=30)
    rows = con.execute("SELECT a.name, s.title FROM song_artists a JOIN songs s ON s.key = a.key "
                       "ORDER BY s.kind = 'related', s.key").fetchall()
    con.close()
    return [title for name, title in rows if norm(name) in keys][:TITLES]


def find_mbid(name, data):
    """本人の MusicBrainz ID。決められなければ None。"""
    saved = read_json(mb.ARTIST_IDS).get(name, {}).get("ids") or read_json(artist_file(data, name)).get("musicbrainz_ids")
    if saved:
        return saved[0]
    spellings = [name] + ALIASES.get(name, [])
    keys = {norm(s) for s in spellings}
    titles = titles_of(data / "catalog.db", keys)
    if not titles:
        return None
    query = " OR ".join(f"artist:{mb.quote(s)} OR alias:{mb.quote(s)}" for s in spellings)
    people = [r for r in mb.api("artist", query=query, limit=10)["artists"]
              if keys & {norm(n) for n in [r["name"], r.get("sort-name", "")] + [a["name"] for a in r.get("aliases") or []]}]
    wanted = " OR ".join(f"recording:{mb.quote(t)}" for t in titles)
    for person in people[:CANDIDATES]:
        if mb.api("recording", query=f"arid:{person['id']} AND ({wanted})", limit=1)["count"]:
            return person["id"]
    return None


def similar(mbid):
    """[{name, mbid}]（似ている順）"""
    url = f"{LB}?artist_mbids={mbid}&algorithm={ALGORITHM}"
    for attempt in range(3):
        time.sleep(1 + 3 * attempt)
        run = subprocess.run(["curl", "-sS", "--fail", "--max-time", "60", "-A", mb.UA, url], capture_output=True)
        if run.returncode == 0:
            rows = json.loads(run.stdout.decode("utf-8"))
            return [{"name": r["name"], "mbid": r["artist_mbid"]} for r in rows]
    raise SystemExit("ListenBrainz から取れませんでした: " + run.stderr.decode("utf-8", "replace").strip())


def local_names(data, cache):
    """MusicBrainz の ID -> 曲データでの名前。似ている人を、表記の違う手元の人に結び付ける。"""
    out = {}
    for name, v in read_json(mb.ARTIST_IDS).items():
        for i in v.get("ids") or []:
            out[i] = name
    for path in (data / "artist_full").glob("*.json"):
        a = read_json(path)
        for i in a.get("musicbrainz_ids") or []:
            out[i] = a["name"]
    out.update({v["mbid"]: name for name, v in cache.items() if v.get("mbid")})
    return out


def fresh(entry, today):
    return bool(entry) and (today - datetime.date.fromisoformat(entry["fetched"])).days < KEEP_DAYS


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="+")
    ap.add_argument("--data", type=pathlib.Path, default=build_app_db.RAW_LOCAL)
    args = ap.parse_args()
    path = args.data / "similar_artists.json"
    cache, today = read_json(path), datetime.date.today()
    todo = [n for n in args.names if not fresh(cache.get(n), today)]
    for i, name in enumerate(todo):
        say(f"似ているアーティストを調べています {i + 1} / {len(todo)}組")
        try:
            mbid = find_mbid(name, args.data)
            cache[name] = {"fetched": today.isoformat(), "mbid": mbid, "similar": similar(mbid) if mbid else []}
        except SystemExit as e:   # 混雑など。保存せず、次に呼んだときに調べ直す
            say(str(e))
            continue
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
        tmp.replace(path)
    names = local_names(args.data, cache)
    out = {n: [{"name": names.get(x["mbid"], x["name"]), "mbid": x["mbid"]} for x in cache[n]["similar"]]
           for n in args.names if n in cache}
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
