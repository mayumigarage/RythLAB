// ショート再生の画面。縦長の1曲を、ホイール・↑↓・縦のドラッグで送る。
import { store, thumbOf, coverOf, hueOf, KIND, KINDS, inKind } from "./store.js";
import { $, h, icon, iconButton, fmt, menuAt, toast, fill } from "./dom.js";
import { player } from "./player.js";
import { conditions, matcher, openFilter, triChips, wantsHeard } from "./filters.js";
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
const groupsOf = f => f.games.length ? f.games : GROUPS().filter(g => g !== "関連曲");
const inFeedGroup = (s, g, f) => inGroup(s, g) && (g !== "同人" || !f.label || s.labels.includes(f.label));

/** くわしい絞り込みをかける前の、流す候補の曲。 */
function candidates(f) {
  if (f.from === "likes") return store.likedSongs();
  if (f.from === "playlist") return store.playlist(f.playlist)?.songs ?? [];
  if (f.from === "artist") return store.artistSongs(f.artist).filter(inKind[f.artistKind]);
  const groups = groupsOf(f);
  return store.songs.filter(s => !store.blockOf(s) && (f.all || s.target) && (f.from !== "chorus" || s.chorus)
    && !f.noGames.some(g => inGroup(s, g)) && groups.some(g => inFeedGroup(s, g, f)));
}

/** 設定の条件から、次の曲を n 曲ずつ返す関数を作る。 */
function makeFeed() {
  const f = store.settings.feed;
  const match = matcher(moreOf(f)), ok = s => store.playable(s) && match(s);
  if (!random(f)) {
    const order = songs => f.shuffle || f.from === "artist" ? shuffled(songs) : songs.slice();
    const done = new Set();   // この周で出した曲
    let list = [], rest = [], known = -1;
    return n => {   // 最後まで行ったら先頭に戻る
      if (known !== store.version) {   // 初回と、曲が増えたとき、無効・削除を変えたとき
        known = store.version;
        list = candidates(f).filter(ok);
        rest = order(list.filter(s => !done.has(s)));
      }
      const out = [];
      while (out.length < n && list.length) {
        if (!rest.length) { rest = order(list); done.clear(); }
        for (const s of rest.splice(0, n - out.length)) { out.push(s); done.add(s); }
        if (list.length < n) break;
      }
      return out;
    };
  }
  const pool = candidates(f).filter(ok);
  const skip = s => store.blockOf(s) || f.from === "random" && f.skipHeard && s.plays && !wantsHeard(moreOf(f));   // サビ記録済みなどは、聴いた曲を流すためのもの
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
function shuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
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
  const now = store.settings.feed;
  store.set("feed", { ...now, ...feed, more: { ...now.more, [feed.from]: more } });
  started = true;
  store.emit("navigate", { view: "shorts", restart: true });
  if (feed.from === "artist") store.wantArtist(feed.artist);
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
    : f.from === "artist" ? f.artist
    : (f.games.length ? f.games.length > 2 ? `${f.games[0]} ほか${f.games.length - 1}` : f.games.join("・") : "すべての機種") + (f.from === "chorus" ? "（サビ記録済み）" : "");
  const n = conditions(moreOf(f)).length + (random(f) ? f.noGames.length : 0);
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

/** アーティストを探して選ぶ欄。全員を並べると18,000組になるので、入力した名前に合う人だけを出す。 */
const artistStatus = h("small", { role: "status" });
function drawArtistStatus() {
  const { busy, text } = store.fetchStatus(store.settings.feed.artist);
  fill(artistStatus, busy && h("span.spinner"), text);
}
function artistPicker(f, feed) {
  const found = h("div.chips");
  const pick = name => { feed({ from: "artist", artist: name, artistKind: "all", more: { ...f.more, artist: {} } }); store.wantArtist(name); };
  const input = h("input", { type: "search", placeholder: "アーティスト名で探す", "aria-label": "アーティスト名で探す", autocomplete: "off",
    oninput: () => fill(found, artistChips(input.value, 8, pick)) });
  input.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) found.querySelector("button")?.click(); };
  drawArtistStatus();
  return [f.from === "artist" && h("b", null, f.artist), input, found,
    f.from === "artist" && h("select", { "aria-label": "曲の種類", onchange: e => feed({ artistKind: e.target.value }) },
      KINDS.map(([v, text]) => h("option", { value: v, selected: v === f.artistKind }, text))),
    f.from === "artist" && artistStatus];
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
  fill(panel,
    h("section", null, h("h3", null, "流す曲"), choice("流す曲", picking ? "artist" : f.from, [["random", "おまかせ"], ["chorus", "サビ記録済み"], ["likes", "いいね", !store.liked.size], ["playlist", "プレイリスト", !store.playlists.length], ["artist", "アーティスト"]],
      from => from === "artist" && !f.artist ? (picking = true, drawPanel()) : feed({ from, playlist: from === "playlist" ? store.playlist(f.playlist)?.id ?? store.playlists[0].id : f.playlist })),
      f.from === "playlist" && h("select", { "aria-label": "プレイリスト", onchange: e => feed({ playlist: +e.target.value }) },
        store.playlists.map(p => h("option", { value: String(p.id), selected: p.id === f.playlist }, `${p.name}（${p.songs.length}）`))),
      (picking || f.from === "artist") && artistPicker(f, feed),
      !random(f) && f.from !== "artist" && h("label.check", null, h("input", { type: "checkbox", checked: f.shuffle, onchange: e => feed({ shuffle: e.target.checked }) }), "順番をまぜる")),
    random(f) && h("section", null, h("h3", null, "機種", h("small", null, "2回押すと除く。選ばなければ、関連曲を除くすべて")),
      triChips(GROUPS().map(g => [g, g]), tri, m => feed({ games: Object.keys(m).filter(g => m[g] > 0), noGames: Object.keys(m).filter(g => m[g] < 0) })),
      f.games.includes("同人") && h("select", { "aria-label": "同人レーベル", onchange: e => feed({ label: e.target.value }) },
        h("option", { value: "" }, "すべてのレーベル"), store.labels.map(l => h("option", { value: l.name, selected: l.name === f.label }, `${l.name}（${l.count}）`))),
      h("label.check", null, h("input", { type: "checkbox", checked: f.balance, onchange: e => feed({ balance: e.target.checked }) }), "曲数の多い機種に偏らないようにする"),
      f.from === "random" && h("label.check", { title: "10秒以上聴いた曲。履歴を消すと、また流れます" }, h("input", { type: "checkbox", checked: f.skipHeard, onchange: e => feed({ skipHeard: e.target.checked }) }), "聴いた曲は流さない"),
      h("label.check", null, h("input", { type: "checkbox", checked: f.all, onchange: e => feed({ all: e.target.checked }) }), "ポップス・ボカロなどの曲も流す")),
    h("section", null, h("button" + (conditions(more).length ? ".primary" : ""), { onclick: openMore }, icon("filter"), "くわしく絞り込む" + (conditions(more).length ? `（${conditions(more).length}）` : "")),
      h("small", null, conditions(more).map(c => c.text).join("、") || "BPM・譜面定数・発売日・アーティストなど")),
    h("section", null, h("h3", null, "開始位置"), choice("開始位置", store.settings.startAt, [["chorus", "サビ"], ["peak", "よく聴かれる所"], ["head", "頭から"]], v => set("startAt", v)),
      h("small", null, store.settings.startAt === "head" ? "" : "分からない曲は、よく聴かれる所か曲の真ん中から流します")),
    h("section", null, h("h3", null, "自動で次へ"), choice("自動で次へ", store.settings.auto, [[15, "15秒"], [30, "30秒"], [60, "60秒"], [0, "進まない"]], v => set("auto", v))));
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
  if (f.from === "artist" && state === "deleted" && store.artistState(f.artist) === "deleted") {   // 流していた人を削除したら「おまかせ」に戻す
    store.set("feed", { ...f, from: "random", artist: "" });
    drawSummary();
    if (player.mode === "short") start(started && !player.paused);
  } else if (state && random(f) && player.mode === "short" && player.song) {
    player.dropUpcoming(s => store.blockOf(s));
    if (store.blockOf(player.song)) player.go(1);
  }
});
store.on("fetch", () => panel.hidden || drawArtistStatus());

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
