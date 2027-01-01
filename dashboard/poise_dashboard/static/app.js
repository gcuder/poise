// The shell: what is loaded, which page shows, and staying up to date.

import { el, icon, picker } from "./dom.js";
import { get, here, loadSheets } from "./api.js";
import { branchOf, docFindings, findings, standing, toCheck, waiting, worktreesOf, yours } from "./model.js";
import { overview } from "./views/overview.js";
import { library } from "./views/docs.js";
import { nextReview, plan, plans } from "./views/plans.js";
import { pageOf, projects } from "./views/projects.js";
import { quality } from "./views/quality.js";
import { find } from "./views/search.js";
import { leaving, settings, unsaved } from "./views/settings.js";

const PAGES = [["Project", [["", "Overview", "layout-dashboard"], ["plans", "Plans", "list-checks"], ["decisions", "Decisions", "git-fork"]]],
  ["Repository", [["specs", "Specs", "clipboard-check"], ["docs", "Docs", "book-open"], ["quality", "Quality", "shield-check"]]]];
const NAMES = { "": "overview", plans: "plans", decisions: "decisions", specs: "specs", docs: "docs", quality: "quality", settings: "settings" };
const at = (id) => document.getElementById(id);
const store = { projects: [], view_only: false, repo: null, quality: null, problem: "", checking: false, checked: 0, lost: "", refresh, check, look };
let shown = "", address = "", before = { hash: "#/", name: "overview" }; // before: where the search goes back to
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
  return !unsaved() && !document.querySelector("dialog[open]") && !(open && standing(open).key === "waiting");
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
  if (page === "plans") return rest.length ? plan(context, rest[0], rest[1]) : plans(context);
  if (page === "quality") return quality(context, rest[0]);
  if (page === "settings") return settings(context, rest[0]);
  if (page === "search") return find(context, before);
  return overview(context);
}

/** `keep`: the data changed, the page did not. The reader's place and input stay. */
function render({ keep = false } = {}) {
  const where = route(), key = location.hash.split("?")[0], main = at("main"), was = shown.split("/")[1] ?? "";
  document.body.classList.toggle("home", !here);
  if (here) drawSide(where);
  drawLost();
  const same = keep && key === shown;
  // A review keeps itself up to date, and a form is the person's until they save it.
  if (same && main.firstElementChild?.dataset.live !== undefined) return;
  if (where.page === "search" && was !== "search" && shown) before = { hash: address, name: NAMES[was] ?? "overview" };
  const top = main.scrollTop, doc = at("doc")?.scrollTop ?? 0, focus = same && document.activeElement?.id, row = document.activeElement?.closest(".list li") && was === where.page;
  const list = main.querySelector(".list");
  if (list?.offsetParent) tops[was] = Math.max(list.scrollTop, main.scrollTop); // on a phone the page scrolls, not the list
  const made = here ? view(where) : projects(store), { title, node } = made;
  document.title = [title, here ? store.repo.config.repo_name : "Poise"].filter(Boolean).join(" · ");
  drawTop(made);
  main.replaceChildren(node);
  const next = main.querySelector(".list"), from = was === where.page ? tops[where.page] ?? 0 : 0;
  main.scrollTop = same ? top : next?.offsetParent && !where.rest.length ? from : 0;
  if (next) { next.scrollTop = from; if (same && at("doc")) at("doc").scrollTop = doc; else next.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }
  if (focus) at(focus)?.focus({ preventScroll: true });
  if (!same && where.query.get("at")) requestAnimationFrame(() => at(where.query.get("at"))?.scrollIntoView({ block: "start" }));
  if (!same && shown && !main.contains(document.activeElement)) {
    main.focus({ preventScroll: true });
    if (row) next?.querySelector("[aria-current]")?.focus({ preventScroll: true }); // so that Tab goes on from the row that was picked
  }
  shown = key;
  address = location.hash || "#/";
}

// ── around the page ─────────────────────────────────────────────────────────

/** To another page or project. Settings that are not saved are asked about first. */
function go(to) {
  if (unsaved() && !to.startsWith("#/settings")) return leaving(to);
  if (to.startsWith("#")) location.hash = to; else location.assign(to);
}
const search = () => (here ? go("#/search") : at("find")?.focus());
const menu = (on) => { document.body.classList.toggle("menu", on); document.querySelector("#menu")?.setAttribute("aria-expanded", String(on)); };
const mark = () => [el("img", { src: "/mark.svg", alt: "", width: 25, height: 25 }), el("b", {}, "Poise")];

/** The line above a page: where it is, and the worktree, or the way back. */
function drawTop({ title, crumbs, action }) {
  if (!here) return at("top").replaceChildren(el("a", { class: "brand", href: "/" }, mark()), el("span", { class: "sub" }, "Local workspace"));
  const { repo, projects } = store, trees = worktreesOf(projects, here), focus = document.activeElement?.id;
  const path = crumbs ?? [[title || "Overview"]];
  const tree = trees.length > 1 ? picker("tree", "Worktree", trees.map((item) => [item.id, `${branchOf(item)}${item.id !== here && yours(item).length ? ` (${yours(item).length} to review)` : ""}`]), here, (id, select) => {
    select.value = here; // right again when the person stays, because of unsaved settings
    go(`${pageOf(trees.find((item) => item.id === id))}#/${route().page}`); // the same page, there
  }, "git-branch") : repo.branch && el("span", { class: "button still" }, icon("git-branch"), el("span", {}, repo.branch));
  at("top").replaceChildren(
    el("button", { type: "button", id: "menu", class: "tool phone", "aria-label": "Menu", "aria-expanded": String(document.body.classList.contains("menu")), onclick: () => menu(!document.body.classList.contains("menu")) }, icon("menu")),
    el("a", { class: "phone here", href: "#/" }, repo.config.repo_name || "This project"),
    el("nav", { class: "crumbs", "aria-label": "Where you are" }, crumbs?.back ? el("a", { href: crumbs.back, "aria-label": "Back" }, icon("arrow-left")) : [icon("folder-git-2"), el("a", { href: "#/", class: "repo" }, repo.config.repo_name || "This project"), icon("chevron-right")],
      path.map(([name, to], n) => [n > 0 && (crumbs.back ? icon("chevron-right") : el("i", {}, "/")), to ? el("a", { href: to }, name) : el("span", { "aria-current": "page" }, name)])),
    el("button", { type: "button", class: "tool phone", "aria-label": "Search", onclick: search }, icon("search")), action || tree || "");
  if (focus === "tree") at("tree")?.focus({ preventScroll: true });
}

function drawSide({ page }) {
  const side = at("side"), top = side.scrollTop, { repo } = store, key = /mac|iphone|ipad/i.test(navigator.platform) ? "⌘ K" : "Ctrl K", focus = document.activeElement?.id;
  // A document whose check is due is counted where it is listed, so Quality does not count it again.
  const counts = { plans: repo.plans.filter((item) => standing(item).yours).length + waiting(store.projects, here).length, quality: findings(store.quality).length + docFindings(store.quality).filter((item) => item.code !== "OKF_STALE").length,
    ...Object.fromEntries(["specs", "decisions", "docs"].map((name) => [name, toCheck(repo, name).length])) };
  const says = { plans: "Plans that need your review", quality: "Findings" };
  const link = ([path, name, sign]) => el("li", {}, el("a", { href: `#/${path}`, title: name, "aria-current": path === page && "page" }, icon(sign), el("span", {}, name),
    counts[path] > 0 && el("small", { title: says[path] ?? "To check" }, String(counts[path])), path === "settings" && unsaved() && el("i", { class: "dot", role: "img", "aria-label": "Unsaved changes", title: "Unsaved changes" })));
  const mine = store.projects.find((project) => project.checkouts.some((item) => item.id === here));
  const others = store.projects.map((project) => ({ project, ready: project.checkouts.filter((item) => item.harness) })).filter(({ project, ready }) => ready.length || project === mine);
  const turn = (ready) => { const n = ready.flatMap(yours).length; return n ? ` (${n} to review)` : ""; };
  side.replaceChildren(
    el("div", { class: "brand" }, el("a", { href: "/", title: repo.config.poise_version ? `Poise ${repo.config.poise_version}` : "Poise" }, mark()),
      el("button", { type: "button", id: "fold", class: "tool", title: "Fold or unfold the side", "aria-label": "Fold or unfold the side", "aria-pressed": String(document.body.classList.contains("folded")), onclick: fold }, icon("panel-left"))),
    el("label", { class: "project", title: repo.config.repo_name }, icon("folder-git-2"), el("select", { id: "project", "aria-label": "Project", onchange: (event) => {
      const { ready } = others.find(({ project }) => project.path === event.target.value);
      event.target.value = mine?.path;
      go(pageOf(ready.find((item) => item.main) ?? ready[0]));
    } }, others.length ? others.map(({ project, ready }) => el("option", { value: project.path, selected: project === mine }, `${project === mine ? repo.config.repo_name || project.name : project.name}${project === mine ? "" : turn(ready)}`)) : el("option", {}, repo.config.repo_name || "This project")), icon("chevrons-up-down")),
    el("a", { class: "seek", href: "#/search", title: "Search", "aria-current": page === "search" && "page" }, icon("search"), el("span", {}, "Search"), el("kbd", {}, key)),
    PAGES.map(([name, pages]) => [el("h2", {}, name), el("ul", {}, pages.map(link))]).flat().reduce((into, node) => (into.append(node), into), el("div", { class: "pages" })),
    el("ul", { class: "last" }, repo.view_only && el("li", { class: "sub", title: "An agent started this dashboard. Run poise yourself to decide and to change settings." }, "View only"),
      link(["settings", "Settings", "settings"]), el("li", {}, el("a", { href: "/", title: "All projects" }, icon("folders"), el("span", {}, "All projects")))));
  side.scrollTop = top;
  if (["project", "fold"].includes(focus)) at(focus)?.focus({ preventScroll: true });
}
function fold() {
  const on = document.body.classList.toggle("folded");
  try { localStorage.setItem("poise-folded", on ? "1" : ""); } catch { /* it is open next time */ }
  at("fold").setAttribute("aria-pressed", String(on));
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

addEventListener("hashchange", () => {
  menu(false);
  if (here && !store.repo) return;
  // Also when the browser goes back: the form stays until the person has said what to do with it.
  if (unsaved() && address.startsWith("#/settings") && !location.hash.startsWith("#/settings")) {
    const to = location.hash || "#/";
    history.replaceState(null, "", address);
    return leaving(to);
  }
  render();
});
addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href]"), to = link?.getAttribute("href");
  if (!unsaved() || !link || link.target || event.button || event.metaKey || event.ctrlKey || event.shiftKey || to.startsWith("#/settings") || event.defaultPrevented) return;
  event.preventDefault();
  leaving(to);
});
// The review page asks for what is around it once a plan is decided.
addEventListener("message", (event) => {
  if (event.origin !== location.origin || !["plans", "next"].includes(event.data?.poise)) return;
  const { page, rest } = route();
  if (page === "plans" && rest[1] === "review") refresh().then(() => go((event.data.poise === "next" && nextReview(store, rest[0])) || "#/plans"));
});
addEventListener("poise:redraw", () => store.repo && drawSide(route()));
addEventListener("keydown", (event) => {
  if ((here && !store.repo) || document.querySelector("dialog[open]")) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);
  if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) { event.preventDefault(); search(); }
  if (event.key === "Escape") menu(false);
});
addEventListener("beforeunload", (event) => { if (unsaved()) event.preventDefault(); });
at("main").addEventListener("click", () => menu(false));
document.querySelector(".skip").addEventListener("click", (event) => { event.preventDefault(); at("main").focus(); });

try { document.body.classList.toggle("folded", localStorage.getItem("poise-folded") === "1"); } catch { /* open */ }
loadSheets().then(start).then(watch, broken);
