// 曲データ・いいね・プレイリスト・設定。画面はここを見て、変わったら "change" 系のイベントで描き直す。
import { FX_DEFAULT } from "./fx.js";
import { artistKey } from "./recommend.js";
const invoke = window.__TAURI__.core.invoke;

export const KIND = { GAME: 0, CIRCLE: 1, RELATED: 2, OTHER: 3 };
export const norm = s => s.normalize("NFKC").toLowerCase();

const DEFAULTS = {
  theme: "system",
  volumes: { youtube: 80, spotify: 80 },   // youtube はローカルファイルの音量も兼ねる
  source: "spotify",      // spotify（無い曲は YouTube）/ youtube / local
  startAt: "chorus",      // ショートの開始位置: chorus / peak / head
  auto: 30,               // ショートで自動で次へ進む秒数（0 は進まない）
  feed: { from: "random", games: [], offLabels: [], offGenres: {}, all: false, balance: true, playlist: null, artists: [], artistKind: "all", shuffle: false, skipHeard: true, noGames: [], more: {} },   // more: 流す曲（from）ごとの、くわしい絞り込み
  fx: structuredClone(FX_DEFAULT),   // EQ とエフェクト: {effect, level(0〜2), eq: {low, lowmid, himid, hi, filter}（各 -1〜+1）}
  repeat: "off",          // off / all / one
  presets: [],            // 保存した絞り込みの条件: [{name, filter}]。くわしい絞り込みの小窓のぶん
  libraryPresets: [],     // 曲の画面の条件をまるごと保存したもの（同じ形）
  shortsPresets: [],      // ショートの「流す曲」をまるごと保存したもの（同じ形）
  recSeen: {},            // おすすめに出した曲・アーティスト（更新ですぐ戻らないように）: {範囲: {songs, artists}}
};

class Store extends EventTarget {
  songs = [];
  byKey = new Map();
  albums = [];
  games = [];             // [{name, count}]
  chartGames = [];        // 譜面定数が分かる機種
  labels = [];
  liked = new Map();      // key -> いいねした順の番号
  playlists = [];         // [{id, name, songs: [曲]}]
  settings = structuredClone(DEFAULTS);
  builtAt = null;
  localKeys = new Set();
  localFolders = [];      // 機種ごとのフォルダ: [{game, path, count}]
  fetched = new Map();    // 全曲を取ったアーティスト -> {date, note}
  fetching = null;        // 取っている途中: {name, text}
  #people = new Map();    // アーティスト -> {name, songs, spellings}
  #waiting = null;        // 次に取るアーティスト
  #adds = [];             // 手動で追加するアーティスト: {name, picked}。#waiting より先に、全員取る
  #states = new Map();    // 無効・削除にしたアーティスト -> {name, state: "muted" | "deleted"}
  version = 0;            // 曲が増えたり、無効・削除が変わったりするたびに増える
  #failed = new Map();    // 取れなかったアーティスト -> 理由（起動している間だけ）
  spotifyReason = "";
  recBlocks = [];         // おすすめの除外: [{scope, kind: "song" | "artist", key, name}]
  similar = new Map();    // アーティスト（artistKey） -> 似ている人 [{name, mbid}]

  invoke = invoke;
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, f) { this.addEventListener(type, e => f(e.detail)); }

  async load() {
    const [catalog, user] = await Promise.all([invoke("load_catalog"), invoke("load_user")]);
    this.readCatalog(catalog);
    for (const name of Object.keys(DEFAULTS)) {
      if (user.settings[name] == null) continue;
      const v = JSON.parse(user.settings[name]);
      this.settings[name] = name === "feed" ? { ...DEFAULTS.feed, ...v } : name === "fx" ? { ...DEFAULTS.fx, ...v, eq: { ...DEFAULTS.fx.eq, ...v.eq } } : v;
    }
    // 以前の設定（アーティストは1組、レーベルは1つだけ選ぶ）を移す
    const { artist, label, ...feed } = this.settings.feed;
    if (artist && !feed.artists.length) feed.artists = [artist];
    if (label && !feed.offLabels.length) feed.offLabels = ["", ...this.labels.map(l => l.name).filter(n => n !== label)];
    this.settings.feed = feed;
    this.emit("setting", "fx");   // 起動時にプレーヤーが先に作られるので、読み込んだ設定を渡す
    if (!user.settings.volumes && user.settings.volume) {   // 音量が1つだけだったときの設定
      const v = JSON.parse(user.settings.volume);
      this.settings.volumes = { youtube: v, spotify: v };
    }
    this.#states = new Map(user.artist_states.map(([name, state]) => [artistKey(name), { name, state }]));
    this.version++;
    this.recBlocks = user.rec_blocks.map(([scope, kind, key, name]) => ({ scope, kind, key, name }));
    this.spotifyReason = user.spotify_reason || "";
    this.readLocal(user.local);
    for (const [key, [video, duration, views, error]] of Object.entries(user.videos)) {
      const s = this.byKey.get(key);
      if (s) Object.assign(s, { video, duration, views, error });
    }
    for (const key of user.chorus) { const s = this.byKey.get(key); if (s) s.chorus = true; }
    for (const [key, [plays, lastPlayed]] of Object.entries(user.heard)) { const s = this.byKey.get(key); if (s) Object.assign(s, { plays, lastPlayed }); }
    for (const [key, duration] of Object.entries(user.on_spotify)) { const s = this.byKey.get(key); if (s) { s.onSpotify = true; s.duration ??= duration; } }
    this.liked = new Map(user.likes.map((s, i) => [this.song(s).key, i]));
    this.setPlaylists(user.playlists);
  }

  /** ローカルファイルの曲（機種のフォルダと local_music）。曲データに無い曲は「ローカル」に入れる。 */
  readLocal({ songs, folders }) {
    this.localKeys = new Set();
    this.localFolders = folders;
    for (const s of songs) {
      const song = this.song(s);
      if (!song.games.length && song.kind === KIND.OTHER) { song.games = ["ローカル"]; song.target = true; this.songs.push(song); this.#index(song); }
      this.localKeys.add(song.key);
    }
    if (this.settings.source === "local" && !this.localKeys.size) this.settings.source = "spotify";
  }

  /** フォルダを変えたあと、読み直した結果を反映する。 */
  async reloadLocal(rescan = false) {
    this.readLocal(await invoke(rescan ? "rescan_local" : "local_state"));
    this.version++;
    this.emit("local");
  }

  readCatalog(c) {
    this.songs = []; this.byKey = new Map(); this.albums = []; this.#people = new Map(); this.fetched = new Map();
    if (!c) return;
    const games = c.games.map(name => ({ name, count: 0 })), labels = c.labels.map(name => ({ name, count: 0 }));
    const charted = new Set();
    for (const [key, title, artist, kind, target, release, g, l, album, bpm, who, links] of c.songs) {
      const s = {
        key, title, artist, kind, target: !!target, release, album, bpm,
        games: g.map(x => c.games[x[0]]), genres: g.map(x => c.genres[x[1]]), labels: l.map(x => c.labels[x]),
        artists: who.map(x => c.artists[x]), links: links.map(x => c.artists[x]),
        text: norm(title + "\n" + artist),
      };
      for (const [game, , charts] of g) {
        games[game].count++;
        if (charts) { (s.charts ??= {})[c.games[game]] = charts; charted.add(c.games[game]); }
      }
      for (const x of l) labels[x].count++;
      this.songs.push(s);
      this.byKey.set(key, s);
      this.#index(s);
    }
    for (const [name, [date, note]] of Object.entries(c.fetched)) this.fetched.set(artistKey(name), { date, note });
    this.games = games;
    this.chartGames = [...charted];
    this.labels = labels.sort((a, b) => b.count - a.count);
    this.albums = c.albums.map(a => ({ ...a, songs: a.tracks.map(k => this.byKey.get(k)).filter(Boolean) }));
    this.builtAt = c.built_at;
  }

  /** 保存データの {key,title,artist} を曲にする。曲データから消えた曲も、聴けるように残す。 */
  song({ key, title, artist }) {
    let s = this.byKey.get(key);
    if (!s) {
      s = { key, title, artist, kind: KIND.OTHER, target: false, games: [], genres: [], labels: [], artists: [artist], links: [], text: norm(title + "\n" + artist) };
      this.byKey.set(key, s);
    }
    return s;
  }

  // ---- アーティスト ----

  #index(song, names = [...song.artists, ...song.links]) {
    for (const name of names) {
      const key = artistKey(name);
      let p = this.#people.get(key);
      if (!p) this.#people.set(key, p = { key, name, songs: new Set(), spellings: new Map() });
      p.songs.add(song);
      const n = (p.spellings.get(name) || 0) + 1;
      p.spellings.set(name, n);
      if (n > p.spellings.get(p.name)) p.name = name;   // いちばん多い表記で出す
    }
  }

  hasArtist(name) { return this.#people.has(artistKey(name)); }

  // ---- おすすめの除外 ----

  async setRecBlock(block, on) {
    await invoke("set_rec_block", { ...block, on });
    const same = b => b.scope === block.scope && b.kind === block.kind && b.key === block.key;
    this.recBlocks = this.recBlocks.filter(b => !same(b));
    if (on) this.recBlocks.unshift(block);
    this.emit("rec-blocks");
  }

  // 無効: 検索すれば出るが、一覧と「おまかせ」には出さない。削除: どこにも出さない（設定から戻せる）。
  // どちらも、いいね・プレイリスト・履歴・アルバムの曲はそのまま残す。
  artistState(name) { return this.#states.get(artistKey(name))?.state ?? ""; }
  artistsIn(state) { return [...this.#states.values()].filter(a => a.state === state).map(a => a.name); }
  async setArtistState(name, state) {
    await invoke("set_artist_state", { name, state: state || null });
    if (state) this.#states.set(artistKey(name), { name, state }); else this.#states.delete(artistKey(name));
    if (state && this.#waiting && artistKey(this.#waiting) === artistKey(name)) this.#waiting = null;
    this.version++;
    this.emit("artist-state", { name, state });
  }

  /**
   * 曲を出さない理由（"muted" / "deleted"）。出してよければ ""。
   * 連名は、feat. より前の全員が無効か削除のときだけ出さない（好きな人との合作まで消さないため）。
   */
  blockOf(song) {
    if (!this.#states.size) return "";
    const check = keys => {
      const states = keys.map(k => this.#states.get(k)?.state);
      return !keys.length || states.includes(undefined) ? "" : states.includes("muted") ? "muted" : "deleted";
    };
    if (!song.mainKeys) {
      const head = artistKey(song.artist.split(/(?:^|[\s(\[（])(?:feat|ft)\b/i)[0]);
      const all = song.artists.map(artistKey), main = all.filter(k => head.includes(k));
      song.mainKeys = main.length ? main : all;
    }
    // 全曲取得で、別名義などとして足した曲は、その人と一緒に出さなくする
    return check(song.mainKeys) || (song.kind === KIND.RELATED ? check(song.links.map(artistKey)) : "");
  }

  /** その人の曲。連名や、欄に名前の無い曲（別名義など）も含む。 */
  artistSongs(name) {
    const p = this.#people.get(artistKey(name)), own = this.artistState(name);
    if (p) return [...p.songs].filter(s => { const b = this.blockOf(s); return !b || own === "deleted" || own === b; });
    const text = norm(name);   // 曲データに無い名前（古いプレイリストの連名など）は、欄の文字で探す
    return text ? this.songs.filter(s => norm(s.artist).includes(text)) : [];
  }

  /** 名前の一部からアーティストを探す: [{name, count, muted}]。ぴったり、先頭、途中の順で、曲の多い人が先。 */
  findArtists(text, limit) {
    const q = artistKey(text);
    if (!q) return [];
    const rank = k => k === q ? 0 : k.startsWith(q) ? 1 : 2;
    return [...this.#people.values()].filter(p => p.key.includes(q) && this.#states.get(p.key)?.state !== "deleted")
      .sort((a, b) => rank(a.key) - rank(b.key) || b.songs.size - a.songs.size)
      .slice(0, limit).map(p => ({ name: p.name, count: this.artistSongs(p.name).length, muted: this.#states.has(p.key) }));
  }

  /** 選んだ人の全曲がまだなら取りに行く。取っている途中なら、最後に選んだ1組だけを次に取る。 */
  wantArtist(name, { again = false } = {}) {
    const key = artistKey(name);
    if (!this.#people.has(key) || !again && (this.#states.has(key) || this.fetched.has(key) || this.#failed.has(key))) return;
    if (!this.fetching) this.#fetchArtist(name);
    else this.#waiting = artistKey(this.fetching.name) === key ? null : name;
    this.emit("fetch");
  }

  /** 曲データに無い人を足す（ある人の ID を選び直すときも使う）。picked は候補から人が選んだ ID: {apple, mb}。 */
  async addArtist(name, picked) {
    if (this.artistState(name)) await this.setArtistState(name, "");
    if (this.fetching) this.#adds.push({ name, picked }); else this.#fetchArtist(name, picked);
    this.emit("fetch");
  }

  async #fetchArtist(name, picked = {}) {
    const key = artistKey(name), progress = new window.__TAURI__.core.Channel();
    this.fetching = { name, text: "" };
    this.#failed.delete(key);
    progress.onmessage = text => { if (this.fetching?.name === name) { this.fetching.text = text; this.emit("fetch"); } };
    try {
      const r = await invoke("fetch_artist", { name, ...picked, progress });
      const before = this.#people.get(key)?.songs.size ?? 0;
      this.#dropSongs(new Set(r.gone));
      for (const s of r.songs) this.#addSong(s);
      this.version++;
      this.fetched.set(key, { date: r.fetched, note: r.note });
      this.emit("artist", { name, added: (this.#people.get(key)?.songs.size ?? 0) - before });
    } catch (e) {
      this.#failed.set(key, String(e));
      this.emit("artist", { name, error: String(e) });
    }
    this.fetching = null;
    const add = this.#adds.shift(), next = this.#waiting;
    if (add) this.#fetchArtist(add.name, add.picked);
    else if (next) { this.#waiting = null; this.wantArtist(next, { again: true }); }
    this.emit("fetch");
  }

  /** 取り直して消えた曲（別人の曲など）を外す。いいねやプレイリストに入れた曲は、そちらには残る。 */
  #dropSongs(keys) {
    if (!keys.size) return;
    this.songs = this.songs.filter(s => {
      if (!keys.has(s.key) || s.games.length) return true;
      for (const name of [...s.artists, ...s.links]) this.#people.get(artistKey(name))?.songs.delete(s);
      s.kind = KIND.OTHER;
      return false;
    });
    for (const [key, p] of this.#people) if (!p.songs.size) this.#people.delete(key);
  }

  #addSong({ key, title, artist, release, artists, links }) {
    let s = this.byKey.get(key);
    if (s && (s.kind !== KIND.OTHER || s.games.length)) {   // もうある曲は、この人の曲だと分かるようにするだけ
      links = links.filter(n => !s.links.includes(n));
      s.links.push(...links);
      return this.#index(s, links);
    }
    s = Object.assign(s ?? this.song({ key, title, artist }), { kind: KIND.RELATED, target: true, release, artists, links, mainKeys: null });
    this.songs.push(s);
    this.#index(s);
  }

  /** 全曲取得の様子: {busy, text, done} */
  fetchStatus(name) {
    const key = artistKey(name), f = this.fetched.get(key), failed = this.#failed.get(key);
    if (this.fetching && artistKey(this.fetching.name) === key) return { busy: true, text: this.fetching.text || "全曲を取得しています" };
    if (this.#waiting && artistKey(this.#waiting) === key || this.#adds.some(a => artistKey(a.name) === key)) return { busy: true, text: `「${this.fetching.name}」の次に取得します` };
    if (failed) return { text: `全曲を取得できませんでした: ${failed}` };
    return f ? { done: true, text: [`${f.date} に全曲を取得`, f.note].filter(Boolean).join("。") } : { text: "" };
  }

  setPlaylists(list) {
    this.playlists = list.map(p => ({ ...p, songs: p.songs.map(s => this.song(s)) }));
    this.emit("playlists");
  }
  async reloadPlaylists() { this.setPlaylists(await invoke("load_playlists")); }
  playlist(id) { return this.playlists.find(p => p.id === id); }
  likedSongs() { return [...this.liked.keys()].map(k => this.byKey.get(k)); }

  async setLike(song, liked) {
    await invoke("set_like", { key: song.key, liked });
    if (liked) this.liked.set(song.key, Date.now()); else this.liked.delete(song.key);
    this.emit("likes", song);
  }

  async addHistory(song) {
    await invoke("add_history", { key: song.key });
    song.plays = (song.plays || 0) + 1;
    song.lastPlayed = Date.now() / 1000;
  }
  async clearHistory() {
    await invoke("clear_history");
    for (const s of this.byKey.values()) s.plays = s.lastPlayed = 0;
  }

  set(name, value) {
    this.settings[name] = value;
    this.emit("setting", name);
    clearTimeout(this.saving?.[name]);
    (this.saving ??= {})[name] = setTimeout(() => invoke("set_setting", { name, value: JSON.stringify(value) }), 300);
  }

  /** 今の再生元で鳴らせる見込みがあるか（探して無かった曲だけ false）。 */
  playable(s) {
    if (this.localKeys.has(s.key)) return true;   // ローカルにあれば、再生元に関わらず流せる
    if (this.settings.source === "local") return false;
    return !s.error || (this.usesSpotify && s.onSpotify);
  }
  get usesSpotify() { return this.settings.source === "spotify" && !this.spotifyReason; }
}

export const store = new Store();

/** 曲の種類での絞り込み（一覧と、アーティストのショートで共用） */
export const KINDS = [["main", "収録曲・同人曲"], ["game", "収録曲"], ["circle", "同人曲"], ["related", "関連曲"], ["all", "すべて"]];
export const inKind = {
  main: s => s.kind !== KIND.RELATED, game: s => s.games.length > 0, circle: s => s.kind === KIND.CIRCLE || s.labels.length > 0,
  related: s => s.kind === KIND.RELATED, all: () => true,
};

/** 曲の絵。動画が決まっていればサムネ、同人曲はアルバムのジャケット。 */
export const thumbOf = s => s.video ? `https://i.ytimg.com/vi/${s.video}/mqdefault.jpg` : s.album ? coverOf(s.album) : null;
export const coverOf = (album, size = 250) => `https://coverartarchive.org/release/${album}/front-${size}`;
/** 絵が無い曲の地の色。曲ごとにいつも同じ色になる。 */
export const hueOf = s => parseInt(s.key.slice(0, 4), 16) % 360;
