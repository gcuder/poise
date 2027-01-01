// All projects: what waits for you anywhere, then every repository with its worktrees.
// And the way from one to another, which the side of every other page shows.

import { copier, counted, el, icon, plural, toast, when } from "../dom.js";
import { here, post } from "../api.js";
import { branchOf, standing, waiting } from "../model.js";
import { section, state, steps, track } from "../parts.js";

const ASK = "Use the poise skill: generate harness for this repo\n";
export const pageOf = (checkout, plan) => `/p/${checkout.id}/${plan ? `#/plans/${encodeURIComponent(plan.slug)}${standing(plan).key === "waiting" ? "/review" : ""}` : ""}`;

let typed = "", wrong = ""; // what is being added stays while the page follows the files
export const adding = () => typed.trim() !== "";

export function projects({ projects: all, view_only, look }) {
  const yours = waiting(all), reading = all.some((project) => project.checkouts.some((item) => item.reading));
  const title = !all.length ? "Add your first project." : yours.length ? `${counted(yours.length, "plan")} ${yours.length === 1 ? "waits" : "wait"} for you.` : reading ? "Reading your projects…" : "No plan waits for you.";
  return { title: "Projects", node: el("div", { class: "page narrow" },
    el("header", { class: "head" }, el("div", {}, el("h1", { class: "big" }, title), !all.length && el("p", { class: "lede" }, "A project is a repository on this machine. Its worktrees come along."))),
    yours.length > 0 && el("ul", { class: "todo" }, yours.map(({ project, checkout, plan }) => el("li", {},
      el("div", {}, el("p", { class: "strong" }, plan.title), el("p", { class: "sub" }, `${project.name}${checkout.main ? "" : `, ${branchOf(checkout)}`}. `,
        standing(plan).key === "waiting" ? `Revision ${plan.review.revision}, sent ${when(plan.review.submitted_at)}` : standing(plan).label)),
      el("a", { class: "button main", href: pageOf(checkout, plan) }, standing(plan).key === "waiting" ? "Review plan" : "Open plan")))),
    all.map((project) => one(project, view_only, look)),
    !view_only && form(look)) };
}

function one(project, locked, look) {
  const { checkouts } = project, ready = checkouts.filter((item) => item.harness), busy = (item) => item.main || item.plans.length > 0 || item.finished.length > 0 || item.problem;
  const first = checkouts.filter(busy), rest = checkouts.filter((item) => !busy(item)), folded = rest.length > 3;
  const forget = async () => {
    try { await post("/api/projects/remove", { path: project.path }); toast(`${project.name} is off the list. Its files are untouched.`); await look(); } catch (error) { toast(error.message); }
  };
  return section(`project-${project.path}`, project.name, !locked && el("button", { type: "button", class: "button quiet", "aria-label": `Take ${project.name} off the list`, onclick: forget }, "Take off the list"),
    el("p", { class: "sub where" }, project.description || project.path),
    !checkouts.length ? el("p", {}, `There is no folder at ${project.path} any more.`)
      : !ready.length ? el("div", { class: "card bare" }, el("div", {}, el("p", { class: "strong" }, "No harness yet"), el("p", { class: "sub" }, "Your agent sets it up: it reads the code, then writes the rules and the docs. Open the repository in your agent and paste the instruction.")), copier("Copy the instruction", () => ASK, "Copied. Paste it to your agent in this repository."))
        : [el("ul", { class: "rows" }, [...first, ...(folded ? [] : rest)].map(row)),
          folded && el("details", { class: "others" }, el("summary", {}, `${plural(rest.length, "worktree")} without a plan of their own`), el("ul", { class: "rows" }, rest.map(row)))]);
}
function row(checkout) {
  const { plans } = checkout, name = [el("b", {}, branchOf(checkout)), !checkout.main && checkout.branch && checkout.folder !== checkout.branch && el("span", { class: "sub" }, checkout.folder)];
  if (!checkout.harness) return el("li", { class: "tree" }, el("div", { class: "line" }, el("span", { class: "name" }, name), el("span", { class: "sub" }, "No harness on this branch")));
  return el("li", { class: "tree" }, el("a", { class: "line", href: pageOf(checkout), title: checkout.path }, el("span", { class: "name" }, name),
    el("span", { class: checkout.problem ? "sub bad" : "sub" }, checkout.problem ? "Cannot be read" : checkout.reading ? "Reading…" : plans.length ? plural(plans.length, "open plan") : checkout.main ? "No open plan" : checkout.finished.length ? plural(checkout.finished.length, "finished plan") : "No plan of its own")),
  checkout.problem && el("p", { class: "sub" }, checkout.problem),
  plans.length > 0 && el("ul", {}, plans.map((plan) => el("li", {}, el("a", { class: "line work", href: pageOf(checkout, plan) }, el("span", {}, plan.title), el("span", { class: "how" }, track(plan), el("span", { class: "sub" }, steps(plan)), state(plan)))))));
}

function form(look) {
  const said = el("p", { class: "sub bad", role: "alert" }, wrong);
  const input = el("input", { id: "add", class: "find mono", value: typed, placeholder: "~/code/shop", "aria-label": "Path of the repository", autocomplete: "off", spellcheck: false, oninput: () => { typed = input.value; said.textContent = wrong = ""; } });
  const add = async (event) => {
    event.preventDefault();
    try { await post("/api/projects/add", { path: typed }); typed = wrong = input.value = ""; toast("Added."); await look(); } catch (error) { said.textContent = wrong = error.message; }
  };
  return section("more", "Add a project", null, el("form", { class: "adder", onsubmit: add }, input, el("button", { class: "button" }, "Add")), said,
    el("p", { class: "sub" }, "The path of a repository on this machine. The dashboard runs the check scripts of the projects you add, and of their worktrees."));
}

// ── from one to another ─────────────────────────────────────────────────────

let open = false;
export function chooser({ repo, projects: all }, mark) {
  const elsewhere = waiting(all).filter(({ checkout }) => checkout.id !== here).length;
  const count = (checkout) => { const n = checkout.plans.filter((plan) => standing(plan).yours).length; return n > 0 && el("span", { class: "count yours", title: "Waiting for you" }, String(n)); };
  const node = el("details", { class: "chooser", open, ontoggle: () => { open = node.open; } },
    el("summary", {}, mark, el("span", {}, el("b", {}, repo.config.repo_name), repo.branch && el("small", {}, repo.branch)),
      elsewhere > 0 && el("span", { class: "count yours", title: "Waiting for you in other projects and worktrees" }, String(elsewhere)), icon("choose")),
    el("div", { class: "choices" }, all.map((project) => { const ready = project.checkouts.filter((item) => item.harness); return ready.length > 0 && el("div", {}, el("p", {}, project.name),
      el("ul", {}, ready.map((checkout) => el("li", {}, el("a", { href: pageOf(checkout), title: checkout.path, "aria-current": checkout.id === here && "page" }, el("span", {}, branchOf(checkout)), count(checkout)))))); }),
    el("a", { href: "/", class: "all" }, "All projects")));
  return node;
}
export const closeChooser = () => { open = false; document.querySelector(".chooser")?.removeAttribute("open"); };
