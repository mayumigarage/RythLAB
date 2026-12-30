// くわしい絞り込み。曲・いいね・プレイリスト・ショートのどこからも、同じ条件と同じ小窓を使う。
// 条件はただのオブジェクト（EMPTY の形）なので、そのまま設定に保存できる。
import { store, norm } from "./store.js";
import { h, iconButton, fmt, count, dialog, askText, confirmDialog, fill } from "./dom.js";

// 名前 -> 1（含む） / -1（除く）。範囲は [下限, 上限] で、null は指定なし
export const EMPTY = {
  games: {}, gameAll: false, gameCount: [null, null],
  genres: {}, labels: {}, artists: {}, words: {}, playlists: {}, flags: {},
  year: [null, null], within: 0,
  bpm: [null, null], level: [null, null], levelGame: "", levelDiff: "",
  length: [null, null], views: [null, null], plays: [null, null], rest: 0,
  unknown: false,
};
const full = f => ({ ...EMPTY, ...f });

const FLAGS = {
  like: ["いいね", s => store.liked.has(s.key)],
  playlist: ["プレイリストに入れた", null],
  chorus: ["サビ記録済み", s => !!s.chorus],
  heard: ["聴いた", s => s.plays > 0],
  target: ["対象曲", s => s.target],
  album: ["アルバムあり", s => !!s.album],
  video: ["動画が決まっている", s => !!s.video],
  spotify: ["Spotify で見つかった", s => !!s.onSpotify],
  bad: ["再生できない", s => !store.playable(s)],
};
const DIFFS = ["BAS", "ADV", "EXP", "MAS", "ULT", "REMAS", "LUN"];
const WITHIN = [[0, "指定なし"], [30, "1か月以内"], [90, "3か月以内"], [365, "1年以内"], [1095, "3年以内"]];
const REST = [[0, "指定なし"], [1, "今日は聴いていない"], [7, "1週間以上聴いていない"], [30, "1か月以上聴いていない"], [180, "半年以上聴いていない"]];
const RANGES = { gameCount: ["収録機種数", ""], year: ["発売", "年"], bpm: ["BPM", ""], level: ["譜面定数", ""], length: ["長さ", ""], views: ["再生回数", "万回"], plays: ["聴いた回数", "回"] };

// ---- 判定 ----

const DAY = 864e5;
const memo = new Map();   // ジャンルなど、何度も出てくる言葉の表記寄せ
const word = t => { let n = memo.get(t); if (n == null) memo.set(t, n = norm(t)); return n; };
const picked = (map, sign) => Object.keys(map).filter(k => map[k] === sign);
const isSet = r => r[0] != null || r[1] != null;
const inside = (r, v) => (r[0] == null || v >= r[0]) && (r[1] == null || v <= r[1]);

/** 条件に合う曲だけ true を返す関数を作る。 */
export function matcher(filter) {
  const f = full(filter), tests = [];
  /** 「含む」のどれか（all なら全部）に当たり、「除く」のどれにも当たらない */
  const tri = (map, has, all = false) => {
    const yes = picked(map, 1), no = picked(map, -1);
    if (yes.length) tests.push(all ? s => yes.every(x => has(s, x)) : s => yes.some(x => has(s, x)));
    if (no.length) tests.push(s => !no.some(x => has(s, x)));
  };
  const range = (name, get) => isSet(f[name]) && tests.push(s => { const v = get(s); return v == null ? f.unknown : inside(f[name], v); });
  const part = list => (s, x) => list(s).some(v => word(v).includes(word(x)));

  const inAny = new Set(store.playlists.flatMap(p => p.songs));
  const members = new Map(store.playlists.map(p => [String(p.id), new Set(p.songs)]));
  tri(f.flags, (s, x) => x === "playlist" ? inAny.has(s) : !!FLAGS[x]?.[1](s), true);
  tri(f.games, (s, x) => s.games.includes(x), f.gameAll);
  tri(f.genres, part(s => s.genres));
  tri(f.labels, part(s => s.labels));
  tri(f.artists, (s, x) => (s.who ??= norm(s.artist)).includes(word(x)));
  tri(f.words, (s, x) => (s.name ??= norm(s.title)).includes(word(x)));
  tri(f.playlists, (s, x) => !!members.get(x)?.has(s));
  range("gameCount", s => s.games.length);
  range("plays", s => s.plays || 0);
  range("year", s => s.release ? +s.release.slice(0, 4) : null);
  range("bpm", s => s.bpm);
  range("length", s => s.duration);
  range("views", s => s.views == null ? null : s.views / 1e4);
  if (f.within) {
    const since = new Date(Date.now() - f.within * DAY).toISOString().slice(0, 10);
    tests.push(s => s.release ? s.release >= since : f.unknown);
  }
  if (f.rest) {
    const until = (Date.now() - f.rest * DAY) / 1000;
    tests.push(s => !s.lastPlayed || s.lastPlayed <= until);
  }
  if (isSet(f.level) || f.levelGame || f.levelDiff) tests.push(s => {
    const games = s.charts ? Object.entries(s.charts).filter(([g]) => !f.levelGame || g === f.levelGame) : [];
    if (!games.length) return f.unknown;
    return games.some(([, c]) => Object.entries(c).some(([d, v]) => (!f.levelDiff || d.split(" ").pop() === f.levelDiff) && inside(f.level, +v)));
  });
  return s => tests.every(t => t(s));
}

/** 聴いた曲を選ぶ条件か（ショートの「聴いた曲は流さない」と矛盾するので、こちらを優先する） */
export const wantsHeard = filter => { const f = full(filter); return f.flags.heard === 1 || f.plays[0] > 0 || f.rest > 0; };

/** 今の条件を、1つずつ外せる形で並べる: [{text, without}] */
export function conditions(filter) {
  const f = full(filter), out = [];
  const add = (text, change) => out.push({ text, without: { ...f, ...change } });
  const tri = (name, label, show = x => x) => {
    for (const [x, v] of Object.entries(f[name])) {
      const { [x]: _, ...rest } = f[name];
      add((v < 0 ? "除く: " : "") + label + show(x), { [name]: rest });
    }
  };
  tri("flags", "", x => FLAGS[x]?.[0] ?? x);
  tri("games", "");
  tri("genres", "ジャンル ");
  tri("labels", "レーベル ");
  tri("artists", "アーティスト ");
  tri("words", "曲名 ");
  tri("playlists", "", x => store.playlist(+x)?.name ?? "消したプレイリスト");
  for (const [name, [label, unit]] of Object.entries(RANGES)) {
    if (name === "level" || !isSet(f[name])) continue;
    const show = v => v == null ? "" : name === "length" ? fmt(v) : v;
    add(`${label} ${show(f[name][0])}〜${show(f[name][1])}${unit}`, { [name]: [null, null] });
  }
  if (isSet(f.level) || f.levelGame || f.levelDiff) {
    add(["譜面", f.levelGame, f.levelDiff, isSet(f.level) && `${f.level[0] ?? ""}〜${f.level[1] ?? ""}`].filter(Boolean).join(" "), { level: [null, null], levelGame: "", levelDiff: "" });
  }
  if (f.within) add(`発売 ${WITHIN.find(w => w[0] === f.within)?.[1]}`, { within: 0 });
  if (f.rest) add(REST.find(r => r[0] === f.rest)?.[1], { rest: 0 });
  return out;
}

// ---- 部品 ----

const step = v => v === 1 ? -1 : v === -1 ? 0 : 1;   // 含む → 除く → 指定なし
export const TRI_HINT = "押すたびに「含む」→「除く」→「指定なし」と変わります";

/** 押すたびに 含む → 除く → 指定なし と変わるボタンの並び。items: [[値, 表示]] */
export function triChips(items, map, onchange) {
  return h("div.chips", { title: TRI_HINT }, items.map(([x, text]) => {
    const v = map[x] || 0;
    return h("button" + (v === 1 ? ".on" : v === -1 ? ".off" : ""), {
      "aria-label": text + (v === 1 ? "（含む）" : v === -1 ? "（除く）" : ""),
      onclick: () => {
        const { [x]: _, ...next } = map;
        if (step(v)) next[x] = step(v);
        onchange(next);
      },
    }, text);
  }));
}

/** 分:秒（1:30）か分（1.5）を秒にする。読めなければ null。 */
function readLength(text) {
  const m = text.trim().match(/^(\d+):([0-5]?\d)$/);
  if (m) return +m[1] * 60 + +m[2];
  return text.trim() && Number.isFinite(+text) && +text >= 0 ? +text * 60 : null;
}

// ---- 保存した条件 ----

/** 名前を聞いて、条件を設定の key に保存する。同じ名前は上書き。保存したら true。 */
export async function savePreset(key, value) {
  const filter = structuredClone(value);   // 名前を入れている間に変わらないように
  const name = await askText("条件を保存", "", "保存");
  if (!name) return false;
  store.set(key, [...store.settings[key].filter(p => p.name !== name), { name, filter }]);
  return true;
}

/** 保存した条件の札（消すボタンつき）。押すと apply(条件)。消したら redraw()。 */
export const presetItems = (key, apply, redraw) => store.settings[key].map(p => h("span", null,
  h("button", { onclick: () => apply(structuredClone(p.filter)) }, p.name),
  iconButton("close", `「${p.name}」を消す`, async () => {
    if (await confirmDialog("保存した条件を消す", `「${p.name}」を消します。`, "消す")) store.set(key, store.settings[key].filter(x => x.name !== p.name));
    redraw();
  })));

// ---- 小窓 ----

const top = (values, limit = Infinity) => {   // 多い順に [名前, 曲数]
  const c = new Map();
  for (const v of values) c.set(v, (c.get(v) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).slice(0, limit);
};

/**
 * くわしい絞り込みの小窓を開く。変えるたびに onchange(条件) を呼ぶ。閉じたら終わる Promise を返す。
 * total(条件) は合う曲数。skip は出さない項目（ショートは機種を別に選ぶ）。
 */
export function openFilter(value, { onchange, total, skip = [] }) {
  let f = full(value), timer;
  const body = h("div.filter-body"), result = h("button.primary"), clear = h("button", { onclick: () => { f = full(); draw(); changed(); } }, "すべて外す");
  const counted = () => {
    const n = conditions(f).length;
    clear.disabled = !n;
    result.textContent = `${count(total(f))}曲を見る`;
  };
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => { onchange(f); counted(); }, 200); };
  const set = change => { f = { ...f, ...change }; changed(); };

  const section = (title, note, ...children) => h("section", null, h("h3", null, title, note && h("small", null, note)), ...children);
  const tri = (name, items) => {   // 自分だけを描き直す
    const box = h("div");
    const show = () => fill(box, triChips(items, f[name], next => { set({ [name]: next }); show(); }));
    show();
    return box;
  };
  const range = (name, props = {}) => {
    const [label, unit] = RANGES[name];
    const read = name === "length" ? readLength : t => t.trim() === "" || !Number.isFinite(+t) ? null : +t;
    const input = i => h("input", { type: "text", inputMode: "decimal", value: f[name][i] == null ? "" : name === "length" ? fmt(f[name][i]) : String(f[name][i]),
      placeholder: props.hint?.[i] ?? "", "aria-label": `${label}の${i ? "上限" : "下限"}`,
      oninput: e => { const r = f[name].slice(); r[i] = read(e.target.value); set({ [name]: r }); } });
    return h("div.range", null, h("span", null, label), input(0), "〜", input(1), unit && h("small", null, unit));
  };
  const select = (name, label, options, read = v => v) => h("label.range", null, h("span", null, label),
    h("select", { onchange: e => set({ [name]: read(e.target.value) }) }, options.map(([v, text]) => h("option", { value: String(v), selected: v === f[name] }, text))));
  const check = (name, text) => h("label.check", null, h("input", { type: "checkbox", checked: f[name], onchange: e => set({ [name]: e.target.checked }) }), text);
  /** 言葉を入れて「含む」「除く」に足す欄。候補から選んでも、一部だけ書いてもよい。 */
  const words = (name, label, candidates) => {
    const chips = h("div"), list = candidates && h("datalist", { id: `f-${name}` }, candidates.map(([v, n]) => h("option", { value: v }, `${count(n)}曲`)));
    const input = h("input", { type: "text", "aria-label": label, placeholder: candidates ? "候補から選ぶか、一部を入力" : "一部を入力" });
    if (list) input.setAttribute("list", list.id);
    const show = () => fill(chips, Object.keys(f[name]).length > 0 && triChips(Object.keys(f[name]).map(x => [x, x]), f[name], next => { set({ [name]: next }); show(); }));
    const add = v => {
      const text = input.value.trim();
      if (!text) return input.focus();
      input.value = "";
      set({ [name]: { ...f[name], [text]: v } });
      show();
    };
    input.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); add(1); } };
    show();
    return h("div.words", null, h("div.range", null, h("span", null, label), input, h("button", { onclick: () => add(1) }, "含む"), h("button", { onclick: () => add(-1) }, "除く")), list, chips);
  };

  const presets = () => section("保存した条件", "曲・プレイリスト・ショートで共通", h("div.chips.presets", null,
    presetItems("presets", v => { f = full(v); draw(); changed(); }, () => draw()),
    h("button", { onclick: async () => { if (await savePreset("presets", f)) draw(); } }, "＋ いまの条件を保存")));

  function draw() {
    const at = body.scrollTop;
    fill(body, presets(),
      section("状態", "2回押すと除く", tri("flags", Object.entries(FLAGS).map(([k, [text]]) => [k, text]))),
      !skip.includes("games") && section("機種", "2回押すと除く", tri("games", store.games.map(g => [g.name, g.name])), check("gameAll", "選んだ機種すべてに入っている曲だけ")),
      store.playlists.length > 0 && section("プレイリスト", "2回押すと除く", tri("playlists", store.playlists.map(p => [String(p.id), p.name]))),
      section("言葉", null,
        words("words", "曲名"), words("artists", "アーティスト"),
        words("genres", "ジャンル", top(store.songs.flatMap(s => s.genres.filter(Boolean)), 800)),
        words("labels", "同人レーベル", store.labels.map(l => [l.name, l.count]))),
      section("曲", null, range("gameCount"), range("bpm", { hint: ["150", "200"] }), range("length", { hint: ["1:30", "3:00"] }), range("year", { hint: ["2020", "2026"] }),
        select("within", "発売してから", WITHIN, Number)),
      section("譜面", "CHUNITHM・maimai・オンゲキだけ", select("levelGame", "機種", [["", "すべて"], ...store.chartGames.map(g => [g, g])]),
        select("levelDiff", "難易度", [["", "すべて"], ...DIFFS.map(d => [d, d])]), range("level", { hint: ["13.0", "14.9"] })),
      section("再生", null, range("views"), range("plays"), select("rest", "最後に聴いた日", REST, Number)),
      section("分からない曲", null, check("unknown", "BPM・長さ・発売日・譜面・再生回数が分からない曲も含める"),
        h("small", null, "BPM は CHUNITHM など一部の曲だけ、長さと再生回数は一度再生した曲だけ分かります。")));
    body.scrollTop = at;
    counted();
  }
  return dialog("くわしく絞り込む", close => {
    result.onclick = () => close();
    draw();
    return h("div.filter-dialog", null, body, h("footer", null, clear, result));
  }, "wide").then(() => { clearTimeout(timer); onchange(f); });
}

/** 今の条件の札。押すと、その条件だけ外す。 */
export const tokens = (filter, onchange) => conditions(filter).map(c =>
  h("button.token", { title: "この条件を外す", onclick: () => onchange(c.without) }, h("span", null, c.text), iconClose()));
const iconClose = () => h("i.x", { "aria-hidden": "true" }, "×");
