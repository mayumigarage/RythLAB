#!/usr/bin/env python3
"""6機種の曲リストからアーティスト別の曲数を集計し、raw_local/artist_counts.csv に出力する。

SEGA 3機種は raw/、太鼓の達人・SOUND VOLTEX・DDR は raw_local/ の JSON を使う。
曲数は「曲名 + アーティスト欄」で重複を除いた数。連名は分割して各アーティストに数える。
"""
import collections
import csv
import json
import pathlib
import re
import unicodedata

HERE = pathlib.Path(__file__).parent
SEGA = {"CHUNITHM": "chunirec", "maimai": "maimai", "オンゲキ": "ongeki"}
OTHER = {"太鼓の達人": "taiko", "SOUND VOLTEX": "sdvx", "DDR": "ddr"}
SEGA_ORIGINAL = {"ORIGINAL", "イロドリミドリ", "maimai", "オンゲキ"}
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


def rows():
    """(機種, 曲名, アーティスト欄, オリジナル曲か)"""
    for game, name in SEGA.items():
        for e in load(HERE / "raw" / f"{name}_all.json"):
            m = e["meta"]
            title = re.sub(r"【.】$", "", m["title"])
            yield game, title, m["artist"], m["genre"] in SEGA_ORIGINAL
    for game, name in OTHER.items():
        for s in load(HERE / "raw_local" / f"{name}.json"):
            g = set(s["genres"])
            if name == "taiko":
                original = "ナムコオリジナル" in g
            elif name == "sdvx":
                original = bool(g & {"SDVXオリジナル", "BEMANI", "FLOOR"}) and not g & {"東方アレンジ", "ボーカロイド"}
            else:
                original = "FOR MUSIC GAMERS" in g
            yield game, s["title"], s["artist"], original


def main():
    games = list(SEGA) + list(OTHER)
    names = collections.defaultdict(collections.Counter)
    songs = collections.defaultdict(lambda: collections.defaultdict(set))
    originals = collections.defaultdict(set)
    for game, title, artist, original in rows():
        for a in split_artists(artist):
            key, song = norm(a), (norm(title), norm(artist))
            names[key][a] += 1
            songs[key][game].add(song)
            if original:
                originals[key].add(song)
    table = []
    for key, per_game in songs.items():
        total = set().union(*per_game.values())
        table.append([names[key].most_common(1)[0][0], len(total), len(originals[key]), len(per_game)]
                     + [len(per_game.get(g, ())) for g in games])
    table.sort(key=lambda r: (-r[2], -r[1], r[0].casefold()))
    with open(HERE / "raw_local" / "artist_counts.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["アーティスト", "曲数", "オリジナル曲数", "機種数"] + games)
        w.writerows(table)
    print("アーティスト", len(table))
    for n in (1, 2, 3, 5, 10):
        print(f"オリジナル{n}曲以上:", sum(r[2] >= n for r in table))
    for r in table[:30]:
        print(*r, sep=" | ")


if __name__ == "__main__":
    main()
