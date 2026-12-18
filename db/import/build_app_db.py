#!/usr/bin/env python3
"""デスクトップアプリ（app/）が読む曲データベースを raw_local/catalog.db（SQLite）に作る。

使い方:
  python db/import/build_app_db.py [--out 出力先.db]

入れる曲（同じ「曲名 + アーティスト」は1曲にまとめる）:
- 機種収録曲: count_artists.rows() と同じ 18 タイトル（対象曲かどうかの印も付ける）
- 同人曲: circle_songs.json・circle_albums.json（無ければ飛ばす）
- 関連曲: artist_songs.json のうち、アーティストが「曲名一致」で決まったものだけ
  （「名前のみ」「未定」は同名の別人が混ざるので入れない）
- アプリで選んだアーティストの全曲: 出力先と同じ場所の artist_full/*.json（fetch_artist.py が作る）

いいね・プレイリストなどは別ファイル（user.db）なので、作り直しても消えない。
アプリを開いたままでも作り直せるように、ファイルは置き換えず中身だけを入れ替える。
"""
import argparse
import hashlib
import json
import pathlib
import re
import sqlite3
import time

from count_artists import HERE, OTHER, SEGA, is_target, load, norm, split_artists

RAW_LOCAL = HERE / "raw_local"

SCHEMA = """
DROP TABLE IF EXISTS songs; DROP TABLE IF EXISTS song_games; DROP TABLE IF EXISTS song_labels;
DROP TABLE IF EXISTS song_artists; DROP TABLE IF EXISTS albums; DROP TABLE IF EXISTS album_tracks;
DROP TABLE IF EXISTS meta; DROP TABLE IF EXISTS artist_links; DROP TABLE IF EXISTS artist_fetches;
CREATE TABLE songs (
  key TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL,
  kind TEXT NOT NULL,       -- game: 機種収録曲 / circle: 同人曲 / related: 関連曲
  target INTEGER NOT NULL,  -- 対象曲か（docs/decisions.md）
  release TEXT, bpm REAL) WITHOUT ROWID;
CREATE TABLE song_games (key TEXT NOT NULL, game TEXT NOT NULL, genre TEXT, charts TEXT);
CREATE TABLE song_labels (key TEXT NOT NULL, label TEXT NOT NULL);
CREATE TABLE song_artists (key TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE artist_links (key TEXT NOT NULL, name TEXT NOT NULL);  -- 欄に名前は無いが、その人の曲（別名義など）
CREATE TABLE artist_fetches (name TEXT PRIMARY KEY, fetched TEXT NOT NULL, note TEXT) WITHOUT ROWID;
CREATE TABLE albums (id TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT, labels TEXT, source TEXT) WITHOUT ROWID;
CREATE TABLE album_tracks (album_id TEXT NOT NULL, pos INTEGER NOT NULL, key TEXT NOT NULL);
CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
CREATE INDEX song_games_key ON song_games(key);
CREATE INDEX song_labels_key ON song_labels(key);
CREATE INDEX song_artists_key ON song_artists(key);
CREATE INDEX album_tracks_album ON album_tracks(album_id, pos);
CREATE INDEX album_tracks_key ON album_tracks(key);
"""


def song_key(title, artist):
    """曲の ID。ショート再生の試作（prototype/shorts/server.py）と同じ計算。"""
    return hashlib.sha1(f"{norm(artist)}|{norm(title)}".encode()).hexdigest()[:16]


def same_title(title):
    """同じ人の同じ曲かを比べる形。feat. の有無は無視するが、Remix や Extended は別の曲とする。"""
    t = re.sub(r"\s*[(\[（【]\s*(?:feat|ft)\b[^)\]）】]*[)\]）】]", "", title, flags=re.I)
    return norm(re.sub(r"\s+(?:feat|ft)\.?\s.*$", "", t, flags=re.I) or title)


def artist_file(data, name):
    return data / "artist_full" / f"{hashlib.sha1(norm(name).encode()).hexdigest()[:16]}.json"


def charts_of(data):
    """SEGA 3機種の譜面を {"MAS": 12.5, "DX MAS": 13.0} の形にする。"""
    out = {}
    for name, c in data.items():
        if not isinstance(c, dict):
            continue
        if "const" in c or "level" in c:
            if c.get("const") or c.get("level"):
                out[name] = c.get("const") or c.get("level")
        else:  # maimai は std / dx の下に難易度がある
            prefix = "DX " if name == "dx" else ""
            out.update({prefix + k: v.get("const") or v.get("level") for k, v in c.items()})
    return out


class Builder:
    def __init__(self):
        self.songs = {}
        self.games = {}    # (key, game) -> {genres, charts}
        self.labels = set()
        self.albums = {}
        self.tracks = []
        self.links = []
        self.fetches = []
        self.full = {}     # 全曲を取ったアーティスト -> 曲（fetch_artist.py がアプリに渡す）

    def song(self, title, artist, kind, target, release=None, bpm=None):
        title, artist = title.strip(), artist.strip()
        if not title or not artist:
            return None
        key = song_key(title, artist)
        s = self.songs.setdefault(key, {"title": title, "artist": artist, "kind": kind, "target": False,
                                        "release": None, "bpm": None})
        s["target"] = s["target"] or target
        if release and release < "2090" and (not s["release"] or release < s["release"]):
            s["release"] = release  # いちばん早い日付（2099年は「未定」の意味なので使わない）
        s["bpm"] = s["bpm"] or bpm or None
        return key

    def game(self, key, game, genres, charts=None):
        g = self.games.setdefault((key, game), {"genres": [], "charts": {}})
        g["genres"].extend(x for x in genres if x and x not in g["genres"])
        g["charts"].update(charts or {})

    def add_games(self):
        for game, name in SEGA.items():
            for e in load(HERE / "raw" / f"{name}_all.json"):
                m = e["meta"]
                key = self.song(re.sub(r"【.】$", "", m["title"]), m["artist"], "game",
                                is_target(name, [m["genre"]]), m.get("release"), m.get("bpm"))
                if key:
                    self.game(key, game, [m["genre"]], charts_of(e.get("data", {})))
        for game, name in OTHER.items():
            for e in load(RAW_LOCAL / f"{name}.json"):
                title, artist = e["title"], e["artist"]
                if name == "iidx":  # 取得元が JavaScript なので、引用符の前に \\ が残っている
                    title, artist = title.replace('\\"', '"'), artist.replace('\\"', '"')
                key = self.song(title, artist, "game", is_target(name, e["genres"]))
                if key:
                    self.game(key, game, e["genres"])

    def add_circle(self):
        songs, albums = RAW_LOCAL / "circle_songs.json", RAW_LOCAL / "circle_albums.json"
        if songs.exists():
            for e in load(songs):
                date = min((a["date"] for a in e["albums"] if a.get("date")), default=None)
                key = self.song(e["title"], e["artist"], "circle", True, date)
                if key:
                    self.labels.update((key, x) for a in e["albums"] for x in a["labels"])
        if albums.exists():
            for a in load(albums):
                tracks = []
                for t in a.get("tracks") or []:
                    key = song_key(t["title"].strip(), t["artist"].strip())
                    if key in self.songs:  # 曲として使わないもの（ドラマなど）は入れない
                        tracks.append(key)
                if tracks:
                    names = list(dict.fromkeys(x["name"] for x in a["labels"]))
                    self.albums[a["id"]] = (a["title"], a.get("date"), "、".join(names), "circle")
                    self.tracks.extend((a["id"], i, k) for i, k in enumerate(tracks, 1))

    def add_related(self, data):
        path = RAW_LOCAL / "artist_songs.json"
        if not path.exists():
            return
        # 全曲を取り直した人は、そちら（add_full）を使う
        done = {a["name"] for a in map(load, (data / "artist_full").glob("*.json")) if a["apple_ids"] or a.get("picked")}
        for name, a in load(path).items():
            if a["status"] == "曲名一致" and name not in done:
                for e in a["songs"]:
                    self.song(e["title"], e["artist"], "related", True, e.get("date"))

    def add_full(self, data):
        """アプリで選んだアーティストの全曲。その人の曲に同じ曲名がもうあれば、足さずにそれを使う。"""
        paths = sorted((data / "artist_full").glob("*.json"))
        if not paths:
            return
        by_artist = {}
        for key, s in self.songs.items():
            for n in {norm(n) for n in split_artists(s["artist"])}:
                by_artist.setdefault(n, {}).setdefault(same_title(s["title"]), key)
        for path in paths:
            a = load(path)
            name, out = a["name"], self.full.setdefault(a["name"], [])
            have = by_artist.setdefault(norm(name), {})
            for e in a["songs"]:
                title = same_title(e["title"])
                if title in have:
                    continue
                key = self.song(e["title"], e["artist"], "related", True, e.get("date"))
                if not key:
                    continue
                have[title] = key
                s = self.songs[key]
                names = list(dict.fromkeys(split_artists(s["artist"])))
                for n in names:
                    by_artist.setdefault(norm(n), {}).setdefault(title, key)
                linked = norm(name) not in {norm(n) for n in names}
                if linked:
                    self.links.append((key, name))
                out.append({"key": key, "title": s["title"], "artist": s["artist"], "release": s["release"],
                            "artists": names, "links": [name] if linked else []})
            self.fetches.append((name, a["fetched"], a["note"]))

    def save(self, path):
        con = sqlite3.connect(path, timeout=30, isolation_level=None)
        con.execute("BEGIN IMMEDIATE")
        for sql in re.sub(r"--.*", "", SCHEMA).split(";"):
            if sql.strip():
                con.execute(sql)
        con.executemany("INSERT INTO songs VALUES (?,?,?,?,?,?,?)", (
            (k, s["title"], s["artist"], s["kind"], int(s["target"]), s["release"], s["bpm"])
            for k, s in self.songs.items()))
        con.executemany("INSERT INTO song_games VALUES (?,?,?,?)", (
            (k, game, "、".join(g["genres"]), json.dumps(g["charts"]) if g["charts"] else None)
            for (k, game), g in self.games.items()))
        con.executemany("INSERT INTO song_labels VALUES (?,?)", sorted(self.labels))
        con.executemany("INSERT INTO song_artists VALUES (?,?)", (
            (k, n) for k, s in self.songs.items() for n in dict.fromkeys(split_artists(s["artist"]))))
        con.executemany("INSERT INTO artist_links VALUES (?,?)", self.links)
        con.executemany("INSERT INTO artist_fetches VALUES (?,?,?)", self.fetches)
        con.executemany("INSERT INTO albums VALUES (?,?,?,?,?)", ((k, *a) for k, a in self.albums.items()))
        con.executemany("INSERT INTO album_tracks VALUES (?,?,?)", self.tracks)
        con.execute("INSERT INTO meta VALUES ('built_at', ?)", (time.strftime("%Y-%m-%d %H:%M"),))
        con.execute("COMMIT")
        con.close()


def build(path):
    path = pathlib.Path(path)
    b = Builder()
    b.add_games()
    b.add_circle()
    b.add_related(path.parent)
    b.add_full(path.parent)
    b.save(path)
    return b


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(RAW_LOCAL / "catalog.db"))
    args = ap.parse_args()
    b = build(args.out)
    kinds = {k: sum(s["kind"] == k for s in b.songs.values()) for k in ("game", "circle", "related")}
    print(f"曲 {len(b.songs)}（機種収録曲 {kinds['game']}・同人曲 {kinds['circle']}・関連曲 {kinds['related']}）、"
          f"アルバム {len(b.albums)} -> {args.out}")


if __name__ == "__main__":
    main()
