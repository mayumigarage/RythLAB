// いいね・プレイリストの曲の下に出す「おすすめの曲」「おすすめのアーティスト」。
import { store } from "./store.js";
import { h, icon, count, menuAt, toast, fill } from "./dom.js";
import { player } from "./player.js";
import { thumb, addToPlaylist, playArtistShorts } from "./songs.js";
import * as R from "./recommend.js";

const SONGS = 10, ARTISTS = 5;
const SEEDS = 30;        // 似ている人を調べる出発点の数（好み度の高い順）
const BRIDGES = 10;      // 「広げる」で足場にする人のうち、似ている人を調べる数
const BATCH = 5;         // 1回に調べる組数（終わった分から使えるように分ける）
const SEEN_MAX = 1000;

let asking = false;      // 似ている人の取得は、同時に1つだけ
const tried = new Set(); // 起動している間に一度調べた名前（失敗しても何度も取りに行かない）

const scopeOf = id => id == null ? "likes" : String(id);

/** この範囲で効く除外: {song: Set(曲の ID), artist: Set(personKey)} */
function blocked(scope) {
  const out = { song: new Set(), artist: new Set() };
  for (const b of store.recBlocks) if (!b.scope || b.scope === scope) out[b.kind].add(b.key);
  return out;
}

async function block(target, on) {
  try { await store.setRecBlock(target, on); } catch (e) { toast(`保存できませんでした: ${e}`, { error: true }); }
}

/** 「除外」のメニュー */
function blockButton(scope, kind, key, name, done) {
  const run = where => async () => {
    const target = { scope: where, kind, key, name };
    await block(target, true);
    done();
    toast(`「${name}」をおすすめから除外しました`, { action: { label: "元に戻す", run: async () => { await block(target, false); done(); } } });
  };
  return h("button", { onclick: e => menuAt(e.currentTarget, [
    { label: scope === "likes" ? "いいねのおすすめでは出さない" : "このプレイリストでは出さない", icon: "close", run: run(scope) },
    { label: "どこのおすすめにも出さない", icon: "muted", run: run("") },
  ]) }, "除外");
}

/** 設定の画面に出す、除外の一覧 */
export function blockList() {
  if (!store.recBlocks.length) return h("p.note", null, "ありません。いいね・プレイリストの「おすすめ」で除外したものがここに並びます。");
  const where = b => !b.scope ? "すべて" : b.scope === "likes" ? "いいね" : store.playlist(Number(b.scope))?.name ?? "プレイリスト";
  return h("div.chips.blocked", null, store.recBlocks.map(b => h("button", { title: "元に戻す", onclick: () => block(b, false) },
    `${b.kind === "artist" ? "人" : "曲"}: ${b.name}（${where(b)}）`, icon("close"))));
}

export class Recommendations {
  el = h("div.recs", { hidden: true });
  #id = null;
  #list = [];
  #tab = "new";           // new: 新しいアーティストの曲 / unheard: まだ聴いていない曲
  #wide = false;
  #picks = new Map();     // "範囲 欄 近さ" -> 出している候補の id
  #data = null;           // 曲データから作る索引（曲が増えたら作り直す）
  #status = "";
  #heard = null;          // 聴いた曲。開いたときと「更新」のときだけ読み直す（試聴した行が勝手に消えないように）
  #fetched = false;       // 似ている人を新しく読んだか

  constructor() {
    store.on("rec-blocks", () => this.#render());
    store.on("artist-state", () => this.#render());
    store.on("playlists", () => this.#render());
    store.on("artist", () => { this.#data = null; this.#render(); });
    store.on("fetch", () => this.#render());
    store.on("loaded", () => { this.#data = null; this.#picks.clear(); });
  }

  /** いま表示しているリスト（id が null なら「いいね」） */
  show(id, songs) {
    if (!this.el.hidden && id === this.#id && songs === this.#list) return;   // 検索で絞り込んだだけ
    if (id !== this.#id) this.#heard = null;
    this.#id = id;
    this.#list = songs;
    this.#render();
    this.#askSimilar();
  }

  #index() {
    if (this.#data?.version !== store.version) {
      this.#data = { version: store.version, artists: R.indexArtists(store.songs), graph: R.localGraph(store.songs, store.albums) };
    }
    return this.#data;
  }

  #context() {
    const scope = scopeOf(this.#id), no = blocked(scope), { artists, graph } = this.#index();
    const mine = new Set(), known = new Set();
    const have = [...this.#list, ...store.likedSongs(), ...store.playlists.flatMap(p => p.songs)];
    for (const s of this.#list) mine.add(s.key).add(R.sameSongKey(s));
    this.#heard ??= new Set(store.songs.filter(s => s.plays));
    for (const s of [...have, ...this.#heard]) for (const n of [...s.artists, ...s.links]) known.add(R.personKey(n));
    const liked = new Set(store.likedSongs().map(R.sameSongKey));
    const heard = this.#heard;
    const ok = s => s.target && !heard.has(s) && !mine.has(s.key) && !mine.has(R.sameSongKey(s)) && !store.liked.has(s.key) && !liked.has(R.sameSongKey(s))
      && !no.song.has(s.key) && !s.artists.some(n => no.artist.has(R.personKey(n))) && !store.blockOf(s) && store.playable(s);
    const usable = c => !no.artist.has(c.key) && !store.artistState(c.name);
    const seeds = R.seedWeights(this.#list);
    const candidates = wide => R.newArtists({ seeds, known, graph, similar: store.similar, artists, wide }).filter(usable);
    return { scope, artists, seeds, ok, candidates };
  }

  /** 出す候補を選ぶ。前に選んだものは残し、足りない分だけ抽選で足す。 */
  #choose(slot, seenKind, pool, n, id, weight, group, max) {
    const scope = scopeOf(this.#id), name = `${scope} ${slot}`;
    const byId = new Map(pool.map(x => [id(x), x]));
    const keep = (this.#picks.get(name) ?? []).filter(k => byId.has(k));
    if (keep.length < n) {
      const seen = new Set(store.settings.recSeen[scope]?.[seenKind] ?? []);
      const used = new Map(), fresh = [];
      if (group) for (const k of keep) used.set(group(byId.get(k)), (used.get(group(byId.get(k))) ?? 0) + 1);
      const rest = pool.filter(x => !keep.includes(id(x)));
      for (const x of R.draw(rest, rest.length, { weight, id, seen })) {
        if (keep.length + fresh.length >= n) break;
        if (group) {
          const g = group(x), c = used.get(g) ?? 0;
          if (c >= max) continue;
          used.set(g, c + 1);
        }
        fresh.push(id(x));
      }
      keep.push(...fresh);
      if (fresh.length) {
        const all = [...seen].filter(k => !fresh.includes(k)).concat(fresh).slice(-SEEN_MAX);
        store.set("recSeen", { ...store.settings.recSeen, [scope]: { ...store.settings.recSeen[scope], [seenKind]: all } });
      }
    }
    this.#picks.set(name, keep);
    return keep.map(k => byId.get(k));
  }

  #update(slot) {
    this.#picks.delete(`${scopeOf(this.#id)} ${slot}`);
    this.#heard = null;
    this.#render();
    this.#askSimilar();
  }

  #names(keys) {
    const { artists } = this.#index();
    return keys.map(k => artists.get(k)?.name ?? k);
  }

  /** 「○○ に近い」「○○ → △△ → この人」 */
  #why(c) {
    if (this.#wide) return `${this.#names(c.via[0]).join(" → ")} → ${c.name}`;
    const from = [...new Set(c.via.map(p => p[0]))].slice(0, 2);
    return `${this.#names(from).join("・")} に近い`;
  }

  #render() {
    this.el.hidden = !this.#list.length || !store.songs.length;
    if (this.el.hidden) return;
    const x = this.#context(), isNew = this.#tab === "new", mode = this.#wide ? "wide" : "near";
    const found = x.candidates(this.#wide);

    const slot = isNew ? `new ${mode}` : "unheard";
    let pool = isNew ? R.newArtistSongs(found, x.artists, x.ok, () => 0) : R.unheardSongs(x.seeds, x.artists, x.ok);
    const rows = this.#choose(slot, "songs", pool, SONGS, p => p.song.key, p => p.weight, !isNew && (p => p.key), 2);

    const people = this.#choose(`artists ${mode}`, "artists", found.slice(0, 80), ARTISTS, c => c.key, c => c.score ** 2);

    const segments = (now, items, set) => h("div.segments", { role: "radiogroup" }, items.map(([v, text]) =>
      h("button" + (now === v ? ".on" : ""), { role: "radio", "aria-checked": String(now === v), onclick: () => { set(v); this.#render(); this.#askSimilar(); } }, text)));
    const range = () => segments(this.#wide, [[false, "近い"], [true, "広げる"]], v => { this.#wide = v; });
    const update = what => h("button.update", { onclick: () => this.#update(what) }, "更新");

    fill(this.el,
      this.#status && h("p", { role: "status" }, this.#status),
      h("header", null, h("h2", null, "おすすめの曲"),
        segments(this.#tab, [["new", "新しいアーティスト"], ["unheard", "まだ聴いていない曲"]], v => { this.#tab = v; }),
        isNew && range(), update(slot)),
      rows.length ? rows.map(p => this.#songRow(p, x.scope, isNew ? this.#why(p.artist) : `${this.#names([p.key])[0]} の別の曲`))
        : h("p", null, isNew ? "まだ候補がありません。似ているアーティストを調べ終わると増えます。" : "このリストの人の、聴いていない曲はもうありません。"),
      h("header", null, h("h2", null, "おすすめのアーティスト"), range(), update(`artists ${mode}`)),
      people.length ? people.map(c => this.#artistRow(c, x))
        : h("p", null, "まだ候補がありません。似ているアーティストを調べ終わると増えます。"));
  }

  #songRow({ song }, scope, why) {
    const art = thumb(song);
    art.append(h("button.play", { title: "試聴", "aria-label": `${song.title} を試聴`, onclick: () => player.playList([song]) }, icon("play")));
    const add = async () => {
      if (this.#id == null) return store.setLike(song, true).catch(e => toast(`いいねを保存できませんでした: ${e}`, { error: true }));
      try { await store.invoke("add_to_playlist", { id: this.#id, keys: [song.key] }); await store.reloadPlaylists(); } catch (e) { toast(String(e), { error: true }); }
    };
    return h("div.rec-row", null, art,
      h("span.names", null, h("b", { title: song.title }, `${song.title} — ${song.artist}`), h("small", { title: why }, why)),
      h("button.primary", { title: this.#id == null ? "いいねに追加" : "このプレイリストに追加", onclick: add }, "追加"),
      h("button.icon", { title: "ほかのプレイリストに追加", "aria-label": "ほかのプレイリストに追加", onclick: () => addToPlaylist([song]) }, icon("plus")),
      blockButton(scope, "song", song.key, song.title, () => this.#render()));
  }

  #artistRow(c, x) {
    const songs = x.artists.get(c.key)?.songs.length ?? 0;
    const status = store.fetchStatus(c.name);
    const listen = songs
      ? h("button", { onclick: () => playArtistShorts(c.name) }, icon("shorts"), "聴く")
      : h("button", { disabled: status.busy || !c.mbid, title: "MusicBrainz と Apple から曲を集めます。1〜3分かかります",
        onclick: () => store.addArtist(c.name, { mb: c.mbid, autoApple: true }) }, status.busy ? "取得中…" : "曲を取る");
    const note = [this.#why(c), songs ? `${count(songs)}曲` : status.text || "曲データにありません"].join("｜");
    return h("div.rec-row", null,
      h("span.names", null, h("b", { title: c.name }, c.name), h("small", { title: note }, note)),
      listen, blockButton(x.scope, "artist", c.key, c.name, () => this.#render()));
  }

  /** 出発点（「広げる」なら足場も）の似ている人で、まだ読んでいないものを取る。 */
  async #askSimilar() {
    if (asking || this.el.hidden) return;
    const x = this.#context();
    const seeds = [...x.seeds].sort((a, b) => b[1] - a[1]).slice(0, SEEDS).map(([k]) => k);
    const bridges = this.#wide ? x.candidates(false).slice(0, BRIDGES).map(c => c.key) : [];
    const want = [...seeds, ...bridges].filter(k => !store.similar.has(k) && !tried.has(k) && x.artists.has(k));
    if (!want.length) return;
    asking = true;
    const batch = want.slice(0, BATCH);
    batch.forEach(k => tried.add(k));
    const names = this.#names(batch), progress = new window.__TAURI__.core.Channel();
    this.#status = `似ているアーティストを調べています（残り${want.length}組）`;
    this.#render();
    try {
      const found = await store.invoke("similar_artists", { names, progress });
      for (const [name, list] of Object.entries(found)) store.similar.set(R.personKey(name), list);
      this.#status = "";
      this.#fetched = true;
    } catch (e) {
      this.#status = `似ているアーティストを取得できませんでした（手元のつながりだけで出しています）: ${e}`;
    }
    asking = false;
    const more = !this.#status && want.length > batch.length;
    // 全部そろったら、新しいアーティストの欄は選び直す（手元のつながりだけで選んだままにしない）
    if (!more && this.#fetched) {
      this.#fetched = false;
      for (const name of this.#picks.keys()) if (name.startsWith(`${scopeOf(this.#id)} `) && !name.endsWith(" unheard")) this.#picks.delete(name);
    }
    this.#render();
    if (!this.#status) this.#askSimilar();   // 残りと、途中でリストや「近い／広げる」が変わった分
  }
}
