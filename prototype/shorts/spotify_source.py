"""Spotify 側の処理: 曲の検索（Web API）と、再生プログラム Spotify Soloist の起動。

設定はリポジトリ直下の .env に書く。4つそろっていなければ Spotify は使わず、YouTube だけで鳴らす。
  SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET  曲の検索
  SPOTIFY_SOLOIST_KEY / SOLOIST_PATH         再生（SOLOIST_PATH は soloist.exe の場所。相対パスは .env から）

- 検索は再生するときに1曲ずつ行う（まとめて照合しない）。
- 保存するのは曲の URI と長さだけ（raw_local/spotify_cache.json）。
- Spotify の検索結果はコンソールやログに出さない。
"""
import atexit
import base64
import json
import os
import pathlib
import re
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import pick_video

ENV_PATH = pathlib.Path(__file__).resolve().parents[2] / ".env"
# ログイン情報が入るので、リポジトリの外に置く
DATA_DIR = pathlib.Path(os.environ.get("LOCALAPPDATA") or pathlib.Path.home()) / "RythLAB" / "soloist"
DEVICE_NAME = "RythLAB"
KEYS = ("SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_SOLOIST_KEY", "SOLOIST_PATH")
MARKET = "JP"
MATCH_VERSION = 1  # 曲の照合の仕方を変えたら上げる（調べ済みの曲も調べ直す）
EXIT_REASONS = {
    1: "Soloist を起動できない（別の Soloist が動いていないか確認）",
    10: "Soloist の期限が切れた。新しい版を入れ直す",
}
# 同じ音源を指す副題。これ以外の副題（Remix など）が違えば別の曲とみなす
SAME_VERSION = re.compile(r"\s*(?:-\s*original(?: mix)?|[(（\[]original(?: mix)?[)）\]])\s*$", re.I)


def load_env(path=ENV_PATH):
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except FileNotFoundError:
        return {}
    env = {}
    for line in lines:
        name, sep, value = line.partition("=")
        if sep and not name.lstrip().startswith("#"):
            env[name.strip()] = value.strip().strip("\"'")
    if env.get("SOLOIST_PATH"):  # 相対パスは .env のあるフォルダから
        env["SOLOIST_PATH"] = str(path.parent / env["SOLOIST_PATH"])
    return env


def _key(text):
    return pick_video.squash(text) or pick_video.fold(text).strip()


def pick_track(items, title, artist):
    """検索結果（順位順）から、曲名が同じでアーティストが重なる曲を選ぶ。無ければ None。

    違う曲を流すより YouTube に回すほうがよいので、曲名は完全一致にする。
    """
    want = _key(SAME_VERSION.sub("", title))
    names = [_key(n) for n in pick_video.names_of(artist)]
    for item in items:
        if not item or item.get("is_playable") is False:
            continue
        if _key(SAME_VERSION.sub("", item.get("name", ""))) != want:
            continue
        for found in (_key(a.get("name", "")) for a in item.get("artists", [])):
            if any(n == found or (len(n) >= 4 and n in found) or (len(found) >= 4 and found in n)
                   for n in names):
                return item
    return None


class Spotify:
    def __init__(self, env, cache_path):
        self.env = env
        self.cache_path = cache_path
        try:
            self.cache = json.loads(cache_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            self.cache = {}
        self.lock = threading.Lock()
        self.start_lock = threading.Lock()
        self.token = ""
        self.token_expire = 0
        self.blocked_until = 0  # 回数制限がかかったら、この時刻まで検索しない
        self.process = None

    # --- 設定 ---

    def unavailable_reason(self):
        """Spotify を使えない理由。使えるなら空文字。"""
        missing = [k for k in KEYS if not self.env.get(k)]
        if missing:
            return f".env に {', '.join(missing)} がない"
        if not pathlib.Path(self.env["SOLOIST_PATH"]).is_file():
            return "SOLOIST_PATH の場所に soloist.exe がない"
        return ""

    @property
    def enabled(self):
        return not self.unavailable_reason()

    # --- 曲の検索 ---

    def may_have(self, key):
        """Spotify にあるかもしれないか（調べて無かった曲だけ False）。"""
        c = self.cache.get(key)
        return not c or c.get("v") != MATCH_VERSION or bool(c.get("uri"))

    def find(self, song):
        """曲の {uri, duration} を返す。Spotify に無いときと、今は調べられないときは None。"""
        key = song["key"]
        c = self.cache.get(key)
        if c and c.get("v") == MATCH_VERSION:
            return {"uri": c["uri"], "duration": c["duration"]} if c.get("uri") else None
        if time.time() < self.blocked_until:
            return None
        try:
            hit = self.search(song)
        except urllib.error.HTTPError as e:
            self.search_failed(e)
            return None
        except (OSError, ValueError, KeyError) as e:
            print(f"Spotify の検索に失敗: {type(e).__name__}")
            return None
        with self.lock:
            self.cache[key] = {"v": MATCH_VERSION, **(hit or {})}
            tmp = self.cache_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.cache, indent=1), encoding="utf-8")
            tmp.replace(self.cache_path)
        return hit

    def search_failed(self, e):
        if e.code == 429:
            if b"QUOTA_EXCEEDED" in e.read():  # 利用枠切れは自動で再試行しない
                self.blocked_until = float("inf")
                print("Spotify の利用枠を使い切った。サーバーを起動し直すまで検索しない")
                return
            wait = int(e.headers.get("Retry-After") or 60)
            self.blocked_until = time.time() + wait
            print(f"Spotify の回数制限。{wait} 秒は検索しない")
            return
        if e.code == 401:
            self.token_expire = 0
        print(f"Spotify の検索に失敗 (HTTP {e.code})")

    def search(self, song):
        name = pick_video.names_of(song["artist"])[0]
        # 絞り込み検索で見つからなければ、ふつうの検索でもう一度
        for query in (f"track:{song['title']} artist:{name}", f"{song['title']} {name}"):
            found = self.api("/v1/search", {"q": query[:250], "type": "track", "market": MARKET, "limit": 10})
            hit = pick_track(found["tracks"]["items"], song["title"], song["artist"])
            if hit:
                return {"uri": hit["uri"], "duration": hit["duration_ms"] / 1000}
        return None

    def api(self, path, params):
        req = urllib.request.Request(
            f"https://api.spotify.com{path}?{urllib.parse.urlencode(params)}",
            headers={"Authorization": f"Bearer {self.access_token()}", "Accept-Language": "ja"})
        with urllib.request.urlopen(req, timeout=15) as res:
            return json.load(res)

    def access_token(self):
        if time.time() < self.token_expire:
            return self.token
        basic = base64.b64encode(
            f"{self.env['SPOTIFY_CLIENT_ID']}:{self.env['SPOTIFY_CLIENT_SECRET']}".encode()).decode()
        req = urllib.request.Request(
            "https://accounts.spotify.com/api/token", data=b"grant_type=client_credentials",
            headers={"Authorization": f"Basic {basic}", "Content-Type": "application/x-www-form-urlencoded"})
        with urllib.request.urlopen(req, timeout=15) as res:
            j = json.load(res)
        self.token, self.token_expire = j["access_token"], time.time() + j["expires_in"] - 60
        return self.token

    # --- 再生プログラム (Soloist) ---

    def command(self, *args):
        return [self.env["SOLOIST_PATH"], "--device-name", DEVICE_NAME,
                "--api-key", self.env["SPOTIFY_SOLOIST_KEY"], "--data-dir", str(DATA_DIR), *args]

    def pair(self):
        """初回のログイン。Spotify アプリの再生先の一覧から DEVICE_NAME を選ぶと終わる。"""
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        return subprocess.run(self.command("--pair")).returncode

    def player_url(self):
        """Soloist を（止まっていれば）起動して、操作用の WebSocket の URL を返す。失敗は RuntimeError。"""
        reason = self.unavailable_reason()
        if reason:
            raise RuntimeError(reason)
        with self.start_lock:
            port_file = DATA_DIR / "ws.port"  # Soloist が、空いていたポート番号をここに書く
            if self.process is None or self.process.poll() is not None:
                DATA_DIR.mkdir(parents=True, exist_ok=True)
                port_file.unlink(missing_ok=True)
                if self.process is None:
                    atexit.register(self.close)
                try:
                    self.process = subprocess.Popen(
                        self.command("--ws", "127.0.0.1:0"),
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                except OSError as e:
                    raise RuntimeError(f"Soloist を起動できない: {e}") from e
            for _ in range(100):
                code = self.process.poll()
                if code is not None:
                    raise RuntimeError(EXIT_REASONS.get(code, f"Soloist が終了した（コード {code}）"))
                try:
                    return f"ws://127.0.0.1:{int(port_file.read_text().strip())}"
                except (FileNotFoundError, ValueError):
                    time.sleep(0.1)
            raise RuntimeError("Soloist の操作用ポートが開かない")

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
