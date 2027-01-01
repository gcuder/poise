// The shell: what is loaded, which page shows, and staying up to date.

import { el, follow, icon } from "./dom.js";
import { get, here, loadSheets } from "./api.js";
import { branchOf, docFindings, findings, standing, toCheck, waiting, worktreesOf, yours } from "./model.js";
import { openPalette } from "./palette.js";
import { overview } from "./views/overview.js";
import { library } from "./views/docs.js";
import { plan, plans } from "./views/plans.js";
import { adding, pageOf, projects } from "./views/projects.js";
import { quality } from "./views/quality.js";
import { settings, unsaved } from "./views/settings.js";

const PAGES = [["", "Overview", "overview"], ["specs", "Specs", "specs"], ["decisions", "Decisions", "decisions"], ["plans", "Plans", "plans"], ["docs", "Docs", "docs"], ["quality", "Quality", "quality"], ["settings", "Settings", "settings"]];
const at = (id) => document.getElementById(id);
const store = { projects: [], view_only: false, repo: null, quality: null, problem: "", checking: false, checked: 0, lost: "", refresh, check, look };
let shown = "";
const tops = {}; // how far each list was scrolled

// ── loading ─────────────────────────────────────────────────────────────────

async function refresh() {
  store.repo = await get("api/repository");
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
    store.quality = await get("api/quality");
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
  const { page, rest } = route(), open = page === "plans" && rest[1] === "review" && store.repo?.plans.find((item) => item.slug === rest[0]);
  return !unsaved() && !adding() && !document.querySelector("dialog[open]") && !(open && standing(open).key === "waiting");
}
/** What changed in any project. The page of a worktree also follows its own files. */
async function look() {
  const { projects, show, view_only } = await get(`/api/projects${free() ? "?free=1" : ""}`);
  const news = JSON.stringify(projects) !== JSON.stringify(store.projects), mine = projects.flatMap((project) => project.checkouts).find((item) => item.id === here);
  Object.assign(store, { projects, view_only });
  lost(here && !mine?.harness ? "removed" : "");
  if (!here) { if (news) render({ keep: true }); } else if (mine?.harness && mine.stamp !== store.repo.stamp) await refresh(); else if (news) others();
  // The request is remembered by the tab: one that comes while it opens another project is not missed.
  const asked = sessionStorage.getItem("poise-asked"), to = show && `#/plans/${encodeURIComponent(show.slug)}/review`;
  sessionStorage.setItem("poise-asked", show?.at ?? "");
  if (asked === null || !show || show.at === asked || !free()) return;
  if (show.id === here) location.hash = to; else location.assign(`/p/${show.id}/${to}`);
}
/** Something changed in another worktree or project. */
function others() {
  const { page, rest } = route();
  if (!page || (page === "plans" && !rest.length)) render({ keep: true }); else drawSide(route());
}
function lost(why) {
  if (store.lost === why) return;
  store.lost = why;
  render({ keep: true });
}
async function watch() {
  for (;;) {
    const behind = store.projects.some((project) => project.checkouts.some((item) => item.behind)); // being read again right now
    await new Promise((done) => setTimeout(done, behind ? 400 : 1500));
    if (document.hidden) continue;
    try {
      await look();
    } catch (error) {
      if (error.status === 403) return broken(error);
      if (!error.status) lost("stopped");
    }
  }
}
async function start() {
  const first = get(`/api/projects${here ? "" : "?wait=1"}`).then(({ projects, view_only }) => Object.assign(store, { projects, view_only }));
  if (!here) { await first; return render(); }
  await Promise.all([first, refresh()]);
  others();
}

// ── which page ──────────────────────────────────────────────────────────────

function route() {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const [page = "", ...rest] = path.split("/").map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  return { page, rest, query: new URLSearchParams(query) };
}
function view({ page, rest, query }) {
  const context = { ...store, query };
  if (["specs", "decisions", "docs"].includes(page)) return library(page, context, rest.join("/"));
  if (page === "plans") return rest.length ? plan(context, rest[0], rest[1] === "review") : plans(context);
  if (page === "quality") return quality(context);
  if (page === "settings") return settings(context);
  return overview(context);
}

/** `keep`: the data changed, the page did not. The reader's place and input stay. */
function render({ keep = false } = {}) {
  const where = route(), key = location.hash.split("?")[0], main = at("main");
  document.body.classList.toggle("home", !here);
  if (here) drawSide(where);
  drawLost();
  drawBar();
  const same = keep && key === shown;
  // A review keeps itself up to date, and a form is the person's until they save it.
  if (same && main.firstElementChild?.dataset.live !== undefined) return;
  const top = main.scrollTop, doc = at("doc")?.scrollTop ?? 0, focus = same && document.activeElement?.id, row = document.activeElement?.closest(".list li") && shown.split("/")[1] === where.page;
  const before = main.querySelector(".list");
  if (before?.offsetParent) tops[shown.split("/")[1]] = Math.max(before.scrollTop, main.scrollTop); // on a phone the page scrolls, not the list
  const { title, node } = here ? view(where) : projects(store);
  document.title = [title, here ? store.repo.config.repo_name : "Poise"].filter(Boolean).join(" · ");
  main.replaceChildren(node);
  const list = main.querySelector(".list"), from = shown.split("/")[1] === where.page ? tops[where.page] ?? 0 : 0;
  main.scrollTop = same ? top : list?.offsetParent && !where.rest.length ? from : 0;
  if (list) { list.scrollTop = from; if (same) at("doc").scrollTop = doc; else list.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }
  if (focus) at(focus)?.focus({ preventScroll: true });
  if (!same && where.query.get("at")) requestAnimationFrame(() => at(where.query.get("at"))?.scrollIntoView({ block: "start" }));
  if (!same && shown) {
    main.focus({ preventScroll: true });
    if (row) list?.querySelector("[aria-current]")?.focus({ preventScroll: true }); // so that Tab goes on from the row that was picked
  }
  shown = key;
  follow(main);
}

// ── around the page ─────────────────────────────────────────────────────────

function drawBar() {
  const find = el("button", { type: "button", class: "tool", "aria-label": "Search", onclick: search }, icon("search"));
  if (!here) return at("bar").replaceChildren(el("span", { class: "tool" }), el("a", { href: "/", class: "repo" }, mark(), "Projects"), find);
  at("bar").replaceChildren(
    el("button", { type: "button", class: "tool", "aria-label": "Menu", "aria-expanded": String(document.body.classList.contains("menu")), onclick: () => { document.body.classList.toggle("menu"); drawBar(); } }, icon("menu")),
    el("a", { href: "#/", class: "repo" }, mark(), store.repo.config.repo_name), find);
}
const search = () => openPalette(store.repo, store.projects);
const mark = () => el("img", { src: "/mark.svg", alt: "", width: 22, height: 22 });

function drawSide({ page }) {
  const side = at("side"), top = side.scrollTop, { repo } = store, key = /mac|iphone|ipad/i.test(navigator.platform) ? "⌘K" : "Ctrl K";
  const counts = { plans: repo.plans.filter((item) => standing(item).yours).length + waiting(store.projects, here).length, quality: findings(store.quality).length + docFindings(store.quality).length,
    ...Object.fromEntries(["specs", "decisions", "docs"].map((name) => [name, toCheck(repo, name).length])) };
  const says = { plans: "Waiting for you", quality: "Findings" }, trees = worktreesOf(store.projects, here), chosen = document.activeElement?.id;
  const elsewhere = store.projects.flatMap((project) => project.checkouts).filter((item) => !trees.includes(item)).flatMap(yours).length;
  side.replaceChildren(
    el("a", { href: "/", class: "back" }, icon("back"), el("span", {}, "All projects"), elsewhere > 0 && el("span", { class: "count yours", title: "Plans waiting for you in other projects" }, String(elsewhere))),
    el("div", { class: "place" }, el("a", { href: "#/" }, repo.config.repo_name || "This project"), trees.length > 1 ? el("select", { id: "tree", "aria-label": "Worktree", onchange: (event) => {
      const to = trees.find((item) => item.id === event.target.value);
      event.target.value = here; // right again when the person stays, because of unsaved settings
      location.assign(`${pageOf(to)}#/${page}`); // the same page, there
    } }, trees.map((item) => el("option", { value: item.id, selected: item.id === here }, `${branchOf(item)}${yours(item).length ? ` (${yours(item).length} to review)` : ""}`))) : repo.branch && el("small", {}, repo.branch)),
    el("button", { type: "button", class: "seek", onclick: search }, icon("search"), el("span", {}, "Search"), el("kbd", {}, key)),
    el("ul", { class: "pages" }, PAGES.map(([path, name, sign]) => el("li", {}, el("a", { href: `#/${path}`, "aria-current": path === page && "page" }, icon(sign), el("span", {}, name),
      counts[path] > 0 && el("span", { class: `count${path === "plans" ? " yours" : path === "quality" ? "" : " late"}`, title: says[path] ?? "To check" }, String(counts[path])),
      path === "settings" && unsaved() && el("span", { class: "dot", role: "img", "aria-label": "Unsaved changes", title: "Unsaved changes" }))))),
    el("footer", {}, repo.config.poise_version && `Poise ${repo.config.poise_version}`, repo.view_only && el("span", { title: "An agent started this dashboard. Run poise yourself to decide and to change settings." }, "View only")));
  side.scrollTop = top;
  if (chosen === "tree") at("tree")?.focus({ preventScroll: true });
}
function drawLost() {
  document.querySelector("#lost")?.remove();
  if (store.lost) document.body.append(el("div", { id: "lost", role: "alert" }, store.lost === "stopped" ? "The dashboard has stopped, so this page no longer updates. Start it again in your terminal."
    : ["This worktree is no longer there. ", el("a", { href: "/" }, "All projects")]));
}

function broken(error) {
  document.body.replaceChildren(el("div", { class: "broken" }, el("h1", {}, "This dashboard cannot be opened"),
    el("p", {}, error.status === 403 ? "The link belongs to a dashboard that is no longer running. Use the newest link from your terminal, or start one with the command poise." : error.message),
    error.status !== 403 && el("p", {}, el("a", { href: "/" }, "All projects"))));
}

// ── events ──────────────────────────────────────────────────────────────────

addEventListener("hashchange", () => { document.body.classList.remove("menu"); if (store.repo) render(); });
addEventListener("poise:redraw", () => store.repo && drawSide(route()));
addEventListener("keydown", (event) => {
  if (here && !store.repo) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
  if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) { event.preventDefault(); search(); }
  if (event.key === "Escape") { document.body.classList.remove("menu"); drawBar(); }
});
addEventListener("beforeunload", (event) => { if (unsaved()) event.preventDefault(); });
at("main").addEventListener("scroll", () => follow(at("main")), { passive: true });
at("main").addEventListener("click", () => { if (document.body.classList.contains("menu")) { document.body.classList.remove("menu"); drawBar(); } });
document.querySelector(".skip").addEventListener("click", (event) => { event.preventDefault(); at("main").focus(); });

loadSheets().then(start).then(watch, broken);
