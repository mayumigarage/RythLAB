#!/usr/bin/env python3
"""対象曲が一定数以上・複数タイトルに出るアーティストの曲を Apple (iTunes Search API) から集める。

使い方:
  python db/import/collect_artist_songs.py                    # 対象曲2曲以上・2機種以上（既定）
      --min-songs N   対象曲数の下限（省略時 2）
      --min-games N   機種数の下限（省略時 2）
      --max N         1回で処理するアーティスト数の上限（省略時 無制限。残りは次回）
      --refresh       取得済みのアーティストも取り直す

アーティストの選び方（2026-12-09 指示）: raw_local/artist_counts.csv の「対象曲数」と「機種数」がともに
下限以上。先に count_artists.py を実行しておく。人が [x] を付けた候補（docs/artist-candidates.md）とは別経路。
同じ名前の ID が複数あるので、Apple 側の曲名が音ゲーの曲名と一致する ID だけを採用する
（find_new_albums.py ids と同じ判定）。一致が無く名前が1件だけ当たったものは「名前のみ（要確認）」、
それ以外は「未定」で曲を取らない。ID は apple_artists.json に既にあるものを先に使う。

出力: raw_local/artist_songs.json（コミットしない）。アーティストごとに status・ids・songs。
各曲の in_game は、同じ曲名が音ゲーの曲リストにもあるか（機種収録曲か関連曲かの区別。decisions.md）。
Apple の lookup は 1 アーティスト 200 曲までなので、超えたものは truncated を付ける。
負荷をかけないため 1 リクエストごとに 4 秒待つ。通信失敗は待って 3 回まで再試行し、だめなら止まる
（取得済みの分は残り、次回は続きから）。
"""
import argparse
import csv
import datetime
import json
import pathlib
import subprocess
import sys
import time
import urllib.parse

from count_artists import norm
from find_new_albums import ALIASES, COUNTS, IDS, WAIT, game_titles, read_json, title_key, write_json

HERE = pathlib.Path(__file__).parent
OUT = HERE / "raw_local" / "artist_songs.json"
LIMIT = 200


def api(path, **params):
    url = f"https://itunes.apple.com/{path}?{urllib.parse.urlencode({**params, 'country': 'JP'})}"
    for attempt in range(4):
        time.sleep(WAIT if attempt == 0 else 30 * attempt)
        run = subprocess.run(["curl", "-sSf", "--max-time", "30", url], capture_output=True)
        if not run.returncode:
            try:
                return json.loads(run.stdout.decode("utf-8"))["results"]
            except (ValueError, KeyError):
                pass
        print(f"取得に失敗、再試行 {attempt + 1}/3", flush=True)
    raise SystemExit("取得に失敗したので中止（取得済みの分は残っています）")


def selected(min_songs, min_games):
    with open(COUNTS, encoding="utf-8-sig", newline="") as f:
        rows = [r for r in csv.DictReader(f)
                if int(r["対象曲数"]) >= min_songs and int(r["機種数"]) >= min_games]
    return [(r["アーティスト"], int(r["対象曲数"]), int(r["機種数"])) for r in rows]


def songs_of(artist_id):
    results = api("lookup", id=artist_id, entity="song", limit=LIMIT)
    return [t for t in results if t.get("wrapperType") == "track" and t.get("kind") == "song"]


def collect(name, known_ids, titles):
    spellings = [name] + ALIASES.get(name, [])
    keys = {norm(s) for s in spellings}
    known = set().union(*(titles.get(k, set()) for k in keys))
    candidates = {}
    if known_ids:
        candidates = {i: {"id": i, "name": name} for i in known_ids}
    else:
        for spelling in spellings:
            for r in api("search", term=spelling, media="music", entity="musicArtist", limit=10):
                if "artistId" in r and norm(r["artistName"]) in keys:
                    candidates[r["artistId"]] = {"id": r["artistId"], "name": r["artistName"],
                                                 "url": r.get("artistLinkUrl", "").split("?")[0]}
    found = {}
    for c in list(candidates.values())[:5]:
        tracks = songs_of(c["id"])
        found[c["id"]] = tracks
        c["matched"] = sorted({t["trackName"] for t in tracks if title_key(t["trackName"]) in known})[:3]
    matched = [c for c in candidates.values() if c.get("matched")]
    if matched:
        status, chosen = "曲名一致", matched
    elif len(found) == 1:
        status, chosen = "名前のみ（要確認）", list(candidates.values())[:1]
    else:
        return {"status": "未定", "ids": [], "candidates": list(candidates.values())[:5], "songs": []}
    songs, seen = [], set()
    for c in chosen:
        for t in found[c["id"]]:
            if t["trackId"] in seen:
                continue
            seen.add(t["trackId"])
            songs.append({"title": t["trackName"], "artist": t["artistName"], "album": t.get("collectionName", ""),
                          "date": t.get("releaseDate", "")[:10], "id": t["trackId"],
                          "url": t.get("trackViewUrl", "").split("?")[0], "genre": t.get("primaryGenreName", ""),
                          "in_game": title_key(t["trackName"]) in known})
    return {"status": status, "ids": [c["id"] for c in chosen], "matches": chosen,
            "truncated": any(len(found[c["id"]]) >= LIMIT for c in chosen), "songs": songs}


def main():
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--min-songs", type=int, default=2)
    parser.add_argument("--min-games", type=int, default=2)
    parser.add_argument("--max", type=int, default=0)
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    if not COUNTS.exists():
        raise SystemExit("raw_local/artist_counts.csv がありません。先に count_artists.py を実行してください。")

    targets = selected(args.min_songs, args.min_games)
    table = read_json(OUT)
    apple = read_json(IDS)
    titles = game_titles()
    todo = [t for t in targets if args.refresh or t[0] not in table]
    if args.max:
        todo = todo[:args.max]
    print(f"対象 {len(targets)} 組、取得済み {len(targets) - len([t for t in targets if t[0] not in table])} 組、"
          f"今回 {len(todo)} 組", flush=True)
    today = datetime.date.today().isoformat()
    for i, (name, n_songs, n_games) in enumerate(todo, 1):
        known_ids = [x for x in apple.get(name, {}).get("ids", []) if apple[name].get("status") == "曲名一致"]
        table[name] = {**collect(name, known_ids, titles), "target_songs": n_songs, "games": n_games,
                       "fetched": today}
        write_json(OUT, table)
        e = table[name]
        print(f"[{i}/{len(todo)}] {e['status']}\t{name}\t{len(e['songs'])}曲"
              f"{'（200曲で打ち切り）' if e.get('truncated') else ''}", flush=True)
    by = {}
    for t in targets:
        s = table.get(t[0], {}).get("status", "未取得")
        by[s] = by.get(s, 0) + 1
    print("状況:", by, "／ 曲数合計", sum(len(table[t[0]]["songs"]) for t in targets if t[0] in table))


if __name__ == "__main__":
    main()
