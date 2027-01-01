// Plans by whose turn it is, and one plan: the living file, or its review.

import { copier, date, el, toast, when } from "../dom.js";
import { post, token } from "../api.js";
import { href, planDoc, progress, standing } from "../model.js";
import { empty, head, section, state, steps, track } from "../parts.js";
import { words } from "../reader.js";
import { aside, body, notices } from "./docs.js";

export function plans({ repo }) {
  const by = (...keys) => repo.plans.filter((plan) => keys.includes(standing(plan).key));
  const ended = (plan) => planDoc(repo, plan).completed_at || planDoc(repo, plan).changed?.at || "";
  const done = by("completed").sort((a, b) => ended(b).localeCompare(ended(a)));
  const group = (id, title, list) => list.length > 0 && section(id, title, null, el("ul", { class: "rows" }, list.map((plan) => row(repo, plan))));
  const months = Map.groupBy(done, (plan) => (ended(plan) ? new Date(ended(plan)).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) : "Undated"));
  return { title: "Plans", node: el("div", { class: "page narrow" }, head("Plans", "Larger changes are written down before they are made."),
    !repo.plans.length && empty("No plans yet.", "Your agent writes one when a task touches more than a few source files. You can also ask for a plan."),
    group("yours", "Waiting for you", by("waiting", "unapproved")), group("live", "In progress", by("live", "revising")), group("left", "Left behind", by("finished", "stale", "cancelled")),
    done.length > 0 && section("completed", "Completed", null, [...months].map(([month, list]) => el("div", { class: "month" }, el("h3", {}, month), el("ul", {}, list.map((plan) => past(repo, plan))))))) };
}
const past = (repo, plan) => el("li", {}, el("a", { href: href(repo, plan.path) }, el("b", {}, planDoc(repo, plan).title), el("span", { class: "sub" }, planDoc(repo, plan).description)));
function row(repo, plan) {
  const doc = planDoc(repo, plan), { next } = progress(plan), to = href(repo, plan.path), key = standing(plan).key;
  return el("li", {}, el("a", { class: "plan", href: key === "waiting" ? `${to}/review` : to }, el("div", { class: "line" }, el("b", {}, doc.title), state(plan)),
    doc.description && el("p", {}, doc.description), track(plan), el("p", { class: "sub" }, steps(plan), next && [". Next: ", words(next, { repo, path: plan.path })])));
}

// ── one plan ────────────────────────────────────────────────────────────────

export function plan({ repo, refresh }, slug, reviewing) {
  const item = repo.plans.find((other) => other.slug === slug), to = `#/plans/${encodeURIComponent(slug)}`;
  if (!item) return { title: "Not found", node: el("div", { class: "page" }, empty("There is no such plan.", "", el("a", { href: "#/plans" }, "Show all plans"))) };
  const doc = planDoc(repo, item), tabs = item.review?.status && el("div", { class: "switch", role: "group", "aria-label": "Show" },
    el("a", { href: to, "aria-current": !reviewing && "true" }, "Plan"), el("a", { href: `${to}/review`, "aria-current": reviewing && "true" }, "Review"));
  if (reviewing && item.review?.status) {
    return { title: `Review: ${doc.title}`, node: el("div", { class: "reviewing", data: { live: "" } }, el("div", { class: "strip" }, el("a", { href: "#/plans" }, "Plans"), el("b", {}, doc.title), tabs),
      repo.view_only && el("p", { class: "notice" }, "An agent started this dashboard, so a decision here is not accepted. Run poise-dashboard in your own terminal to approve or comment."),
      el("iframe", { title: `Review of ${doc.title}`, src: `/review/${encodeURIComponent(slug)}/#${token}` })) };
  }
  // The repository's own code checks the plan and opens it, as `make review` does.
  const start = async (event) => {
    event.target.disabled = true;
    try { await post(`/review/${encodeURIComponent(slug)}/api/submit`, { slug }); await refresh(); location.hash = `${to}/review`; } catch (error) { toast(error.message); event.target.disabled = false; }
  };
  const { key } = standing(item), ask = key === "unapproved" && el("button", { type: "button", class: "button main", disabled: repo.view_only, onclick: start }, "Open for review");
  return { title: doc.title, node: el("div", { class: "page reading" }, el("article", {},
    head(doc.title, doc.description, tabs, ask),
    el("div", { class: "card status" }, el("div", { class: "line" }, state(item), el("span", { class: "sub" }, item.active ? steps(item) : doc.completed_at && `Completed ${date(doc.completed_at)}`)), track(item),
      item.review?.approval === "approved" && el("p", { class: "sub" }, `Approved${item.review.revision ? `, revision ${item.review.revision}` : ""}. Ticking steps keeps the approval, other edits need a new one.`),
      key === "waiting" && el("p", { class: "sub" }, `Revision ${item.review.revision}, sent ${when(item.review.submitted_at)}. `, el("a", { href: `${to}/review` }, "Read and decide")),
      item.active && item.missing.length > 0 && el("p", { class: "sub bad" }, `Still missing: ${item.missing.join(", ")}.`),
      item.active && item.open_questions.length > 0 && el("div", {}, el("p", { class: "sub bad" }, "Open questions:"), el("ul", {}, item.open_questions.map((text) => el("li", {}, words(text, { repo, path: item.path }))))),
      key === "stale" && copier("Copy a request for your agent", () => `Is the work in ${item.path} still open? If so, update the plan. If not, move it to docs/exec-plans/completed/.\n`, "Copied. Paste it to your agent.")),
    notices({ ...doc, status: "" }), body(repo, doc, (block) => block.kind === "text" && block.text === doc.description)), aside(repo, doc)) };
}
