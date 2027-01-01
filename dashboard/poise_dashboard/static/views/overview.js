// The first page: whose turn it is, whether the code keeps its order, and what moved.

import { copier, counted, date, el, plural, time, when } from "../dom.js";
import { brief, branchOf, concepts, criteria, dated, docFindings, findings, href, lifeOf, listed, nameOf, pageOf, planDoc, progress, standing, waiting } from "../model.js";
import { layerLine } from "../line.js";
import { here } from "../api.js";
import { meter, section, state, steps, track } from "../parts.js";
import { words } from "../reader.js";
import { pageOf as placeOf } from "./projects.js";

export function overview({ repo, quality, problem, projects }) {
  const active = repo.plans.filter((plan) => plan.active), yours = active.filter((plan) => standing(plan).yours), elsewhere = waiting(projects, here);
  const code = findings(quality), check = concepts(repo).filter((doc) => pageOf(doc) !== "plans" && lifeOf(doc).check), proposed = check.filter((doc) => lifeOf(doc).key === "draft"), due = check.filter((doc) => lifeOf(doc).key === "due"), others = docFindings(quality).filter((item) => item.code !== "OKF_STALE");
  const left = active.filter((plan) => ["stale", "finished"].includes(standing(plan).key));

  const row = (title, text, action) => el("li", {}, el("div", {}, el("p", { class: "strong" }, title), text && el("p", { class: "sub" }, text)), action);
  const open = (to, label, main) => el("a", { href: to, class: `button${main ? " main" : ""}` }, label);
  const todo = [
    repo.config_problem && row("Fix poise.json in your editor", `Until then no project rules are loaded. ${/cannot be read: (.*), so no/.exec(repo.config_problem)?.[1] ?? repo.config_problem}`),
    ...yours.map((plan) => {
      const sent = plan.review?.status === "pending" && plan.review.current, to = href(repo, plan.path);
      return row(planDoc(repo, plan).title, sent ? `Revision ${plan.review.revision}, sent ${when(plan.review.submitted_at)}` : `${standing(plan).label}. Source edits wait for your approval.`, open(sent ? `${to}/review` : to, sent ? "Review plan" : "Open plan", true));
    }),
    ...elsewhere.map(({ checkout, plan }) => row(plan.title, `${standing(plan).key === "waiting" ? `Revision ${plan.review.revision}, sent ${when(plan.review.submitted_at)}` : standing(plan).label}. In the worktree ${branchOf(checkout)}.`, open(placeOf(checkout, plan), standing(plan).key === "waiting" ? "Review plan" : "Open plan", true))),
    ...proposed.slice(0, 3).map((doc) => row(nameOf(doc), `Proposed decision${dated(doc) ? `, ${date(dated(doc))}` : ""}`, open(href(repo, doc.path), "Read decision"))),
    proposed.length > 3 && row(`${plural(proposed.length - 3, "more proposed decision")}`, "", open("#/decisions", "Show")),
    code.length > 0 && row(plural(code.length, "finding"), `${plural(quality.boundaries.violations.length, "boundary", "boundaries")} crossed, ${plural(quality.style.violations.length, "style rule")} broken`,
      el("div", { class: "pair" }, copier("Copy for your agent", () => brief(code), "Copied. Paste it to your agent."), open("#/quality", "Show"))),
    ...["specs", "decisions", "docs"].map((page) => [page, due.filter((doc) => pageOf(doc) === page)]).filter(([, docs]) => docs.length).map(([page, docs]) => row(`${plural(docs.length, { specs: "spec", decisions: "decision", docs: "document" }[page])} due for a check`, docs.map(nameOf).join(", "), open(docs.length === 1 ? href(repo, docs[0].path) : `#/${page}`, docs.length === 1 ? "Read" : "Show"))),
    !repo.config_problem && others.length > 0 && row(`${plural(others.length, "problem")} in the docs`, "Links, listings and frontmatter", open("#/quality?at=docs", "Show")),
    ...left.map((plan) => row(planDoc(repo, plan).title, `${standing(plan).label}. ${standing(plan).key === "finished" ? "Commit it, and it moves to the completed plans." : "Update it if the work is still open."}`, open(href(repo, plan.path), "Open plan"))),
  ].filter(Boolean);

  const turn = yours.length + elsewhere.length + proposed.length, what = !proposed.length ? "plan" : turn === proposed.length ? "decision" : "thing";
  const asks = turn ? `${counted(turn, what)} ${turn === 1 ? "waits" : "wait"} for you.` : "";
  const broken = code.length ? `${counted(code.length, "finding")} for your agent.` : "";
  const title = repo.config_problem ? "poise.json cannot be read." : !quality && !problem ? asks || "Checking the code…" : asks || broken ? [asks, broken].filter(Boolean).map((line) => el("span", {}, line)) : due.length || others.length ? "The code is in order. The docs need a look." : problem ? "The checks could not run." : "Everything is in order.";
  return { title: "", node: el("div", { class: "page" },
    el("header", { class: "head" }, el("div", {}, el("h1", { class: "big" }, title), repo.config.description && el("p", { class: "lede" }, words(repo.config.description, { repo, path: "poise.json" })))),
    todo.length > 0 && el("ul", { class: "todo" }, todo),
    !repo.config_problem && layers(quality, problem),
    el("div", { class: "columns" }, el("div", {}, going(repo, active)), el("div", {}, unmet(repo), changes(repo)))) };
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

/** Specs with criteria nobody has ticked off yet. */
function unmet(repo) {
  const list = listed(repo, "specs").filter((doc) => doc.standing === "stable").map((doc) => ({ doc, met: criteria(doc) })).filter(({ met }) => met && met.done < met.total);
  return list.length > 0 && section("specs", "Specs not met yet", el("a", { href: "#/specs" }, "All specs"), el("ul", { class: "rows" }, list.slice(0, 6).map(({ doc, met }) => el("li", {}, el("a", { class: "plan", href: href(repo, doc.path) },
    el("b", {}, nameOf(doc)), el("span", { class: "meter" }, meter(met.done, met.total, "criterion", "criteria"), el("small", {}, `${met.done} of ${met.total}`)))))), list.length > 6 && el("p", { class: "sub" }, `and ${list.length - 6} more`));
}

function changes(repo) {
  return repo.commits.length > 0 && section("changes", "Lately", null, el("ul", { class: "feed" }, repo.commits.slice(0, 6).map((commit) => {
    const docs = commit.files.map((path) => repo.documents.find((doc) => doc.path === path)).filter((doc) => doc && ["concept", "entry"].includes(doc.kind));
    return el("li", {}, el("p", {}, commit.subject), el("p", { class: "sub" }, time(commit.at),
      docs.slice(0, 2).map((doc) => [", ", el("a", { href: href(repo, doc.path) }, nameOf(doc))]), docs.length > 2 && ` and ${docs.length - 2} more`));
  })));
}
