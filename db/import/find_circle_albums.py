#!/usr/bin/env python3
"""同人レーベル・企画盤・参加アルバムを MusicBrainz から集める（音ゲーの機種に紐づかない合作・コンピ）。

使い方:
  python3 db/import/find_circle_albums.py labels       # circle_sources.json のレーベル名 → MusicBrainz の ID
  python3 db/import/find_circle_albums.py artists      # 確定アーティスト名 → MusicBrainz の ID（mb_artists.json）
  python3 db/import/find_circle_albums.py albums       # アルバムを集めて raw_local/circle_albums.{md,json} に出力
      --from labels,series,artists   出力する経路（省略時は labels,series）
      --since YYYY-MM-DD             この日以降の発売分だけ出力する（省略時は全期間）
      --max N                        1回で曲目を取るアルバム数の上限（省略時 40。残りは次回）
      --refresh                      取得済みのレーベル・アーティストも取り直す

集める対象（2026-12-09 決定。docs/decisions.md）:
  - labels:  circle_sources.json の同人レーベルの、Various Artists または「コンピレーション」のリリース
  - series:  circle_sources.json の企画盤・シリーズ名（AD: / Stream Palette / FÜGENE など）を題名で検索
  - artists: 確定アーティスト（docs/artist-candidates.md の [x]）が参加する Various Artists のリリース
             （芋づる式に広がるので、いったん既定から外した。2026-12-11。--from で指定したときだけ使う）
出力に「音ゲー収録」（アルバムの曲が音ゲーの曲リストにもある）を付ける。収録の前後（逆輸入か）は
曲リストに配信日が無いので判定できない。イベント名（M3・C106 など）は MusicBrainz に無いので入れない。
ids で自動で決まらなかったものは circle_sources.json / mb_artists.json の mbids を手で埋める。
MusicBrainz は 1 秒に 1 回までなので 2 秒待つ。混雑（503）のときだけ間隔を広げて 3 回まで再試行し、
それ以外の失敗は再試行せずに止まる（取得済みの分は残る）。
"""
import argparse
import csv
import datetime
import json
import pathlib
import subprocess
import time
import urllib.parse

from count_artists import norm, split_artists
from find_new_albums import (ALIASES, COUNTS, RECOMMEND, SOUNDTRACK, confirmed, game_titles, participants,
                             read_json, title_key, write_json)

HERE = pathlib.Path(__file__).parent
SOURCES = HERE / "circle_sources.json"
ARTIST_IDS = HERE / "mb_artists.json"
OUT = HERE / "raw_local"
CACHE = OUT / "circle_cache.json"
REPORT = OUT / "circle_albums.md"
DATA = OUT / "circle_albums.json"
SONGS = OUT / "circle_songs.json"

WAIT = 2
# 公式の方針どおり、連絡先は入れず、個人用の汎用名だけにする
UA = "RythLAB-personal/0.1"
VARIOUS_ID = "89ad4ac3-39f7-470e-963a-56509c546377"
PAGE = 100


def api(path, **params):
    url = f"https://musicbrainz.org/ws/2/{path}?{urllib.parse.urlencode({**params, 'fmt': 'json'})}"
    for attempt in range(4):
        time.sleep(WAIT if attempt == 0 else WAIT + 6 * attempt)
        run = subprocess.run(["curl", "-sS", "--max-time", "60", "-A", UA, url], capture_output=True)
        if run.returncode:
            raise SystemExit("取得に失敗したので中止: " + run.stderr.decode("utf-8", "replace").strip())
        data = json.loads(run.stdout.decode("utf-8"))
        error = data.get("error") if isinstance(data, dict) else None
        if not error:
            return data
        if "busy" not in error and "rate" not in error.lower():
            raise SystemExit(f"取得に失敗したので中止: {error}")
        print(f"混雑中、再試行 {attempt + 1}/3", flush=True)
    raise SystemExit("MusicBrainz が混雑していて取得できなかったので中止（取得済みの分は残っています）")


def quote(s):
    """Lucene の検索語を引用符で囲む（* や : をそのまま検索する）。"""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def credit(artist_credit):
    return "".join(c["name"] + c.get("joinphrase", "") for c in artist_credit)


def resolve_labels():
    data = read_json(SOURCES)
    for label in data["labels"]:
        if label.get("mbids") or label.get("status") == "未定（手で記入）":
            continue
        spellings = [label["name"]] + label.get("also", [])
        keys = {norm(s) for s in spellings}
        found = {}
        for spelling in spellings:
            for r in api("label", query=f"label:{quote(spelling)}", limit=10)["labels"]:
                found[r["id"]] = {"id": r["id"], "name": r["name"], "area": r.get("area", {}).get("name", ""),
                                  "score": r.get("score")}
        exact = [c for c in found.values() if norm(c["name"]) in keys]
        if len(exact) == 1:
            label.update(mbids=[exact[0]["id"]], status="名前一致", matches=exact)
            label.pop("candidates", None)
        else:
            label.update(mbids=[], status="未定（手で記入）", candidates=list(found.values())[:6])
        write_json(SOURCES, data)
        print(label["status"], label["name"], len(label["mbids"]), sep="\t", flush=True)


def resolve_artists():
    table = read_json(ARTIST_IDS)
    todo = [n for n in confirmed() if n not in table]
    print(f"未登録 {len(todo)} 組")
    for name in todo:
        spellings = [name] + ALIASES.get(name, [])
        keys = {norm(s) for s in spellings}
        found = {}
        for spelling in spellings:
            for r in api("artist", query=f"artist:{quote(spelling)}", limit=10)["artists"]:
                names = {r["name"], r.get("sort-name", "")} | {a["name"] for a in r.get("aliases", [])}
                found[r["id"]] = {"id": r["id"], "name": r["name"], "note": r.get("disambiguation", ""),
                                  "area": r.get("area", {}).get("name", ""),
                                  "exact": bool({norm(n) for n in names} & keys)}
        exact = [c for c in found.values() if c["exact"]]
        if len(exact) == 1:
            table[name] = {"ids": [exact[0]["id"]], "status": "名前のみ（要確認）", "matches": exact}
        else:
            table[name] = {"ids": [], "status": "未定", "candidates": exact or list(found.values())[:5]}
        write_json(ARTIST_IDS, table)
        print(table[name]["status"], name, sep="\t", flush=True)


def is_collection(r):
    """Various Artists 名義、または「コンピレーション」のリリースか。"""
    if any(c.get("artist", {}).get("id") == VARIOUS_ID for c in r.get("artist-credit", [])):
        return True
    return "Compilation" in r.get("release-group", {}).get("secondary-types", [])


def add_release(releases, r, via):
    """同じリリースグループ（版違い）は発売の早い1枚にまとめる。"""
    key = r.get("release-group", {}).get("id") or r["id"]
    labels = [{"name": li["label"]["name"], "catno": li.get("catalog-number") or ""}
              for li in r.get("label-info", []) if li.get("label")]
    date = r.get("date", "")
    cur = releases.setdefault(key, {"id": r["id"], "title": r["title"], "date": date, "va": False,
                                    "labels": [], "via": []})
    if date and (not cur["date"] or date < cur["date"]):
        cur.update(id=r["id"], date=date)
    cur["va"] = cur["va"] or any(c.get("artist", {}).get("id") == VARIOUS_ID for c in r.get("artist-credit", []))
    for lb in labels:
        if lb not in cur["labels"]:
            cur["labels"].append(lb)
    if via not in cur["via"]:
        cur["via"].append(via)


def browse(releases, via, keep, **params):
    """release を全ページ取り、keep(r) を満たすものを集める。"""
    offset = 0
    while True:
        d = api("release", inc="labels+artist-credits+release-groups", limit=PAGE, offset=offset, **params)
        for r in d["releases"]:
            if keep(r):
                add_release(releases, r, via)
        offset += PAGE
        if offset >= d["release-count"]:
            return


def fetch_tracks(release_id):
    d = api(f"release/{release_id}", inc="recordings+artist-credits")
    return [{"title": t["title"], "artist": credit(t.get("artist-credit") or d["artist-credit"])}
            for m in d.get("media", []) for t in m.get("tracks", [])]


def gather(cache, sources, refresh):
    releases = cache.setdefault("releases", {})
    crawled = cache.setdefault("crawled", {})
    today = datetime.date.today().isoformat()

    def once(key, run):
        if key in crawled and not refresh:
            return
        run()
        crawled[key] = today
        write_json(CACHE, cache)
        print(f"取得済み {key}  （合計 {len(releases)} 件）", flush=True)

    spec = read_json(SOURCES)
    if "labels" in sources:
        for label in spec["labels"]:
            for mbid in label.get("mbids", []):
                once(f"label:{label['name']}", lambda m=mbid, n=label["name"]:
                     browse(releases, f"label:{n}", is_collection, label=m))
    if "series" in sources:
        for s in spec["series"]:
            key = norm(s["name"])

            def run(s=s, key=key):
                d = api("release", query=f"release:{quote(s['name'])}", limit=PAGE)
                for r in d["releases"]:
                    if key in norm(r["title"]):
                        add_release(releases, r, f"series:{s['name']}")
            once(f"series:{s['name']}", run)
    if "artists" in sources:
        for name, v in read_json(ARTIST_IDS).items():
            for mbid in v.get("ids", []):
                once(f"artist:{name}", lambda m=mbid, n=name:
                     browse(releases, f"artist:{n}", is_collection, track_artist=m))
    return releases


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["labels", "artists", "albums"])
    parser.add_argument("--from", dest="sources", default="labels,series")
    parser.add_argument("--since", default="")
    parser.add_argument("--max", type=int, default=40)
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    if args.command == "labels":
        return resolve_labels()
    if args.command == "artists":
        return resolve_artists()

    OUT.mkdir(exist_ok=True)
    cache = read_json(CACHE)
    sources = set(args.sources.split(","))
    releases = gather(cache, sources, args.refresh)
    today = datetime.date.today().isoformat()

    # 曲目をまだ取っていないアルバムを新しい順に取る（曲目が空だったものは取り直す）
    tracks = cache.setdefault("tracks", {})
    cache["tracks"] = tracks = {k: v for k, v in tracks.items() if v["tracks"]}
    # キャッシュには全経路の分が残っているので、指定した経路で見つかったアルバムに絞る
    kinds = {{"labels": "label", "series": "series", "artists": "artist"}[s] for s in sources}
    wanted = [k for k, r in releases.items()
              if r["date"] >= args.since and any(v.split(":")[0] in kinds for v in r["via"])]
    todo = sorted((k for k in wanted if k not in tracks), key=lambda k: releases[k]["date"], reverse=True)
    print(f"{len(wanted)} 枚、曲目が未取得 {len(todo)} 枚のうち {min(args.max, len(todo))} 枚を取得")
    for key in todo[:args.max]:
        tracks[key] = {"first_seen": today, "tracks": fetch_tracks(releases[key]["id"])}
        write_json(CACHE, cache)

    # 出力
    with open(COUNTS, encoding="utf-8-sig", newline="") as f:
        originals = {norm(r["アーティスト"]) for r in csv.DictReader(f) if int(r["対象曲数"]) > 0}
    confirmed_keys = {norm(n) for n in confirmed()}
    in_games = game_titles()

    def game_hit(t):
        return any(title_key(t["title"]) in in_games.get(k, ()) for k in participants([t]))

    rows = []
    for key in wanted:
        if key not in tracks:
            continue
        r, ts = releases[key], tracks[key]["tracks"]
        people = participants(ts)
        hit = sum(k in originals or k in confirmed_keys for k in people)
        rows.append({**r, "rg": key, "tracks": [{**t, "in_game": game_hit(t)} for t in ts], "hit": hit,
                     "people": len(people), "ratio": hit / len(people) if people else 0,
                     "confirmed": sorted(v for k, v in people.items() if k in confirmed_keys)})
    rows.sort(key=lambda r: r["date"], reverse=True)
    write_json(DATA, rows)

    # 同人曲は機種とは別枠で全曲を対象にする（2026-12-09 決定）。同じ曲は1件にまとめ、収録アルバムを並べる
    songs = {}
    for r in rows:
        for t in r["tracks"]:
            who = list(participants([t]).values())
            k = (title_key(t["title"]), tuple(sorted(norm(n) for n in who)))
            e = songs.setdefault(k, {"title": t["title"], "artist": t["artist"], "artists": who,
                                     "genres": [], "in_game": False, "albums": []})
            e["in_game"] = e["in_game"] or t["in_game"]
            e["albums"].append({"title": r["title"], "date": r["date"], "id": r["id"],
                                "labels": [lb["name"] for lb in r["labels"]]})
    write_json(SONGS, sorted(songs.values(), key=lambda e: e["albums"][0]["date"], reverse=True))
    print(f"同人曲: {len(songs)} 曲 → {SONGS}")

    def table(title, items):
        lines = [f"## {title}（{len(items)} 枚）", "",
                 "| 発売日 | アルバム | レーベル | 曲数 | 該当/参加 | 音ゲー収録 | 経路 | 確定アーティスト |",
                 "|---|---|---|---|---|---|---|---|"]
        for r in items:
            esc = lambda s: s.replace("|", "\\|").replace("*", "\\*")
            label = "、".join(f"{lb['name']} {lb['catno']}".strip() for lb in r["labels"])
            lines.append(f"| {r['date']} | [{esc(r['title'])}](https://musicbrainz.org/release/{r['id']}) "
                         f"| {esc(label)} | {len(r['tracks'])} | {r['hit']}/{r['people']} "
                         f"| {sum(t['in_game'] for t in r['tracks'])} | {esc('、'.join(r['via']))} "
                         f"| {esc('、'.join(r['confirmed']))} |")
        return lines + [""]

    soundtracks = [r for r in rows if SOUNDTRACK.search(r["title"])]
    others = [r for r in rows if r not in soundtracks]
    pending = len(wanted) - len(rows)
    REPORT.write_text("\n".join(
        [f"# 同人レーベル・企画盤・参加アルバムの候補（{today} 作成）", "",
         "「該当」は参加者のうち、対象曲があるか確定済みのアーティストの数。「音ゲー収録」はアルバムの曲のうち"
         f"音ゲーの曲リストにもある曲数（前後は不明）。曲目が未取得: {pending} 枚。", ""]
        + table(f"おすすめ（該当 {RECOMMEND:.0%} 以上）", [r for r in others if r["ratio"] >= RECOMMEND])
        + table("その他", [r for r in others if r["ratio"] < RECOMMEND])
        + table("サウンドトラックらしいもの", soundtracks)), encoding="utf-8")
    print(f"出力: {REPORT}（未取得 {pending} 枚）")


if __name__ == "__main__":
    main()
