// The first page: whose turn it is, whether the code keeps its order, and what moved.

import { copier, counted, el, plural, time, when } from "../dom.js";
import { brief, concepts, docFindings, findings, href, nameOf, planDoc, progress, standing, TRUST } from "../model.js";
import { layerLine } from "../line.js";
import { section, state, steps, track } from "../parts.js";
import { words } from "../reader.js";

export function overview({ repo, quality, problem }) {
  const active = repo.plans.filter((plan) => plan.active), yours = active.filter((plan) => standing(plan).yours);
  const code = findings(quality), stale = concepts(repo).filter((doc) => doc.stale && doc.type !== "Exec Plan"), others = docFindings(quality).filter((item) => item.code !== "OKF_STALE");
  const left = active.filter((plan) => ["stale", "finished"].includes(standing(plan).key));

  const row = (title, text, action) => el("li", {}, el("div", {}, el("p", { class: "strong" }, title), text && el("p", { class: "sub" }, text)), action);
  const open = (to, label, main) => el("a", { href: to, class: `button${main ? " main" : ""}` }, label);
  const todo = [
    repo.config_problem && row("Fix poise.json in your editor", `Until then no project rules are loaded. ${/cannot be read: (.*), so no/.exec(repo.config_problem)?.[1] ?? repo.config_problem}`),
    ...yours.map((plan) => {
      const sent = plan.review?.status === "pending" && plan.review.current, to = href(repo, plan.path);
      return row(planDoc(repo, plan).title, sent ? `Revision ${plan.review.revision}, sent ${when(plan.review.submitted_at)}` : `${standing(plan).label}. Source edits wait for your approval.`, open(sent ? `${to}/review` : to, sent ? "Review plan" : "Open plan", true));
    }),
    code.length > 0 && row(plural(code.length, "finding"), `${plural(quality.boundaries.violations.length, "boundary", "boundaries")} crossed, ${plural(quality.style.violations.length, "style rule")} broken`,
      el("div", { class: "pair" }, copier("Copy for your agent", () => brief(code), "Copied. Paste it to your agent."), open("#/quality", "Show"))),
    stale.length > 0 && row(`${plural(stale.length, "document")} past the review date`, stale.map(nameOf).join(", "), open(stale.length === 1 ? href(repo, stale[0].path) : "#/docs?trust=stale", "Read")),
    !repo.config_problem && others.length > 0 && row(`${plural(others.length, "problem")} in the docs`, "Links, listings and frontmatter", open("#/quality?at=docs", "Show")),
    ...left.map((plan) => row(planDoc(repo, plan).title, `${standing(plan).label}. ${standing(plan).key === "finished" ? "Commit it, and it moves to the completed plans." : "Update it if the work is still open."}`, open(href(repo, plan.path), "Open plan"))),
  ].filter(Boolean);

  const waiting = yours.length ? `${counted(yours.length, "plan")} ${yours.length === 1 ? "waits" : "wait"} for you.` : "";
  const broken = code.length ? `${counted(code.length, "finding")} for your agent.` : "";
  const title = repo.config_problem ? "poise.json cannot be read." : !quality && !problem ? waiting || "Checking the code…" : waiting || broken ? [waiting, broken].filter(Boolean).map((line) => el("span", {}, line)) : stale.length || others.length ? "The code is in order. The docs need a look." : problem ? "The checks could not run." : "Everything is in order.";
  return { title: "", node: el("div", { class: "page" },
    el("header", { class: "head" }, el("div", {}, el("h1", { class: "big" }, title), repo.config.description && el("p", { class: "lede" }, repo.config.description))),
    todo.length > 0 && el("ul", { class: "todo" }, todo),
    !repo.config_problem && layers(quality, problem),
    el("div", { class: "columns" }, el("div", {}, going(repo, active)), el("div", {}, library(repo), changes(repo)))) };
}

function layers(quality, problem) {
  const card = (...inside) => section("layers", "Layers", quality?.layers.length > 0 && el("a", { href: "#/quality" }, "All checks"), el("div", { class: "card wide" }, inside));
  if (problem) return card(el("p", {}, "The checks could not run. ", problem));
  if (!quality) return card(el("div", { class: "layers waiting" }));
  if (!quality.layers.length) return card(el("p", {}, "No layers are set yet, so imports are not checked. ", el("a", { href: "#/settings" }, "Add them in Settings"), "."));
  return card(layerLine(quality));
}

function going(repo, active) {
  const list = active.filter((plan) => !["stale", "finished", "copy"].includes(standing(plan).key));
  return section("plans", "Plans in progress", el("a", { href: "#/plans" }, "All plans"), list.length ? el("ul", { class: "rows" }, list.map((plan) => el("li", {}, el("a", { class: "plan", href: href(repo, plan.path) },
    el("div", { class: "line" }, el("b", {}, planDoc(repo, plan).title), state(plan)), track(plan),
    el("p", { class: "sub" }, steps(plan), progress(plan).next && [". Next: ", words(progress(plan).next, { repo, path: plan.path })]))))) : el("p", { class: "sub" }, `No plan is open. A task needs one when it edits more than ${plural(repo.config.plan_gate?.threshold ?? 2, "source file")}.`));
}

function library(repo) {
  const docs = concepts(repo).filter((doc) => doc.kind === "concept" && doc.type !== "Exec Plan"), count = (key) => docs.filter((doc) => doc.trust === key).length;
  const parts = Object.keys(TRUST).map((key) => [key, count(key)]).filter(([, n]) => n);
  return section("trust", "Can the docs be trusted?", null,
    el("div", { class: "split", "aria-hidden": "true" }, parts.map(([key, n]) => el("i", { class: key, css: { flex: String(n) } }))),
    el("ul", { class: "parts" }, parts.map(([key, n]) => el("li", {}, el("a", { href: `#/docs?trust=${key}` }, el("i", { class: `swatch ${key}` }), el("span", {}, TRUST[key].label), el("b", {}, String(n)))))));
}

function changes(repo) {
  return repo.commits.length > 0 && section("changes", "Lately", null, el("ul", { class: "feed" }, repo.commits.slice(0, 6).map((commit) => {
    const docs = commit.files.map((path) => repo.documents.find((doc) => doc.path === path)).filter((doc) => doc && ["concept", "entry"].includes(doc.kind));
    return el("li", {}, el("p", {}, commit.subject), el("p", { class: "sub" }, time(commit.at),
      docs.slice(0, 2).map((doc) => [", ", el("a", { href: href(repo, doc.path) }, nameOf(doc))]), docs.length > 2 && ` and ${docs.length - 2} more`));
  })));
}
