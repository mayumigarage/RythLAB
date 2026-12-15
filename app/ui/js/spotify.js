// Spotify の再生。このPCで動く Soloist を WebSocket で操作して、<audio> と同じように扱えるようにする。
// 使えるのは currentTime / paused / play() / pause() と、timeupdate・ended・error・statechange のイベント。
import { store } from "./store.js";

const LOAD_TIMEOUT = 8000;    // この時間で再生が始まらなければ失敗（呼び出し側で YouTube に切り替える）
const RELINK_WAIT = 3000;     // 指定と違う URI で始まった曲は、この時間が過ぎたら同じ曲とみなす
const SKIP_WAIT = 1500;       // 先にキューへ入れた曲が、この時間で始まらなければ、曲を直接指定し直す
const COVER_SIZES = ["xlarge", "large", "default", "small"];

export class SpotifyPlayer extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.loggedIn = false;
    this.status = "idle";     // idle | playing | paused | buffering
    this.item = null;         // Soloist が今持っている曲
    this.anchor = null;       // {position_ms, timestamp_ms, speed}
    this.track = null;        // こちらが再生中として扱っている曲の URI
    this.waiting = null;      // まだ鳴らしていない曲 {uri, start}（起動直後の1曲目）
    this.startAt = 0;
    this.volume = 100;
    this.token = 0;
    this.used = false;
    this.cued = null;         // Soloist のキューに入れてある、次の曲の URI（先に読み込ませるため）
    setInterval(() => this.tick(), 250);
  }

  get ready() { return this.ws?.readyState === 1 && this.loggedIn; }

  connect() {
    if (this.ready) return Promise.resolve();
    return this.connecting ??= this.open().finally(() => this.connecting = null);
  }

  async open() {
    const url = await store.invoke("spotify_player").catch(e => { throw new Error(e); });
    this.ws?.close();
    this.loggedIn = false;
    const ws = this.ws = new WebSocket(url);
    ws.onmessage = e => this.receive(JSON.parse(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.cued = null;
      this.status = "idle";
      if (this.track) { this.track = null; this.dispatchEvent(new Event("error")); }
    };
    // 起動直後はログインの復元中のことがあるので、logged_in になるまで待つ
    if (!(await this.waitFor(() => this.ready))) {
      throw new Error(ws.readyState === 1 ? "ログインしていません。設定の「Spotify にログイン」を押してください" : "Soloist につながりません");
    }
  }

  // cond が真になれば true、時間切れなら false
  waitFor(cond, every) {
    const began = Date.now();
    return new Promise(resolve => {
      const check = () => {
        if (cond()) return resolve(true);
        if (Date.now() - began > LOAD_TIMEOUT) return resolve(false);
        every?.(Date.now() - began);
        setTimeout(check, 100);
      };
      check();
    });
  }

  send(command, args = {}) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "command", command, ...args }));
  }

  receive(m) {
    const before = this.status;
    if (m.type === "auth_state") this.loggedIn = m.logged_in;
    else if (m.type === "playback_state") { this.status = m.status; this.item = m.item; this.anchor = m.position; }
    else if (m.type === "track_changed") this.item = m.item;
    else if (m.type === "playback_changed") this.status = m.status;
    else if (m.type === "position_sync") this.anchor = m.position;
    else if (m.type === "error") this.lastError = m.message;
    if (this.status !== before) this.dispatchEvent(new Event("statechange"));
  }

  /** 曲だけ決めておき、play() で鳴らし始める。 */
  prepare(uri, start) {
    this.stop();
    this.waiting = { uri, start };
    this.startAt = start;
  }

  /** 次の曲を先に渡しておく。キューからは外せないので、一度に入れるのは1曲だけ。 */
  cue(uri) {
    if (!this.track) return this.connect().catch(() => {});   // まだ何も鳴らしていなければ、つないでおくだけ
    if (this.cued) return;
    this.cued = uri;
    this.send("add_to_queue", { uri });
  }

  // uri の曲を start 秒から再生する。途中で別の曲に切り替えられた場合は、何もせず終わる。
  async load(uri, start) {
    const token = ++this.token;
    this.track = null;
    this.waiting = null;
    this.startAt = start;
    await this.connect();
    if (token !== this.token) return;
    const before = this.item?.uri;
    const began = Date.now();
    this.used = true;
    this.lastError = "";
    // 開始位置を指定して再生できないので、移動するまで音を消して曲の頭が聞こえないようにする
    this.send("set_volume", { volume: start > 0 ? 0 : this.volume });
    this.send("activate");
    const { cued } = this;
    this.cued = null;
    let skipped = cued === uri;
    if (skipped) {
      // 前の曲が終わって、もうキューの曲に進んでいることもある
      if (before === uri) this.send("seek", { position_ms: 0 }); else this.send("skip_next");
      this.send("play");
    } else {
      if (cued && before !== cued) this.send("skip_next");   // 使わなくなったキューの曲を片付ける
      this.send("play", { uri });
    }
    let asked = 0;
    const started = await this.waitFor(
      () => token !== this.token || (this.status === "playing" && this.item
        && (this.item.uri === uri || (Date.now() - began > RELINK_WAIT && this.item.uri !== before))),
      passed => {
        if (skipped && passed >= SKIP_WAIT && this.item?.uri !== uri) { skipped = false; this.send("play", { uri }); }
        if (passed - asked >= 500) { asked = passed; this.send("get_state"); }
      });
    if (token !== this.token) return;
    if (!started) {
      this.send("set_volume", { volume: this.volume });
      throw new Error(this.lastError || "再生が始まりません");
    }
    this.track = this.item.uri;
    if (start > 0) {
      this.currentTime = start;
      setTimeout(() => token === this.token && this.send("set_volume", { volume: this.volume }), 250);
    } else {
      this.anchor = { position_ms: 0, timestamp_ms: Date.now(), speed: 1 };
    }
  }

  stop() {
    this.token++;
    this.track = null;
    this.waiting = null;
    if (this.used) this.send("pause");
  }

  get currentTime() {
    if (!this.track || !this.anchor) return this.startAt;
    const a = this.anchor;
    return Math.max(0, a.position_ms + (Date.now() - a.timestamp_ms) * a.speed) / 1000;
  }

  set currentTime(sec) {
    this.startAt = sec;
    if (this.waiting) { this.waiting.start = sec; return; }
    this.anchor = { position_ms: sec * 1000, timestamp_ms: Date.now(), speed: this.paused ? 0 : 1 };
    this.send("seek", { position_ms: Math.round(sec * 1000) });
  }

  get paused() { return this.status !== "playing" && this.status !== "buffering"; }
  play() {
    if (!this.waiting) { this.send("play"); return Promise.resolve(); }
    const { uri, start } = this.waiting;
    return this.load(uri, start).catch(e => {
      this.lastError = e.message;
      this.track = null;
      this.dispatchEvent(new Event("error"));
    });
  }
  pause() { this.send("pause"); }

  setVolume(v) {
    this.volume = v;
    if (this.used) this.send("set_volume", { volume: v });
  }

  // ジャケットは大きさ違いが並ぶ。並び順は決まっていないので、size を見て一番大きいものを使う
  get cover() {
    const list = this.item?.decorations?.visual_identity?.cover ?? [];
    for (const size of COVER_SIZES) { const c = list.find(c => c.size === size); if (c) return c.url; }
    return list[0]?.url;
  }

  tick() {
    if (!this.track) return;
    if (this.item?.uri !== this.track) return this.finish();   // Spotify 側が次の曲へ進んだ
    this.dispatchEvent(new Event("timeupdate"));
    const duration = this.item.decorations?.playback?.duration_ms / 1000;
    if (duration && this.currentTime >= duration - 0.7) this.finish();
  }

  finish() {
    this.track = null;
    this.send("pause");
    this.dispatchEvent(new Event("ended"));
  }
}
