// The first page: whose turn it is, whether the code keeps its order, and what moved.

import { copier, date, el, icon, picker, plural, time, when } from "../dom.js";
import { brief, branchOf, concepts, criteria, dated, docFindings, findings, href, lifeOf, listed, nameOf, pageOf, planDoc, progress, standing, waiting } from "../model.js";
import { layerBoxes } from "../line.js";
import { here } from "../api.js";
import { all, callout, met, section, track } from "../parts.js";
import { words } from "../reader.js";
import { pageOf as placeOf } from "./projects.js";

const SIGNS = { Plan: "list-checks", Decision: "git-fork", Spec: "clipboard-check", Document: "file-text" };
let kind = ""; // what the list is narrowed to

export function overview({ repo, quality, problem, projects }) {
  const active = repo.plans.filter((plan) => plan.active), open = unmet(repo), context = { repo, path: "poise.json" };
  return { title: "", node: el("div", { class: "page wide" },
    el("header", {}, el("h1", {}, "Overview"), repo.config.description && el("p", { class: "lede" }, words(repo.config.description, context))),
    repo.config_problem && callout("late", "poise.json cannot be read", `Fix it in your editor. Until then no project rules are loaded. ${/cannot be read: (.*), so no/.exec(repo.config_problem)?.[1] ?? repo.config_problem}`),
    inbox(turns(repo, active, projects, open)),
    el("div", { class: "columns" }, el("div", {}, !repo.config_problem && checks(quality, problem), activity(repo)), el("div", {}, going(repo, active), specs(repo, open)))) };
}

// ── what needs the reader ───────────────────────────────────────────────────

function turns(repo, active, projects, open) {
  const check = concepts(repo).filter((doc) => pageOf(doc) !== "plans" && lifeOf(doc).check), sent = (plan) => `Revision ${plan.review.revision} · Submitted ${when(plan.review.submitted_at)}`;
  const waits = (plan) => standing(plan).key === "waiting";
  return [
    ...active.filter((plan) => standing(plan).yours).map((plan) => ({ kind: "Plan", title: planDoc(repo, plan).title, text: waits(plan) ? sent(plan) : standing(plan).label === "Not approved" ? "Source edits need approval" : `${standing(plan).label}. Source edits need approval`, to: `${href(repo, plan.path)}${waits(plan) ? "/review" : ""}`, main: waits(plan) })),
    ...waiting(projects, here).map(({ checkout, plan }) => ({ kind: "Plan", title: plan.title, text: waits(plan) ? `${sent(plan)} on ${branchOf(checkout)}` : `Awaiting approval on ${branchOf(checkout)}`, to: placeOf(checkout, plan), main: waits(plan) })),
    ...check.filter((doc) => lifeOf(doc).key === "draft").map((doc) => ({ kind: "Decision", title: nameOf(doc), text: `Proposed${dated(doc) ? ` ${date(dated(doc))}` : ""}`, to: href(repo, doc.path), verb: "Read" })),
    // A spec that is listed below as unmet says there that its review is due.
    ...check.filter((doc) => lifeOf(doc).key === "due" && !open.some((item) => item.doc === doc)).map((doc) => ({ kind: { specs: "Spec", decisions: "Decision" }[pageOf(doc)] ?? "Document", title: nameOf(doc), text: "Due for review", to: href(repo, doc.path), verb: "Read" })),
    ...active.filter((plan) => ["stale", "finished"].includes(standing(plan).key)).map((plan) => ({ kind: "Plan", title: planDoc(repo, plan).title, text: standing(plan).key === "finished" ? "All steps done. Commit it, and it moves to the completed plans" : `${standing(plan).label}. Update it if the work is still open`, to: href(repo, plan.path) })),
  ];
}
function inbox(items) {
  if (!items.length) return section("inbox", "Needs review", null, el("p", { class: "lede" }, "Nothing waits for you."));
  const kinds = [...new Set(items.map((item) => item.kind))], list = el("ul", { class: "inbox" }), count = el("span", { class: "many" });
  if (!kinds.includes(kind)) kind = "";
  const draw = () => {
    const shown = items.filter((item) => !kind || item.kind === kind);
    count.textContent = String(shown.length);
    list.replaceChildren(...shown.map((item) => el("li", {}, el("a", { href: item.to, class: item.main ? "first" : "" }, icon(SIGNS[item.kind]), el("div", { class: "about" }, el("p", { class: "name" }, item.title), el("p", { class: "sub" }, item.text)),
      el("span", { class: "kind" }, item.kind), item.main ? el("span", { class: "button main" }, "Review plan") : el("span", { class: "verb" }, item.verb ?? "Open"), icon("chevron-right")))));
  };
  draw();
  return el("section", { id: "inbox", class: "block" }, el("div", { class: "title" }, el("h2", { class: "large" }, "Needs review ", count),
    kinds.length > 1 && picker("kind", "Type", [["", "All types"], ...kinds.map((name) => [name, `${name}s`])], kind, (next) => { kind = next; draw(); }, "list-filter")), list);
}

// ── the code ────────────────────────────────────────────────────────────────

function checks(quality, problem) {
  const card = (...inside) => section("checks", "Code quality", all("#/quality", "All checks"), el("div", { class: "card" }, inside));
  if (problem) return card(el("p", {}, "The checks could not run. ", problem));
  if (!quality) return card(el("p", { class: "lede" }, "Checking the code…"));
  const code = findings(quality), imports = quality.boundaries.violations.length, style = quality.style.violations.length, docs = docFindings(quality).filter((item) => item.code !== "OKF_STALE").length, slop = quality.slop?.on ? quality.slop.violations.length : null, cross = quality.cross_cutting.map((item) => item.name);
  const line = (sign, text, to) => el("a", { class: "line", href: to }, icon(sign), el("span", {}, text), icon("chevron-right"));
  return card(el("div", { class: "title" }, el("h3", {}, code.length ? plural(code.length, "finding") : "No findings"), code.length > 0 && copier("Copy for agent", () => brief(code))),
    quality.layers.length ? el("div", { class: "order" }, el("p", { class: imports ? "fault" : "fine" }, icon(imports ? "triangle-alert" : "circle-check"), imports ? plural(imports, "invalid import") : "Every import is allowed"), layerBoxes(quality),
      el("p", { class: "sub" }, `Layers may only import from the left${cross.length ? ` or from ${cross.join(", ")}` : ""}.`)) : el("p", { class: "sub" }, "No layers are set yet, so imports are not checked. ", el("a", { href: "#/settings/layers" }, "Add them in Settings"), "."),
    line("code-xml", style ? plural(style, "style violation") : "No style violations", "#/quality?at=style"),
    slop !== null && line("ban", slop ? plural(slop, "slop-guard finding") : "No slop-guard findings", "#/quality?at=slop"), docs > 0 && line("file-text", `${plural(docs, "problem")} in the docs`, "#/quality?at=docs"));
}
function activity(repo) {
  return repo.commits.length > 0 && section("activity", "Recent activity", null, el("ul", { class: "feed" }, repo.commits.slice(0, 3).map((commit) => {
    const doc = commit.files.map((path) => repo.documents.find((item) => item.path === path)).find((item) => item && ["concept", "entry"].includes(item.kind));
    return el("li", {}, icon("git-commit-horizontal"), doc ? el("a", { href: href(repo, doc.path), title: nameOf(doc) }, commit.subject) : el("span", {}, commit.subject), time(commit.at));
  })));
}

// ── the work ────────────────────────────────────────────────────────────────

const item = (to, title, meter, below) => el("li", {}, el("a", { class: "going", href: to }, el("span", { class: "name" }, title, icon("chevron-right")), meter, below));

function going(repo, active) {
  const list = active.filter((plan) => ["live", "revising"].includes(standing(plan).key));
  return section("plans", "Plans in progress", all("#/plans", "All plans"), list.length ? el("ul", {}, list.map((plan) => item(href(repo, plan.path), planDoc(repo, plan).title, track(plan),
    progress(plan).next && el("span", { class: "sub" }, "Next: ", words(progress(plan).next, { repo, path: plan.path })))))
    : el("p", { class: "lede" }, `No plan is being worked on. A task needs one when it edits more than ${plural(repo.config.plan_gate?.threshold ?? 2, "source file")}.`));
}
/** Specs with criteria nobody has ticked off yet. */
const unmet = (repo) => listed(repo, "specs").filter((doc) => doc.standing === "stable").map((doc) => ({ doc, met: criteria(doc) })).filter((item) => item.met && item.met.done < item.met.total);
function specs(repo, list) {
  return list.length > 0 && section("specs", "Unmet specs", all("#/specs", "All specs"), el("ul", {}, list.slice(0, 6).map(({ doc, met: { done, total } }) => item(href(repo, doc.path), nameOf(doc), met(done, total),
    lifeOf(doc).key === "due" && el("span", { class: "sub late" }, "Due for review")))), list.length > 6 && el("p", { class: "sub" }, `and ${list.length - 6} more`));
}
