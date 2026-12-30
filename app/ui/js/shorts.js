// ショート再生の画面。縦長の1曲を、ホイール・↑↓・縦のドラッグで送る。
import { store, norm, thumbOf, coverOf, hueOf, KIND, KINDS, inKind } from "./store.js";
import { $, h, icon, iconButton, fmt, count, dialog, menuAt, toast, fill } from "./dom.js";
import { player } from "./player.js";
import { conditions, matcher, openFilter, presetItems, savePreset, triChips, wantsHeard } from "./filters.js";
import { cycle, genreOn, genresOf, labelOn, mix, shuffled } from "./feed.js";
import { addToPlaylist, songMenu, toggleLike, tagsOf, openArtist, artistChips } from "./songs.js";

const el = $("shorts");
const stage = h("div.stage", { role: "group", "aria-label": "ショート再生" });
const slides = new Map();   // queue の番号 -> 要素
let started = false;        // 起動後に一度でも再生を始めたか
let drag = null;

// ---- 次に流す曲 ----

const GROUPS = () => [...store.games.map(g => g.name), "同人", "関連曲", ...(store.localKeys.size ? ["ローカル"] : [])];
const inGroup = (s, g) => g === "同人" ? s.kind === KIND.CIRCLE || s.labels.length > 0 : g === "関連曲" ? s.kind === KIND.RELATED : s.games.includes(g);

/** 「くわしく絞り込む」の条件。流す曲（おまかせ・いいねなど）ごとに別々に覚える。 */
const moreOf = f => f.more[f.from] ?? {};

const random = f => f.from === "random" || f.from === "chorus";
const skipsHeard = f => f.from === "random" || f.from === "artist";   // 「聴いた曲は流さない」を使う流し方
const groupsOf = f => f.games.length ? f.games : GROUPS().filter(g => g !== "関連曲");
const inFeedGroup = (s, g, f) => inGroup(s, g) && (g === "同人" ? labelOn(s, f.offLabels) : genreOn(s, g, f.offGenres));

/** くわしい絞り込みをかける前の、流す候補の曲。 */
function candidates(f) {
  if (f.from === "likes") return store.likedSongs();
  if (f.from === "playlist") return store.playlist(f.playlist)?.songs ?? [];
  if (f.from === "artist") return [...new Set(f.artists.flatMap(a => store.artistSongs(a)))].filter(inKind[f.artistKind]);
  const groups = groupsOf(f);
  return store.songs.filter(s => !store.blockOf(s) && (f.all || s.target) && (f.from !== "chorus" || s.chorus)
    && !f.noGames.some(g => inGroup(s, g)) && groups.some(g => inFeedGroup(s, g, f)));
}

/** 設定の条件から、次の曲を n 曲ずつ返す関数を作る。 */
function makeFeed() {
  const f = store.settings.feed;
  const match = matcher(moreOf(f)), ok = s => store.playable(s) && match(s);
  // 「聴いた曲は流さない」は、おまかせとアーティストだけ。サビ記録済みなどは、聴いた曲を流すためのもの
  const skipHeard = skipsHeard(f) && f.skipHeard && !wantsHeard(moreOf(f));
  const heard = s => skipHeard && s.plays > 0;
  if (!random(f)) {
    const order = songs => f.from !== "artist" ? f.shuffle ? shuffled(songs) : songs.slice()
      : f.balance && f.artists.length > 1 ? mixArtists(songs, f.artists) : shuffled(songs);
    const loop = cycle(order, heard);   // 最後まで行ったら先頭に戻る
    let known = -1;
    return n => {
      if (known !== store.version) {   // 初回と、曲が増えたとき、無効・削除を変えたとき
        known = store.version;
        loop.reset(candidates(f).filter(ok));
      }
      return loop.take(n);
    };
  }
  const pool = candidates(f).filter(ok);
  const skip = s => store.blockOf(s) || heard(s);
  let sets = groupsOf(f).map(g => pool.filter(s => inFeedGroup(s, g, f))).filter(g => g.length);
  if (!f.balance || f.from === "chorus") sets = [[...new Set(sets.flat())]];
  const seen = new Set();   // 複数の機種にある曲を、2回出さない
  let decks = [];           // 機種ごとに、まぜた曲の山。上から1曲ずつ取る
  return n => {
    const out = [];
    while (out.length < n) {
      decks = decks.filter(d => d.length);
      if (!decks.length) {   // 全部流したら、また最初から（聴いた曲は除く）
        if (out.length) break;
        seen.clear();
        decks = sets.map(set => shuffled(set.filter(s => !skip(s) && ok(s)))).filter(d => d.length);
        if (!decks.length) break;
      }
      const s = decks[Math.floor(Math.random() * decks.length)].pop();
      if (!seen.has(s) && !skip(s)) { seen.add(s); out.push(s); }
    }
    return out;
  };
}
/** 選んだアーティストごとに分けて、まぜる。 */
function mixArtists(songs, artists) {
  const ok = new Set(songs);
  return mix(artists.map(a => store.artistSongs(a).filter(s => ok.has(s))));
}

function start(autoplay = true) {
  for (const s of slides.values()) s.remove();
  slides.clear();
  if (autoplay) started = true;
  player.playShorts(makeFeed(), { autoplay });
  draw();
}

/** 条件を決めてショートを始める（プレイリストなど、ほかの画面から）。more はくわしい絞り込み。 */
export function startShorts({ more = {}, ...feed }) {
  const now = store.settings.feed, { artist, ...rest } = feed;
  store.set("feed", { ...now, ...rest, ...(artist && { artists: [artist] }), more: { ...now.more, [feed.from]: more } });
  started = true;
  store.emit("navigate", { view: "shorts", restart: true });
  if (feed.from === "artist") fetchArtists();
}
/** 選んだ人の全曲がまだなら、1組ずつ順に取りに行く。 */
function fetchArtists() {
  const f = store.settings.feed;
  if (f.from !== "artist") return;
  for (const a of f.artists) { if (store.fetching) return; store.wantArtist(a); }
}
store.on("shorts", startShorts);

// ---- 1曲の画面 ----

function makeSlide(song) {
  const art = h("div.art");
  const s = h("div.slide", { style: `--hue:${hueOf(song)}` }, h("div.blur"), art,
    h("div.shade"),
    h("div.flash"),
    h("div.state"),
    h("div.about", null,
      h("div.tags", null, tagsOf(song).slice(0, 5).map(t => h("i", null, t))),
      h("h1", null, song.title),
      h("button.artist", { onclick: () => openArtist(song) }, song.artist),
      h("button.source", { hidden: true })));
  s.song = song;
  paint(s);
  return s;
}

function paint(slide, cover) {
  const { song } = slide;
  const url = cover || thumbOf(song);
  if (slide.url === url) return;
  slide.url = url;
  const square = !!cover || !song.video;
  slide.classList.toggle("square", square);
  const art = slide.querySelector(".art"), blur = slide.querySelector(".blur");
  art.replaceChildren(); blur.replaceChildren();
  if (!url) return;
  const big = square ? (cover || coverOf(song.album, 500)) : `https://i.ytimg.com/vi/${song.video}/hqdefault.jpg`;
  const img = h("img", { src: big, alt: "", draggable: false });
  img.onerror = () => { art.replaceChildren(); blur.replaceChildren(); };
  art.append(img);
  blur.append(h("img", { src: url, alt: "", draggable: false }));
}

function place(offset = 0) {
  for (const [i, s] of slides) s.style.transform = `translateY(calc(${(i - player.pos) * 100}% + ${offset + (i - player.pos) * 16}px))`;
}

function draw() {
  if (el.hidden) return;
  if (player.mode !== "short") return;
  for (const [i, s] of slides) if (Math.abs(i - player.pos) > 2 || player.queue[i] !== s.song) { s.remove(); slides.delete(i); }
  for (let i = player.pos - 1; i <= player.pos + 1; i++) {
    const song = player.queue[i];
    if (!song || slides.has(i)) continue;
    const s = makeSlide(song);
    s.style.transform = `translateY(${(i - player.pos) * 101}%)`;
    slides.set(i, s);
    track.append(s);
  }
  track.offsetHeight;   // 足したばかりの曲も、動きをつけて送る
  place();
  for (const [i, s] of slides) { s.inert = i !== player.pos; s.classList.toggle("current", i === player.pos); }
  empty.hidden = player.queue.length > 0;
  nav.prev.disabled = player.pos <= 0;
  drawTrack(); drawState();
}

const current = () => slides.get(player.pos);

function drawTrack() {
  const s = current(), t = player.track;
  if (!s) return;
  paint(s, t?.cover);
  const link = s.querySelector(".source");
  link.hidden = !t;
  if (t) {
    fill(link, ...(t.source === "spotify" ? ["Spotify で再生中", icon("external")]
      : t.source === "local" ? ["ローカルファイル"] : [h("span", null, t.title), icon("external")]));
    link.onclick = () => t.source === "spotify" ? store.invoke("open_url", { url: `https://open.spotify.com/track/${t.uri.split(":").pop()}` })
      : t.source === "youtube" && store.invoke("open_url", { url: `https://www.youtube.com/watch?v=${t.video_id}` });
  }
  seek.draw();
  drawActions();
}

function drawState() {
  const s = current();
  if (!s) return;
  const st = s.querySelector(".state");
  const idle = !started && !player.loading;
  st.className = "state" + (player.loading ? " loading" : player.message ? " error" : player.paused ? " paused" : "");
  fill(st, ...(player.loading ? [h("span.spinner"), "曲を探しています"]
    : player.message ? [h("b", null, "再生できません"), h("small", null, player.message)]
    : player.paused ? [icon("play"), idle && h("span.hint", null, "クリックして始める")] : []));
  fill(stageBar.play, icon(player.paused ? "play" : "pause"));
  stageBar.play.title = player.paused ? "再生（Space）" : "一時停止（Space）";
  drawActions();
}

// ---- 再生位置（よく聴かれる所のグラフつき） ----

/** シークバー。heatmap があれば山の形を、サビとよく聴かれる所には印を出す。 */
export function makeSeek() {
  const bar = h("div.seek", { role: "slider", tabindex: "0", "aria-label": "再生位置", "aria-valuemin": "0" });
  const wave = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  wave.setAttribute("preserveAspectRatio", "none");
  wave.setAttribute("class", "wave");
  const clip = h("div.clip"), fill = h("div.fill"), marks = h("div.marks"), tip = h("output");
  bar.append(wave, h("div.rail", null, clip, fill), marks, tip);
  const at = e => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  const pct = sec => `${Math.min(100, sec / player.duration * 100)}%`;
  let dragging = false;
  bar.onpointerdown = e => {
    if (!player.duration || e.button) return;
    e.stopPropagation();
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    fill.style.width = `${at(e) * 100}%`;
  };
  bar.onpointermove = e => {
    if (!player.duration) return;
    tip.textContent = fmt(at(e) * player.duration);
    tip.style.left = `${at(e) * 100}%`;
    if (dragging) fill.style.width = `${at(e) * 100}%`;
  };
  bar.onpointerup = e => { if (dragging) { dragging = false; player.seek(at(e) * player.duration); } };
  bar.onpointercancel = () => { dragging = false; };
  bar.onclick = e => e.stopPropagation();
  bar.onkeydown = e => {
    const d = { ArrowRight: 5, ArrowLeft: -5 }[e.key];
    if (d) { player.nudge(d); e.preventDefault(); e.stopPropagation(); }
  };
  return {
    el: bar,
    draw() {
      const t = player.track;
      marks.replaceChildren(); wave.replaceChildren();
      bar.classList.toggle("off", !t);
      if (t?.duration) {
        if (t.heatmap?.length > 1) {
          const n = t.heatmap.length;
          wave.setAttribute("viewBox", `0 0 ${n - 1} 1`);
          const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
          p.setAttribute("d", `M0 1L${t.heatmap.map((v, i) => `${i} ${(1 - v * .95).toFixed(3)}`).join("L")}L${n - 1} 1Z`);
          wave.append(p);
        }
        for (const p of t.peaks) marks.append(h("i.peak", { style: `left:${pct(p)}` }));
        if (t.chorus != null) marks.append(h("i.chorus", { style: `left:${pct(t.chorus)}` }));
      }
      this.time();
    },
    time() {
      const d = player.duration;
      if (!dragging) fill.style.width = d ? pct(player.time) : "0";
      const n = player.clip;
      clip.hidden = !n || !d;
      if (n && d) { clip.style.left = pct(player.shortStart); clip.style.width = `${Math.min(n, d - player.shortStart) / d * 100}%`; }
      bar.setAttribute("aria-valuemax", Math.round(d));
      bar.setAttribute("aria-valuenow", Math.round(player.time));
      bar.setAttribute("aria-valuetext", fmt(player.time));
    },
  };
}

const seek = makeSeek();
const clock = h("span.clock");

// ---- 右のボタン ----

const actions = {};
function action(name, ic, label, title, run) {
  const text = h("span", null, label);
  const b = h("button.action", { title, onclick: e => run(e.currentTarget) }, h("span.round", null, icon(ic)), text);
  b.label = text;
  return actions[name] = b;
}
const side = h("div.actions", null,
  action("like", "heart", "いいね", "いいね（L）", () => player.song && toggleLike(player.song)),
  action("add", "plus", "追加", "プレイリストに追加（A）", () => player.song && addToPlaylist([player.song])),
  action("peak", "peak", "聴き所", "よく聴かれる所へ。押すたびに次の山へ移る（H）", () => player.jumpPeak()),
  action("chorus", "flag", "サビ", "", () => chorusPressed()),
  action("full", "full", "最後まで", "今の位置から最後まで聴く（F）", () => player.toggleHold()),
  action("more", "more", "その他", "その他の操作", b => player.song && menuAt(b, moreMenu())));

/** 記録が無ければ今の位置を記録し、あればサビへ飛ぶ。 */
function chorusPressed() {
  if (!player.track) return;
  if (player.track.chorus != null) return player.jumpChorus();
  markChorus();
}
export async function markChorus() {
  if (!player.track) return;
  const before = player.track.chorus, sec = player.time;
  try {
    await player.markChorus(sec);
    toast(`サビを ${fmt(sec)} で記録しました`, { action: { label: "元に戻す", run: () => player.markChorus(before ?? null) } });
  } catch (e) { toast(`記録できませんでした: ${e}`, { error: true }); }
}
const moreMenu = () => songMenu(player.song, [
  { label: "ここをサビとして記録", icon: "flag", run: markChorus },
  player.track?.chorus != null && { label: "サビの記録を消す", icon: "trash", run: () => player.markChorus(null).then(() => toast("サビの記録を消しました")) },
].filter(Boolean));

function drawActions() {
  const { song, track: t } = player;
  const liked = !!song && store.liked.has(song.key);
  actions.like.classList.toggle("on", liked);
  actions.like.setAttribute("aria-pressed", String(liked));
  actions.peak.disabled = !t?.peaks.length;
  actions.peak.title = t && !t.peaks.length ? "この曲は、よく聴かれる所が分かりません" : "よく聴かれる所へ。押すたびに次の山へ移る（H）";
  actions.chorus.disabled = !t;
  actions.chorus.classList.toggle("marked", t?.chorus != null);
  actions.chorus.label.textContent = t?.chorus != null ? `サビ ${fmt(t.chorus)}` : "サビを記録";
  actions.chorus.title = t?.chorus != null ? "記録したサビへ（C）。今の位置で記録し直すには S" : "今の位置をサビとして記録（S）";
  actions.full.disabled = !t;
  actions.full.classList.toggle("on", player.hold);
  actions.full.setAttribute("aria-pressed", String(player.hold));
  for (const n of ["like", "add", "more"]) actions[n].disabled = !song;
}

// ---- 流す曲の条件 ----

const summary = h("span");
const filterButton = h("button.filter", { title: "流す曲を選ぶ", "aria-expanded": "false", onclick: () => toggleFilter() }, icon("filter"), summary);
const panel = h("div.filter-panel", { hidden: true });

function drawSummary() {
  const f = store.settings.feed, { auto } = store.settings;
  const what = f.from === "likes" ? "いいねした曲" : f.from === "playlist" ? store.playlist(f.playlist)?.name ?? "プレイリスト"
    : f.from === "artist" ? f.artists.length > 1 ? `${f.artists[0]} ほか${f.artists.length - 1}組` : f.artists[0]
    : (f.games.length ? f.games.length > 2 ? `${f.games[0]} ほか${f.games.length - 1}` : f.games.join("・") : "すべての機種") + (f.from === "chorus" ? "（サビ記録済み）" : "");
  const n = conditions(moreOf(f)).length + (random(f) ? f.noGames.length + (offCount(f.offGenres) > 0) + (f.offLabels.length > 0) : 0);
  summary.textContent = `${what}${n ? ` ＋条件${n}` : ""} / ${auto ? `${auto}秒` : "最後まで"}`;
}

function toggleFilter(open = panel.hidden) {
  panel.hidden = !open;
  filterButton.setAttribute("aria-expanded", String(open));
  picking = false;
  if (open) drawPanel();
}

function choice(name, value, options, onchange) {
  return h("div.segments", { role: "radiogroup", "aria-label": name }, options.map(([v, label, off]) =>
    h("button" + (v === value ? ".on" : ""), { role: "radio", "aria-checked": String(v === value), disabled: off, onclick: () => onchange(v) }, label)));
}

/** アーティストを探して選ぶ欄。全員を並べると18,000組になるので、入力した名前に合う人だけを出す。何組でも選べる。 */
const artistStatus = h("small", { role: "status" });
function drawArtistStatus() {
  const { artists } = store.settings.feed;
  const states = artists.map(name => ({ name, ...store.fetchStatus(name) }));
  const at = states.find(s => s.busy) ?? (artists.length === 1 ? states[0] : states.find(s => !s.done && s.text));
  fill(artistStatus, at?.busy && h("span.spinner"), at?.text && (artists.length > 1 ? `${at.name}: ${at.text}` : at.text));
}
function artistPicker(f, feed) {
  const found = h("div.chips");
  const chosen = f.from === "artist" ? f.artists : [];
  const pick = name => {
    if (chosen.includes(name)) return;
    feed({ from: "artist", artists: [...chosen, name], ...(!chosen.length && { artistKind: "all", more: { ...f.more, artist: {} } }) });
    fetchArtists();
    panel.querySelector("input[type=search]")?.focus();
  };
  const drop = names => {
    if (names.length) return feed({ artists: names });
    feed({ from: "random", artists: [] });
    picking = true;
    drawPanel();
  };
  const input = h("input", { type: "search", placeholder: chosen.length ? "アーティストを足す" : "アーティスト名で探す", "aria-label": "アーティスト名で探す", autocomplete: "off",
    oninput: () => fill(found, artistChips(input.value, 8, pick)) });
  input.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) found.querySelector("button")?.click(); };
  drawArtistStatus();
  return [
    chosen.length > 0 && h("div.tokens", null,
      chosen.map(name => h("button.token", { title: `${name} を外す`, onclick: () => drop(chosen.filter(a => a !== name)) }, h("span", null, name), h("i.x", { "aria-hidden": "true" }, "×"))),
      chosen.length > 1 && h("button.text", { onclick: () => drop([]) }, "すべて外す")),
    input, found,
    chosen.length > 0 && h("select", { "aria-label": "曲の種類", onchange: e => feed({ artistKind: e.target.value }) },
      KINDS.map(([v, text]) => h("option", { value: v, selected: v === f.artistKind }, text))),
    chosen.length > 1 && h("label.check", null, h("input", { type: "checkbox", checked: f.balance, onchange: e => feed({ balance: e.target.checked }) }), "曲数の多いアーティストに偏らないようにする"),
    chosen.length > 0 && skipHeardCheck(f, feed),
    chosen.length > 0 && artistStatus];
}

const skipHeardCheck = (f, feed) => h("label.check", { title: "10秒以上聴いた曲。履歴を消すと、また流れます" },
  h("input", { type: "checkbox", checked: f.skipHeard, onchange: e => feed({ skipHeard: e.target.checked }) }), "聴いた曲は流さない");

// ---- ジャンルと同人レーベルの切り替え ----

const offCount = off => Object.values(off).reduce((n, list) => n + list.length, 0);
const toggleRow = (text, note, on, onchange) => h("label.toggle", null, h("span", null, text), h("small", null, note),
  h("input", { type: "checkbox", role: "switch", checked: on, onchange: e => onchange(e.target.checked) }));

/** 機種ごとのジャンル: [[機種, [[ジャンル, 曲数]]]]。いまの条件で流れない曲は数えない。 */
function genreGroups(f) {
  const counts = new Map(groupsOf(f).filter(g => !f.noGames.includes(g) && store.games.some(x => x.name === g)).map(g => [g, new Map()]));
  for (const s of store.songs) {
    if (!f.all && !s.target) continue;
    s.games.forEach((g, i) => { const c = counts.get(g); for (const name of genresOf(s.genres[i])) c?.set(name, (c.get(name) || 0) + 1); });
  }
  return [...counts].map(([g, c]) => [g, [...c].sort((a, b) => b[1] - a[1])]).filter(([, list]) => list.some(([name]) => name));
}

/** ジャンルの切り替えの小窓。閉じたら、オフにしたジャンルを返す。 */
async function openGenres(f) {
  const off = Object.fromEntries(Object.entries(f.offGenres).map(([g, list]) => [g, new Set(list)]));
  const groups = genreGroups(f);
  await dialog("ジャンルの切り替え", () => {
    const body = h("div.filter-body");
    const search = h("input", { type: "search", placeholder: "ジャンル名で探す", "aria-label": "ジャンル名で探す", autocomplete: "off" });
    const sections = groups.map(([game, list]) => {
      const set = off[game] ??= new Set();
      const note = h("small"), rows = h("div.toggles");
      const el = h("details", null, h("summary", null, h("b", null, game), note));
      const shown = () => { const q = norm(search.value); return list.filter(([name]) => !q || norm(name || "ジャンルなし").includes(q)); };
      const counted = () => { const n = list.filter(([name]) => set.has(name)).length; note.textContent = n ? `${list.length - n} / ${list.length}ジャンル` : `すべてオン（${list.length}ジャンル）`; };
      const draw = () => {
        counted();
        if (!el.open) return;   // 多い機種があるので、開いたぶんだけ作る
        fill(rows, shown().map(([name, n]) => toggleRow(name || "ジャンルなし", `${count(n)}曲`, !set.has(name),
          on => { on ? set.delete(name) : set.add(name); counted(); })));
      };
      const all = on => { for (const [name] of shown()) on ? set.delete(name) : set.add(name); draw(); };
      el.append(h("div.buttons", null, h("button", { onclick: () => all(true) }, "すべてオン"), h("button", { onclick: () => all(false) }, "すべてオフ")), rows);
      el.addEventListener("toggle", draw);
      return { el, draw, shown };
    });
    search.oninput = () => {
      for (const s of sections) {
        s.el.hidden = !s.shown().length;
        if (search.value && !s.el.hidden) s.el.open = true;
        s.draw();
      }
    };
    for (const s of sections) s.draw();
    fill(body, h("small", null, "オフにしたジャンルを1つでも持つ曲は流しません。「すべてオン・オフ」は、探しているときは出ているジャンルだけを切り替えます。"), search, sections.map(s => s.el));
    return h("div.filter-dialog", null, body);
  }, "wide");
  return Object.fromEntries(Object.entries(off).filter(([, set]) => set.size).map(([g, set]) => [g, [...set]]));
}

let labelsOpen = false;
function labelToggles(f, feed) {
  const none = store.songs.filter(s => s.kind === KIND.CIRCLE && !s.labels.length).length;
  const list = [...store.labels.map(l => [l.name, l.name, l.count]), ...(none ? [["", "レーベルなし", none]] : [])];
  const off = new Set(f.offLabels), on = list.filter(([v]) => !off.has(v)).length;
  return h("details", { open: labelsOpen, ontoggle: e => { labelsOpen = e.target.open; } },
    h("summary", null, h("b", null, "同人レーベル"), h("small", null, on === list.length ? "すべてオン" : `${on} / ${list.length}`)),
    h("div.buttons", null, h("button", { onclick: () => feed({ offLabels: [] }) }, "すべてオン"), h("button", { onclick: () => feed({ offLabels: list.map(([v]) => v) }) }, "すべてオフ")),
    h("div.toggles", null, list.map(([v, text, n]) => toggleRow(text, `${count(n)}曲`, !off.has(v),
      checked => feed({ offLabels: checked ? f.offLabels.filter(x => x !== v) : [...f.offLabels, v] })))));
}

/** いま流している曲の条件（「流す曲」とくわしい絞り込み）。開始位置と自動送りは含めない。 */
const feedPreset = () => { const f = store.settings.feed; return { ...f, more: moreOf(f) }; };
function applyFeedPreset({ more, ...saved }) {
  const now = store.settings.feed;
  store.set("feed", { ...now, ...saved, more: { ...now.more, [saved.from]: more } });
  drawSummary();
  start(started);
  fetchArtists();
  toggleFilter(true);
}

let picking = false;   // 「アーティスト」を押して、まだだれも選んでいない
function drawPanel() {
  const f = store.settings.feed;
  let restart;
  const feed = (change, now = true) => {
    picking = false;
    store.set("feed", { ...store.settings.feed, ...change });
    drawPanel(); drawSummary();
    clearTimeout(restart);
    if (now) start(started);
  };
  const set = (name, v) => { store.set(name, v); drawPanel(); drawSummary(); seek.time(); };
  const tri = Object.fromEntries([...f.games.map(g => [g, 1]), ...f.noGames.map(g => [g, -1])]);
  const more = moreOf(f);
  const openMore = async () => {
    const before = JSON.stringify(conditions(more));
    let next = more;
    await openFilter(more, {
      skip: random(f) ? ["games"] : [],
      onchange: v => { next = v; },
      total: v => { const test = matcher(v); return candidates(f).filter(s => store.playable(s) && test(s)).length; },
    });
    if (JSON.stringify(conditions(next)) !== before) feed({ more: { ...f.more, [f.from]: next } });
    toggleFilter(true);
  };
  const at = panel.scrollTop;
  fill(panel,
    h("section", null, h("h3", null, "保存した条件"), h("div.chips.presets", null,
      presetItems("shortsPresets", applyFeedPreset, () => toggleFilter(true)),
      h("button", { onclick: async () => { await savePreset("shortsPresets", feedPreset()); toggleFilter(true); } }, "＋ いまの条件を保存"))),
    h("section", null, h("h3", null, "流す曲"), choice("流す曲", picking ? "artist" : f.from, [["random", "おまかせ"], ["chorus", "サビ記録済み"], ["likes", "いいね", !store.liked.size], ["playlist", "プレイリスト", !store.playlists.length], ["artist", "アーティスト"]],
      from => from === "artist" && !f.artists.length ? (picking = true, drawPanel()) : feed({ from, playlist: from === "playlist" ? store.playlist(f.playlist)?.id ?? store.playlists[0].id : f.playlist })),
      f.from === "playlist" && h("select", { "aria-label": "プレイリスト", onchange: e => feed({ playlist: +e.target.value }) },
        store.playlists.map(p => h("option", { value: String(p.id), selected: p.id === f.playlist }, `${p.name}（${p.songs.length}）`))),
      (picking || f.from === "artist") && artistPicker(f, feed),
      !random(f) && f.from !== "artist" && h("label.check", null, h("input", { type: "checkbox", checked: f.shuffle, onchange: e => feed({ shuffle: e.target.checked }) }), "順番をまぜる")),
    random(f) && h("section", null, h("h3", null, "機種", h("small", null, "2回押すと除く。選ばなければ、関連曲を除くすべて")),
      triChips(GROUPS().map(g => [g, g]), tri, m => feed({ games: Object.keys(m).filter(g => m[g] > 0), noGames: Object.keys(m).filter(g => m[g] < 0) })),
      h("button", { onclick: async () => {
        const offGenres = await openGenres(f);
        if (JSON.stringify(offGenres) !== JSON.stringify(f.offGenres)) feed({ offGenres });
        toggleFilter(true);
      } }, "ジャンルを切り替える" + (offCount(f.offGenres) ? `（${offCount(f.offGenres)}件オフ）` : "")),
      !f.noGames.includes("同人") && groupsOf(f).includes("同人") && labelToggles(f, feed),
      h("label.check", null, h("input", { type: "checkbox", checked: f.balance, onchange: e => feed({ balance: e.target.checked }) }), "曲数の多い機種に偏らないようにする"),
      f.from === "random" && skipHeardCheck(f, feed),
      h("label.check", null, h("input", { type: "checkbox", checked: f.all, onchange: e => feed({ all: e.target.checked }) }), "ポップス・ボカロなどの曲も流す")),
    h("section", null, h("button" + (conditions(more).length ? ".primary" : ""), { onclick: openMore }, icon("filter"), "くわしく絞り込む" + (conditions(more).length ? `（${conditions(more).length}）` : "")),
      h("small", null, conditions(more).map(c => c.text).join("、") || "BPM・譜面定数・発売日・アーティストなど")),
    h("section", null, h("h3", null, "開始位置"), choice("開始位置", store.settings.startAt, [["chorus", "サビ"], ["peak", "よく聴かれる所"], ["head", "頭から"]], v => set("startAt", v)),
      h("small", null, store.settings.startAt === "head" ? "" : "分からない曲は、よく聴かれる所か曲の真ん中から流します")),
    h("section", null, h("h3", null, "自動で次へ"), choice("自動で次へ", store.settings.auto, [[15, "15秒"], [30, "30秒"], [60, "60秒"], [0, "進まない"]], v => set("auto", v))));
  panel.scrollTop = at;
}

// ---- 組み立て ----

const track = h("div.track");
const empty = h("div.stage-empty", { hidden: true }, h("b", null, "流せる曲がありません"), h("span", null, "条件をゆるめてください"), h("button.primary", { onclick: () => toggleFilter(true) }, "流す曲を選ぶ"));
const SOURCE_NAMES = { youtube: "YouTube", spotify: "Spotify" };
/** 音量のつまみ。source を渡さなければ、いま鳴らしている再生元の音量を動かす。 */
export const volumeControl = source => {
  const of = () => source ?? player.volumeOf;
  const slider = h("input", { type: "range", min: "0", max: "100", oninput: e => player.setVolume(+e.target.value, false, of()) });
  const button = iconButton("volume", "ミュート（M）", () => player.setVolume(player.volume, !player.muted));
  const draw = () => {
    const v = player.muted ? 0 : player.volumes[of()];
    slider.title = `${SOURCE_NAMES[of()]} の音量: ${v}`;
    slider.setAttribute("aria-label", `${SOURCE_NAMES[of()]} の音量`);
    slider.value = v;
    slider.style.setProperty("--v", `${v}%`);
    fill(button, icon(v ? "volume" : "muted"));
  };
  player.on("volume", draw);
  return h("div.volume", null, button, slider);
};
const stageBar = { play: iconButton("play", "再生（Space）", () => toggle()) };
const nav = { prev: iconButton("up", "前の曲（↑）", () => go(-1), "big"), next: iconButton("down", "次の曲（↓）", () => go(1), "big") };

stage.append(track, empty, h("div.top", null, stageBar.play, volumeControl(), clock), seek.el);
el.append(h("div.filters", null, filterButton, panel), h("div.reel", null, stage, side), h("div.nav", null, nav.prev, nav.next));

function toggle() { started = true; player.toggle(); }
function go(step) { started = true; player.go(step); }

stage.addEventListener("pointerdown", e => {
  if (e.button || e.target.closest("button, input, .seek")) return;
  drag = { y: e.clientY, id: e.pointerId, moved: 0 };
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener("pointermove", e => {
  if (!drag) return;
  drag.moved = e.clientY - drag.y;
  if (Math.abs(drag.moved) > 6) { track.classList.add("dragging"); place(player.pos === 0 && drag.moved > 0 ? drag.moved / 4 : drag.moved); }
});
const drop = e => {
  if (!drag) return;
  const { moved } = drag;
  drag = null;
  track.classList.remove("dragging");
  if (Math.abs(moved) > stage.clientHeight * .12 && e.type === "pointerup" && !(player.pos === 0 && moved > 0)) return go(moved < 0 ? 1 : -1);
  place();
  if (Math.abs(moved) <= 6 && e.type === "pointerup") {
    toggle();
    const f = current()?.querySelector(".flash");
    if (f && player.track) { fill(f, icon(player.paused ? "pause" : "play")); f.classList.remove("go"); f.offsetWidth; f.classList.add("go"); }
  }
};
stage.addEventListener("pointerup", drop);
stage.addEventListener("pointercancel", drop);

let wheelUntil = 0, wheelLast = 0;
el.addEventListener("wheel", e => {
  if (e.target.closest(".filter-panel")) return;
  const t = Date.now(), flowing = t - wheelLast < 120;   // タッチパッドの惰性で何曲も飛ばさない
  wheelLast = t;
  if (Math.abs(e.deltaY) < 20 || t < wheelUntil || (flowing && t < wheelUntil + 400)) return;
  wheelUntil = t + 450;
  go(e.deltaY > 0 ? 1 : -1);
}, { passive: true });
addEventListener("pointerdown", e => { if (!panel.hidden && !e.target.closest(".filters")) toggleFilter(false); });

player.on("song", draw);
player.on("queue", draw);
player.on("track", () => el.hidden || drawTrack());
player.on("state", () => el.hidden || drawState());
player.on("info", e => { for (const s of slides.values()) if (s.song === e.detail && s !== current()) paint(s); });
player.on("time", () => {
  if (el.hidden) return;
  seek.time();
  clock.textContent = player.track ? `${fmt(player.time)} / ${fmt(player.duration)}` : "";
});
store.on("likes", () => el.hidden || drawActions());
store.on("playlists", drawSummary);
store.on("artist-state", ({ name, state }) => {
  const f = store.settings.feed;
  const left = f.artists.filter(a => store.artistState(a) !== "deleted");
  if (f.from === "artist" && state === "deleted" && left.length < f.artists.length) {   // 流していた人を削除したら外す。だれもいなければ「おまかせ」に戻す
    store.set("feed", { ...f, from: left.length ? "artist" : "random", artists: left });
    drawSummary();
    if (player.mode === "short") start(started && !player.paused);
  } else if (state && random(f) && player.mode === "short" && player.song) {
    player.dropUpcoming(s => store.blockOf(s));
    if (store.blockOf(player.song)) player.go(1);
  }
});
store.on("fetch", () => {
  fetchArtists();
  if (!panel.hidden) drawArtistStatus();
});

export const shortsView = {
  el,
  show({ restart } = {}) {
    drawSummary();
    toggleFilter(false);
    if (restart || player.mode !== "short" || !player.song) start(started || player.mode === "full" && !!player.song);
    else draw();
  },
  /** 押されたキーを使ったら true */
  key(k) {
    if (k === "arrowdown" || k === "pagedown") go(1);
    else if (k === "arrowup" || k === "pageup") go(-1);
    else if (k === " ") toggle();
    else if (k === "h") player.jumpPeak();
    else if (k === "s") markChorus();
    else if (k === "c") player.jumpChorus();
    else if (k === "f") player.toggleHold();
    else if (k === "escape" && !panel.hidden) toggleFilter(false);
    else return false;
    return true;
  },
};
