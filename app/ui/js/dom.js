// 画面づくりの小さな道具。文字は必ずテキストとして入れる（HTML として解釈させない）。
export const $ = id => document.getElementById(id);

export const MAC = navigator.userAgent.includes("Mac");
export const MOD = MAC ? "⌘" : "Ctrl+";   // 画面に出す修飾キーの名前

/** h("button.icon", { onclick }, "文字", 子要素…) */
export function h(spec, props, ...children) {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className += " " + v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on") || k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  return fill(el, ...children);
}

/** 中身を入れ替える。null・undefined・false は無視するので、条件つきの部品をそのまま渡せる。 */
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter(c => c != null && c !== false));
  return el;
}

const PATHS = {
  shorts: "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM10.5 9v6l4.5-3-4.5-3Z",
  library: "M4 6h16M4 12h16M4 18h10",
  album: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  heart: "M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.500 15.400 12 20 12 20Z",
  history: "M4 12a8 8 0 1 0 2.600-5.900L4 8.500M4 4v4.500h4.500M12 8v4.500l3 1.800",
  list: "M4 6h12M4 11h12M4 16h7M17 13v7M13.500 16.500h7",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM9 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  more: "M12 5.500v.01M12 12v.01M12 18.500v.01",
  up: "M6 14.500l6-6 6 6",
  down: "M6 9.500l6 6 6-6",
  back: "M14.500 6l-6 6 6 6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4",
  shuffle: "M4 7h3c5 0 5 10 10 10h3M4 17h3c1.800 0 2.900-1.200 3.800-2.800M13.200 9.800C14.100 8.200 15.200 7 17 7h3M17.500 4.500 20 7l-2.500 2.500M17.500 14.500 20 17l-2.500 2.500",
  repeat: "M5 12V9.500A2.500 2.500 0 0 1 7.500 7H19M16.500 4.500 19 7l-2.500 2.500M19 12v2.500a2.500 2.500 0 0 1-2.500 2.500H5M7.500 19.500 5 17l2.500-2.500",
  queue: "M4 6h16M4 11h16M4 16h8M16 14.500v5l4-2.500-4-2.500Z",
  volume: "M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4ZM15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a7.800 7.800 0 0 1 0 11",
  muted: "M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4ZM16 9.500l5 5M21 9.500l-5 5",
  peak: "M3 18c3 0 4-3 5-6s2-7 4-7 2.500 4 3.500 7 2 6 5.500 6",
  flag: "M6 21V4M6 5h11l-2.500 3.800L17 12.500H6",
  full: "M4 12h16M4 8v8M20 8v8M8.500 12v0",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.500M12 7.500v.01",
  filter: "M4 6h16M7 12h10M10 18h4",
  trash: "M5 7h14M9.500 7V4.500h5V7M7 7l.8 12.500h8.400L17 7",
  edit: "M5 19h3.500L19 8.500 15.500 5 5 15.500V19Z",
  export: "M12 15V4M8 8l4-4 4 4M5 14v5.500h14V14",
  import: "M12 4v11M8 11l4 4 4-4M5 14v5.500h14V14",
  grip: "M9 6v.01M15 6v.01M9 12v.01M15 12v.01M9 18v.01M15 18v.01",
  check: "M5 12.500l4.500 4.500L19 7.500",
  external: "M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9",
};
const FILLED = { // 塗りのアイコン
  play: "M7.500 4.800v14.400a.8.8 0 0 0 1.220.680l11.500-7.200a.8.8 0 0 0 0-1.360L8.720 4.120a.8.8 0 0 0-1.220.680Z",
  pause: "M7 4.500h3.200v15H7zM13.800 4.500H17v15h-3.200z",
  next: "M5 5.200v13.600a.7.7 0 0 0 1.080.590L15.500 13v6H18V5h-2.500v6L6.080 4.610A.7.7 0 0 0 5 5.200Z",
  prev: "M19 5.200v13.600a.7.7 0 0 1-1.080.590L8.500 13v6H6V5h2.500v6l9.420-6.390A.7.7 0 0 1 19 5.200Z",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", FILLED[name] ? "i fill" : `i i-${name}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", FILLED[name] || PATHS[name]);
  svg.append(path);
  return svg;
}

/** 絵だけのボタン。title が読み上げ用の名前も兼ねる。 */
export const iconButton = (name, title, onclick, cls = "") =>
  h("button.icon" + (cls && "." + cls), { title, "aria-label": title, onclick }, icon(name));

export const fmt = s => {
  s = Math.max(0, Math.floor(s || 0));
  const m = Math.floor(s / 60);
  return (m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}` : m) + ":" + String(s % 60).padStart(2, "0");
};
export const count = n => n.toLocaleString("ja-JP");

export function toast(text, { error, action } = {}) {
  const el = h("div.toast" + (error ? ".error" : ""), { role: "status" }, h("span", null, text));
  const close = () => { el.classList.add("leave"); setTimeout(() => el.remove(), 200); };
  if (action) el.append(h("button.text", { onclick: () => { close(); action.run(); } }, action.label));
  $("toasts").append(el);
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(close, error || action ? 6000 : 2800);
}

/** 画面の中央に出す小窓。build(close) が中身を返す。閉じたときの値を Promise で返す。 */
export function dialog(title, build, cls = "") {
  return new Promise(resolve => {
    const el = h("dialog" + (cls && "." + cls));
    const close = value => { el.close(); el.remove(); resolve(value); };
    el.append(h("header", null, h("h2", null, title), iconButton("close", "閉じる", () => close())), build(close));
    el.addEventListener("cancel", e => { e.preventDefault(); close(); });
    el.addEventListener("pointerdown", e => e.target === el && close());
    document.body.append(el);
    el.showModal();
    el.querySelector("[autofocus]")?.focus();
  });
}

export const askText = (title, value, ok) => dialog(title, close => {
  const input = h("input", { type: "text", value, maxlength: "100", autofocus: true, "aria-label": title });
  setTimeout(() => input.select());
  return h("form", { onsubmit: e => { e.preventDefault(); input.value.trim() && close(input.value.trim()); } },
    input, h("footer", null, h("button", { type: "button", onclick: () => close() }, "やめる"), h("button.primary", null, ok)));
});

export const confirmDialog = (title, text, ok) => dialog(title, close => h("div", null, h("p", null, text),
  h("footer", null, h("button", { onclick: () => close(false) }, "やめる"),
    h("button.danger", { autofocus: true, onclick: () => close(true) }, ok))));

/** 右クリックや ⋯ のメニュー。items: {label, icon, run, danger} か null（区切り線） */
export function menu(x, y, items) {
  document.querySelector(".menu")?.remove();
  const el = h("div.menu", { role: "menu" }, items.filter(i => i !== false).map(i => i
    ? h("button" + (i.danger ? ".danger" : ""), { role: "menuitem", onclick: () => { close(); i.run(); } }, icon(i.icon), i.label)
    : h("hr")));
  const opener = document.activeElement;
  const close = () => {
    el.remove();
    removeEventListener("pointerdown", outside, true);
    removeEventListener("keydown", key, true);
    removeEventListener("blur", close);
    opener?.focus?.({ preventScroll: true });
  };
  const outside = e => el.contains(e.target) || close();
  const key = e => {
    const list = [...el.querySelectorAll("button")], at = list.indexOf(document.activeElement);
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") list[(at + 1) % list.length].focus();
    else if (e.key === "ArrowUp") list[(at + list.length - (at < 0 ? 0 : 1)) % list.length].focus();
    else if (e.key !== "Enter" && e.key !== " " && e.key !== "Tab") return;
    e.stopPropagation();
    if (e.key !== "Enter" && e.key !== " ") e.preventDefault();
  };
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  el.querySelector("button").focus({ preventScroll: true });
  addEventListener("pointerdown", outside, true);
  addEventListener("keydown", key, true);
  addEventListener("blur", close);
}

export const menuAt = (button, items) => {
  const r = button.getBoundingClientRect();
  menu(r.left, r.bottom + 4, items);
};
