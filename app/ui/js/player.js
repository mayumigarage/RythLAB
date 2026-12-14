// 再生。ショートと通常再生で、曲の並び（queue）と音を鳴らす部分を共有する。
//   short: 曲の途中（サビ・よく聴かれる所）から流し、決めた秒数で次へ進む
//   full : 頭から最後まで流す
import { store } from "./store.js";
import { SpotifyPlayer } from "./spotify.js";
import { toast } from "./dom.js";

const PRE_ROLL = 3;       // 山の何秒前から流すか
const PREFETCH = 2;       // 先に動画を調べておく曲数
const FLICK_WAIT = 250;   // 続けて曲送りしている間は、途中の曲を調べない
const MAX_SKIPS = 5;      // 再生できない曲がこれだけ続いたら止める
const HISTORY_AFTER = 10; // この秒数を聴いたら履歴に残す

class Player extends EventTarget {
  queue = [];
  pos = -1;
  mode = "full";
  song = null;
  track = null;           // 今鳴らしている音源: {source, duration, peaks, heatmap, chorus, ...}
  loading = false;
  message = "";           // 再生できない理由など
  hold = false;           // ショートで「フルで聴く」を押した曲
  shuffled = null;        // シャッフル前の並び
  finished = false;       // 並びの最後まで流し終えた
  shortStart = 0;

  #infos = new Map();     // key -> 調べた結果（Promise）
  #token = 0;
  #skips = 0;
  #feed = null;           // ショートの続きの曲を返す関数
  #heard = 0;
  #last = 0;
  #peak = -1;

  constructor() {
    super();
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.spotify = new SpotifyPlayer();
    this.out = this.audio;
    for (const p of [this.audio, this.spotify]) {
      p.addEventListener("timeupdate", () => p === this.out && this.#tick());
      p.addEventListener("ended", () => p === this.out && this.#ended());
      p.addEventListener("error", () => p === this.out && this.track && this.#skip("音声を読み込めません"));
      for (const e of ["play", "pause", "playing", "statechange"]) p.addEventListener(e, () => p === this.out && this.#emit("state"));
    }
    this.audio.addEventListener("playing", () => { this.#skips = 0; });
    this.#setupMediaKeys();
  }

  #emit(type) { this.dispatchEvent(new Event(type)); }
  on(types, f) { for (const t of types.split(" ")) this.addEventListener(t, f); }

  get paused() { return this.out.paused; }
  get time() { return this.track ? this.out.currentTime : 0; }
  get duration() { return this.track?.duration || 0; }
  /** ショートで自動で次へ進むまでの長さ。進まないときは 0。 */
  get clip() { return this.mode === "short" && !this.hold ? store.settings.auto : 0; }

  // ---- 何を流すか ----

  playList(songs, index = 0, { shuffle = false } = {}) {
    this.mode = "full"; this.#feed = null; this.#skips = 0;
    this.queue = songs.slice(); this.shuffled = null;
    if (shuffle) {
      this.pos = -1;
      this.#shuffleRest();
      index = 0;
    }
    this.#emit("queue");
    this.#load(index);
  }

  /** ショートを始める。feed(n) は次に流す曲を n 曲まで返す。 */
  playShorts(feed, { autoplay = true } = {}) {
    this.mode = "short"; this.#feed = feed; this.shuffled = null; this.#skips = 0;
    this.queue = feed(10);
    this.#emit("queue");
    if (this.queue.length) return this.#load(0, autoplay);
    this.stop();
  }

  stop() {
    this.#token++;
    this.#silence();
    this.pos = -1; this.song = null; this.track = null; this.loading = false; this.message = "";
    this.#emit("song"); this.#emit("state");
  }

  go(step) {
    const to = this.pos + step;
    if (to < 0) return;
    this.#more(to);
    if (to >= this.queue.length) return;
    this.#load(to);
  }

  jump(index) { this.#skips = 0; if (this.queue[index]) this.#load(index); }

  next() { this.#skips = 0; this.#advance(); }
  prev() {
    this.#skips = 0;
    if (this.mode === "full" && this.time > 3 || this.pos <= 0) return this.seek(0);
    this.go(-1);
  }

  #advance() {
    if (this.mode === "short") return this.go(1);
    let i = this.pos + 1;
    while (this.queue[i] && !store.playable(this.queue[i])) i++;
    if (!this.queue[i] && store.settings.repeat === "all") i = this.queue.findIndex(s => store.playable(s));
    if (this.queue[i]) this.#load(i);
    else { this.finished = true; this.out.pause(); this.#emit("state"); }
  }

  #more(upto) {
    if (!this.#feed || upto + PREFETCH < this.queue.length) return;
    this.queue.push(...this.#feed(10));
    this.#emit("queue");
  }

  playNext(songs) { this.#insert(songs, this.pos + 1); }
  addToQueue(songs) { this.#insert(songs, this.queue.length); }
  #insert(songs, at) {
    if (!this.song) return this.playList(songs);
    this.queue.splice(at, 0, ...songs);
    this.shuffled?.push(...songs);
    this.#emit("queue");
  }
  removeFromQueue(index) {
    if (index === this.pos) return;
    const [gone] = this.queue.splice(index, 1);
    if (this.shuffled) { const i = this.shuffled.indexOf(gone); if (i >= 0) this.shuffled.splice(i, 1); }
    if (index < this.pos) this.pos--;
    this.#emit("queue");
  }

  toggleShuffle() {
    if (this.shuffled) {
      this.queue = this.shuffled; this.shuffled = null;
      this.pos = this.queue.indexOf(this.song);
    } else this.#shuffleRest();
    this.#emit("queue");
  }
  #shuffleRest() {
    this.shuffled = this.queue.slice();
    const q = this.queue;
    for (let i = q.length - 1; i > this.pos + 1; i--) {
      const j = this.pos + 1 + Math.floor(Math.random() * (i - this.pos));
      [q[i], q[j]] = [q[j], q[i]];
    }
  }

  // ---- 1曲を鳴らす ----

  info(song) {
    const key = `${store.settings.source}:${song.key}`;
    if (!this.#infos.has(key)) {
      const p = store.invoke("resolve", { key: song.key, source: store.settings.source }).catch(e => ({ error: String(e) }));
      this.#infos.set(key, p);
      p.then(r => {
        if (r.error && !r.spotify) this.#infos.delete(key);   // 失敗は覚えない（もう一度押したら試す）
        if (r.youtube) Object.assign(song, { video: r.youtube.video_id, duration: r.youtube.duration, views: r.youtube.views, error: null });
        else if (r.error?.startsWith("音源の動画が見つからない")) song.error = r.error;
        if (r.spotify) { song.onSpotify = true; song.duration ??= r.spotify.duration; }
        this.dispatchEvent(new CustomEvent("info", { detail: song }));
      });
    }
    return this.#infos.get(key);
  }

  forget(song) { for (const k of this.#infos.keys()) if (k.endsWith(":" + song.key)) this.#infos.delete(k); }

  /** 再生元や動画を変えたときに、今の曲を読み直す。 */
  reload() { if (this.song) this.#load(this.pos, !this.paused || this.loading); }

  #silence() {
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.spotify.stop();
    this.out = this.audio;
  }

  async #load(index, autoplay = true) {
    const token = ++this.#token;
    const stale = () => token !== this.#token;
    const song = this.queue[index];
    this.#silence();
    Object.assign(this, { pos: index, song, track: null, loading: true, message: "", hold: false, finished: false });
    this.#peak = -1; this.#heard = 0;
    this.#emit("song"); this.#emit("state");
    this.#more(index);
    if (!this.#infos.has(`${store.settings.source}:${song.key}`)) {
      await new Promise(r => setTimeout(r, FLICK_WAIT));
      if (stale()) return;
    }
    const r = await this.info(song);
    if (stale()) return;
    for (let i = 1; i <= PREFETCH; i++) if (this.queue[index + i]) this.info(this.queue[index + i]);
    let trouble = "";
    if (r.spotify) {
      try {
        return await this.#playSpotify(r.spotify, stale, autoplay);
      } catch (e) {
        if (stale()) return;
        trouble = `Spotify で再生できません（${e.message}）`;
        this.spotify.stop(); this.out = this.audio; this.track = null;
      }
    }
    if (r.local) return this.#playFile(`local/${song.key}`, { source: "local", duration: 0, peaks: [], heatmap: [], ...r.local }, stale, autoplay);
    if (!r.youtube) return this.#skip([trouble, r.error].filter(Boolean).join(" / "));
    if (trouble) toast(`${trouble}。YouTube で流します`, { error: true });
    return this.#playFile(`yt/${song.key}`, { source: "youtube", ...r.youtube }, stale, autoplay);
  }

  async #playFile(path, track, stale, autoplay) {
    const { audio } = this;
    audio.src = `http://stream.localhost/${path}`;
    if (!track.duration) {   // ローカルファイルは、読み込むまで長さが分からない
      await new Promise(r => { audio.addEventListener("loadedmetadata", r, { once: true }); audio.addEventListener("error", r, { once: true }); });
      if (stale()) return;
      if (audio.error) return this.#skip("ファイルを開けません");
      track.duration = audio.duration;
    }
    this.#start(track);
    audio.currentTime = this.shortStart;
    if (!autoplay) { this.loading = false; return this.#emit("state"); }
    try { await audio.play(); } catch (e) { if (!stale() && e.name !== "AbortError" && !audio.error) this.message = e.message; }
    if (stale()) return;
    this.loading = false;
    this.#emit("state");
  }

  async #playSpotify(s, stale, autoplay) {
    this.#start({ source: "spotify", ...s });
    this.out = this.spotify;
    if (!autoplay) { this.spotify.prepare(s.uri, this.shortStart); this.loading = false; return this.#emit("state"); }
    await this.spotify.load(s.uri, this.shortStart);
    if (stale()) return;
    this.#skips = 0;
    this.loading = false;
    if (this.spotify.cover) this.track.cover = this.spotify.cover;
    this.#emit("track"); this.#emit("state");
  }

  #start(track) {
    this.track = track;
    this.shortStart = this.mode === "short" ? this.#startPosition() : 0;
    this.#last = this.shortStart;
    this.#emit("track");
    this.#showMediaInfo();
  }

  #startPosition() {
    const { startAt } = store.settings, t = this.track;
    if (startAt === "chorus" && t.chorus != null) return t.chorus;
    if (startAt === "head") return 0;
    if (t.peaks.length) { this.#peak = 0; return Math.max(0, t.peaks[0] - PRE_ROLL); }
    return t.duration / 2;   // サビ位置が分からない曲は真ん中から
  }

  #skip(reason) {
    this.loading = false; this.track = null;
    this.message = reason;
    this.#emit("state");
    if (++this.#skips >= MAX_SKIPS) return toast(`再生できない曲が続いたので止めました: ${reason}`, { error: true });
    if (this.mode === "full") toast(`「${this.song.title}」を飛ばします: ${reason}`, { error: true });
    const token = this.#token;
    setTimeout(() => token === this.#token && this.#advance(), 1800);
  }

  #tick() {
    if (!this.track) return;
    const t = this.time, d = t - this.#last;
    this.#last = t;
    if (d > 0 && d < 2 && this.#heard < HISTORY_AFTER && (this.#heard += d) >= HISTORY_AFTER) {
      store.invoke("add_history", { key: this.song.key }).then(() => this.#emit("history"), () => {});
    }
    this.#emit("time");
    if (this.clip && t >= this.shortStart + this.clip && !this.paused) this.#advance();
  }

  #ended() {
    if (this.mode === "full" && store.settings.repeat === "one") { this.seek(0); return this.out.play(); }
    this.#advance();
  }

  // ---- 操作 ----

  toggle() {
    if (!this.song) return;
    if (!this.track || this.finished) return this.loading || this.jump(this.pos);   // 失敗した曲・最後まで流した曲は、もう一度
    if (this.paused) this.out.play()?.catch?.(() => {}); else this.out.pause();
    this.#emit("state");
  }

  seek(sec) {
    if (!this.track) return;
    if (this.finished) return this.jump(this.pos);
    sec = Math.min(Math.max(0, sec), Math.max(0, this.duration - 0.5));
    this.out.currentTime = sec;
    this.shortStart = this.#last = sec;
    this.#emit("time");
  }
  nudge(sec) { this.seek(this.time + sec); }

  /** 押すたびに、次によく聴かれる所へ移る。 */
  jumpPeak() {
    const { peaks } = this.track || {};
    if (!peaks?.length) return;
    this.#peak = (this.#peak + 1) % peaks.length;
    this.seek(Math.max(0, peaks[this.#peak] - PRE_ROLL));
    if (this.paused) this.toggle();
  }
  jumpChorus() {
    if (this.track?.chorus == null) return;
    this.seek(this.track.chorus);
    if (this.paused) this.toggle();
  }

  /** 今の位置をサビとして記録する。sec が null なら記録を消す。 */
  async markChorus(sec = this.time) {
    const { song, track } = this;
    if (!track) return;
    await store.invoke("set_chorus", { key: song.key, sec, source: track.source, duration: track.duration });
    track.chorus = sec;
    song.chorus = sec != null;
    this.forget(song);
    this.#emit("track");
    store.emit("chorus", song);
  }

  /** 今の曲を頭から最後まで聴く。もう一度で、今の位置からショートに戻る。 */
  toggleHold() {
    if (!this.track || this.mode !== "short") return;
    this.hold = !this.hold;
    if (this.hold) this.seek(0); else this.shortStart = this.time;
    this.#emit("state"); this.#emit("time");
  }

  setVolume(v, muted = false) {
    this.volume = Math.round(Math.min(100, Math.max(0, v)));
    this.muted = muted;
    this.audio.volume = this.volume / 100;
    this.audio.muted = muted;
    this.spotify.setVolume(muted ? 0 : this.volume);
    if (store.settings.volume !== this.volume) store.set("volume", this.volume);
    this.#emit("volume");
  }

  // ---- キーボードのメディアキーと Windows の再生表示 ----

  #setupMediaKeys() {
    const set = (name, f) => navigator.mediaSession?.setActionHandler(name, f);
    set("play", () => this.paused && this.toggle());
    set("pause", () => this.paused || this.toggle());
    set("nexttrack", () => this.next());
    set("previoustrack", () => this.prev());
  }
  #showMediaInfo() {
    if (!navigator.mediaSession) return;
    const { title, artist, video } = this.song;
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, artwork: video ? [{ src: `https://i.ytimg.com/vi/${video}/mqdefault.jpg` }] : [] });
  }
}

export const player = new Player();
