// The shell: what is loaded, which page shows, and staying up to date.

import { el, follow, icon } from "./dom.js";
import { get, loadSheets } from "./api.js";
import { concepts, docFindings, findings, grouped, href, nameOf, standing } from "./model.js";
import { openPalette } from "./palette.js";
import { overview } from "./views/overview.js";
import { docs, read } from "./views/docs.js";
import { plan, plans } from "./views/plans.js";
import { quality } from "./views/quality.js";
import { settings, unsaved } from "./views/settings.js";

const PAGES = [["", "Overview", "overview"], ["docs", "Docs", "docs"], ["plans", "Plans", "plans"], ["quality", "Quality", "quality"], ["settings", "Settings", "settings"]];
const at = (id) => document.getElementById(id);
const store = { repo: null, quality: null, problem: "", checking: false, checked: 0, lost: false, refresh, check };
let shown = "", asked = null, folded = new Set(JSON.parse(localStorage.getItem("poise-folded") ?? "[]"));

// ── loading ─────────────────────────────────────────────────────────────────

async function refresh() {
  store.repo = await get("/api/repository");
  render({ keep: true });
  check().catch(() => {}); // takes longer than the rest; a lost server is noticed by watch()
}
let running = null;
async function check() {
  // Files may change while the checks run: then they run once more, never twice at a time.
  if (running) { store.checking = "again"; return running; }
  running = checks();
  try { await running; } finally { running = null; }
}
async function checks() {
  store.checking = true;
  try {
    store.quality = await get("/api/quality");
    store.problem = "";
    store.checked = Date.now();
  } catch (error) {
    if (!error.status) throw error;
    store.problem = error.message;
  }
  const again = store.checking === "again";
  store.checking = false;
  render({ keep: true });
  if (again) await checks();
}
// An agent that submits a plan has it shown here instead of in a new tab, unless
// that would take the person away from something unfinished.
function free() {
  const { page, rest } = route(), open = page === "plans" && rest[1] === "review" && store.repo.plans.find((item) => item.slug === rest[0]);
  return !unsaved() && !document.querySelector("dialog[open]") && !(open && standing(open).key === "waiting");
}
async function watch() {
  for (;;) {
    await new Promise((done) => setTimeout(done, 1500));
    if (document.hidden) continue;
    try {
      const { stamp, show } = await get(`/api/stamp${free() ? "?free=1" : ""}`);
      if (store.lost) { store.lost = false; render({ keep: true }); }
      if (stamp !== store.repo.stamp) await refresh();
      if (asked !== null && show && show.at !== asked && free()) location.hash = `#/plans/${encodeURIComponent(show.slug)}/review`;
      asked = show?.at ?? "";
    } catch (error) {
      if (error.status === 403) return broken(error);
      if (!error.status && !store.lost) { store.lost = true; render({ keep: true }); }
    }
  }
}

// ── which page ──────────────────────────────────────────────────────────────

function route() {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const [page = "", ...rest] = path.split("/").map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  return { page, rest, query: new URLSearchParams(query) };
}
function view({ page, rest, query }) {
  const context = { ...store, query };
  if (page === "docs") return docs(context);
  if (page === "read") return read(context, rest.join("/"));
  if (page === "plans") return rest.length ? plan(context, rest[0], rest[1] === "review") : plans(context);
  if (page === "quality") return quality(context);
  if (page === "settings") return settings(context);
  return overview(context);
}

/** `keep`: the data changed, the page did not. The reader's place and input stay. */
function render({ keep = false } = {}) {
  const where = route(), key = location.hash.split("?")[0], main = at("main");
  drawSide(where);
  drawBar();
  const same = keep && key === shown;
  // A review keeps itself up to date, and a form is the person's until they save it.
  if (same && main.firstElementChild?.dataset.live !== undefined) return;
  const top = main.scrollTop, focus = same && document.activeElement?.id;
  const { title, node } = view(where);
  document.title = title ? `${title} · ${store.repo.config.repo_name}` : store.repo.config.repo_name;
  main.replaceChildren(node);
  main.scrollTop = same ? top : 0;
  if (focus) at(focus)?.focus({ preventScroll: true });
  if (!same && where.query.get("at")) requestAnimationFrame(() => at(where.query.get("at"))?.scrollIntoView({ block: "start" }));
  if (!same && shown) main.focus({ preventScroll: true });
  shown = key;
  follow(main);
}

// ── around the page ─────────────────────────────────────────────────────────

function drawBar() {
  at("bar").replaceChildren(
    el("button", { type: "button", class: "tool", "aria-label": "Menu", "aria-expanded": String(document.body.classList.contains("menu")), onclick: () => { document.body.classList.toggle("menu"); drawBar(); } }, icon("menu")),
    el("a", { href: "#/", class: "repo" }, mark(), store.repo.config.repo_name),
    el("button", { type: "button", class: "tool", "aria-label": "Search", onclick: () => openPalette(store.repo) }, icon("search")));
}
const mark = () => el("img", { src: "mark.svg", alt: "", width: 22, height: 22 });

function drawSide({ page, rest }) {
  const side = at("side"), top = side.scrollTop, { repo } = store, key = /mac|iphone|ipad/i.test(navigator.platform) ? "⌘K" : "Ctrl K";
  const counts = { plans: repo.plans.filter((item) => standing(item).yours).length, quality: findings(store.quality).length + docFindings(store.quality).length };
  const here = page === "read" ? rest.join("/") : "", current = page === "read" ? null : page;
  const list = grouped(concepts(repo).filter((doc) => doc.type !== "Exec Plan"));
  side.replaceChildren(
    el("a", { href: "#/", class: "repo" }, mark(), el("span", {}, repo.config.repo_name)),
    el("button", { type: "button", class: "seek", onclick: () => openPalette(repo) }, icon("search"), el("span", {}, "Search"), el("kbd", {}, key)),
    el("ul", { class: "pages" }, PAGES.map(([path, name, sign]) => el("li", {}, el("a", { href: `#/${path}`, "aria-current": path === current && "page" }, icon(sign), el("span", {}, name),
      counts[path] > 0 && el("span", { class: `count${path === "plans" ? " yours" : ""}`, title: path === "plans" ? "Waiting for you" : "Findings" }, String(counts[path])),
      path === "settings" && unsaved() && el("span", { class: "dot", role: "img", "aria-label": "Unsaved changes", title: "Unsaved changes" }))))),
    el("div", { class: "library" }, list.map((group) => el("details", { open: !folded.has(group.name), ontoggle: (event) => fold(group.name, !event.target.open) },
      el("summary", {}, group.name), el("ul", {}, group.docs.map((doc) => el("li", {}, el("a", { href: href(repo, doc.path), "aria-current": doc.path === here && "page", title: doc.description },
        el("span", {}, nameOf(doc)), doc.stale && el("i", { class: "due", role: "img", "aria-label": "Past its review date", title: "Past its review date" })))))))),
    el("footer", {}, repo.config.poise_version && `Poise ${repo.config.poise_version}`, repo.view_only && el("span", { title: "An agent started this dashboard. Run poise-dashboard yourself to decide and to change settings." }, "View only")));
  side.scrollTop = top;
  document.querySelector("#lost")?.remove();
  if (store.lost) document.body.append(el("div", { id: "lost", role: "alert" }, "The dashboard has stopped, so this page no longer updates. Start it again in your terminal."));
}
function fold(name, closed) {
  if (closed) folded.add(name); else folded.delete(name);
  localStorage.setItem("poise-folded", JSON.stringify([...folded]));
}

function broken(error) {
  document.body.replaceChildren(el("div", { class: "broken" }, el("h1", {}, "This dashboard cannot be opened"),
    el("p", {}, error.status === 403 ? "The link belongs to a dashboard that is no longer running. Use the newest link from your terminal, or start one with poise-dashboard." : error.message)));
}

// ── events ──────────────────────────────────────────────────────────────────

addEventListener("hashchange", () => { document.body.classList.remove("menu"); if (store.repo) render(); });
addEventListener("poise:redraw", () => store.repo && drawSide(route()));
addEventListener("keydown", (event) => {
  if (!store.repo) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
  if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) { event.preventDefault(); openPalette(store.repo); }
  if (event.key === "Escape") { document.body.classList.remove("menu"); drawBar(); }
});
addEventListener("beforeunload", (event) => { if (unsaved()) event.preventDefault(); });
at("main").addEventListener("scroll", () => follow(at("main")), { passive: true });
at("main").addEventListener("click", () => { if (document.body.classList.contains("menu")) { document.body.classList.remove("menu"); drawBar(); } });
document.querySelector(".skip").addEventListener("click", (event) => { event.preventDefault(); at("main").focus(); });

loadSheets().then(refresh).then(watch, broken);
