"""ローカルファイル（自分で持っている音源）の再生元。

db/import/raw_local/local_music/ の中（サブフォルダも含む）の音声ファイルを、
ファイル名「アーティスト - 曲名.mp3」で曲に対応づける。区切りは最初の " - " 。
同じ曲が複数あるときは、パス順で最初の1つを使う。
曲の対応は曲のキー（server.py の song_key）で決めるので、表記の揺れ（NFKC・空白・大文字小文字）は無視される。

ファイルは読むだけで、移動・書き換えはしない。Win版の個人利用のための機能（配布はしない）。
"""
import pathlib

AUDIO_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
}
SEP = " - "


def scan(folder, key_of):
    """key -> {path, title, artist}。フォルダが無ければ空。key_of は (title, artist) からキーを作る関数。"""
    found = {}
    if not folder.is_dir():
        return found
    for p in sorted(folder.rglob("*")):
        if p.suffix.lower() not in AUDIO_TYPES or not p.is_file():
            continue
        artist, sep, title = p.stem.partition(SEP)
        artist, title = artist.strip(), title.strip()
        if not sep or not artist or not title:
            continue
        found.setdefault(key_of(title, artist), {"path": str(p), "title": title, "artist": artist})
    return found


def content_type(path):
    return AUDIO_TYPES.get(pathlib.Path(path).suffix.lower(), "application/octet-stream")
