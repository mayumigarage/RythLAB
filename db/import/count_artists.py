#!/usr/bin/env python3
"""18タイトルの曲リストからアーティスト別の曲数を集計し、raw_local/artist_counts.csv に出力する。

SEGA 3機種は raw/、ほかは raw_local/ の JSON（fetch_other_games.py と fetch_unofficial_games.py の出力）を使う。
曲数は「曲名 + アーティスト欄」で重複を除いた数。連名は分割して各アーティストに数える。
「対象曲」は、ポップス系・ボカロ系のジャンルの曲を除いた曲（2026-12-09 決定。docs/decisions.md）。
ただしオリジナル系のジャンルも持つ曲は除外しない。ジャンル情報が無いタイトル（IIDX 含む）は全曲が対象曲。
"""
import collections
import csv
import json
import pathlib
import re
import unicodedata

HERE = pathlib.Path(__file__).parent
SEGA = {"CHUNITHM": "chunirec", "maimai": "maimai", "オンゲキ": "ongeki"}
OTHER = {
    "太鼓の達人": "taiko", "SOUND VOLTEX": "sdvx", "DDR": "ddr", "jubeat": "jubeat",
    "WACCA": "wacca", "グルーヴコースター": "gc", "beatmania IIDX": "iidx", "プロセカ": "prsk",
    "Muse Dash": "musedash", "Arcaea": "arcaea", "Phigros": "phigros", "Cytus II": "cytus2",
    "DEEMO": "deemo", "BOF": "bof", "osu!": "osu",
}
# 除外するジャンル（ポップス系・ボカロ系）。ここに無いタイトルは全曲が対象曲
EXCLUDE_GENRES = {
    "chunirec": {"POPS&ANIME", "niconico"},
    "maimai": {"POPS＆アニメ", "niconico＆ボーカロイド"},
    "ongeki": {"POPS＆ANIME", "niconico"},
    "taiko": {"ポップス", "アニメ", "ボーカロイド曲", "キッズ"},
    "sdvx": {"POPS&アニメ", "ボーカロイド"},
    "wacca": {"アニメ／ＰＯＰ"},
    "gc": {"ボーカロイド", "アニメ・ポップス"},
    "prsk": {"既存曲"},
}
# これらのジャンルも持つ曲は、除外ジャンルがあっても除外しない（オリジナルのボカロ曲など）
KEEP_GENRES = {
    "taiko": {"ナムコオリジナル"},
    "sdvx": {"SDVXオリジナル", "BEMANI", "FLOOR"},
    "wacca": {"オリジナル", "TANO*C（オリジナル）"},
    "gc": {"オリジナル"},
    "prsk": {"書き下ろし"},
}

SPLIT = re.compile(
    r"\s*(?:\bfeat\.?|\bft\.|\bvs\.?(?=\s)|(?<=\s)[x&](?=\s)|×|,|、|/|\bcovered by\b)\s*", re.I)


def norm(s):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", s)).casefold()


def split_artists(s):
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"「[^」]*」(より)?", "", s)
    # オンゲキの「曲:A/歌:B(CV:C)」は役割と CV 表記を外す
    s = re.sub(r"\(CV[:.][^)]*\)", "", s)
    s = re.sub(r"(^|/)\s*(歌|曲|詞|作詞|作曲|編曲)[:：]", r"\1 ", s)
    return [p.strip() for p in SPLIT.split(s) if p.strip(" -()[]")]


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def is_target(name, genres):
    """除外ジャンルを持ち、かつ残すジャンルを持たない曲だけが対象外。"""
    g = set(genres)
    return not (g & EXCLUDE_GENRES.get(name, set())) or bool(g & KEEP_GENRES.get(name, set()))


def rows():
    """(機種, 曲名, アーティスト欄, 対象曲か)"""
    for game, name in SEGA.items():
        for e in load(HERE / "raw" / f"{name}_all.json"):
            m = e["meta"]
            title = re.sub(r"【.】$", "", m["title"])
            yield game, title, m["artist"], is_target(name, [m["genre"]])
    for game, name in OTHER.items():
        for s in load(HERE / "raw_local" / f"{name}.json"):
            yield game, s["title"], s["artist"], is_target(name, s["genres"])


def main():
    games = list(SEGA) + list(OTHER)
    names = collections.defaultdict(collections.Counter)
    songs = collections.defaultdict(lambda: collections.defaultdict(set))
    targets = collections.defaultdict(set)
    for game, title, artist, target in rows():
        for a in split_artists(artist):
            key, song = norm(a), (norm(title), norm(artist))
            names[key][a] += 1
            songs[key][game].add(song)
            if target:
                targets[key].add(song)
    table = []
    for key, per_game in songs.items():
        total = set().union(*per_game.values())
        table.append([names[key].most_common(1)[0][0], len(total), len(targets[key]), len(per_game)]
                     + [len(per_game.get(g, ())) for g in games])
    table.sort(key=lambda r: (-r[2], -r[1], r[0].casefold()))
    with open(HERE / "raw_local" / "artist_counts.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["アーティスト", "曲数", "対象曲数", "機種数"] + games)
        w.writerows(table)
    print("アーティスト", len(table))
    for n in (1, 2, 3, 5, 10):
        print(f"対象曲{n}曲以上:", sum(r[2] >= n for r in table))
    for r in table[:30]:
        print(*r, sep=" | ")


if __name__ == "__main__":
    main()
