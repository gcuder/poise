// Small helpers every view uses. Text from the repository only ever becomes
// text nodes and checked attributes, never HTML.

const SVG = new Set(["svg", "path", "circle", "g", "text", "title", "line", "marker", "defs"]);

export function el(name, props = {}, ...children) {
  const svg = SVG.has(name);
  const node = svg ? document.createElementNS("http://www.w3.org/2000/svg", name) : document.createElement(name);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.setAttribute("class", value);
    else if (key === "data") Object.assign(node.dataset, value);
    else if (key === "css") for (const [name, set] of Object.entries(value)) node.style.setProperty(name, set);
    else if (key in node && !svg && key !== "list") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(9).filter((child) => child !== null && child !== undefined && child !== false && child !== ""));
  return node;
}

const PATHS = {
  overview: "M3 12h5M16 12h5M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
  docs: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  specs: "M5 4h14v16H5zM8.5 9l1.3 1.3L12 8M14 9.3h2.5M8.5 15l1.3 1.3L12 14M14 15.3h2.5",
  decisions: "M12 21V11M12 11L6 4M12 11l6-7M6 4v4M6 4h4M18 4v4M18 4h-4",
  plans: "M4 6l1.5 1.5L8 5M4 12.5L5.500 14 8 11.500M4 19l1.500 1.500L8 18M12 6.500h8M12 13h8M12 19.500h8",
  quality: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l4 4",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6L6 18",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  back: "M14 6l-6 6 6 6",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  out: "M8 6h10v10M18 6L6 18",
};
export const icon = (name) => el("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }, el("path", { d: PATHS[name] }));

export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
export const counted = (n, one, many = `${one}s`) => `${WORDS[n] ?? n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export function date(value) {
  const day = new Date(value);
  return Number.isNaN(day.getTime()) ? String(value ?? "") : day.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
/** "5 minutes ago" for what is recent, a date for the rest. */
export function when(value, now = Date.now()) {
  const minutes = Math.round((now - new Date(value).getTime()) / 60000);
  if (Number.isNaN(minutes)) return String(value ?? "");
  if (minutes < 0 || minutes >= 14 * 1440) return date(value);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  if (minutes < 1440) return `${plural(Math.round(minutes / 60), "hour")} ago`;
  return Math.round(minutes / 1440) === 1 ? "yesterday" : `${plural(Math.round(minutes / 1440), "day")} ago`;
}
export const time = (value) => el("time", { dateTime: value, title: date(value) }, when(value));

/** `human:mara@example.com` → "mara@example.com", `process:nightly` → "nightly (automatic)", `claude-code/2.1` → "claude-code". */
export function actor(by) {
  if (by.startsWith("human:")) return by.slice(6);
  if (by.startsWith("process:")) return `${by.slice(8)} (automatic)`;
  return by.split("/")[0] || "unknown";
}

let fading;
export function toast(text) {
  const node = document.getElementById("toast");
  node.textContent = text;
  node.classList.add("on");
  clearTimeout(fading);
  fading = setTimeout(() => node.classList.remove("on"), 3200);
}
export async function copy(text, said) {
  try { await navigator.clipboard.writeText(text); toast(said); } catch { toast("The browser did not allow copying."); }
}
export const copier = (label, text, said) => el("button", { type: "button", class: "button quiet", onclick: () => copy(text(), said) }, icon("copy"), label);

/** Headings of the page, as a list that follows the reader. */
export function contents(items, label = "On this page") {
  return items.length > 1 && el("nav", { class: "contents", "aria-label": label }, el("h2", {}, label),
    items.map(({ id, text, level = 2, count }) => el("a", { href: `#${id}`, class: `level${level}`, data: { to: id },
      onclick: (event) => { event.preventDefault(); reveal(id); } }, el("span", {}, text), count > 0 && el("span", { class: "count" }, String(count)))));
}
export function reveal(id) {
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(id)?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
}
/** Marks the entry whose section is at the top of the view. */
export function follow(main) {
  const links = [...main.querySelectorAll(".contents a")];
  if (!links.length) return;
  const edge = main.getBoundingClientRect().top + 90;
  let current = links[0];
  for (const link of links) {
    const target = document.getElementById(link.dataset.to);
    if (target && target.getBoundingClientRect().top <= edge) current = link;
  }
  for (const link of links) link.toggleAttribute("aria-current", link === current);
}
