// 全体の組み立て: 左のメニュー、画面の切り替え、下の再生バー、右の引き出し（再生リスト・詳細）、キーボード。
import { store } from "./store.js";
import { $, h, icon, iconButton, fmt, count, toast, menu, fill, MOD } from "./dom.js";
import { player } from "./player.js";
import { thumb, heart, openArtist, toggleLike, addToPlaylist, newPlaylist, songMenu, chooseVideo } from "./songs.js";
import { shortsView, makeSeek, volumeControl, markChorus, startShorts } from "./shorts.js";
import { views, importPlaylist } from "./views.js";

const all = { shorts: shortsView, ...views };
let here = { view: "shorts" };
const past = [];

// ---- 画面の切り替え ----

function navigate(to, { back = false } = {}) {
  if (!back && JSON.stringify(to) !== JSON.stringify(here)) past.push(here);
  here = { ...to };
  delete here.restart;
  for (const v of new Set(Object.values(all))) v.el.hidden = v !== all[to.view];
  document.body.dataset.view = to.view;
  all[to.view].show(to);
  drawMenu();
}
const goBack = () => past.length && navigate(past.pop(), { back: true });
store.on("navigate", to => navigate(to));

// ---- 左のメニュー ----

const NAV = [["shorts", "shorts", "ショート"], ["library", "library", "曲"], ["albums", "album", "アルバム"], ["likes", "heart", "いいね"], ["history", "history", "履歴"]];

function drawMenu() {
  const link = (to, ic, text, extra, props) => {
    const on = to.view === here.view && (to.view !== "playlist" || to.id === here.id);
    return h("button.nav-item" + (on ? ".on" : ""), { title: text, "aria-current": on ? "page" : null, onclick: () => navigate(to), ...props }, icon(ic), h("span", null, text), extra != null && h("small", null, extra));
  };
  fill($("nav"), 
    h("div.brand", null, h("img", { src: "icon.svg", alt: "" }), h("span", null, "RythLAB")),
    ...NAV.map(([view, ic, text]) => link({ view }, ic, text, view === "likes" && store.liked.size ? count(store.liked.size) : null)),
    h("div.nav-title", null, h("span", null, "プレイリスト"),
      iconButton("import", "ファイルから読み込む", importPlaylist),
      iconButton("plus", "新しいプレイリスト", async () => { const id = await newPlaylist(); if (id) navigate({ view: "playlist", id }); })),
    h("div.nav-lists", null, store.playlists.map(p => link({ view: "playlist", id: p.id }, "list", p.name, count(p.songs.length), {
      oncontextmenu: e => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { label: "再生", icon: "play", run: () => p.songs.length && player.playList(p.songs) },
          { label: "シャッフル", icon: "shuffle", run: () => p.songs.length && player.playList(p.songs, 0, { shuffle: true }) },
          { label: "ショートで流す", icon: "shorts", run: () => p.songs.length && startShorts({ from: "playlist", playlist: p.id }) },
        ]);
      },
    })), !store.playlists.length && h("p.note", null, "＋ を押すと作れます")),
    link({ view: "settings" }, "settings", "設定"));
}
store.on("playlists", drawMenu);
store.on("likes", drawMenu);

// ---- 下の再生バー ----

const seek = makeSeek();
const bar = {
  now: h("div.now"),
  play: iconButton("play", "再生（Space）", () => player.toggle(), "main-play"),
  shuffle: iconButton("shuffle", "シャッフル", () => player.toggleShuffle()),
  repeat: iconButton("repeat", "リピート", () => {
    const next = { off: "all", all: "one", one: "off" }[store.settings.repeat];
    store.set("repeat", next);
    toast({ off: "リピートしません", all: "全曲をリピートします", one: "この曲をリピートします" }[next]);
  }),
  cur: h("time", null, "0:00"), dur: h("time", null, "0:00"),
  queue: iconButton("queue", "再生リスト（Q）", () => toggleDrawer("queue")),
  info: iconButton("info", "曲の詳細（I）", () => toggleDrawer("detail")),
};
$("bar").append(bar.now,
  h("div.transport", null,
    h("div.buttons", null, bar.shuffle, iconButton("prev", `前の曲（${MOD}←）`, () => player.prev()), bar.play, iconButton("next", `次の曲（${MOD}→）`, () => player.next()), bar.repeat),
    h("div.line", null, bar.cur, seek.el, bar.dur)),
  h("div.extra", null, bar.info, bar.queue, volumeControl()));

function drawBar() {
  const { song, track } = player;
  $("bar").classList.toggle("idle", !song);
  fill(bar.now, ...(song ? [thumb(song), h("div", null, h("b", { title: song.title }, song.title),
    h("button.artist", { onclick: () => openArtist(song) }, song.artist),
    h("small" + (player.message ? ".error" : ""), { title: player.message || null }, player.loading ? "曲を探しています…" : player.message || (track && { spotify: "Spotify", youtube: "YouTube", local: "ローカルファイル" }[track.source]) || "")),
    heart(song)] : [h("p.note", null, "曲を選ぶと、ここに出ます")]));
  fill(bar.play, player.loading ? h("span.spinner") : icon(player.paused ? "play" : "pause"));
  bar.shuffle.classList.toggle("on", !!player.shuffled);
  bar.shuffle.disabled = player.mode === "short";
  bar.repeat.disabled = player.mode === "short";
  bar.repeat.classList.toggle("on", store.settings.repeat !== "off");
  bar.repeat.classList.toggle("one", store.settings.repeat === "one");
  bar.dur.textContent = fmt(player.duration);
  document.title = song && !player.paused ? `${song.title} - ${song.artist}` : "RythLAB";
}

// ---- 右の引き出し ----

let drawer = null;      // null / "queue" / "detail"
let detailOf = null;    // 詳細を出す曲（null なら再生中の曲）

function toggleDrawer(name, song = null) {
  const same = drawer === name && detailOf === song;
  drawer = same ? null : name;
  detailOf = song;
  drawDrawer();
}
store.on("detail", song => { drawer = "detail"; detailOf = song; drawDrawer(); });

async function drawDrawer() {
  $("drawer").hidden = !drawer;
  bar.queue.classList.toggle("on", drawer === "queue");
  bar.info.classList.toggle("on", drawer === "detail");
  if (!drawer) return;
  const head = (title, ...more) => h("header", null, h("h2", null, title), ...more, iconButton("close", "閉じる", () => { drawer = null; drawDrawer(); }));
  if (drawer === "queue") return drawQueue(head);
  const song = detailOf || player.song;
  if (!song) return fill($("drawer"), head("曲の詳細"), h("p.note", null, "曲を再生すると、ここに詳細が出ます。"));
  const d = await store.invoke("song_detail", { key: song.key });
  if (drawer !== "detail" || song !== (detailOf || player.song)) return;
  fill($("drawer"), head("曲の詳細"), h("div.drawer-body", null, detailBody(song, d)));
}

function detailBody(song, d) {
  const item = (name, ...value) => h("div", null, h("dt", null, name), h("dd", null, ...value));
  const v = d.video;
  const artists = [...new Set([...song.artists, ...song.links])];
  return [
    thumb(song, "large"), h("h3", null, song.title), h("p", null, song.artist),
    h("div.buttons", null, heart(song), h("button", { onclick: () => addToPlaylist([song]) }, icon("plus"), "追加"),
      player.song !== song && h("button", { onclick: () => player.playList([song]) }, icon("play"), "再生")),
    h("h4", null, "アーティストの曲を見る"),
    h("div.chips", null, artists.map(a => h("button", { onclick: () => navigate({ view: "library", artist: a }) }, a))),
    h("dl", null, song.release && item("リリース", song.release), d.bpm && item("BPM", String(d.bpm)),
      song.labels.length > 0 && item("レーベル", song.labels.join("、")), d.plays > 0 && item("聴いた回数", `${count(d.plays)}回`)),
    d.albums.length > 0 && [h("h4", null, "アルバム"), h("div.chips", null, d.albums.map(a => h("button", { onclick: () => navigate({ view: "albums", album: a.id }) }, a.title)))],
    d.games.length > 0 && [h("h4", null, "収録機種"), d.games.map(g => h("div.game", null, h("b", null, g.game), g.genre && h("small", null, g.genre),
      g.charts && h("div.charts", null, Object.entries(g.charts).map(([name, lv]) => h("span", { class: "d-" + name.split(" ").pop() }, name, h("b", null, String(lv)))))))],
    h("h4", null, "YouTube の動画"),
    v?.id ? h("button.link", { onclick: () => store.invoke("open_url", { url: `https://www.youtube.com/watch?v=${v.id}` }) }, v.title, icon("external")) : h("p.note", null, v?.error || "まだ調べていません（再生すると決まります）"),
    v?.id && h("p.note", null, [v.channel, v.views != null && `${count(v.views)}回再生`, v.pinned && "自分で選んだ動画"].filter(Boolean).join("・")),
    h("button", { onclick: () => chooseVideo(song) }, icon("edit"), "動画を選び直す"),
    !store.spotifyReason && h("label.check", null, h("input", { type: "checkbox", checked: d.no_spotify, onchange: async e => {
      await store.invoke("set_no_spotify", { key: song.key, on: e.target.checked });
      player.forget(song);
      if (player.song === song) player.reload();
    } }), "この曲は Spotify を使わない（別の曲が流れるとき）"),
  ];
}

const QUEUE_SHOWN = 200;
function drawQueue(head) {
  const { queue, pos } = player;
  const from = Math.max(0, pos);
  const rows = queue.slice(from, from + QUEUE_SHOWN).map((s, i) => h("div.q" + (from + i === pos ? ".now" : ""), null,
    h("button.q-play", { onclick: () => player.jump(from + i), title: "ここから再生" }, thumb(s), h("span", null, h("b", null, s.title), h("small", null, s.artist))),
    from + i !== pos && iconButton("close", "再生リストから外す", () => player.removeFromQueue(from + i))));
  const top = $("drawer").querySelector(".drawer-body")?.scrollTop || 0;
  fill($("drawer"), head("再生リスト", queue.length > 0 && iconButton("plus", "プレイリストとして保存", () => addToPlaylist(queue.slice(0, 2000)))),
    h("div.drawer-body", null, rows, !rows.length && h("p.note", null, "再生する曲がここに並びます。"),
      queue.length > from + QUEUE_SHOWN && h("p.note", null, `ほか${count(queue.length - from - QUEUE_SHOWN)}曲`)));
  $("drawer").querySelector(".drawer-body").scrollTop = top;
}

// ---- 変わったら描き直す ----

const visibleList = () => all[here.view].list;
player.on("song state", () => { drawBar(); visibleList()?.draw(); });
player.on("song", () => { if (drawer === "queue" || drawer === "detail" && !detailOf) drawDrawer(); });
player.on("queue", () => { drawBar(); if (drawer === "queue") drawDrawer(); });
player.on("track", () => { seek.draw(); drawBar(); bar.cur.textContent = fmt(player.time); });
player.on("info", e => { visibleList()?.draw(); if (drawer === "detail" && (detailOf || player.song) === e.detail) drawDrawer(); });
player.on("time", () => { seek.time(); bar.cur.textContent = fmt(player.time); });
store.on("likes", () => { drawBar(); visibleList()?.draw(); if (drawer === "detail") drawDrawer(); });
store.on("setting", name => {
  if (name === "theme") drawTheme();
  if (name === "repeat") drawBar();
  if (name === "source") { player.reload(); visibleList()?.draw(); }
});
store.on("artist", ({ name, added, error }) => {
  if (error) toast(`「${name}」の全曲を取得できませんでした: ${error}`, { error: true });
  else toast(added > 0 ? `「${name}」の曲が${count(added)}曲増えました` : `「${name}」の曲は増えませんでした`);
});
store.on("loaded", () => { for (const v of new Set(Object.values(views))) v.ready?.(); drawMenu(); });
const drawTheme = () => { document.documentElement.dataset.theme = store.settings.theme; };

// ---- キーボード・マウス ----

addEventListener("keydown", e => {
  const t = e.target;
  if (document.querySelector("dialog[open]") || t.matches("input:not([type=range]):not([type=checkbox]), select, textarea")) return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;   // Mac は ⌘
  if (mod && k === "f" || k === "/" && !mod) {
    e.preventDefault();
    if (!all[here.view].focus) navigate({ view: "library" });
    return all[here.view].focus();
  }
  if (e.altKey) { if (k === "arrowleft") { e.preventDefault(); goBack(); } return; }
  if (mod) {
    if (k === "arrowright") player.next(); else if (k === "arrowleft") player.prev(); else return;
    return e.preventDefault();
  }
  if (k === " " && t.matches("button:focus-visible")) return;   // Tab で選んだボタンは、そのまま押せるように
  const used = here.view === "shorts" && shortsView.key(k) || commonKey(k);
  if (used) e.preventDefault();
});
function commonKey(k) {
  const { song } = player;
  if (k === " ") player.toggle();
  else if (k === "arrowleft") player.nudge(-5);
  else if (k === "arrowright") player.nudge(5);
  else if (k === "m") player.setVolume(player.volume, !player.muted);
  else if (k === "q") toggleDrawer("queue");
  else if (k === "i") toggleDrawer("detail");
  else if (k === "escape" && drawer) { drawer = null; drawDrawer(); }
  else if (!song) return false;
  else if (k === "l") toggleLike(song);
  else if (k === "a") addToPlaylist([song]);
  else if (k === "h") player.jumpPeak();
  else if (k === "c") player.jumpChorus();
  else if (k === "s") markChorus();
  else return false;
  return true;
}
addEventListener("mouseup", e => { if (e.button === 3) { e.preventDefault(); goBack(); } });
addEventListener("contextmenu", e => { if (!e.target.closest("input, .row")) e.preventDefault(); });
bar.now.addEventListener("contextmenu", e => player.song && menu(e.clientX, e.clientY, songMenu(player.song)));
// つまんだ後の音量に、矢印キーを取られないようにする
addEventListener("change", e => e.target.type === "range" && e.target.blur());

// ---- 起動 ----

drawMenu();
drawBar();
store.load().then(() => {
  drawTheme();
  player.volumes = { ...store.settings.volumes };
  player.volumeOf = store.usesSpotify ? "spotify" : "youtube";
  player.setVolume(player.volume);
  store.emit("loaded");
  $("loading").remove();
  navigate({ view: store.songs.length ? "shorts" : "library" }, { back: true });
}).catch(e => fill($("loading"), h("b", null, "データを読み込めませんでした"), h("p", null, String(e))));
