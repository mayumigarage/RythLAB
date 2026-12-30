// 曲・アルバム・いいね・プレイリスト・履歴の画面。
import { store, coverOf, norm, KINDS, inKind } from "./store.js";
import { $, h, icon, iconButton, count, fmt, toast, askText, confirmDialog, dialog, menuAt, fill, MAC, MOD } from "./dom.js";
import { player } from "./player.js";
import { SongList, SORTS, filterText, addToPlaylist, toggleLike, artistChips, playArtistShorts, addArtist, setArtistState } from "./songs.js";
import { startShorts, volumeControl } from "./shorts.js";
import { Recommendations, blockList } from "./recs.js";
import { EFFECTS, EQ_SLIDERS, FX_DEFAULT } from "./fx.js";
import { EMPTY, conditions, matcher, openFilter, presetItems, savePreset, tokens } from "./filters.js";

const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
const searchBox = (placeholder, oninput) => {
  const input = h("input", { type: "search", placeholder, "aria-label": placeholder, autocomplete: "off", oninput: debounce(oninput, 130) });
  input.onkeydown = e => { if (e.key === "Escape") { input.value = ""; oninput(); input.blur(); } };
  return h("label.search", null, icon("search"), input);
};
const options = (select, first, items) => fill(select, h("option", { value: "" }, first),
  ...items.map(i => h("option", { value: i.name }, i.count == null ? i.name : `${i.name}（${count(i.count)}）`)));

/** 一覧の曲をまとめて再生するボタン */
const playButtons = songs => [
  h("button.primary", { onclick: () => songs().length && player.playList(songs()) }, icon("play"), "再生"),
  h("button", { onclick: () => songs().length && player.playList(songs(), 0, { shuffle: true }) }, icon("shuffle"), "シャッフル"),
];

/** 「くわしく絞り込む」のボタンと、今の条件の札。base() は絞り込む前の曲、onchange は描き直し。 */
function moreFilter(base, onchange) {
  const button = h("button.more-filter", { onclick: () => openFilter(self.value, { onchange: self.set, total: f => base().filter(matcher(f)).length }) });
  const bar = h("div.tokens");
  const self = {
    value: EMPTY, button, bar,
    get active() { return conditions(self.value).length > 0; },
    set(f) { self.value = f; self.draw(); onchange(); },
    draw() {
      const n = conditions(self.value).length;
      fill(button, icon("filter"), "くわしく絞り込む", n > 0 && `（${n}）`);
      fill(bar, tokens(self.value, self.set), n > 1 && h("button.text", { onclick: () => self.set(EMPTY) }, "すべて外す"));
      bar.hidden = !n;
    },
  };
  self.draw();
  return self;
}

// ---- 曲 ----

function libraryView() {
  const state = { sort: { by: "title", dir: 1 }, kind: "main", artist: "", targetOnly: true, chorusOnly: false, hideBad: false, showMuted: false };
  const ranked = {};   // 並べ替え済みの全曲（並べ方ごと。絞り込みのたびに並べ直さない）
  let shown = [], base = [];
  const more = moreFilter(() => base, () => apply());
  const list = new SongList({
    sort: () => state.sort,
    onSort: s => { state.sort = s; apply(); },
    empty: () => state.artist && store.fetchStatus(state.artist).busy ? "曲を集めています。終わると、ここに出ます"
      : store.songs.length ? "条件に合う曲がありません" : noData(),
  });
  const box = searchBox("曲名・アーティストで検索", () => apply());
  const input = box.querySelector("input");
  const game = h("select", { "aria-label": "機種", onchange: () => { genre.value = ""; drawGenres(); apply(); } });
  const genre = h("select", { "aria-label": "ジャンル", onchange: () => apply() });
  const label = h("select", { "aria-label": "同人レーベル", onchange: () => apply() });
  const total = h("span.total", { role: "status" });
  const kinds = h("div.segments", { role: "radiogroup", "aria-label": "曲の種類" });
  const toggles = h("div.chips");
  const artist = h("div.artist-line", { hidden: true });   // 選んだアーティスト。選んでいないときは、検索で見つかった人
  const status = h("small", { role: "status" });

  const saved = h("div.chips.presets.saved-line");   // この画面の条件を保存したもの
  const current = () => {
    const { sort, ...rest } = state;   // 並び順は条件に含めない
    return { ...rest, game: game.value, genre: genre.value, label: label.value, search: input.value, more: more.value };
  };
  function drawPresets() {
    saved.hidden = !store.settings.libraryPresets.length;
    fill(saved, h("small", null, "保存した条件"), presetItems("libraryPresets", applyPreset, drawPresets));
  }
  function applyPreset({ game: g, genre: j, label: l, search, more: m, ...rest }) {
    Object.assign(state, rest);
    input.value = search; game.value = g; drawGenres(); genre.value = j; label.value = l;
    more.value = m; more.draw();
    apply();
    if (state.artist) store.wantArtist(state.artist);
  }
  const save = h("button", { title: "種類・機種・検索など、この画面の条件を保存します", onclick: async () => { if (await savePreset("libraryPresets", current())) drawPresets(); } }, icon("plus"), "条件を保存");

  const openArtist = name => store.emit("navigate", { view: "library", artist: name });
  function drawArtist() {
    if (state.artist) {
      const { busy, done, text } = store.fetchStatus(state.artist), name = state.artist;
      const block = store.artistState(name), known = store.hasArtist(name);
      fill(status, busy && h("span.spinner"), [block && (block === "muted" ? "無効にしています" : "削除しています"), text].filter(Boolean).join("。"));
      artist.hidden = false;
      return fill(artist,
        h("button.token", { title: "アーティストの絞り込みを外す", onclick: () => { state.artist = ""; state.kind = "main"; apply(); } }, h("span", null, state.artist), icon("close")),
        h("button.primary", { title: "種類とくわしい絞り込みの条件も使います", onclick: () => store.emit("shorts", { from: "artist", artist: state.artist, artistKind: state.kind, more: more.value }) }, icon("shorts"), "ショートで流す"),
        !busy && h("button", { title: "Apple と MusicBrainz から集めます。1〜3分かかります", onclick: () => known ? store.wantArtist(name, { again: true }) : addArtist(name) }, done ? "取り直す" : "全曲を取得"),
        block ? h("button", { onclick: () => setArtistState(name, "") }, "元に戻す")
          : h("button", { title: "一覧と「おまかせ」に出さないようにします。いつでも戻せます", onclick: () => setArtistState(name, "muted") }, "無効にする"),
        iconButton("more", "アーティストのその他の操作", e => menuAt(e.currentTarget, [
          { label: "候補から本人を選び直す", icon: "search", run: () => addArtist(name, name) },
          block !== "deleted" && { label: "このアーティストを削除", icon: "trash", danger: true, run: async () => { await setArtistState(name, "deleted"); if (store.artistState(name) === "deleted" && state.artist === name) { state.artist = ""; state.kind = "main"; apply(); } } },
        ])),
        status);
    }
    const chips = artistChips(input.value, 6, openArtist, playArtistShorts);
    const text = input.value.trim();
    artist.hidden = !text;
    fill(artist, h("small", null, "アーティスト"), chips, h("button.add-artist", { title: "曲データに無い人を、Apple と MusicBrainz から探します", onclick: () => addArtist(text) }, icon("plus"), h("span", null, `「${text}」を探して追加`)));
  }

  function drawGenres() {
    genre.hidden = !game.value;
    if (!game.value) return;
    const c = new Map();
    for (const s of store.songs) { const i = s.games.indexOf(game.value); if (i >= 0 && s.genres[i]) c.set(s.genres[i], (c.get(s.genres[i]) || 0) + 1); }
    options(genre, "すべてのジャンル", [...c].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count));
    genre.hidden = !c.size;
  }

  function sorted() {
    const { by, dir } = state.sort;
    if (state.artist) return store.artistSongs(state.artist).sort(SORTS[by](dir));
    const key = by + dir;
    if (by === "duration" || by === "views") return store.songs.slice().sort(SORTS[by](dir));   // 再生すると値が増える
    return ranked[key] ??= ranked[by + -dir] && by === "title" ? ranked[by + -dir].slice().reverse() : store.songs.slice().sort(SORTS[by](dir));
  }

  function apply({ keep = false } = {}) {
    fill(kinds, ...KINDS.map(([v, text]) => h("button" + (state.kind === v ? ".on" : ""), { role: "radio", "aria-checked": String(state.kind === v),
      onclick: () => { state.kind = v; if (v !== "game" && v !== "main" && v !== "all") game.value = ""; drawGenres(); if (v !== "circle") label.value = ""; apply(); } }, text)));
    game.hidden = state.kind === "circle" || state.kind === "related";
    label.hidden = state.kind !== "circle";
    const flag = (name, text, title) => h("button" + (state[name] ? ".on" : ""), { "aria-pressed": String(state[name]), title, onclick: () => { state[name] = !state[name]; apply(); } }, text);
    fill(toggles, flag("targetOnly", "対象曲だけ", "ポップス・ボカロなどのジャンルの曲を除く"), flag("chorusOnly", "サビ記録済み"), flag("hideBad", "再生できない曲を隠す"),
      (state.showMuted || store.artistsIn("muted").length > 0) && flag("showMuted", "無効も表示", "無効にしたアーティストの曲も出す"));
    drawArtist();
    const shows = s => { const b = store.blockOf(s); return !b || state.showMuted && b === "muted"; };
    base = filterText(sorted().filter(s => inKind[state.kind](s) && (state.artist || shows(s))
      && (!state.targetOnly || s.target) && (!state.chorusOnly || s.chorus) && (!state.hideBad || store.playable(s))
      && (!game.value || s.games.includes(game.value)) && (!genre.value || s.genres[s.games.indexOf(game.value)] === genre.value)
      && (!label.value || s.labels.includes(label.value))), input.value);
    shown = more.active ? base.filter(matcher(more.value)) : base;
    total.textContent = `${count(shown.length)}曲`;
    list.set(shown, { keep });
  }

  const el = h("section.page", null,
    h("header.page-head", null, h("h1", null, "曲"), total, box, h("div.buttons", null, playButtons(() => shown),
      iconButton("more", "表示中の曲をまとめて操作", e => menuAt(e.currentTarget, [
        { label: `表示中の${count(shown.length)}曲をプレイリストに追加`, icon: "plus", run: () => shown.length > 2000 ? toast("2,000曲以下に絞り込んでください", { error: true }) : addToPlaylist(shown) },
        { label: "再生リストの最後に追加", icon: "queue", run: () => player.addToQueue(shown) },
      ])))),
    h("div.filters-line", null, kinds, game, genre, label, toggles, more.button, save), saved, artist, more.bar, list.el);
  store.on("fetch", () => state.artist && drawArtist());
  store.on("artist-state", () => el.hidden || apply({ keep: true }));
  store.on("artist", ({ error }) => {
    if (error) return;
    for (const k in ranked) delete ranked[k];
    if (!el.hidden) apply({ keep: true });
  });

  return {
    el, list,
    ready() {
      for (const k in ranked) delete ranked[k];
      options(game, "すべての機種", store.games);
      options(label, "すべてのレーベル", store.labels);
      drawGenres();
      drawPresets();
    },
    show(p) {
      if (p.artist) {   // ほかの画面から「このアーティストの曲」
        Object.assign(state, { artist: p.artist, kind: "all", targetOnly: false, chorusOnly: false, hideBad: false });
        input.value = ""; game.value = ""; genre.value = ""; label.value = "";
        more.value = EMPTY; more.draw();
        drawGenres();
      }
      apply({ keep: !p.artist });
      if (p.artist) store.wantArtist(p.artist);
    },
    focus: () => input.focus(),
  };
}

export const noData = () => h("div", null, h("b", null, "曲データがまだありません"),
  h("p", null, "曲リストを取得してから、設定の「曲データを作り直す」を押してください。"),
  h("button", { onclick: () => store.emit("navigate", { view: "settings" }) }, "設定を開く"));

// ---- いいね・プレイリスト ----

function playlistView() {
  let id = null;     // null は「いいね」
  let songs = [], shown = [];
  const more = moreFilter(() => filterText(songs, input.value), () => draw());
  const filtered = () => !!input.value || more.active;
  const recs = new Recommendations();
  const list = new SongList({
    foot: recs.el,
    onMove: (from, to) => move(from, to),
    onRemove: gone => remove(gone),
    menu: (song, index) => [
      id != null && !filtered() ? { label: "上へ", icon: "up", run: () => move(index, index - 1) } : false,
      id != null && !filtered() ? { label: "下へ", icon: "down", run: () => move(index, index + 1) } : false,
      { label: id == null ? "いいねを外す" : "プレイリストから外す", icon: "trash", danger: true, run: () => remove([song]) },
    ].filter(Boolean),
    empty: () => filtered() ? "条件に合う曲がありません" : h("div", null, h("b", null, "まだ曲がありません"),
      h("p", null, id == null ? "♡ を押した曲がここに並びます。" : "曲の一覧で ⋯ や右クリックから「プレイリストに追加」を選びます。"),
      h("button", { onclick: () => store.emit("navigate", { view: "library" }) }, "曲を探す")),
  });
  const title = h("h1"), total = h("span.total"), buttons = h("div.buttons");
  const box = searchBox("このリストを検索", () => draw());
  const input = box.querySelector("input");
  const order = () => songs.map(s => s.key);

  async function save(next) {   // 先に画面を変え、保存に失敗したら戻す
    const before = songs;
    songs = next; draw(true);
    try { await store.invoke("arrange_playlist", { id, keys: order() }); } catch (e) { songs = before; toast(`保存できませんでした: ${e}`, { error: true }); }
    await store.reloadPlaylists();
  }
  function move(from, to) {
    if (to < 0 || to >= songs.length) return;
    const next = songs.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
  }
  async function remove(gone) {
    if (id == null) { for (const s of gone) await toggleLike(s); return; }
    const before = songs, at = id;
    await save(songs.filter(s => !gone.includes(s)));
    toast(`${count(gone.length)}曲を外しました`, { action: { label: "元に戻す", run: async () => {
      await store.invoke("add_to_playlist", { id: at, keys: gone.map(s => s.key) });
      await store.invoke("arrange_playlist", { id: at, keys: before.map(s => s.key) });
      store.reloadPlaylists();
    } } });
  }
  const exportFile = async () => {
    try { if (await store.invoke("export_playlist", { id })) toast("書き出しました"); } catch (e) { toast(String(e), { error: true }); }
  };
  const exportStatus = h("small", { role: "status" });
  let exporting = false;
  async function exportSpotify() {
    if (exporting) return toast("Spotify に書き出し中です");
    const at = id, name = at == null ? "RythLAB いいね" : store.playlist(at).name;
    if (!songs.length) return toast("曲がありません", { error: true });
    if (!await confirmDialog("Spotify に書き出す", `「${name}」（${count(songs.length)}曲）を Spotify の非公開プレイリストにします。前に書き出したことがあれば、その中身を置き換えます（Spotify で足した曲は消えます）。`, "書き出す")) return;
    exporting = true;
    const progress = new window.__TAURI__.core.Channel();
    progress.onmessage = text => fill(exportStatus, h("span.spinner"), text);
    progress.onmessage("Spotify に書き出しています");
    try {
      const r = await store.invoke("export_spotify", { id: at, progress });
      dialog("Spotify に書き出しました", close => h("div", null,
        h("p", null, `「${name}」に${count(r.count)}曲を${r.updated ? "入れ直しました" : "入れました"}。`),
        r.missing.length > 0 && h("p", null, `Spotify で見つからなかった${count(r.missing.length)}曲は入っていません。`),
        r.missing.length > 0 && h("ul.missing", null, r.missing.map(s => h("li", null, `${s.artist} - ${s.title}`))),
        h("footer", null, h("button", { onclick: () => close() }, "閉じる"),
          h("button.primary", { autofocus: true, onclick: () => { store.invoke("open_url", { url: r.url }); close(); } }, icon("external"), "Spotify で開く"))));
    } catch (e) { toast(`Spotify に書き出せませんでした: ${e}`, { error: true }); }
    exporting = false;
    fill(exportStatus);
  }
  const rename = async () => {
    const name = await askText("名前を変更", store.playlist(id).name, "変更");
    if (name) { await store.invoke("rename_playlist", { id, name }); store.reloadPlaylists(); }
  };
  const drop = async () => {
    const p = store.playlist(id);
    if (!await confirmDialog("プレイリストを削除", `「${p.name}」（${count(p.songs.length)}曲）を削除します。元に戻せません。`, "削除")) return;
    await store.invoke("delete_playlist", { id });
    store.emit("navigate", { view: "likes" });
    store.reloadPlaylists();
  };

  function draw(keep = false) {
    const p = id == null ? null : store.playlist(id);
    title.textContent = p ? p.name : "いいね";
    shown = filterText(more.active ? songs.filter(matcher(more.value)) : songs, input.value);
    const known = shown.filter(s => s.duration);
    const sec = known.reduce((n, s) => n + s.duration, 0);
    total.textContent = (filtered() ? `${count(shown.length)} / ` : "") + `${count(songs.length)}曲` + (known.length && known.length === shown.length ? `・${fmt(sec)}` : "");
    fill(buttons, ...playButtons(() => shown),
      songs.length > 0 && h("button", { title: "曲の下の「おすすめ」へ", onclick: () => list.scroll.scrollTo({ top: recs.el.offsetTop, behavior: "smooth" }) }, "おすすめ"),
      h("button", { onclick: () => shown.length && startShorts({ ...(id == null ? { from: "likes" } : { from: "playlist", playlist: id }), more: more.value }) }, icon("shorts"), "ショートで流す"),
      iconButton("more", "その他の操作", e => menuAt(e.currentTarget, [
        p && { label: "名前を変更", icon: "edit", run: rename },
        { label: "Spotify に書き出す", icon: "export", run: exportSpotify },
        { label: "ファイルに書き出す", icon: "export", run: exportFile },
        !p && { label: "いいねをプレイリストにコピー", icon: "plus", run: () => addToPlaylist(songs) },
        p && { label: "削除", icon: "trash", danger: true, run: drop },
      ].filter(Boolean))));
    list.el.classList.toggle("movable", id != null && !filtered());
    list.set(shown, { keep });
    recs.show(id, songs);
  }
  function refresh(keep) {
    if (id != null && !store.playlist(id)) return;
    songs = id == null ? store.likedSongs().reverse() : store.playlist(id).songs.slice();   // いいねは新しい順
    draw(keep);
  }
  const el = h("section.page", null, h("header.page-head", null, title, total, box, buttons), h("div.filters-line", null, more.button, more.bar, exportStatus), list.el);
  store.on("likes", () => id == null && !el.hidden && refresh(true));
  store.on("playlists", () => id != null && !el.hidden && refresh(true));
  return {
    el, list,
    show(p) { const next = p.id ?? null, same = next === id; id = next; if (!same) { input.value = ""; more.value = EMPTY; more.draw(); } refresh(same); },
    focus: () => input.focus(),
  };
}

// ---- 履歴 ----

function historyView() {
  const when = new Map();
  const ago = t => {
    const d = new Date(t * 1000), day = new Date(); day.setHours(0, 0, 0, 0);
    const time = d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
    return d >= day ? `今日 ${time}` : d >= day - 864e5 ? `昨日 ${time}` : d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
  };
  const list = new SongList({
    column: { title: "聴いた日時", of: s => ago(when.get(s).played_at) },
    empty: () => h("div", null, h("b", null, "まだ履歴がありません"), h("p", null, "10秒以上聴いた曲がここに残ります。")),
  });
  const total = h("span.total");
  async function refresh(keep) {
    const rows = await store.invoke("load_history");
    when.clear();
    const songs = rows.map(r => { const s = store.song(r); when.set(s, r); return s; });
    total.textContent = `${count(songs.length)}曲`;
    list.set(songs, { keep });
  }
  const el = h("section.page", null, h("header.page-head", null, h("h1", null, "履歴"), total,
    h("div.buttons", null, playButtons(() => list.songs), iconButton("trash", "履歴を消す", async () => {
      if (await confirmDialog("履歴を消す", "聴いた曲の履歴をすべて消します。消すと、聴いた曲もショートの「おまかせ」にまた出ます。元に戻せません。", "消す")) { await store.clearHistory(); refresh(); }
    }))), list.el);
  player.on("history", () => el.hidden || refresh(true));
  return { el, list, show: () => refresh() };
}

// ---- アルバム ----

function albumsView() {
  let open = null;
  const grid = h("div.albums");
  const total = h("span.total");
  const box = searchBox("アルバム名・アーティストで検索", () => drawGrid());
  const input = box.querySelector("input");
  const label = h("select", { "aria-label": "レーベル", onchange: () => drawGrid() });
  const listPage = h("section.page", null, h("header.page-head", null, h("h1", null, "アルバム"), total, box, label), h("div.scroll.album-scroll", null, grid));
  const songs = new SongList();
  const detail = h("section.page", { hidden: true });
  const el = h("div.view-stack", null, listPage, detail);
  const cover = (a, size) => {
    const img = h("img", { src: coverOf(a.id, size), alt: "", loading: "lazy" });
    img.onerror = () => img.remove();   // 画像が登録されていないアルバム
    return h("span.cover", null, h("span", null, a.title), img);
  };

  function drawGrid() {
    const words = norm(input.value).split(/\s+/).filter(Boolean);
    const found = store.albums.filter(a => (!label.value || a.labels.split("、").includes(label.value))
      && words.every(w => (a.text ??= norm([a.title, a.labels, ...a.songs.map(s => s.artist)].join("\n"))).includes(w)))
      .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    total.textContent = `${count(found.length)}枚`;
    fill(grid, ...found.map(a => h("button.album", { onclick: () => store.emit("navigate", { view: "albums", album: a.id }) },
      cover(a, 250), h("b", null, a.title), h("small", null, [a.labels, a.date?.slice(0, 4)].filter(Boolean).join("・")))));
    if (!found.length) fill(grid, h("div.empty", null, store.albums.length ? "条件に合うアルバムがありません" : noData()));
  }
  function drawDetail() {
    const a = store.albums.find(a => a.id === open);
    listPage.hidden = !!a; detail.hidden = !a;
    if (!a) return;
    fill(detail, h("header.album-head", null,
      iconButton("back", "アルバム一覧へ", () => store.emit("navigate", { view: "albums" })), cover(a, 500),
      h("div", null, h("h1", null, a.title), h("p", null, [a.labels, a.date, `${a.songs.length}曲`].filter(Boolean).join("・")),
        h("div.buttons", null, playButtons(() => a.songs),
          h("button", { onclick: () => addToPlaylist(a.songs) }, icon("plus"), "プレイリストに追加"),
          iconButton("external", "MusicBrainz で開く", () => store.invoke("open_url", { url: `https://musicbrainz.org/release/${a.id}` }))))), songs.el);
    songs.set(a.songs);
  }
  return {
    el, list: songs,
    ready() {
      const c = new Map();
      for (const a of store.albums) for (const l of a.labels.split("、")) if (l) c.set(l, (c.get(l) || 0) + 1);
      options(label, "すべてのレーベル", [...c].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count));
      grid.replaceChildren();
    },
    show(p) { open = p.album ?? null; if (!open && !grid.children.length) drawGrid(); drawDetail(); },
    focus: () => input.focus(),
  };
}

// ---- 設定 ----

function settingsView() {
  const el = h("section.page.settings");
  const row = (title, note, control) => h("div.setting", null, h("div", null, h("b", null, title), note && h("small", null, note)), control);
  const pick = (name, list, now = store.settings[name]) => h("div.segments", { role: "radiogroup" }, list.map(([v, text, off]) =>
    h("button" + (now === v ? ".on" : ""), { role: "radio", "aria-checked": String(now === v), disabled: off, onclick: () => { store.set(name, v); draw(); } }, text)));
  const setFx = part => store.set("fx", { ...store.settings.fx, ...part });
  const fxPick = (name, list) => h("div.segments", { role: "radiogroup" }, list.map(([v, text]) =>
    h("button" + (store.settings.fx[name] === v ? ".on" : ""), { role: "radio", "aria-checked": String(store.settings.fx[name] === v), onclick: () => { setFx({ [name]: v }); draw(); } }, text)));
  /** 時間のかかる処理のボタン。終わるまで押せなくし、結果を知らせる。 */
  const job = (label, busy, run) => h("button", { onclick: async e => {
    const b = e.currentTarget;
    b.disabled = true; b.textContent = busy;
    try { const text = await run(); if (text) toast(text); } catch (err) { toast(String(err), { error: true }); }
    b.disabled = false; b.textContent = label;
  } }, label);
  let status = null;
  /** 無効・削除にした人の札。押すと元に戻す。 */
  const blocked = state => {
    const names = store.artistsIn(state);
    return names.length ? h("div.chips.blocked", null, names.map(n => h("button", { title: "元に戻す", onclick: () => setArtistState(n, "") }, n, icon("close")))) : h("small", null, "ありません");
  };
  store.on("artist-state", () => el.hidden || draw());
  store.on("rec-blocks", () => el.hidden || draw());
  const volumes = { youtube: volumeControl("youtube"), spotify: volumeControl("spotify") };

  /** 機種ごとのフォルダの行。選ぶと、その場で曲を探して数を出す。 */
  function gameFolderRow(game) {
    const f = store.localFolders.find(x => x.game === game);
    const apply = fn => async e => {
      const b = e.currentTarget;
      b.disabled = true;
      try { if (await fn() !== false) { await store.reloadLocal(); const n = store.localFolders.find(x => x.game === game)?.count; if (n != null) toast(`${game}: ${count(n)}曲が見つかりました`); } }
      catch (err) { toast(String(err), { error: true }); }
      draw();
    };
    return row(game, f ? `${f.path}（${count(f.count)}曲）` : "未指定",
      h("div.actions", null,
        h("button", { onclick: apply(() => store.invoke("pick_game_folder", { game })) }, f ? "変更" : "選ぶ"),
        f && h("button", { onclick: apply(() => store.invoke("clear_game_folder", { game })) }, "外す")));
  }

  function draw() {
    const top = el.scrollTop, no = store.spotifyReason;
    fill(el, h("header.page-head", null, h("h1", null, "設定")),
      h("h2", null, "再生"),
      row("再生元", no ? `Spotify は使えません: ${no}` : "Spotify に無い曲は YouTube で流します",
        pick("source", [["spotify", "Spotify 優先", !!no], ["youtube", "YouTube だけ"], ["local", "ローカルファイルだけ", !store.localKeys.size]],
          no && store.settings.source === "spotify" ? "youtube" : store.settings.source)),
      row("YouTube の音量", "ローカルファイルも同じ音量です", volumes.youtube),
      row("Spotify の音量", "再生バーの音量は、いま鳴っているほうだけを変えます", volumes.spotify),
      !no && row("Spotify にログイン", "押してから、スマホなどの Spotify アプリの再生先で「RythLAB」を選びます。Premium が必要です",
        job("ログイン", "Spotify アプリで選んでください…", () => store.invoke("spotify_pair").then(() => "ログインしました"))),
      row("ローカルファイル", `ローカルにある曲は、再生元の設定に関わらずそちらを優先して流します（いま${count(store.localKeys.size)}曲）。曲データのフォルダの local_music に「アーティスト - 曲名.mp3」を置いても使えます`,
        h("div.actions", null, h("button", { onclick: () => store.invoke("open_data_dir") }, "フォルダを開く"),
          job("読み直す", "読み込んでいます…", async () => { await store.reloadLocal(true); draw(); return `${count(store.localKeys.size)}曲見つかりました`; }))),
      h("h2", null, "音の効果（EQ・エフェクト）"),
      h("p.note", null, "IIDX のサブスクリーン風の EQ とエフェクトです。YouTube とローカルファイルの音に効きます（Spotify の音には効きません）。"),
      row("エフェクト", null, fxPick("effect", EFFECTS)),
      row("強さ", null, fxPick("level", [[0, "1"], [1, "2"], [2, "3"]])),
      row("EQ", "真ん中が変えない位置です。Filter は左で高域、右で低域を下げます",
        h("div.eq", null, [...EQ_SLIDERS.map(s => [s.id, s.label]), ["filter", "Filter"]].map(([id, label]) =>
          h("label", null, h("input", { type: "range", min: -10, max: 10, step: 1, value: Math.round(store.settings.fx.eq[id] * 10), title: label,
            oninput: e => setFx({ eq: { ...store.settings.fx.eq, [id]: e.currentTarget.value / 10 } }) }), h("span", null, label))),
          h("button", { onclick: () => { setFx({ eq: structuredClone(FX_DEFAULT.eq) }); draw(); } }, "EQ をリセット"))),
      h("h2", null, "音ゲーの音楽フォルダ"),
      h("p.note", null, "機種ごとにフォルダ（サブフォルダも含む）を指定すると、その機種の曲をファイル名の曲名で探して、ローカルから流します。まずファイル名（「曲名.mp3」「アーティスト - 曲名.mp3」、先頭に曲番号があっても可）で探し、合わなければファイルのタグ（タイトル・アーティスト）で探します。"),
      store.games.map(g => gameFolderRow(g.name)),
      h("h2", null, "ショート"),
      row("開始位置", "分からない曲は、よく聴かれる所か曲の真ん中から流します", pick("startAt", [["chorus", "サビ"], ["peak", "よく聴かれる所"], ["head", "頭から"]])),
      row("自動で次へ", null, pick("auto", [[15, "15秒"], [30, "30秒"], [60, "60秒"], [0, "進まない"]])),
      h("h2", null, "アーティスト"),
      row("アーティストを追加", "曲データに無い人を Apple と MusicBrainz から探し、全曲を取ります", h("button", { onclick: () => addArtist() }, icon("plus"), "探して追加")),
      row("無効にしたアーティスト", "一覧と「おまかせ」に出しません。検索すれば出ます。押すと元に戻します", blocked("muted")),
      row("削除したアーティスト", "検索にも出しません。いいねやプレイリストに入れた曲は残ります。押すと元に戻します", blocked("deleted")),
      h("h2", null, "おすすめの除外"),
      blockList(),
      h("h2", null, "見た目"),
      row("テーマ", null, pick("theme", [["system", MAC ? "macOS に合わせる" : "Windows に合わせる"], ["dark", "ダーク"], ["light", "ライト"]])),
      h("h2", null, "データ"),
      row("曲データ", store.songs.length ? `${count(store.songs.length)}曲・${store.builtAt} に作成。取得済みの曲リストから作り直します（いいねやプレイリストは消えません）` : "まだありません",
        job("作り直す", "作っています…", async () => { const text = await store.invoke("rebuild_catalog"); await store.load(); store.emit("loaded"); return text.split(" -> ")[0]; })),
      row("プレイリストを読み込む", "書き出した JSON ファイルから作ります", h("button", { onclick: importPlaylist }, "ファイルを選ぶ")),
      row("yt-dlp", status?.ytdlp_error || (status ? `バージョン ${status.ytdlp}。YouTube が再生できなくなったら更新します` : "確認しています…"),
        job("更新", "更新しています…", async () => { const t = await store.invoke("update_ytdlp"); await check(); return t; })),
      h("h2", null, "キーボード"),
      h("dl.keys", null, KEYS.map(([k, text]) => h("div", null, h("dt", null, k.split(" ").map(x => h("kbd", null, x))), h("dd", null, text)))));
    el.scrollTop = top;
  }
  const check = async () => { status = await store.invoke("tool_status").catch(e => ({ ytdlp_error: String(e) })); if (!el.hidden) draw(); };
  return { el, show() { draw(); if (!status) check(); } };
}
const KEYS = [["Space", "再生・一時停止"], ["↑ ↓", "前の曲・次の曲（ショート）"], [`${MOD}← ${MOD}→`, "前の曲・次の曲"], ["← →", "5秒戻る・進む"], ["L", "いいね"], ["A", "プレイリストに追加"],
  ["H", "よく聴かれる所へ"], ["S", "ここをサビとして記録"], ["C", "サビへ"], ["F", "今の位置から最後まで聴く（ショート）"], ["M", "ミュート"], ["Q", "再生リストを開く"], ["I", "曲の詳細を開く"], ["/", "検索"]];

export function importPlaylist() {
  const input = h("input", { type: "file", accept: ".json,application/json" });
  input.onchange = async () => {
    try {
      const { id, count: n } = await store.invoke("import_playlist", { text: await input.files[0].text() });
      await store.reloadPlaylists();
      toast(`${count(n)}曲を読み込みました`);
      store.emit("navigate", { view: "playlist", id });
    } catch (e) { toast(`読み込めませんでした: ${e}`, { error: true }); }
  };
  input.click();
}

const lists = playlistView();
export const views = { library: libraryView(), albums: albumsView(), likes: lists, playlist: lists, history: historyView(), settings: settingsView() };
for (const v of new Set(Object.values(views))) { v.el.hidden = true; $("main").append(v.el); }
