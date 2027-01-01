// One document: where it stands, what matters first in its kind, what it has to do with others, and its text.

import { actor, contents, copier, copy, date, el, plural, time } from "../dom.js";
import { blocksOf, criteria, dated, href, lifeOf, nameOf, numberOf, ordered, partsOf, planDoc, progress, relations, standing, warns } from "../model.js";
import { plain } from "../markdown.js";
import { head } from "../parts.js";
import { show, words } from "../reader.js";

export function article(repo, doc) {
  const met = criteria(doc), parts = (met ? partsOf(doc).filter((part) => part.id !== met.part.id) : ordered(doc)), kin = relatives(repo, doc), context = { repo, path: doc.path };
  const long = doc.type !== "Product Spec" && doc.type !== "Decision" && parts.filter((part) => part.title).length > 4;
  return el("article", {}, head(nameOf(doc), doc.description && words(doc.description, context)), stand(repo, doc),
    long && el("details", { class: "jumps" }, el("summary", {}, "On this page"), el("ul", {}, parts.filter((part) => part.title).map((part) => el("li", {}, el("a", { href: href(repo, doc.path, part.id), onclick: (event) => { event.preventDefault(); document.getElementById(part.id)?.scrollIntoView({ block: "start" }); } }, plain(part.title)))))),
    met && goals(met, context), met && kin,
    el("div", { class: "prose" }, parts.map((part) => el("section", { class: doc.type === "Decision" && warns(part) ? "warns" : "" }, part.title && el("h2", { id: part.id }, words(part.title, context)), show(part.blocks, context)))),
    sources(doc), !met && kin, facts(doc));
}

/** What a reader has to know before the text. Nothing here writes to the file: it is the agent who does. */
export function stand(repo, doc) {
  const life = lifeOf(doc), { next } = relations(repo, doc), decision = doc.type === "Decision", box = (kind, ...inside) => el("div", { class: `stand ${kind}` }, inside);
  const ask = (label, text) => copier(label, () => text, "Copied. Paste it to your agent."), wrote = doc.generated.by && `${actor(doc.generated.by)} wrote it${dated(doc) ? ` on ${date(dated(doc))}` : ""}.`;
  const review = `Check ${doc.path} against the code and correct what is no longer true. Then set a new \`stale_after\` in its frontmatter.\n`;
  const due = doc.stale && el("p", {}, Number.isNaN(Date.parse(doc.stale_after)) ? [el("b", {}, "Its check date cannot be read: "), `“${doc.stale_after}”.`] : [el("b", {}, `Due for a check since ${date(doc.stale_after)}.`), " It may no longer match the code."]);
  return [
    doc.problem && box("late", el("p", {}, el("b", {}, "The frontmatter of this file cannot be read: "), doc.problem, ".")),
    life.key === "past" && box("", el("p", {}, el("b", {}, decision ? "No longer in force." : "No longer current."), next ? [" Replaced by ", el("a", { href: href(repo, next.path) }, nameOf(next)), "."] : " It is kept for the history.")),
    life.key === "draft" && decision && box("late", el("p", {}, el("b", {}, "Proposed, not in force yet."), wrote && ` ${wrote}`), due,
      ask("Copy your approval for the agent", `I accept the decision in ${doc.path}. Set \`status: stable\`${doc.decision_status ? " and `decision_status: accepted`" : ""} in its frontmatter, and bring the docs that depend on it in line.\n`)),
    life.key === "draft" && !decision && box("", el("p", {}, el("b", {}, "A draft."), wrote && ` ${wrote}`)),
    life.key === "due" && box("late", due, ask("Copy the check for your agent", review)),
    life.key === "unknown" && box("", el("p", {}, el("b", {}, `Its status is “${doc.standing}”.`), " OKF knows draft, stable and deprecated, so nobody can tell if this is current.")),
    life.key === "current" && decision && el("p", { class: "calm" }, el("b", {}, "In force"), dated(doc) && ` since ${date(dated(doc))}`, "."),
  ];
}

/** The criteria. Open ones come first, unless the spec groups or explains them: then they stay as written. */
function goals({ part, items, done, total }, context) {
  const list = part.blocks.length === 1 && { ...part.blocks[0], items: [...items.filter((item) => !item.task), ...items.filter((item) => item.task)] };
  return el("section", { class: "goals" }, el("h2", { id: part.id }, done === total ? "All criteria met" : `${done} of ${plural(total, "criterion", "criteria")} met`), el("div", { class: "prose" }, show(list ? [list] : part.blocks, context)));
}

const LONG = 5;
/** A heading and its rows, the rest folded away when there are many. */
export function related(title, rows) {
  return rows.length > 0 && el("section", { class: "related" }, el("h2", {}, title), el("ul", {}, rows.slice(0, LONG)),
    rows.length > LONG && el("details", {}, el("summary", {}, `${rows.length - LONG} more`), el("ul", {}, rows.slice(LONG))));
}
export function docRow(repo, doc, kind = "") {
  const life = lifeOf(doc), said = [kind, ["past", "draft"].includes(life.key) && life.label].filter(Boolean).join(", ");
  return el("li", {}, el("a", { href: href(repo, doc.path) }, el("b", {}, nameOf(doc)), el("small", {}, [said, plain(doc.description)].filter(Boolean).join(". "))));
}
function planRow(repo, plan) {
  const { done, total } = progress(plan), doc = planDoc(repo, plan);
  return el("li", {}, el("a", { href: href(repo, plan.path) }, el("b", {}, doc.title), el("small", {}, plan.active ? `${standing(plan).label}${total ? `, ${done} of ${plural(total, "step")}` : ""}` : `Completed${doc.completed_at ? ` ${date(doc.completed_at)}` : ""}`)));
}
function relatives(repo, doc) {
  const { before, specs, decisions, builds, built, plans, docs } = relations(repo, doc), rows = (list, kind) => list.map((item) => docRow(repo, item, kind)), work = plans.map((plan) => planRow(repo, plan));
  const all = (doc.type === "Decision" ? [["Specs it shapes", rows(specs)], ["Builds on", rows(builds)], ["Decisions that build on it", rows(built)], ["Replaces", rows(before)], ["Plans that carried it out", work]]
    : doc.type === "Product Spec" ? [["Why it is like this", rows(decisions)], ["Work on it", work], ["Replaces", rows(before)], ["Other specs", rows(specs)]]
      : [["Decisions", rows(decisions)], ["Specs", rows(specs)], ["Replaces", rows(before)], ["Plans", work]]).concat([["Other documents", rows(docs)]]).map(([title, list]) => related(title, list)).filter(Boolean);
  return all.length > 0 && el("div", { class: "relatives" }, all);
}

const web = (to) => /^https?:\/\//i.test(to);
function sources(doc) {
  const from = [...(doc.resource ? [{ resource: doc.resource, title: "", author: "", last_modified: "" }] : []), ...doc.sources].filter((item, n, all) => all.findIndex((other) => other.resource === item.resource) === n);
  return related("Sources", from.map((item) => {
    const said = [item.author && actor(item.author), item.last_modified && `last changed ${date(item.last_modified)}`].filter(Boolean).join(", "), inside = [el("b", {}, item.title || item.resource.replace(/^https?:\/\//i, "")), said && el("small", {}, said)];
    return el("li", {}, web(item.resource) ? el("a", { href: item.resource, target: "_blank", rel: "noopener noreferrer" }, inside) : el("div", {}, inside));
  }));
}

function facts(doc) {
  const fact = (name, ...value) => value.some(Boolean) && el("div", {}, el("dt", {}, name), el("dd", {}, value)), broken = doc.links.filter((item) => !item.exists);
  return el("dl", { class: "facts" },
    fact("Number", numberOf(doc)),
    fact("Written by", doc.generated.by && actor(doc.generated.by), doc.generated.at && `, ${date(doc.generated.at)}`),
    fact("Last change", doc.changed && [time(doc.changed.at), `: ${doc.changed.subject}`]),
    fact("Next check", !doc.stale && doc.stale_after && date(doc.stale_after)),
    fact("Affects", doc.affects.join(", ")),
    fact("Areas", doc.tags.join(", ")),
    Object.entries(doc.extra).filter(([, value]) => typeof value === "string" && value).map(([key, value]) => fact(key.replace(/^x-/, "").replaceAll(/[_-]/g, " "), value)),
    fact("Broken links", broken.length > 0 && el("span", { class: "missing" }, broken.map((item) => item.path).join(", "))),
    fact("File", el("button", { type: "button", class: "file", title: "Copy the path", onclick: () => copy(doc.path, "Path copied.") }, doc.path)));
}

// ── for the page of a plan, which has its own order ─────────────────────────

/** The text without its first heading, which the page already shows. */
export function body(repo, doc, leave = () => false) {
  const blocks = blocksOf(doc).filter((block, n, all) => !(block.kind === "heading" && block.level === 1 && all.findIndex((item) => item.kind === "heading") === n) && !leave(block));
  return el("div", { class: "prose" }, show(blocks, { repo, path: doc.path }));
}
export function aside(repo, doc) {
  return el("aside", {},
    contents(blocksOf(doc).filter((block) => block.kind === "heading" && (block.level === 2 || block.level === 3)).map((block) => ({ id: block.id, text: plain(block.text), level: block.level }))),
    el("div", {}, el("h2", {}, "About this plan"), facts(doc)));
}
/** The specs and decisions a plan is there for. */
export function belongs(repo, doc) {
  const { specs, decisions } = relations(repo, doc);
  return related("Belongs to", [...specs.map((item) => docRow(repo, item, "Spec")), ...decisions.map((item) => docRow(repo, item, "Decision"))]);
}
