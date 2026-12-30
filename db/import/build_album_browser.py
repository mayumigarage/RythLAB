#!/usr/bin/env python3
"""同人アルバムの一覧をジャケット画像付きで見る HTML を raw_local/album_browser.html に出力する。

使い方:
  python3 db/import/build_album_browser.py

先に find_circle_albums.py albums が必要（raw_local/circle_albums.json を読む）。
画像は保存せず、HTML を開いたときに Cover Art Archive（MusicBrainz のジャケット置き場）から
画面に入った分だけ読み込む。画像が登録されていないアルバムは「画像なし」になる。
"""
import json
import pathlib

OUT = pathlib.Path(__file__).parent / "raw_local"
DATA = OUT / "circle_albums.json"
HTML = OUT / "album_browser.html"

PAGE = """<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>同人アルバム一覧</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; font-family: system-ui, "Yu Gothic UI", sans-serif; }
header { position: sticky; top: 0; z-index: 1; background: Canvas; padding: 10px 16px; border-bottom: 1px solid #8884;
         display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
input, select, button { font: inherit; padding: 4px 8px; }
input { flex: 1; min-width: 180px; }
#grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 14px; padding: 16px; }
.card { cursor: pointer; font-size: 13px; min-width: 0; }
.cover { aspect-ratio: 1; background: #8882; border-radius: 6px; overflow: hidden; display: grid;
         place-items: center; color: #888; position: relative; }
.cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.name { font-weight: 600; margin-top: 6px; overflow-wrap: anywhere; }
.sub { color: #888; overflow-wrap: anywhere; }
#more { display: block; margin: 0 auto 24px; }
dialog { width: min(640px, 92vw); max-height: 85vh; border: 1px solid #8886; border-radius: 8px; }
dialog li { margin-bottom: 3px; }
</style>
<header>
  <input id="q" type="search" placeholder="アルバム名・曲名・アーティストで検索">
  <select id="via">
    <option value="">すべての経路</option>
    <option value="label:">レーベル</option>
    <option value="series:">シリーズ</option>
    <option value="artist:">アーティスト参加</option>
  </select>
  <select id="label"><option value="">すべてのレーベル（起点）</option></select>
  <span id="count"></span>
</header>
<div id="grid"></div>
<button id="more">もっと表示</button>
<dialog id="detail"></dialog>
<script>
const albums = __DATA__;
const STEP = 120;
const $ = id => document.getElementById(id);
let found = [], shown = 0;

function el(tag, props, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function cover(a) {
  const box = el("div", {className: "cover"}, "画像なし");
  const urls = [`https://coverartarchive.org/release-group/${a.rg}/front-250`,
                `https://coverartarchive.org/release/${a.id}/front-250`];
  const img = el("img", {loading: "lazy", alt: ""});
  img.onerror = () => urls.length ? img.src = urls.shift() : img.remove();
  img.src = urls.shift();
  box.append(img);
  return box;
}

function detail(a) {
  const d = $("detail");
  d.replaceChildren(
    el("button", {textContent: "閉じる", onclick: () => d.close()}),
    el("h3", {textContent: a.title}),
    el("p", {className: "sub", textContent: [a.date, a.labels.join("、"), "経路: " + a.via.join("、")]
      .filter(Boolean).join(" / ")}),
    el("a", {href: `https://musicbrainz.org/release/${a.id}`, target: "_blank", textContent: "MusicBrainz で開く"}),
    el("ol", {}, ...a.tracks.map(t => el("li", {textContent: `${t[0]} — ${t[1]}${t[2] ? "（音ゲー収録）" : ""}`}))));
  d.showModal();
}

function more() {
  for (const a of found.slice(shown, shown + STEP)) {
    $("grid").append(el("div", {className: "card", onclick: () => detail(a)},
      cover(a),
      el("div", {className: "name", textContent: a.title}),
      el("div", {className: "sub", textContent: `${a.date || "発売日不明"}・${a.tracks.length}曲`}),
      el("div", {className: "sub", textContent: a.labels.join("、")})));
  }
  shown += STEP;
  $("more").hidden = shown >= found.length;
}

function search() {
  const q = $("q").value.trim().toLowerCase(), via = $("via").value, label = $("label").value;
  found = albums.filter(a => (!q || a.text.includes(q))
    && (!via || a.via.some(v => v.startsWith(via)))
    && (!label || a.via.includes(label)));
  shown = 0;
  $("grid").replaceChildren();
  $("count").textContent = `${found.length} 枚`;
  more();
}

for (const a of albums)
  a.text = [a.title, ...a.labels, ...a.tracks.flatMap(t => [t[0], t[1]])].join("\\n").toLowerCase();
for (const v of [...new Set(albums.flatMap(a => a.via).filter(v => v.startsWith("label:")))].sort())
  $("label").append(el("option", {value: v, textContent: v.slice(6)}));
$("q").oninput = $("via").onchange = $("label").onchange = search;
$("more").onclick = more;
new IntersectionObserver(e => { if (e[0].isIntersecting && shown < found.length) more(); },
                         {rootMargin: "600px"}).observe($("more"));
search();
</script>
</html>
"""


def main():
    if not DATA.exists():
        raise SystemExit("circle_albums.json がありません。先に find_circle_albums.py albums を実行してください。")
    albums = [{"id": r["id"], "rg": r["rg"], "title": r["title"], "date": r["date"], "via": r["via"],
               "labels": list(dict.fromkeys(lb["name"] for lb in r["labels"])),
               "tracks": [[t["title"], t["artist"], int(t["in_game"])] for t in r["tracks"]]}
              for r in json.loads(DATA.read_text(encoding="utf-8"))]
    data = json.dumps(albums, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    HTML.write_text(PAGE.replace("__DATA__", data), encoding="utf-8")
    print(f"{len(albums)} 枚 → {HTML}")


if __name__ == "__main__":
    main()
