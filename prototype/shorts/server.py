#!/usr/bin/env python3
"""ショート再生の試作。ローカルサーバーを立て、ブラウザで http://localhost:8765/ を開く。
曲一覧（検索・並べ替え・絞り込みして、そのまま再生する画面）は http://localhost:8765/songs。

Tauri（Rust）の環境がまだ無いので、画面（index.html・songs.html）と yt-dlp の扱いを先に試すためのもの。
画面側はそのまま Tauri に持っていける形にしてある（API を Tauri のコマンドに置き換える）。

- 曲リスト: count_artists.py と同じ取得結果（raw/ と raw_local/）。既定は「対象曲」だけ。
- 動画: yt-dlp の `ytsearch10:アーティスト 曲名` の結果から、プレイ動画・譜面確認・別の曲を除いて
  音源らしいものを選ぶ（pick_video.py）。動画ID・長さ・heatmap の山を
  raw_local/shorts_cache.json に保存する。音声URLは数時間で失効するので、期限内だけ使い回す。
- 音声: <audio> から直接 googlevideo を開かず、このサーバーが Range 付きで中継する（/audio/<key>）。
- サビ位置: 画面で記録した位置を raw_local/chorus_marks.json に保存する。
- いいね: 画面でいいねした曲を raw_local/likes.json に保存する（これがプレイリストになる）。
- ローカルファイル: raw_local/local_music/ の「アーティスト - 曲名.mp3」などを、その曲の音源として流す
  （local_source.py。再生元で「ローカルファイルだけ」を選ぶ。サビ記録は source=local で保存）。
- Spotify: .env に設定があれば、Spotify にある曲は Spotify Soloist で鳴らし、無い曲は YouTube にする
  （spotify_source.py・spotify_player.js。曲一覧の画面は YouTube のまま）。

python prototype/shorts/server.py [--port 8765]
python prototype/shorts/server.py --pair          # Spotify の初回ログイン
"""
import argparse
import collections
import hashlib
import http.server
import json
import pathlib
import random
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = pathlib.Path(__file__).parent
IMPORT = HERE.parent.parent / "db" / "import"
RAW_LOCAL = IMPORT / "raw_local"
CACHE_PATH = RAW_LOCAL / "shorts_cache.json"
MARKS_PATH = RAW_LOCAL / "chorus_marks.json"
LIKES_PATH = RAW_LOCAL / "likes.json"
sys.path.insert(0, str(IMPORT))
import count_artists  # noqa: E402  曲リストの読み込みと対象曲の判定を共用する
import pick_video  # noqa: E402
import spotify_source  # noqa: E402
import local_source  # noqa: E402

LOCAL_DIR = RAW_LOCAL / "local_music"  # ローカルファイルの置き場（ファイル名「アーティスト - 曲名.mp3」）

SEARCH_COUNT = 10   # 検索結果の上位何件から選ぶか
PICK_VERSION = 2    # 動画の選び方を変えたら上げる（キャッシュ済みの曲も選び直す）

HEAD_SKIP, TAIL_SKIP = 0.10, 0.05  # heatmap の冒頭・末尾は偏って山になるので外す（2026-12-10 決定）
PEAK_GAP = 15                       # 山どうしをこの秒数以上離す
MAX_PEAKS = 3
URL_MARGIN = 600                    # 音声URLの失効までこの秒数を切ったら取り直す
SAME_LENGTH = 3                     # 長さの差がこの秒数以内なら、YouTube と Spotify の再生位置は同じとみなす

lock = threading.Lock()
resolving = {}  # key -> threading.Event（同じ曲を同時に yt-dlp しない）


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


cache = load_json(CACHE_PATH, {})
marks = load_json(MARKS_PATH, {})
likes = load_json(LIKES_PATH, {})  # key -> {title, artist, games}。いいねした順
spotify = spotify_source.Spotify(spotify_source.load_env(), RAW_LOCAL / "spotify_cache.json")


def song_key(title, artist):
    return hashlib.sha1(f"{count_artists.norm(artist)}|{count_artists.norm(title)}".encode()).hexdigest()[:16]


def build_songs():
    """機種収録曲（同じ曲は1つにまとめ、収録機種を並べる）と同人曲。"""
    songs = {}
    for game, title, artist, target in count_artists.rows():
        if not title.strip() or not artist.strip():
            continue
        k = song_key(title, artist)
        s = songs.setdefault(k, {"key": k, "title": title, "artist": artist, "games": [], "target": False})
        if game not in s["games"]:
            s["games"].append(game)
        s["target"] = s["target"] or target
    circle = RAW_LOCAL / "circle_songs.json"
    if circle.exists():
        for e in count_artists.load(circle):
            if not e["title"].strip() or not e["artist"].strip():
                continue
            k = song_key(e["title"], e["artist"])
            s = songs.setdefault(k, {"key": k, "title": e["title"], "artist": e["artist"], "games": [],
                                     "target": True})
            if "同人" not in s["games"]:
                s["games"].append("同人")
            labels = s.setdefault("labels", [])  # 同人曲の絞り込み用
            for a in e["albums"]:
                labels.extend(x for x in dict.fromkeys(a["labels"]) if x not in labels)
    return list(songs.values())


def peaks_of(heatmap, duration):
    """heatmap の山（前後より高い区間）を高い順に、PEAK_GAP 以上離して最大 MAX_PEAKS 個。"""
    if not heatmap or not duration:
        return []
    lo, hi = duration * HEAD_SKIP, duration * (1 - TAIL_SKIP)
    pts = [h for h in heatmap if lo <= h["start_time"] <= hi]
    local = [p for i, p in enumerate(pts)
             if (i == 0 or p["value"] >= pts[i - 1]["value"])
             and (i == len(pts) - 1 or p["value"] >= pts[i + 1]["value"])]
    chosen = []
    for p in sorted(local, key=lambda p: -p["value"]):
        if all(abs(p["start_time"] - c) >= PEAK_GAP for c in chosen):
            chosen.append(p["start_time"])
        if len(chosen) == MAX_PEAKS:
            break
    return [round(c, 1) for c in chosen]


def run_ytdlp(target):
    out = subprocess.run(
        ["yt-dlp", "-j", "--no-playlist", "--no-warnings", "-f", "bestaudio", target],
        capture_output=True, text=True, encoding="utf-8", timeout=90)
    if out.returncode != 0 or not out.stdout.strip():
        raise RuntimeError((out.stderr or "yt-dlp が結果を返さなかった").strip().splitlines()[-1])
    return json.loads(out.stdout.splitlines()[0])


def search_video(song):
    """検索結果の上位から、プレイ動画でない音源らしい動画を選んで ID を返す。"""
    out = subprocess.run(
        ["yt-dlp", "-J", "--flat-playlist", "--no-warnings",
         f"ytsearch{SEARCH_COUNT}:{song['artist']} {song['title']}"],
        capture_output=True, text=True, encoding="utf-8", timeout=90)
    if out.returncode != 0 or not out.stdout.strip():
        raise RuntimeError((out.stderr or "yt-dlp が結果を返さなかった").strip().splitlines()[-1])
    best = pick_video.pick(json.loads(out.stdout).get("entries") or [], song["title"], song["artist"])
    if not best:
        raise RuntimeError("音源の動画が見つからない（プレイ動画か別の曲だけ）")
    return best["id"]


def url_expire(url):
    q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    try:
        return int(q["expire"][0])
    except (KeyError, ValueError):
        return int(time.time()) + 3600


def resolve(song):
    """曲の動画情報と、有効な音声URLを返す。動画IDが分かっていれば検索はしない。"""
    key = song["key"]
    with lock:
        c = cache.get(key)
        if c and c.get("video_id") and c.get("pick") != PICK_VERSION:
            c = None  # 古い選び方で決めた動画は選び直す
        if c and (c.get("error") or c.get("expire", 0) - time.time() > URL_MARGIN):
            return c
        ev = resolving.get(key)
        owner = ev is None
        if owner:
            ev = resolving[key] = threading.Event()
    if not owner:
        ev.wait(120)
        return cache.get(key, {"error": "取得に失敗"})
    try:
        try:
            video_id = c["video_id"] if c and c.get("video_id") else search_video(song)
            j = run_ytdlp(f"https://www.youtube.com/watch?v={video_id}")
            c = {"pick": PICK_VERSION, "video_id": j["id"], "video_title": j.get("title", ""), "duration": j.get("duration") or 0,
                 "views": j.get("view_count"), "peaks": peaks_of(j.get("heatmap"), j.get("duration")),
                 "url": j["url"], "headers": j.get("http_headers", {}), "expire": url_expire(j["url"])}
        except Exception as e:  # 検索0件・非公開・地域制限など
            c = {"error": str(e)[:200], "checked": int(time.time())}
        with lock:
            cache[key] = c
            save_json(CACHE_PATH, cache)
        return c
    finally:
        with lock:
            resolving.pop(key, None)
        ev.set()


def chorus_for(key, source, duration):
    """記録したサビ位置。別の音源で記録したものは、長さがほぼ同じときだけ使う（ずれるため）。"""
    m = marks.get(key)
    if not m:
        return None
    if m.get("source", "youtube") != source:
        marked = m.get("duration") or cache.get(key, {}).get("duration")
        if not (marked and duration and abs(marked - duration) <= SAME_LENGTH):
            return None
    return m["sec"]


def song_info(song, use_spotify, local_only=False):
    """画面に返す再生情報。YouTube の情報に、Spotify にある曲は spotify を足す。
    ローカルファイルがある曲は local を足す（local_only のときは YouTube を調べない）。"""
    key = song["key"]
    if key in LOCAL:
        out = {"local": {"chorus": chorus_for(key, "local", None)}}
        if local_only:
            return out
    elif local_only:
        return {"error": "ローカルファイルが無い"}
    hit = spotify.find(song) if use_spotify else None
    c = resolve(song)  # Spotify の曲でも調べる（よく聴かれる所と、再生に失敗したときの代わり）
    yt = {k: v for k, v in c.items() if k not in ("url", "headers")}
    yt["chorus"] = chorus_for(key, "youtube", c.get("duration"))
    if hit:
        same = bool(c.get("duration")) and abs(c["duration"] - hit["duration"]) <= SAME_LENGTH
        yt["spotify"] = {**hit, "peaks": c.get("peaks", []) if same else [],
                         "chorus": chorus_for(key, "spotify", hit["duration"])}
    if key in LOCAL:
        yt["local"] = out["local"]
    return yt


def playable(key, use_spotify):
    """YouTube で見つからなかった曲も、Spotify にあるかもしれなければ流す。"""
    return not cache.get(key, {}).get("error") or (use_spotify and spotify.may_have(key))


SONGS = []
BY_KEY = {}
LOCAL = {}  # key -> {path, title, artist}（ローカルファイル）
PAGES = {"/": "index.html", "/index.html": "index.html", "/songs": "songs.html",
         "/spotify_player.js": "spotify_player.js"}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        if u.path in PAGES:
            body = (HERE / PAGES[u.path]).read_bytes()
            self.send_response(200)
            kind = "text/javascript" if PAGES[u.path].endswith(".js") else "text/html"
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif u.path == "/api/songs":
            self.send_json(self.song_list())
        elif u.path == "/api/games":
            games = {}
            for s in SONGS:
                for g in s["games"]:
                    games[g] = games.get(g, 0) + 1
            self.send_json([{"name": g, "count": n} for g, n in games.items()])
        elif u.path == "/api/labels":
            labels = collections.Counter(x for s in SONGS for x in s.get("labels", []))
            self.send_json([{"name": x, "count": n} for x, n in labels.most_common()])
        elif u.path == "/api/likes":
            self.send_json(self.liked())
        elif u.path == "/api/queue":
            self.send_json(self.queue(q))
        elif u.path == "/api/resolve":
            song = BY_KEY.get(q.get("key", ""))
            if not song:
                return self.send_json({"error": "曲が無い"}, 404)
            self.send_json(song_info(song, q.get("spotify") == "1" and spotify.enabled,
                                     local_only=q.get("local") == "1"))
        elif u.path == "/api/sources":
            self.send_json({"spotify": spotify.enabled, "local": len(LOCAL)})
        elif u.path == "/api/spotify":
            try:
                self.send_json({"ok": True, "ws": spotify.player_url()})
            except RuntimeError as e:
                self.send_json({"ok": False, "reason": str(e)})
        elif u.path.startswith("/audio/"):
            self.audio(u.path[len("/audio/"):])
        elif u.path.startswith("/local/"):
            self.local_audio(u.path[len("/local/"):])
        else:
            self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(n) or b"{}")
        if u.path == "/api/chorus":
            song = BY_KEY.get(data.get("key", ""))
            if not song:
                return self.send_json({"error": "曲が無い"}, 404)
            with lock:
                if data.get("sec") is None:
                    marks.pop(song["key"], None)
                else:
                    marks[song["key"]] = {"sec": round(float(data["sec"]), 1), "title": song["title"],
                                          "artist": song["artist"],
                                          "source": data.get("source") or "youtube",
                                          "duration": data.get("duration"),
                                          "video_id": cache.get(song["key"], {}).get("video_id")}
                save_json(MARKS_PATH, marks)
            self.send_json({"ok": True})
        elif u.path == "/api/like":
            song = BY_KEY.get(data.get("key", ""))
            if not song:
                return self.send_json({"error": "曲が無い"}, 404)
            with lock:
                if data.get("liked"):
                    likes.setdefault(song["key"], {k: song[k] for k in ("title", "artist", "games")})
                else:
                    likes.pop(song["key"], None)
                save_json(LIKES_PATH, likes)
            self.send_json({"ok": True})
        else:
            self.send_json({"error": "not found"}, 404)

    def song_list(self):
        """曲一覧の画面用に全曲を返す。調べ済みの曲には動画の情報とサビ記録の有無も付ける。"""
        with lock:
            out = []
            for k, s in BY_KEY.items():
                c = cache.get(k, {})
                e = {"target": True, **s}  # いいねだけに残っている曲は target を持たない
                e.update({f: c[f] for f in ("video_id", "duration", "views", "error") if c.get(f)})
                if k in marks:
                    e["chorus"] = True
                out.append(e)
            return out

    def liked(self):
        """いいねした曲を、いいねした順に返す。サムネ用に、調べ済みなら動画IDも付ける。"""
        with lock:
            return [{"key": k, **v, "video_id": cache.get(k, {}).get("video_id")} for k, v in likes.items()]

    def queue(self, q):
        """次に流す曲を n 曲返す。game: 機種名（空なら全部）、label: 同人のレーベル名、all=1 で対象曲以外も含める。
        order=likes はプレイリスト（機種などの条件に関係なく、いいねした曲を順に全部）。"""
        use_spotify = q.get("spotify") == "1" and spotify.enabled
        if q.get("local") == "1":  # ローカルファイルだけ（YouTube・Spotify は見ない）
            keep = lambda s: s["key"] in LOCAL
        else:
            keep = lambda s: playable(s["key"], use_spotify)
        if q.get("order") == "likes":
            return [s for s in self.liked() if keep(s)]
        game, include_all = q.get("game", ""), q.get("all") == "1"
        label = q.get("label", "")
        n = min(int(q.get("n", 20)), 100)
        pool = [s for s in SONGS if (include_all or s["target"]) and (not game or game in s["games"])
                and (not label or label in s.get("labels", []))
                and keep(s)]
        if q.get("order") == "chorus":  # サビ位置を記録済みの曲だけ
            pool = [s for s in pool if s["key"] in marks]
        return random.sample(pool, min(n, len(pool)))

    def local_audio(self, key):
        """ローカルファイルを Range 付きで返す。鍵は LOCAL の曲だけ（任意のパスは開かない）。"""
        f = LOCAL.get(key)
        if not f:
            return self.send_json({"error": "ローカルファイルが無い"}, 404)
        path = pathlib.Path(f["path"])
        try:
            size = path.stat().st_size
        except OSError as e:
            return self.send_json({"error": f"ファイルを開けない ({e})"}, 404)
        start, end, status = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:  # 末尾 n バイト
                start = max(0, size - int(m.group(2)))
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", local_source.content_type(path))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with path.open("rb") as fh:
            fh.seek(start)
            remaining = length
            while remaining > 0:
                chunk = fh.read(min(64 * 1024, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                    break  # 曲送り・シークでブラウザが切った
                remaining -= len(chunk)

    def audio(self, key):
        """googlevideo の音声を Range 付きで中継する。URLが切れていたら取り直す。"""
        song = BY_KEY.get(key)
        c = resolve(song) if song else {}
        if not c.get("url"):
            return self.send_json({"error": "音声URLが無い"}, 404)
        headers = dict(c.get("headers", {}))
        if self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        try:
            res = urllib.request.urlopen(urllib.request.Request(c["url"], headers=headers), timeout=20)
        except urllib.error.HTTPError as e:
            if e.code == 403:  # 失効・IP違いなど。次の再生で取り直す
                with lock:
                    cache.get(key, {}).pop("expire", None)
            return self.send_json({"error": f"音声の取得に失敗 ({e.code})"}, 502)
        except OSError as e:
            return self.send_json({"error": f"音声の取得に失敗 ({e})"}, 502)
        with res:
            self.send_response(res.status)
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                if res.headers.get(h):
                    self.send_header(h, res.headers[h])
            self.end_headers()
            try:
                while chunk := res.read(64 * 1024):
                    self.wfile.write(chunk)
            except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                pass  # 曲送り・シークでブラウザが切った


def main():
    global SONGS, BY_KEY
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--pair", action="store_true", help="Spotify の初回ログイン")
    args = ap.parse_args()
    reason = spotify.unavailable_reason()
    if args.pair:
        if reason:
            sys.exit(f"Spotify を使えません: {reason}")
        print(f"Spotify アプリ（同じネットワーク）の再生先から「{spotify_source.DEVICE_NAME}」を選んでください")
        sys.exit(spotify.pair())
    SONGS = build_songs()
    LOCAL.update(local_source.scan(LOCAL_DIR, song_key))
    known = {s["key"] for s in SONGS}
    for k, f in LOCAL.items():  # 曲リストに無いローカルファイルも、「ローカル」の曲として流す
        if k not in known:
            SONGS.append({"key": k, "title": f["title"], "artist": f["artist"], "games": ["ローカル"], "target": True})
    BY_KEY = {s["key"]: s for s in SONGS}
    for k, v in likes.items():  # 曲データを絞っても、いいねした曲は再生できるようにする
        BY_KEY.setdefault(k, {"key": k, **v})
    print(f"ローカルファイル {len(LOCAL)}（{LOCAL_DIR}）" if LOCAL else f"ローカルファイル: 無し（{LOCAL_DIR} に置くと使える）")
    print(f"曲 {len(SONGS)}（対象曲 {sum(s['target'] for s in SONGS)}）、動画取得済み {len(cache)}、サビ記録 {len(marks)}")
    print(f"Spotify: 使わない（{reason}）" if reason else "Spotify: 使う（Spotify に無い曲は YouTube）")
    print(f"http://localhost:{args.port}/ を開く（曲一覧は /songs。Ctrl+C で終了）")
    http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
