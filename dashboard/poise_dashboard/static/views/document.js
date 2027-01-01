// One document: where it stands, what matters first in its kind, its text, and what it has to do with others.

import { actor, copier, date, el, icon, picker, time } from "../dom.js";
import { criteria, dated, href, lifeOf, nameOf, numberOf, ordered, partsOf, planDoc, relations, warns } from "../model.js";
import { plain } from "../markdown.js";
import { callout, heading, section, source, way, ways } from "../parts.js";
import { show, words } from "../reader.js";

export function article(repo, doc, quality) {
  const met = criteria(doc), parts = (met ? partsOf(doc).filter((part) => part.id !== met.part.id) : ordered(doc)), context = { repo, path: doc.path }, decision = doc.type === "Decision", titled = parts.filter((part) => part.title);
  const above = decision && [numberOf(doc), doc.tags.join(", ").replace(/^[a-z]/, (letter) => letter.toUpperCase())].filter(Boolean);
  const jump = !decision && doc.type !== "Product Spec" && titled.length > 2 && picker("jump", "On this page", [["", "On this page"], ...titled.map((part) => [part.id, plain(part.title)])], "", (id, select) => { select.value = ""; document.getElementById(id)?.scrollIntoView({ block: "start" }); });
  return el("article", { class: decision ? "decision" : "" },
    el("div", { class: "intro" }, above.length > 0 && el("p", { class: "above" }, above.join("  /  ")), heading(nameOf(doc), jump), doc.description && el("p", { class: "lede" }, words(doc.description, context))),
    stand(repo, doc), met && goals(met, context),
    parts.length > 0 && el("div", { class: "prose" }, parts.map((part) => el("section", { class: decision && warns(part) ? "warns" : "" }, part.title && el("h2", { id: part.id }, words(part.title, context)), show(part.blocks, context)))),
    relatives(repo, doc, quality), origins(doc),
    source([doc.generated.by && actor(doc.generated.by), dated(doc) && date(dated(doc))].filter(Boolean).join("  ·  "), doc.path, facts(doc)));
}

/** What a reader has to know before the text. Nothing here writes to the file: it is the agent who does. */
function stand(repo, doc) {
  const life = lifeOf(doc), { next } = relations(repo, doc), decision = doc.type === "Decision", unread = doc.stale && Number.isNaN(Date.parse(doc.stale_after));
  const overdue = unread ? `Its review date cannot be read: “${doc.stale_after}”` : `Review overdue since ${date(doc.stale_after)}`;
  const check = () => `Check ${doc.path} against the code and correct what is no longer true. Then set a new \`stale_after\` in its frontmatter.\n`;
  return [
    doc.problem && callout("late", "The frontmatter of this file cannot be read", `${doc.problem}.`),
    life.key === "past" && callout("plain", decision ? "No longer in effect" : "No longer current", next ? ["Superseded by ", el("a", { href: href(repo, next.path) }, nameOf(next)), "."] : "It is kept for the history."),
    life.key === "draft" && decision && callout("yours", "Proposed decision", ["To approve, copy the instruction and send it to your agent. Copying alone won’t change the decision.", doc.stale && ` ${overdue}.`],
      copier("Copy approval for agent", () => `I accept the decision in ${doc.path}. Set \`status: stable\`${doc.decision_status ? " and `decision_status: accepted`" : ""} in its frontmatter, and bring the docs that depend on it in line.\n`, undefined, true)),
    life.key === "draft" && !decision && callout("plain", "Draft", "Nobody builds on this yet."),
    life.key === "due" && callout("yours", overdue, doc.type === "Product Spec" ? "Ask your agent to verify the criteria against the current code." : "Ask your agent to verify it against the current code.", copier("Copy check for agent", check, undefined, true)),
    life.key === "unknown" && callout("plain", `Its status is “${doc.standing}”`, "OKF knows draft, stable and deprecated, so nobody can tell if this is current."),
  ];
}

/** The criteria as written, each with whether it is met. What the spec says between them stays. */
function goals({ part, done, total }, context) {
  const line = (item) => { const [first, ...rest] = item.blocks; return el("li", {}, icon(item.task ? "circle-check" : "circle"), el("div", {}, first?.kind === "text" ? el("p", {}, words(first.text, context)) : show(first ? [first] : [], context), rest.length > 0 && el("div", { class: "prose" }, show(rest, context))), el("small", { class: item.task ? "" : "late" }, item.task ? "Met" : "Not met")); };
  return section(part.id, `Acceptance criteria · ${done} of ${total} met`, null, part.blocks.map((block) => (block.kind === "list" && block.items.every((item) => item.task !== null) ? el("ul", { class: "goals" }, block.items.map(line)) : el("div", { class: "prose" }, show([block], context)))));
}

const LONG = 6;
/** What it has to do with others. A list of one kind is named in the heading, a mixed one in each line. */
function relatives(repo, doc, quality) {
  const { before, specs, decisions, plans, docs } = relations(repo, doc), broken = doc.type === "Architecture" && quality?.boundaries.violations.length > 0;
  const named = (list, kind) => list.map((item) => ({ kind, name: nameOf(item), to: href(repo, item.path) }));
  const all = [...named(before, "Replaces"), ...named(specs, "Spec"), ...plans.map((plan) => ({ kind: "Plan", name: planDoc(repo, plan).title, to: href(repo, plan.path) })), ...named(decisions, "Decision"), ...docs.flatMap((item) => named([item], item.type === "Reference" ? "Reference" : "Guide"))];
  if (!all.length && !broken) return null;
  const kinds = new Set(all.map((item) => item.kind)), one = kinds.size === 1 && !kinds.has("Replaces") && !broken && all[0].kind.toLowerCase(), line = (item) => way(item.to, one ? item.name : `${item.kind}: ${item.name}`);
  return section("related", one ? `Related ${one}${all.length > 1 ? "s" : ""}` : "Related records", null, ways(broken && way("#/quality", "View import violations"), all.slice(0, LONG).map(line)),
    all.length > LONG && el("details", {}, el("summary", {}, `${all.length - LONG} more`), ways(all.slice(LONG).map(line))));
}

const web = (to) => /^https?:\/\//i.test(to);
/** Where the content comes from. */
function origins(doc) {
  const from = [...(doc.resource ? [{ resource: doc.resource, title: "", author: "", last_modified: "" }] : []), ...doc.sources].filter((item, n, all) => all.findIndex((other) => other.resource === item.resource) === n);
  return from.length > 0 && section("sources", "Sources", null, ways(from.map((item) => {
    const said = [item.title || item.resource.replace(/^https?:\/\//i, ""), item.author && actor(item.author), item.last_modified && `last changed ${date(item.last_modified)}`].filter(Boolean).join(" · ");
    return el("li", {}, web(item.resource) ? el("a", { class: "way", href: item.resource, target: "_blank", rel: "noopener noreferrer" }, el("span", {}, said), icon("external-link")) : el("span", { class: "way" }, said));
  })));
}

/** What else the file says about itself, folded away. */
export function facts(doc) {
  const fact = (name, ...value) => value.some(Boolean) && el("div", {}, el("dt", {}, name), el("dd", {}, value)), broken = doc.links.filter((item) => !item.exists);
  const said = [fact("Last change", doc.changed && [time(doc.changed.at), `: ${doc.changed.subject}`]), fact("Next review", !doc.stale && doc.stale_after && date(doc.stale_after)), fact("Affects", doc.affects.join(", ")), fact("Areas", doc.tags.join(", ")),
    ...Object.entries(doc.extra).filter(([, value]) => typeof value === "string" && value).map(([key, value]) => fact(key.replace(/^x-/, "").replaceAll(/[_-]/g, " "), value)),
    fact("Broken links", broken.length > 0 && el("span", { class: "bad" }, broken.map((item) => item.path).join(", ")))].filter(Boolean);
  return said.length > 0 && el("details", {}, el("summary", {}, "More about this file"), el("dl", { class: "facts" }, said));
}
