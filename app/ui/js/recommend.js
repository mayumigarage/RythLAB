// おすすめの点数づけ。画面にも保存にも触らない（app/ui/test/recommend.test.mjs で確かめる）。
//
// 出発点は、そのリストの曲のアーティスト（音ゲー曲を重くする）。そこから
// 「似ている人（ListenBrainz）」「同じアルバム」「合作」をたどって、聴いたことのない人に点を付ける。

/** 別名義のうち、分かっているもの。片方を聴いていれば、もう片方も「知っている人」にする。 */
const SAME = { camellia: "かめりあ", morimoriatsushi: "モリモリあつし", tomoyaohtani: "大谷智哉", sakuzyo: "削除" };
// まとめ名義と、歌声ソフトの名前（どの曲とも繋がるので、つながりに使わない）
const IGNORE = new Set(["variousartists", "ヴァリアス・アーティスト", "v.a.", "unknownartist", "[unknown]",
  "初音ミク", "鏡音リン", "鏡音レン", "巡音ルカ", "kaito", "meiko", "gumi", "megpoid", "ia", "可不", "重音テト", "v_flower", "flower",
  "結月ゆかり", "音街ウナ", "神威がくぽ", "歌愛ユキ", "裏命", "星界"]);
const BRIDGES = 15;   // 「広げる」で、次の1歩の足場にする人数

/** 表記の違い（全角・空白・大文字）を寄せる */
export const artistKey = name => name.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
export const personKey = name => { const k = artistKey(name); return Object.hasOwn(SAME, k) ? SAME[k] : k; };

const people = song => [...new Set([...song.artists, ...(song.links ?? [])].map(personKey))].filter(k => !IGNORE.has(k));

/** アーティストごとの曲と表示名: Map(key -> {name, songs}) */
export function indexArtists(songs) {
  const out = new Map();
  for (const s of songs) {
    for (const name of [...s.artists, ...(s.links ?? [])]) {
      const key = personKey(name);
      if (IGNORE.has(key)) continue;
      let a = out.get(key);
      if (!a) out.set(key, a = { name, songs: [] });
      if (a.songs.at(-1) !== s) a.songs.push(s);
    }
  }
  return out;
}

/** リストの曲から、アーティストの好み度（最大 1）。曲が増えても伸びはゆるやか。 */
export function seedWeights(list) {
  const sum = new Map();
  for (const s of list) {
    const who = people(s);
    for (const k of who) sum.set(k, (sum.get(k) ?? 0) + (s.games.length ? 1 : .5) / who.length);
  }
  const max = Math.max(0, ...sum.values());
  return new Map([...sum].map(([k, v]) => [k, Math.sqrt(v / max)]));
}

/** 手元の曲データのつながり: Map(key -> Map(key -> 強さ))。同じアルバムの人と、合作の相手。 */
export function localGraph(songs, albums) {
  const graph = new Map();
  const link = (a, b, v) => {
    let m = graph.get(a);
    if (!m) graph.set(a, m = new Map());
    m.set(b, Math.min(1, (m.get(b) ?? 0) + v));
  };
  const all = (who, v) => { for (const a of who) for (const b of who) if (a !== b) link(a, b, v); };
  for (const s of songs) { const who = s.artists.map(personKey).filter(k => !IGNORE.has(k)); if (who.length > 1) all(who, .5 / (who.length - 1)); }
  for (const a of albums) { const who = [...new Set(a.songs.flatMap(people))]; if (who.length > 1) all(who, 2 / who.length); }
  return graph;
}

/** その人のつながり: Map(key -> {value, name, mbid})。似ている順の点と、手元のつながりを足す。 */
function neighbors(key, graph, similar) {
  const out = new Map();
  const list = similar.get(key) ?? [];
  list.forEach((x, i) => {
    const k = personKey(x.name);
    if (k !== key && !IGNORE.has(k) && !out.has(k)) out.set(k, { value: 1 - i / (list.length + 1), name: x.name, mbid: x.mbid });
  });
  for (const [k, v] of graph.get(key) ?? []) {
    const x = out.get(k);
    if (x) x.value += v; else out.set(k, { value: v });
  }
  return out;
}

function add(found, key, value, path, x) {
  let c = found.get(key);
  if (!c) found.set(key, c = { key, score: 0, via: [], name: x.name, mbid: x.mbid });
  c.score += value;
  c.name ??= x.name;
  c.mbid ??= x.mbid;
  c.via.push({ value, path });
}

/**
 * 聴いたことのない人の候補（点の高い順）。
 * near: 出発点の人の隣。wide: そのまた隣（near の人は含めない）。
 * {key, name, mbid, score, via: [経路の key の配列]}
 */
export function newArtists({ seeds, known, graph, similar, artists, wide = false }) {
  const near = new Map();
  for (const [seed, w] of seeds) {
    for (const [k, x] of neighbors(seed, graph, similar)) if (!seeds.has(k)) add(near, k, w * x.value, [seed], x);
  }
  let found = near;
  if (wide) {
    found = new Map();
    // 手元でつながる相手がとても多い人は、足場にすると行き先がぼやけるので後ろに回す
    const reach = c => c.score / Math.log2(2 + (graph.get(c.key)?.size ?? 0) / 8);
    const bridges = [...near.values()].sort((a, b) => reach(b) - reach(a)).slice(0, BRIDGES);
    const top = bridges[0]?.score ?? 1;
    for (const b of bridges) {
      const from = b.via.reduce((p, q) => q.value > p.value ? q : p).path;
      for (const [k, x] of neighbors(b.key, graph, similar)) {
        if (!seeds.has(k) && !near.has(k)) add(found, k, b.score / top * x.value, [...from, b.key], x);
      }
    }
  }
  return [...found.values()].filter(c => !known.has(c.key)).map(c => ({
    ...c, name: artists.get(c.key)?.name ?? c.name ?? c.key,
    via: c.via.sort((a, b) => b.value - a.value).map(v => v.path),
  })).sort((a, b) => b.score - a.score);
}

/** 点が高いほど当たりやすい抽選で n 個。前に出したもの（seen）は、ほかが足りないときだけ使う。 */
export function draw(items, n, { weight, id, seen = new Set(), random = Math.random }) {
  const order = list => list.map(x => [random() ** (1 / Math.max(weight(x), 1e-6)), x]).sort((a, b) => b[0] - a[0]).map(p => p[1]);
  return [...order(items.filter(x => !seen.has(id(x)))), ...order(items.filter(x => seen.has(id(x))))].slice(0, n);
}

/** 同じ曲か（別の ID で入っていることがある） */
export const sameSongKey = s => `${s.artists[0] ? personKey(s.artists[0]) : ""}|${artistKey(s.title)}`;

/** A: 聴いたことのない人の曲の候補。1組から1曲。[{song, weight, artist: 候補}] */
export function newArtistSongs(candidates, artists, ok, random = Math.random) {
  const out = [], used = new Set();
  for (const c of candidates) {
    const songs = (artists.get(c.key)?.songs ?? []).filter(s => !used.has(sameSongKey(s)) && ok(s));
    if (!songs.length) continue;
    // 音ゲー曲があれば、そちらから
    const game = songs.filter(s => s.games.length), pool = game.length ? game : songs;
    const song = pool[Math.floor(random() * pool.length)];
    used.add(sameSongKey(song));
    out.push({ song, weight: c.score ** 2, artist: c });
  }
  return out;
}

/** B: リストにいる人の、まだ聴いていない曲の候補。[{song, weight, key}] */
export function unheardSongs(seeds, artists, ok) {
  const out = [], used = new Set();
  for (const [key, w] of [...seeds].sort((a, b) => b[1] - a[1])) {
    const songs = (artists.get(key)?.songs ?? []).filter(s => !used.has(sameSongKey(s)) && ok(s));
    for (const song of songs) {
      used.add(sameSongKey(song));
      out.push({ song, weight: w ** 2 / Math.sqrt(songs.length), key });   // 曲の多い人ばかりにしない
    }
  }
  return out;
}
