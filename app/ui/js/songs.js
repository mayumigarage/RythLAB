// 曲の行・一覧（見えている行だけ描く）・曲のメニュー・プレイリストへの追加。どの画面からも使う。
import { store, thumbOf, hueOf, norm, KIND } from "./store.js";
import { h, icon, iconButton, fmt, count, menu, menuAt, dialog, askText, toast, fill } from "./dom.js";
import { player } from "./player.js";

const ROW = 56;   // 1行の高さ（CSS の .row と合わせる）

export function thumb(song, cls = "") {
  const url = thumbOf(song);
  const el = h("span.thumb" + (cls && "." + cls), { style: `--hue:${hueOf(song)}` });
  if (url) {
    const img = h("img", { src: url, alt: "", draggable: false });
    img.onerror = () => img.remove();
    el.append(img);
  }
  return el;
}

export function heart(song, cls = "icon") {
  const on = store.liked.has(song.key);
  return h(`button.${cls}.heart` + (on ? ".on" : ""), {
    title: on ? "いいねを外す（L）" : "いいね（L）", "aria-label": "いいね", "aria-pressed": String(on),
    onclick: e => { e.stopPropagation(); toggleLike(song); },
  }, icon("heart"));
}

export const toggleLike = song => store.setLike(song, !store.liked.has(song.key)).catch(e => toast(`いいねを保存できませんでした: ${e}`, { error: true }));

// ---- アーティスト ----

/** 曲のアーティストを1人選んで run(名前) を呼ぶ。連名のときだけ、だれかを聞く。 */
function pickArtist(song, title, run) {
  const names = [...new Set([...song.artists, ...song.links])];
  if (song.artists.length < 2) return run(song.artists[0] ?? song.artist);
  dialog(title, close => h("div.choose", null, names.map(name => h("button", { onclick: () => { close(); run(name); } },
    h("span", null, name), h("small", null, `${count(store.artistSongs(name).length)}曲`)))), "narrow");
}
export const openArtist = song => pickArtist(song, "どのアーティストの曲を見ますか", name => store.emit("navigate", { view: "library", artist: name }));
export const playArtistShorts = name => store.emit("shorts", { from: "artist", artist: name, artistKind: "all" });

/** 無効（muted）・削除（deleted）にする。"" で元に戻す。 */
export async function setArtistState(name, state) {
  const before = store.artistState(name);
  if (before === state) return;
  try { await store.setArtistState(name, state); } catch (e) { return toast(`保存できませんでした: ${e}`, { error: true }); }
  toast(state === "muted" ? `「${name}」を無効にしました。一覧と「おまかせ」に出しません` : state ? `「${name}」を削除しました。設定から元に戻せます` : `「${name}」を元に戻しました`,
    state ? { action: { label: "元に戻す", run: () => setArtistState(name, before) } } : {});
}

/** 名前で候補を探し、選んだ人の全曲を取る。keep を渡すと、その名前のまま ID だけを選び直す。 */
export function addArtist(text = "", keep = "") {
  dialog(keep ? `「${keep}」の本人を選び直す` : "アーティストを追加", close => {
    const input = h("input", { type: "search", autofocus: true, value: text, "aria-label": "アーティスト名" });
    const list = h("div.videos"), ok = h("button.primary", { disabled: true }, keep ? "この人の曲を取る" : "追加して全曲を取る");
    let boxes = [], turn = 0;
    const chosen = source => boxes.filter(b => b.source === source && b.box.checked);
    const changed = () => { ok.disabled = !boxes.some(b => b.box.checked); };
    const section = (title, source, people, detail) => [h("h4", null, title), people.map(p => {
      // 名前がぴったりの人が1人だけなら、先に選んでおく
      const exact = x => norm(x.name).replace(/\s+/g, "") === norm(input.value).replace(/\s+/g, "");
      const box = h("input", { type: "checkbox", checked: exact(p) && people.filter(exact).length === 1, onchange: changed });
      boxes.push({ source, box, person: p });
      return h("label.check.person", null, box, h("span", null, h("b", null, p.name), h("small", null, detail(p) || "説明なし")));
    }), !people.length && h("p.note", null, "見つかりませんでした")];
    const search = async () => {
      if (!input.value.trim()) return input.focus();
      const mine = ++turn, progress = new window.__TAURI__.core.Channel(), status = h("span", null, "探しています");
      progress.onmessage = t => { status.textContent = t; };
      boxes = []; changed();
      fill(list, h("p.note.busy", null, h("span.spinner"), status));
      try {
        const r = await store.invoke("find_artists", { name: input.value.trim(), progress });
        if (mine !== turn) return;
        fill(list, section("Apple", "apple", r.apple, p => [p.genre, p.songs.join("、")].filter(Boolean).join("｜")),
          section("MusicBrainz", "mb", r.musicbrainz, p => [p.area, p.detail].filter(Boolean).join("｜")), r.note && h("p.note", null, r.note));
        changed();
      } catch (e) { if (mine === turn) fill(list, h("p.note.error", null, String(e))); }
    };
    ok.onclick = () => {
      const ids = source => chosen(source).map(b => b.person.id).join(",");
      const name = keep || [...chosen("apple"), ...chosen("mb")][0].person.name;
      close();
      store.addArtist(name, { apple: ids("apple"), mb: ids("mb") }).catch(e => toast(String(e), { error: true }));
      store.emit("navigate", { view: "library", artist: name });
    };
    if (text) search();
    return h("div", null, h("form.search-line", { onsubmit: e => { e.preventDefault(); search(); } }, input, h("button", null, "検索")),
      h("p.note", null, "同じ名前の別人がいることがあるので、曲名などを見て本人を選びます。Apple と MusicBrainz の両方を選ぶと、曲が多く集まります。"),
      list, h("footer", null, ok));
  }, "wide");
}

/** 名前で見つかったアーティストの札。押すと open(名前)。play があれば、その場でショートを流すボタンも付ける。 */
export const artistChips = (text, limit, open, play) => store.findArtists(text, limit).map(a => h("span.artist-chip" + (a.muted ? ".muted" : ""), null,
  h("button", { title: `${a.name} の曲を見る`, onclick: () => open(a.name) }, h("span", null, a.name), h("small", null, `${count(a.count)}曲${a.muted ? "・無効" : ""}`)),
  play && iconButton("shorts", `${a.name} をショートで流す`, () => play(a.name))));

// ---- プレイリストに追加 ----

export function addToPlaylist(songs) {
  if (!songs.length) return;
  const keys = songs.map(s => s.key);
  const what = songs.length === 1 ? `「${songs[0].title}」` : `${count(songs.length)}曲`;
  const run = async (close, task) => {
    try { await task(); close(); await store.reloadPlaylists(); } catch (e) { toast(String(e), { error: true }); }
  };
  dialog(`${what}をプレイリストに追加`, close => h("div.choose", null,
    h("button", { autofocus: true, onclick: () => run(close, async () => {
      const name = await askText("新しいプレイリスト", "", "作成して追加");
      if (!name) return;
      await store.invoke("create_playlist", { name, keys });
      toast(`「${name}」を作りました`);
    }) }, icon("plus"), h("span", null, "新しいプレイリスト")),
    store.playlists.map(p => {
      const all = songs.every(s => p.songs.includes(s));
      return h("button", { disabled: all, onclick: () => run(close, async () => {
        const n = await store.invoke("add_to_playlist", { id: p.id, keys });
        toast(`「${p.name}」に${count(n)}曲追加しました`);
      }) }, icon(all ? "check" : "list"), h("span", null, p.name), h("small", null, all ? "追加済み" : `${count(p.songs.length)}曲`));
    })), "narrow");
}

export async function newPlaylist(songs = []) {
  const name = await askText("新しいプレイリスト", "", "作成");
  if (!name) return null;
  const id = await store.invoke("create_playlist", { name, keys: songs.map(s => s.key) });
  await store.reloadPlaylists();
  return id;
}

// ---- 曲のメニュー ----

/** 曲ごとの操作。extra は画面ごとに足す項目（プレイリストから外す、など）。 */
export function songMenu(song, extra = []) {
  const liked = store.liked.has(song.key);
  return [
    { label: "次に再生", icon: "next", run: () => { player.playNext([song]); toast("次に再生します"); } },
    { label: "再生リストの最後に追加", icon: "queue", run: () => { player.addToQueue([song]); toast("再生リストに追加しました"); } },
    { label: "プレイリストに追加", icon: "plus", run: () => addToPlaylist([song]) },
    { label: liked ? "いいねを外す" : "いいね", icon: "heart", run: () => toggleLike(song) },
    null,
    { label: "このアーティストの曲", icon: "search", run: () => openArtist(song) },
    { label: "このアーティストをショートで流す", icon: "shorts", run: () => pickArtist(song, "どのアーティストをショートで流しますか", playArtistShorts) },
    song.album ? { label: "アルバムを開く", icon: "album", run: () => store.emit("navigate", { view: "albums", album: song.album }) } : false,
    { label: "曲の詳細", icon: "info", run: () => store.emit("detail", song) },
    { label: "動画を選び直す", icon: "edit", run: () => chooseVideo(song) },
    null,
    { label: "このアーティストを無効にする", icon: "muted", run: () => pickArtist(song, "どのアーティストを無効にしますか", name => setArtistState(name, "muted")) },
    { label: "このアーティストを削除", icon: "trash", danger: true, run: () => pickArtist(song, "どのアーティストを削除しますか", name => setArtistState(name, "deleted")) },
    ...(extra.length ? [null, ...extra] : []),
  ].filter(i => i !== false);   // null は区切り線
}

/** 自動で選んだ動画が違うときに、検索結果か URL から選び直す。 */
export function chooseVideo(song) {
  dialog("動画を選び直す", close => {
    const list = h("div.videos", null);
    const input = h("input", { type: "search", autofocus: true, value: `${song.artist} ${song.title}`, "aria-label": "検索する言葉か、動画の URL" });
    const done = async (task, text) => {
      fill(list, h("p.note", null, "動画を確認しています…"));
      try {
        await task();
        song.error = null;
        player.forget(song);
        if (player.song === song) player.reload();
        toast(text);
        close();
      } catch (e) { fill(list, h("p.note.error", null, String(e))); }
    };
    const pin = id => done(() => store.invoke("pin_video", { key: song.key, videoId: id }), "この動画で再生します");
    const search = async () => {
      const id = input.value.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/)?.[1];
      if (id) return pin(id);
      fill(list, h("p.note", null, "YouTube を検索しています…"));
      try {
        const found = await store.invoke("search_videos", { key: song.key, query: input.value });
        fill(list, ...found.map(v => h("button.video" + (v.id === song.video ? ".now" : ""), { onclick: () => pin(v.id) },
          h("span.thumb", null, h("img", { src: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, alt: "" }), h("time", null, fmt(v.duration))),
          h("span", null, h("b", null, v.title), h("small", null, [v.channel, v.views != null && `${count(v.views)}回再生`, v.gameplay && "プレイ動画らしい", v.id === song.video && "いまの動画"].filter(Boolean).join("・"))))));
        if (!found.length) fill(list, h("p.note", null, "見つかりませんでした。言葉を変えて検索してください"));
      } catch (e) { fill(list, h("p.note.error", null, String(e))); }
    };
    search();
    return h("div", null,
      h("form.search-line", { onsubmit: e => { e.preventDefault(); search(); } }, input, h("button.primary", null, "検索")),
      h("p.note", null, "検索する言葉を変えるか、YouTube の URL を貼り付けます。"), list,
      h("footer", null, h("button", { onclick: () => done(() => store.invoke("forget_video", { key: song.key }), "次に再生するとき、自動で選び直します") }, "自動で選び直す")));
  }, "wide");
}

// ---- 一覧 ----

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
const byText = (a, b) => collator.compare(a.title, b.title) || collator.compare(a.artist, b.artist);
const nullsLast = (f, dir) => (a, b) => {
  const x = f(a), y = f(b);
  if (x == null || y == null) return (x == null) - (y == null);   // 分からない曲はいつも後ろ
  return dir * (x < y ? -1 : x > y ? 1 : 0);
};
export const SORTS = {
  title: dir => (a, b) => dir * byText(a, b),
  artist: dir => (a, b) => dir * collator.compare(a.artist, b.artist) || collator.compare(a.title, b.title),
  release: dir => nullsLast(s => s.release, dir),
  duration: dir => nullsLast(s => s.duration, dir),
  views: dir => nullsLast(s => s.views, dir),
};

export function filterText(songs, text) {
  const words = norm(text).split(/\s+/).filter(Boolean);
  return words.length ? songs.filter(s => words.every(w => s.text.includes(w))) : songs;
}

/**
 * 曲の一覧。数万曲でも、見えている行だけを描く。
 * opts: sort/onSort（見出しで並べ替え）、onMove(from,to)（つまんで並び替え）、menu(song)（行のメニューに足す項目）、
 *       column {title, of(song)}（右から2番目の列を差し替え）、empty（曲が無いときの文）
 */
export class SongList {
  songs = [];
  selected = new Set();
  #last = -1;

  constructor(opts = {}) {
    this.opts = opts;
    this.body = h("div.rows", { role: "list" });
    this.empty = h("div.empty", { hidden: true });
    this.scroll = h("div.scroll", { tabindex: "-1", onscroll: () => this.#onScroll() }, this.body, this.empty);
    this.head = h("div.row.head");
    this.bar = h("div.selection", { hidden: true });
    if (opts.foot) this.scroll.append(opts.foot);   // 曲の下に続けて出すもの（おすすめ）
    this.el = h("div.songs" + (opts.onMove ? ".movable" : ""), null, this.head, this.scroll, this.bar);
    this.body.onclick = e => this.#click(e);
    this.body.oncontextmenu = e => this.#context(e);
    new ResizeObserver(() => { this.el.style.setProperty("--bar", `${this.scroll.offsetWidth - this.scroll.clientWidth}px`); this.draw(); }).observe(this.scroll);
    this.#drawHead();
  }

  set(songs, { keep = false } = {}) {
    this.songs = songs;
    if (!keep) { this.scroll.scrollTop = 0; this.#last = -1; this.select([]); }
    this.body.style.height = `${songs.length * ROW}px`;
    this.empty.hidden = songs.length > 0;
    if (!songs.length) fill(this.empty, this.opts.empty?.() ?? "条件に合う曲がありません");
    this.#drawHead();
    this.draw();
  }

  #drawHead() {
    const { sort, onSort, column } = this.opts;
    const s = sort?.();
    const b = (by, label, cls = "") => {
      if (!onSort) return h("span" + cls, null, label);
      const on = s.by === by;
      return h("button" + cls + (on ? ".on" : ""), {
        "aria-label": `${label}で並べ替え`,
        onclick: () => onSort({ by, dir: on ? -s.dir : ["title", "artist"].includes(by) ? 1 : -1 }),
      }, label + (on ? (s.dir > 0 ? " ↑" : " ↓") : ""));
    };
    fill(this.head, h("span"), h("span.names", null, b("title", "曲名"), b("artist", "アーティスト")), h("span.tags", null, "収録"),
      column ? h("span.col", null, column.title) : b("release", "リリース", ".col"), b("duration", "長さ", ".len"), h("span.acts"));
  }

  #onScroll() {
    this.draw(true);
    clearTimeout(this.settle);
    this.settle = setTimeout(() => this.draw(), 120);   // 通り過ぎる行の画像は読み込まない
  }

  draw(moving = false) {
    if (!this.scroll.clientHeight) return;
    const first = Math.max(0, Math.floor(this.scroll.scrollTop / ROW) - 4);
    const last = Math.min(this.songs.length, first + Math.ceil(this.scroll.clientHeight / ROW) + 8);
    const old = new Map([...this.body.children].map(r => [r.song, r]));
    const rows = [];
    for (let i = first; i < last; i++) {
      const prev = moving && old.get(this.songs[i]);
      const row = prev || this.#row(this.songs[i], i, moving);
      row.index = i;
      row.style.top = `${i * ROW}px`;
      rows.push(row);
    }
    if (moving && rows.length === this.body.children.length && rows.every((r, i) => r === this.body.children[i])) return;
    const focus = this.body.contains(document.activeElement) && document.activeElement.closest(".row")?.song;
    fill(this.body, ...rows);
    if (focus) rows.find(r => r.song === focus)?.querySelector(".play").focus({ preventScroll: true });
  }

  #row(s, i, moving) {
    const now = player.song === s;
    const cls = [now && "now", now && !player.paused && "playing", this.selected.has(s) && "selected", !store.playable(s) && "bad", store.blockOf(s) && "muted"].filter(Boolean).join(" ");
    const { column } = this.opts;
    const art = moving ? h("span.thumb", { style: `--hue:${hueOf(s)}` }) : thumb(s);
    art.append(h("button.play", { title: "再生", "aria-label": `${s.title} を再生` }, now && !player.paused ? h("span.eq", null, h("i"), h("i"), h("i")) : icon("play")));
    const row = h("div.row", { class: cls, role: "listitem", title: s.error && !store.playable(s) ? `再生できません: ${s.error}` : null },
      h("span.lead", null, this.opts.onMove && h("span.grip", { title: "つまんで並び替え", onpointerdown: e => this.#drag(e, s) }, icon("grip")), art),
      h("span.names", null, h("b", { title: s.title }, s.title), h("button.artist", { title: "このアーティストの曲" }, s.artist)),
      h("span.tags", { title: s.games.join("、") || s.labels.join("、") }, tagsOf(s).slice(0, 3).map(t => h("i", null, t)), tagsOf(s).length > 3 && h("i", null, `+${tagsOf(s).length - 3}`)),
      h("span.col", null, column ? column.of(s) : s.release || ""),
      h("span.len", null, s.duration ? fmt(s.duration) : ""),
      h("span.acts", null, heart(s), iconButton("more", "その他の操作", null, "dots")));
    row.song = s;
    return row;
  }

  #click(e) {
    const row = e.target.closest(".row");
    if (!row) return;
    const { song, index } = row;
    if (e.target.closest(".dots")) return menuAt(e.target.closest(".dots"), songMenu(song, this.opts.menu?.(song, index)));
    if (e.target.closest(".artist") && !e.ctrlKey && !e.metaKey && !e.shiftKey) return openArtist(song);
    if (e.target.closest(".grip")) return;
    if (e.ctrlKey || e.metaKey) {
      this.selected.has(song) ? this.selected.delete(song) : this.selected.add(song);
      this.#last = index;
      return this.select([...this.selected]);
    }
    if (e.shiftKey) {
      const from = this.#last < 0 ? index : this.#last;
      return this.select(this.songs.slice(Math.min(from, index), Math.max(from, index) + 1));
    }
    if (player.song === song && player.mode === "full" && player.track) return player.toggle();
    player.playList(this.songs, index);
  }

  #context(e) {
    const row = e.target.closest(".row");
    if (!row) return;
    e.preventDefault();
    menu(e.clientX, e.clientY, songMenu(row.song, this.opts.menu?.(row.song, row.index)));
  }

  /** Ctrl / Shift を押しながらクリックで選んだ曲に、まとめて操作する。 */
  select(songs) {
    this.selected = new Set(songs);
    this.bar.hidden = !songs.length;
    if (songs.length) {
      const act = f => () => { f(this.songs.filter(s => this.selected.has(s))); this.select([]); };
      fill(this.bar, h("b", null, `${count(songs.length)}曲を選択中`),
        h("button", { onclick: act(addToPlaylist) }, "プレイリストに追加"),
        h("button", { onclick: act(list => { player.addToQueue(list); toast(`${count(list.length)}曲を再生リストに追加しました`); }) }, "再生リストに追加"),
        this.opts.onRemove && h("button", { onclick: act(this.opts.onRemove) }, "ここから外す"),
        iconButton("close", "選択をやめる", () => this.select([])));
    }
    this.draw();
  }

  #drag(e, song) {
    e.preventDefault();
    const from = this.songs.indexOf(song);
    const line = h("div.drop-line");
    let to = from, speed = 0, y = e.clientY;
    this.body.append(line);
    this.el.classList.add("dragging");
    const place = () => {
      const top = this.scroll.getBoundingClientRect().top;
      speed = y < top + 40 ? -10 : y > top + this.scroll.clientHeight - 40 ? 10 : 0;
      to = Math.min(this.songs.length, Math.max(0, Math.round((y - top + this.scroll.scrollTop) / ROW)));
      line.style.top = `${to * ROW - 1}px`;
      if (!line.isConnected) this.body.append(line);
    };
    const timer = setInterval(() => { if (speed) { this.scroll.scrollTop += speed; place(); } }, 16);
    const move = ev => { y = ev.clientY; place(); };
    const end = ok => {
      clearInterval(timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      line.remove();
      this.el.classList.remove("dragging");
      if (to > from) to--;
      if (ok && to !== from) this.opts.onMove(from, to);
    };
    const up = () => end(true), cancel = () => end(false);
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
  }

  /** 今の曲が見える所まで動かす。 */
  reveal() {
    const i = this.songs.indexOf(player.song);
    if (i >= 0) this.scroll.scrollTop = Math.max(0, i * ROW - this.scroll.clientHeight / 2);
  }
}

export const tagsOf = s => [...s.games, ...(s.kind === KIND.CIRCLE ? s.labels.length ? s.labels : ["同人"] : s.kind === KIND.RELATED ? ["関連曲"] : [])];
