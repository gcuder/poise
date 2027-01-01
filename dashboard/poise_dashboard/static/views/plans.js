// Plans by whose turn it is, and one plan: the living file, or its review.

import { actor, copier, date, el, plural, time, toast, when } from "../dom.js";
import { here, post, token } from "../api.js";
import { blocksOf, branchOf, href, planDoc, progress, standing, story, waiting, worktreesOf } from "../model.js";
import { plain } from "../markdown.js";
import { layerLine } from "../line.js";
import { empty, head, section, state, steps, track } from "../parts.js";
import { show, words } from "../reader.js";
import { aside, belongs, body, stand } from "./document.js";
import { pageOf } from "./projects.js";

const views = (now, projects) => el("div", { class: "switch", role: "group", "aria-label": "Show" },
  [["", "Plans"], (now === "all" || worktreesOf(projects, here).length > 1) && ["all", "All worktrees"]].filter(Boolean)
    .map(([view, name]) => el("a", { href: `#/plans${view && `?view=${view}`}`, "aria-current": now === view && "true" }, name)));

export function plans({ repo, query, projects }) {
  if (query.get("view") === "all") return everywhere(projects);
  const by = (...keys) => repo.plans.filter((plan) => keys.includes(standing(plan).key));
  const ended = (plan) => planDoc(repo, plan).completed_at || planDoc(repo, plan).changed?.at || "";
  const elsewhere = waiting(projects, here);
  const done = by("completed").sort((a, b) => ended(b).localeCompare(ended(a)));
  const group = (id, title, list) => list.length > 0 && section(id, title, null, el("ul", { class: "rows" }, list.map((plan) => row(repo, plan))));
  const months = Map.groupBy(done, (plan) => (ended(plan) ? new Date(ended(plan)).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) : "Undated"));
  return { title: "Plans", node: el("div", { class: "page narrow" }, head("Plans", "Larger changes are written down before they are made.", worktreesOf(projects, here).length > 1 && views("", projects)),
    !repo.plans.length && empty("No plans yet.", "Your agent writes one when a task touches more than a few source files. You can also ask for a plan."),
    group("yours", "Waiting for you", by("waiting", "unapproved")), elsewhere.length > 0 && section("elsewhere", "Waiting for you in other worktrees", null, el("ul", { class: "rows" }, elsewhere.map(({ checkout, plan }) => treeRow(checkout, plan)))),
    group("live", "In progress", by("live", "revising")), group("left", "Left behind", by("finished", "stale", "cancelled")),
    group("copies", "Not changed in this worktree", by("copy")),
    done.length > 0 && section("completed", "Completed", null, [...months].map(([month, list]) => el("div", { class: "month" }, el("h3", {}, month), el("ul", {}, list.map((plan) => past(repo, plan))))))) };
}
const past = (repo, plan) => el("li", {}, el("a", { href: href(repo, plan.path) }, el("b", {}, planDoc(repo, plan).title), el("span", { class: "sub" }, planDoc(repo, plan).description)));
function row(repo, plan) {
  const doc = planDoc(repo, plan), { next } = progress(plan), to = href(repo, plan.path), key = standing(plan).key;
  return el("li", {}, el("a", { class: "plan", href: key === "waiting" ? `${to}/review` : to }, el("div", { class: "line" }, el("b", {}, doc.title), state(plan)),
    doc.description && el("p", {}, doc.description), track(plan), el("p", { class: "sub" }, steps(plan), next && [". Next: ", words(next, { repo, path: plan.path })])));
}

// ── the plans of all worktrees ──────────────────────────────────────────────

const treeRow = (tree, plan) => el("li", {}, el("a", { class: "plan", href: pageOf(tree, plan) }, el("div", { class: "line" }, el("b", {}, plan.title), state(plan)), plan.active && track(plan),
  el("p", { class: "sub" }, el("span", { class: "branch" }, branchOf(tree)), plan.active ? steps(plan) : plan.completed_at && date(plan.completed_at), plan.active && progress(plan).next && `. Next: ${plain(progress(plan).next)}`)));
/** By whose turn it is, like the plans of one worktree. Each says where it is. */
function everywhere(projects) {
  const trees = worktreesOf(projects, here), main = trees.find((item) => item.main), reading = trees.filter((item) => item.reading), failed = trees.filter((item) => item.problem);
  const all = trees.flatMap((tree) => [...tree.plans, ...tree.finished].map((plan) => ({ tree, plan, key: standing(plan).key })));
  const group = (id, title, fits) => {
    const list = all.filter(fits);
    return list.length > 0 && section(id, title, null, el("ul", { class: "rows" }, list.map(({ tree, plan }) => treeRow(tree, plan))));
  };
  const is = (...keys) => ({ key }) => keys.includes(key);
  return { title: "Plans in all worktrees", node: el("div", { class: "page narrow" }, head("Plans", "The plans of every worktree. Copies that nobody changed are left out.", views("all", projects)),
    reading.length > 0 && el("p", { class: "sub" }, `Reading ${reading.map(branchOf).join(", ")}…`),
    failed.length > 0 && el("p", { class: "notice" }, `The plans of ${failed.map(branchOf).join(", ")} cannot be read. `, el("a", { href: "/" }, "See why")),
    !all.length && !reading.length && !failed.length && empty("No plans yet.", "Your agent writes one when a task touches more than a few source files."),
    group("yours", "Waiting for you", is("waiting", "unapproved")), group("live", "In progress", is("live", "revising")), group("left", "Left behind", is("finished", "stale", "cancelled")),
    group("unmerged", `Completed, not in ${main ? branchOf(main) : "the main checkout"} yet`, ({ tree, key }) => key === "completed" && !tree.main),
    group("completed", "Completed lately", ({ tree, key }) => key === "completed" && tree.main)) };
}

// ── what a plan changes, on the layers ──────────────────────────────────────

/** The Changes section: the line of layers, then every file in the order of the layers. */
function changes(item, quality, context, written) {
  const { files, whole } = item.changes, layers = quality?.layers.map((layer) => layer.name) ?? [], homes = Map.groupBy(files, (file) => file.home ?? "");
  const touched = new Map(layers.filter((name) => homes.has(name)).map((name) => [name, homes.get(name)]));
  const order = [...layers.filter((name) => homes.has(name)), ...[...homes.keys()].filter((name) => name && !layers.includes(name)).sort(), ...(homes.has("") ? [""] : [])];
  return [
    touched.size > 0 && el("div", { class: "card wide" }, layerLine(quality, touched)),
    whole ? el("div", { class: "card filelist" }, order.map((name) => el("div", { class: "home" }, order.length > 1 && el("h3", {}, name || (layers.length ? "Outside the layers" : "Other files")),
      el("ul", {}, homes.get(name).map((file) => el("li", {}, el("span", { class: `mono is-${file.state}` }, file.path), el("span", { class: `state is-${file.state}` }, file.state), file.note && el("p", { class: "sub" }, words(file.note, context))))))))
      : show(written, context)];
}
/** The document, with its Changes section drawn. */
function text(repo, doc, item, quality) {
  const leave = (block) => block.kind === "text" && block.text === doc.description;
  const all = blocksOf(doc), from = all.findIndex((block) => block.kind === "heading" && block.level === 2 && /^changes$/i.test(plain(block.text)));
  if (from < 0 || !item.changes?.files.length) return body(repo, doc, leave);
  const next = all.findIndex((block, n) => n > from && block.kind === "heading" && block.level <= 2), to = next < 0 ? all.length : next, context = { repo, path: doc.path };
  const before = body(repo, doc, (block) => leave(block) || all.indexOf(block) > from), after = show(all.slice(to), context);
  before.append(...[changes(item, quality, context, all.slice(from + 1, to)), after].flat(3).filter(Boolean));
  return before;
}

// ── how it went ─────────────────────────────────────────────────────────────

/** A plan that was completed with its review still open has nothing left to decide. */
const reviewable = (item) => Boolean(item.review?.status) && (item.active || item.review.status !== "pending");

function history(repo, item, to) {
  const events = story(item);
  const said = (round) => round.comments.length > 0 && el("details", {}, el("summary", {}, plural(round.comments.length, "comment")), el("ul", {}, round.comments.map((note) => el("li", {}, note.comment, note.quote && el("span", { class: "sub" }, plain(note.quote))))));
  const line = (event) => {
    if (event.kind === "sent") return [el("p", {}, event.round.status && reviewable(item) ? el("a", { href: `${to}/review` }, `Revision ${event.round.revision}`) : `Revision ${event.round.revision}`, " sent for review"), said(event.round)];
    if (event.kind === "approved") return el("p", {}, el("b", {}, "Approved"), event.by && ` by ${actor(event.by)}`);
    if (event.kind === "cancelled") return el("p", {}, "Review cancelled");
    return [el("p", {}, event.commit.subject), el("p", { class: "sub" }, el("span", { class: "mono" }, event.commit.id), `, ${plural(event.commit.count, "file")}, ${event.commit.by}`)];
  };
  return events.length > 0 && section("history", "History", null, el("ol", { class: "story" }, events.map((event) => el("li", { class: event.kind }, el("div", {}, line(event)), event.at && time(event.at)))),
    !item.review?.rounds?.length && item.approved && el("p", { class: "sub" }, "The review rounds are kept on the machine they happened on."));
}

// ── one plan ────────────────────────────────────────────────────────────────

export function plan({ repo, quality, refresh }, slug, reviewing) {
  const item = repo.plans.find((other) => other.slug === slug), to = `#/plans/${encodeURIComponent(slug)}`;
  if (!item) return { title: "Not found", node: el("div", { class: "page" }, empty("There is no such plan.", "", el("a", { href: "#/plans" }, "Show all plans"))) };
  const doc = planDoc(repo, item), tabs = reviewable(item) && el("div", { class: "switch", role: "group", "aria-label": "Show" },
    el("a", { href: to, "aria-current": !reviewing && "true" }, "Plan"), el("a", { href: `${to}/review`, "aria-current": reviewing && "true" }, "Review"));
  if (reviewing && reviewable(item)) {
    return { title: `Review: ${doc.title}`, node: el("div", { class: "reviewing", data: { live: "" } }, el("div", { class: "strip" }, el("a", { href: "#/plans" }, "Plans"), el("b", {}, doc.title), tabs),
      repo.view_only && el("p", { class: "notice" }, "An agent started this dashboard, so a decision here is not accepted. Run poise in your own terminal to approve or comment."),
      el("iframe", { title: `Review of ${doc.title}`, src: `review/${encodeURIComponent(slug)}/#${token}` })) };
  }
  // The repository's own code checks the plan and opens it, as `make review` does.
  const start = async (event) => {
    event.target.disabled = true;
    try { await post(`review/${encodeURIComponent(slug)}/api/submit`, { slug }); await refresh(); location.hash = `${to}/review`; } catch (error) { toast(error.message); event.target.disabled = false; }
  };
  const { key } = standing(item), ask = key === "unapproved" && el("button", { type: "button", class: "button main", disabled: repo.view_only, onclick: start }, "Open for review");
  return { title: doc.title, node: el("div", { class: "page reading" }, el("article", {},
    head(doc.title, doc.description && words(doc.description, { repo, path: doc.path }), tabs, ask),
    el("div", { class: "card status" }, el("div", { class: "line" }, state(item), el("span", { class: "sub" }, item.active ? steps(item) : doc.completed_at && `Completed ${date(doc.completed_at)}`)), track(item),
      item.review?.approval === "approved" && el("p", { class: "sub" }, `Approved${item.review.revision ? `, revision ${item.review.revision}` : ""}. ${item.active ? "Ticking steps keeps the approval, other edits need a new one." : ""}`),
      key === "waiting" && el("p", { class: "sub" }, `Revision ${item.review.revision}, sent ${when(item.review.submitted_at)}. `, el("a", { href: `${to}/review` }, "Read and decide")),
      item.active && item.missing.length > 0 && el("p", { class: "sub bad" }, `Still missing: ${item.missing.join(", ")}.`),
      item.active && item.open_questions.length > 0 && el("div", {}, el("p", { class: "sub bad" }, "Open questions:"), el("ul", {}, item.open_questions.map((text) => el("li", {}, words(text, { repo, path: item.path }))))),
      key === "stale" && copier("Copy a request for your agent", () => `Is the work in ${item.path} still open? If so, update the plan. If not, move it to docs/exec-plans/completed/.\n`, "Copied. Paste it to your agent.")),
    stand(repo, { ...doc, standing: "stable", type: "Exec Plan" }), belongs(repo, doc), text(repo, doc, item, quality), history(repo, item, to)), aside(repo, doc)) };
}
