// 曲データ・いいね・プレイリスト・設定。画面はここを見て、変わったら "change" 系のイベントで描き直す。
const invoke = window.__TAURI__.core.invoke;

export const KIND = { GAME: 0, CIRCLE: 1, RELATED: 2, OTHER: 3 };
export const norm = s => s.normalize("NFKC").toLowerCase();

const DEFAULTS = {
  theme: "system",
  volume: 80,
  source: "spotify",      // spotify（無い曲は YouTube）/ youtube / local
  startAt: "chorus",      // ショートの開始位置: chorus / peak / head
  auto: 30,               // ショートで自動で次へ進む秒数（0 は進まない）
  feed: { from: "random", games: [], label: "", all: false, balance: true, playlist: null, shuffle: false },
  repeat: "off",          // off / all / one
};

class Store extends EventTarget {
  songs = [];
  byKey = new Map();
  albums = [];
  games = [];             // [{name, count}]
  labels = [];
  liked = new Map();      // key -> いいねした順の番号
  playlists = [];         // [{id, name, songs: [曲]}]
  settings = structuredClone(DEFAULTS);
  builtAt = null;
  localKeys = new Set();
  spotifyReason = "";

  invoke = invoke;
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, f) { this.addEventListener(type, e => f(e.detail)); }

  async load() {
    const [catalog, user] = await Promise.all([invoke("load_catalog"), invoke("load_user")]);
    this.readCatalog(catalog);
    for (const name of Object.keys(DEFAULTS)) {
      if (user.settings[name] == null) continue;
      const v = JSON.parse(user.settings[name]);
      this.settings[name] = name === "feed" ? { ...DEFAULTS.feed, ...v } : v;
    }
    this.spotifyReason = user.spotify_reason || "";
    for (const s of user.local) {
      const song = this.song(s);
      if (!song.games.length && song.kind === KIND.OTHER) { song.games = ["ローカル"]; song.target = true; this.songs.push(song); }
      this.localKeys.add(song.key);
    }
    if (this.settings.source === "local" && !this.localKeys.size) this.settings.source = "spotify";
    for (const [key, [video, duration, views, error]] of Object.entries(user.videos)) {
      const s = this.byKey.get(key);
      if (s) Object.assign(s, { video, duration, views, error });
    }
    for (const key of user.chorus) { const s = this.byKey.get(key); if (s) s.chorus = true; }
    for (const key of user.on_spotify) { const s = this.byKey.get(key); if (s) s.onSpotify = true; }
    this.liked = new Map(user.likes.map((s, i) => [this.song(s).key, i]));
    this.setPlaylists(user.playlists);
  }

  readCatalog(c) {
    this.songs = []; this.byKey = new Map(); this.albums = [];
    if (!c) return;
    const games = c.games.map(name => ({ name, count: 0 })), labels = c.labels.map(name => ({ name, count: 0 }));
    for (const [key, title, artist, kind, target, release, g, l, album] of c.songs) {
      const s = {
        key, title, artist, kind, target: !!target, release, album,
        games: g.map(x => c.games[x[0]]), genres: g.map(x => c.genres[x[1]]), labels: l.map(x => c.labels[x]),
        text: norm(title + "\n" + artist),
      };
      for (const x of g) games[x[0]].count++;
      for (const x of l) labels[x].count++;
      this.songs.push(s);
      this.byKey.set(key, s);
    }
    this.games = games;
    this.labels = labels.sort((a, b) => b.count - a.count);
    this.albums = c.albums.map(a => ({ ...a, songs: a.tracks.map(k => this.byKey.get(k)).filter(Boolean) }));
    this.builtAt = c.built_at;
  }

  /** 保存データの {key,title,artist} を曲にする。曲データから消えた曲も、聴けるように残す。 */
  song({ key, title, artist }) {
    let s = this.byKey.get(key);
    if (!s) {
      s = { key, title, artist, kind: KIND.OTHER, target: false, games: [], genres: [], labels: [], text: norm(title + "\n" + artist) };
      this.byKey.set(key, s);
    }
    return s;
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

  set(name, value) {
    this.settings[name] = value;
    this.emit("setting", name);
    clearTimeout(this.saving?.[name]);
    (this.saving ??= {})[name] = setTimeout(() => invoke("set_setting", { name, value: JSON.stringify(value) }), 300);
  }

  /** 今の再生元で鳴らせる見込みがあるか（探して無かった曲だけ false）。 */
  playable(s) {
    if (this.settings.source === "local") return this.localKeys.has(s.key);
    return !s.error || (this.usesSpotify && s.onSpotify);
  }
  get usesSpotify() { return this.settings.source === "spotify" && !this.spotifyReason; }
}

export const store = new Store();

/** 曲の絵。動画が決まっていればサムネ、同人曲はアルバムのジャケット。 */
export const thumbOf = s => s.video ? `https://i.ytimg.com/vi/${s.video}/mqdefault.jpg` : s.album ? coverOf(s.album) : null;
export const coverOf = (album, size = 250) => `https://coverartarchive.org/release/${album}/front-${size}`;
/** 絵が無い曲の地の色。曲ごとにいつも同じ色になる。 */
export const hueOf = s => parseInt(s.key.slice(0, 4), 16) % 360;
