// Plans by whose turn it is, and one plan: its steps, its text, or its review.

import { actor, copier, date, el, icon, picker, plural, time, toast, when } from "../dom.js";
import { here, post, token } from "../api.js";
import { blocksOf, branchOf, dated, href, nameOf, planDoc, progress, relations, standing, story, waiting, worktreesOf } from "../model.js";
import { plain } from "../markdown.js";
import { layerLine } from "../line.js";
import { button, calm, callout, empty, heading, row, rows, section, source, steps, way, ways } from "../parts.js";
import { show, words } from "../reader.js";
import { facts } from "./document.js";
import { pageOf } from "./projects.js";

const GROUPS = [["review", "Needs review", ["waiting", "unapproved"]], ["live", "In progress", ["live", "revising"]], ["left", "Left behind", ["finished", "stale", "cancelled"]], ["copy", "Not changed in this worktree", ["copy"]], ["completed", "Completed", ["completed"]]];
const sought = { words: "", tree: "", status: "" }; // stays while the page follows the files

/** Every plan the reader can look at, each once: a worktree carries copies of the plans it did not change. */
function everything(repo, projects) {
  const trees = worktreesOf(projects, here), mine = trees.find((item) => item.id === here), doc = (plan) => planDoc(repo, plan);
  const own = repo.plans.map((plan) => ({ plan, tree: mine, own: true, key: standing(plan).key, title: doc(plan).title, to: `${href(repo, plan.path)}${standing(plan).key === "waiting" ? "/review" : ""}`, ended: doc(plan).completed_at || doc(plan).changed?.at || "", text: `${doc(plan).title} ${doc(plan).description}` }));
  const done = new Set(own.filter((item) => item.key === "completed").map((item) => item.plan.slug));
  const others = trees.filter((tree) => tree !== mine).flatMap((tree) => [...tree.plans, ...tree.finished.filter((plan) => !done.has(plan.slug))].map((plan) => ({ plan, tree, own: false, key: standing(plan).key, title: plan.title, to: pageOf(tree, plan), ended: plan.completed_at || "", text: plan.title })));
  return { trees, all: [...own, ...others] };
}

export function plans({ repo, projects }) {
  const { trees, all } = everything(repo, projects), lists = el("div", { class: "stack" }), several = trees.length > 1, failed = trees.filter((item) => item.problem), reading = trees.filter((item) => item.reading);
  if (!trees.some((item) => item.id === sought.tree)) sought.tree = "";
  function draw() {
    const asked = sought.words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((item) => (sought.tree ? item.tree?.id === sought.tree : item.key !== "copy") && asked.every((word) => item.text.toLowerCase().includes(word)));
    const groups = GROUPS.filter(([id]) => !sought.status || id === sought.status).map(([id, title, keys]) => [id, title, found.filter((item) => keys.includes(item.key))]).filter(([, , list]) => list.length);
    lists.replaceChildren(...(groups.length ? groups.map(([id, title, list]) => section(id, `${title} · ${list.length}`, null, rows((id === "completed" ? list.toSorted((a, b) => b.ended.localeCompare(a.ended)) : list).map((item) => line(repo, item, several)))))
      : [all.length ? el("p", { class: "lede" }, "No plan matches.") : empty("No plans yet.", "Your agent writes one when a task touches more than a few source files. You can also ask for a plan.")]));
  }
  const change = (what) => { Object.assign(sought, what); draw(); };
  const input = el("input", { id: "sought", type: "search", value: sought.words, placeholder: "Find a plan", "aria-label": "Find a plan", autocomplete: "off", spellcheck: false, oninput: () => change({ words: input.value }) });
  draw();
  return { title: "Plans", node: el("div", { class: "page" },
    heading("Plans", several && picker("where", "Worktree", [["", "All worktrees"], ...trees.map((tree) => [tree.id, branchOf(tree)])], sought.tree, (tree) => change({ tree }), "git-branch")),
    all.length > 0 && el("div", { class: "filters" }, el("label", { class: "field" }, icon("search"), input), picker("status", "Status", [["", "All statuses"], ...GROUPS.filter(([id]) => id !== "copy").map(([id, title]) => [id, title])], sought.status, (status) => change({ status }))),
    reading.length > 0 && el("p", { class: "sub" }, `Reading ${reading.map(branchOf).join(", ")}…`),
    failed.length > 0 && callout("late", `The plans of ${failed.map(branchOf).join(", ")} cannot be read`, failed[0].problem), lists) };
}
function line(repo, { plan, tree, own, key, title, to, ended }, several) {
  const { next, total } = progress(plan), branch = several && tree && branchOf(tree), said = (...parts) => parts.filter(Boolean).join("  ·  ");
  if (key === "completed") return el("li", {}, el("a", { class: "done", href: to }, icon("circle-check"), el("span", { class: "name" }, title), !own && el("small", {}, branch), ended && el("time", { dateTime: ended, title: date(ended) }, new Date(ended).toLocaleDateString("en-US", { month: "short", year: "numeric" })), icon("chevron-right")));
  if (["live", "revising", "copy"].includes(key)) return row({ title: el("a", { href: to }, title), text: said(key === "revising" && "Being revised", !own && branch, next ? `Next: ${plain(next)}` : "No open step"), action: el("a", { class: "count", href: to }, steps(plan), icon("chevron-right")) });
  const label = key === "waiting" ? `Revision ${plan.review.revision}` : standing(plan).label === "Not approved" ? "" : standing(plan).label;
  return row({ sign: own ? "list-checks" : "git-branch", title, text: said(branch, label, total ? plural(total, "step") : "No steps yet"), action: button(to, key === "waiting" ? "Review plan" : "Open plan", key === "waiting") });
}

/** The next plan that waits for a decision, in this worktree first. */
export function nextReview({ repo, projects }, slug) {
  const mine = repo.plans.find((item) => item.slug !== slug && standing(item).key === "waiting"), other = waiting(projects, here).find(({ plan }) => standing(plan).key === "waiting");
  return mine ? `${href(repo, mine.path)}/review` : other ? pageOf(other.checkout, other.plan) : "";
}

// ── what a plan changes, on the layers ──────────────────────────────────────

/** The Changes section: the line of layers, then every file in the order of the layers. */
function changes(item, quality, context, written) {
  const { files, whole } = item.changes, layers = quality?.layers.map((layer) => layer.name) ?? [], homes = Map.groupBy(files, (file) => file.home ?? "");
  const touched = new Map(layers.filter((name) => homes.has(name)).map((name) => [name, homes.get(name)]));
  const order = [...layers.filter((name) => homes.has(name)), ...[...homes.keys()].filter((name) => name && !layers.includes(name)).sort(), ...(homes.has("") ? [""] : [])];
  return [
    touched.size > 0 && el("div", { class: "card" }, layerLine(quality, touched)),
    whole ? el("div", { class: "files" }, order.map((name) => el("div", {}, order.length > 1 && el("h3", {}, name || (layers.length ? "Outside the layers" : "Other files")),
      rows(homes.get(name).map((file) => row({ sign: "file-code", title: el("span", { class: `is-${file.state}` }, file.path), text: file.note && words(file.note, context), action: el("span", { class: `level is-${file.state}` }, file.state) }))))))
      : show(written, context)];
}

// ── how it went ─────────────────────────────────────────────────────────────

/** A plan that was completed with its review still open has nothing left to decide. */
const reviewable = (item) => Boolean(item.review?.status) && (item.active || item.review.status !== "pending");

function history(item, to) {
  const events = story(item);
  const said = (round) => round.comments.length > 0 && el("details", {}, el("summary", {}, plural(round.comments.length, "comment")), el("ul", {}, round.comments.map((note) => el("li", {}, note.comment, note.quote && el("span", { class: "sub" }, plain(note.quote))))));
  const event = (one) => {
    if (one.kind === "sent") return [el("p", {}, one.round.status && reviewable(item) ? el("a", { href: `${to}/review` }, `Revision ${one.round.revision}`) : `Revision ${one.round.revision}`, " sent for review"), said(one.round)];
    if (one.kind === "approved") return el("p", {}, el("b", {}, "Approved"), one.by && ` by ${actor(one.by)}`);
    if (one.kind === "cancelled") return el("p", {}, "Review cancelled");
    return [el("p", {}, one.commit.subject), el("p", { class: "sub" }, `${one.commit.id}, ${plural(one.commit.count, "file")}, ${one.commit.by}`)];
  };
  return events.length > 0 && section("history", "History", null, el("ol", { class: "story" }, events.map((one) => el("li", { class: one.kind }, el("div", {}, event(one)), one.at && time(one.at)))),
    !item.review?.rounds?.length && item.approved && el("p", { class: "sub" }, "The review rounds are kept on the machine they happened on."));
}

// ── one plan ────────────────────────────────────────────────────────────────

/** The sections of the text, by the page that shows them. */
function split(doc) {
  const parts = [{ id: "", name: "", title: "", blocks: [] }];
  for (const block of blocksOf(doc)) {
    if (block.kind === "heading" && block.level === 1 && parts.length === 1) continue;
    if (block.kind === "heading" && block.level === 2) parts.push({ id: block.id, title: block.text, name: plain(block.text).toLowerCase(), blocks: [] });
    else if (!(parts.length === 1 && block.kind === "text" && block.text === doc.description)) parts.at(-1).blocks.push(block);
  }
  const filled = parts.filter((part) => part.title || part.blocks.length), log = /^(verification|decision log|outcomes?|progress|retrospective|lessons)/;
  return { steps: filled.filter((part) => part.name === "steps"), log: filled.filter((part) => log.test(part.name)), details: filled.filter((part) => part.name !== "steps" && !log.test(part.name)) };
}
/** "Scope, approach and file changes" */
const listing = (names) => { const text = names.join(", ").replace(/, ([^,]*)$/, " and $1"); return text.charAt(0).toUpperCase() + text.slice(1); };

function work(parts, context) {
  return parts.map((part) => {
    const tasks = part.blocks.flatMap((block) => (block.kind === "list" ? block.items.filter((item) => item.task !== null) : [])), next = tasks.find((item) => !item.task);
    const step = (item) => {
      const [first, ...rest] = item.blocks, sign = icon(item.task ? "square-check" : "square"), text = el("span", { class: "what" }, first?.kind === "text" ? words(first.text, context) : show(first ? [first] : [], context)), up = item === next && el("small", {}, "Up next"), state = el("span", { class: "hidden" }, item.task ? "Done: " : "Open: ");
      const kind = item.task ? "ticked" : item === next ? "next" : "";
      return el("li", { class: kind }, rest.length ? el("details", {}, el("summary", {}, sign, state, text, up, icon("chevron-down")), el("div", { class: "prose" }, show(rest, context))) : el("div", { class: "summary" }, sign, state, text, up));
    };
    return section(part.id, tasks.length ? `Implementation · ${tasks.length - tasks.filter((item) => !item.task).length} of ${tasks.length} complete` : "Implementation", null,
      part.blocks.map((block) => (block.kind === "list" && block.items.some((item) => item.task !== null) ? el("ol", { class: "work" }, block.items.map(step)) : el("div", { class: "prose" }, show([block], context)))));
  });
}

export function plan({ repo, quality, projects, refresh, query }, slug, part) {
  const item = repo.plans.find((other) => other.slug === slug), to = `#/plans/${encodeURIComponent(slug)}`;
  if (!item) return { title: "Not found", crumbs: [["Plans", "#/plans"], ["Not found"]], node: el("div", { class: "page" }, empty("There is no such plan.", "", el("a", { href: "#/plans" }, "Show all plans"))) };
  const doc = planDoc(repo, item), context = { repo, path: doc.path }, parts = split(doc);
  if (part === "review" && reviewable(item)) {
    const next = nextReview({ repo, projects }, slug), crumbs = Object.assign([["Plans", "#/plans"], ["Plan review"]], { back: "#/plans" });
    return { title: `Review: ${doc.title}`, crumbs, action: button(to, "View full plan"), node: el("div", { class: "reviewing", data: { live: "" } },
      repo.view_only && callout("late", "View only", "An agent started this dashboard, so a decision here is not accepted. Run poise in your own terminal to approve or comment."),
      el("iframe", { title: `Review of ${doc.title}`, src: `review/${encodeURIComponent(slug)}/?in=dashboard${next ? "&next=1" : ""}#${token}` })) };
  }
  // A link to a section opens the page that has it.
  const wanted = query.get("at"), holds = (list) => list.some((one) => one.id === wanted || one.blocks.some((block) => block.id === wanted));
  const page = part === "details" || part === "log" ? part : wanted && holds(parts.details) ? "details" : wanted && (wanted === "history" || holds(parts.log)) ? "log" : "";
  const past = history(item, to), names = { details: listing(parts.details.filter((one) => one.title && (one.name !== "summary" || parts.details.length === 1)).map((one) => (one.name === "changes" ? "file changes" : one.name))), log: listing([...parts.log.map((one) => one.name), ...(past ? ["history"] : [])]) };
  const back = (where, name) => el("a", { class: "button", href: where }, icon("arrow-left"), name);
  if (page) {
    return { title: `${names[page]}: ${doc.title}`, crumbs: [["Plans", "#/plans"], [doc.title, to], [names[page]]], action: back(to, "Back to plan"), node: el("div", { class: "page" }, heading(names[page]),
      el("div", { class: "prose" }, parts[page].map((one) => el("section", {}, one.title && el("h2", { id: one.id }, words(one.title, context)), one.name === "changes" && item.changes?.files.length ? changes(item, quality, context, one.blocks) : show(one.blocks, context)))), page === "log" && past) };
  }

  // The repository's own code checks the plan and opens it, as `make review` does.
  const start = async (event) => {
    event.target.disabled = true;
    try { await post(`review/${encodeURIComponent(slug)}/api/submit`, { slug }); await refresh(); location.hash = `${to}/review`; } catch (error) { toast(error.message); event.target.disabled = false; }
  };
  const { key, label } = standing(item), { specs, decisions } = relations(repo, doc), revision = item.review?.revision, ready = item.review?.approval === "approved";
  return { title: doc.title, crumbs: [["Plans", "#/plans"], [doc.title]], action: back("#/plans", "Back to plans"), node: el("div", { class: "page" },
    heading(doc.title, reviewable(item) && key !== "waiting" && button(`${to}/review`, `Review revision ${revision}`)),
    doc.description && el("p", { class: "lede" }, words(doc.description, context)),
    doc.problem && callout("late", "The frontmatter of this file cannot be read", doc.problem),
    key === "waiting" ? callout("yours", "Needs your review", `Revision ${revision}, submitted ${when(item.review.submitted_at)}.`, button(`${to}/review`, "Review plan", true))
      : key === "unapproved" ? callout("yours", label === "Not approved" ? "Needs your approval" : label, "Source edits wait until you approve the plan.", el("button", { type: "button", class: "button main", disabled: repo.view_only, onclick: start }, "Open for review"))
        : !item.active ? calm(`Completed${doc.completed_at ? ` · ${date(doc.completed_at)}` : ""}`, ready && revision ? `Approved, revision ${revision}.` : "")
          : key === "stale" ? callout("late", label, "Ask your agent if the work is still open.", copier("Copy request for agent", () => `Is the work in ${item.path} still open? If so, update the plan. If not, move it to docs/exec-plans/completed/.\n`))
            : ready ? calm(`Approved${revision ? ` · Revision ${revision}` : ""}`, key === "finished" ? "All steps are done. Commit the plan, and it moves to the completed ones." : "Checking off steps keeps approval. Other edits require a new review.") : callout("plain", label),
    item.active && item.missing.length > 0 && callout("late", "Sections are missing", `${item.missing.join(", ")}.`),
    item.active && item.open_questions.length > 0 && callout("late", "Open questions", el("span", { class: "lines" }, item.open_questions.map((text) => el("span", {}, words(text, context))))),
    work(parts.steps, context),
    ways(specs.map((other) => way(href(repo, other.path), `Spec: ${nameOf(other)}`)), decisions.map((other) => way(href(repo, other.path), `Decision: ${nameOf(other)}`)),
      parts.details.length > 0 && way(`${to}/details`, names.details), (parts.log.length > 0 || past) && way(`${to}/log`, names.log)),
    source([doc.generated.by && actor(doc.generated.by), dated(doc) && date(dated(doc))].filter(Boolean).join("  ·  "), doc.path, facts(doc))) };
}
