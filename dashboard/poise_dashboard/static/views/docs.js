// Specs, decisions and the other documents: a list, and the one you picked beside it.

import { date, el, icon, plural } from "../dom.js";
import { choices, criteria, dated, find, grouped, href, lifeOf, listed, nameOf, newest, numberOf, planDoc } from "../model.js";
import { plain } from "../markdown.js";
import { empty, meter } from "../parts.js";
import { article } from "./document.js";

const KINDS = {
  specs: { title: "Specs", seek: "Find in specs", none: "No specs yet.", how: "A spec says what one part of the product has to do, with criteria to tick off. Ask your agent to write one in docs/product-specs/.", groups: { current: "Current", draft: "Drafts", past: "Replaced" } },
  decisions: { title: "Decisions", seek: "Find in decisions", none: "No decisions yet.", how: "A decision says what was chosen, why, and what not to do. Ask your agent to write one in docs/decisions/.", groups: { draft: "Proposed", current: "In force", past: "No longer in force" } },
  docs: { title: "Docs", seek: "Find in docs", none: "No other documents yet.", how: "Guides and references in docs/ are listed here." },
};
// What the reader looks for stays while the page follows the files, and while they read one after another.
const kept = Object.fromEntries(Object.keys(KINDS).map((page) => [page, { words: "", area: "", check: false }]));

/** The text of a document to look in, made once. */
const texts = new WeakMap();
const textOf = (doc) => { if (!texts.has(doc)) texts.set(doc, `${doc.title} ${numberOf(doc)} ${doc.description} ${doc.tags.join(" ")} ${doc.path} ${doc.body}`.toLowerCase()); return texts.get(doc); };

export function library(page, { repo }, path) {
  const kind = KINDS[page], all = page === "docs" ? listed(repo, page) : newest(listed(repo, page)), made = page === "decisions" ? choices(repo) : [], sought = kept[page];
  const picked = path ? find(repo, path) : null, first = picked || path ? picked : all.find((doc) => lifeOf(doc).check) ?? sorted(page, all)[0];
  if (!all.length && !made.length && !path) return { title: kind.title, node: el("div", { class: "page narrow" }, el("header", { class: "head" }, el("h1", {}, kind.title)), empty(kind.none, kind.how)) };

  const areas = [...new Set(all.flatMap((doc) => doc.tags))].sort((a, b) => a.localeCompare(b)), due = all.filter((doc) => lifeOf(doc).check).length, list = el("div", {}), count = el("p", { class: "hidden", role: "status" });
  if (!areas.includes(sought.area)) sought.area = "";
  if (!due) sought.check = false;
  function draw() {
    const wanted = sought.words.toLowerCase().split(/\s+/).filter(Boolean), has = (text) => wanted.every((word) => text.includes(word)), narrowed = wanted.length > 0 || sought.area || sought.check;
    const found = all.filter((doc) => (!sought.area || doc.tags.includes(sought.area)) && (!sought.check || lifeOf(doc).check) && has(textOf(doc)));
    const small = sought.area || sought.check ? [] : made.filter(({ plan, entry }) => !wanted.length || has(plain([planDoc(repo, plan).title, entry.question, entry.choice, entry.why, entry.rejected].join(" ")).toLowerCase()));
    list.replaceChildren(...[sections(page, found).map(([title, docs]) => [title && el("h2", {}, title, " ", el("small", {}, String(docs.length))), el("ul", {}, docs.map((doc) => row(repo, page, doc, doc === first)))]),
      !found.length && !small.length && el("p", { class: "none" }, narrowed ? "Nothing matches." : kind.none), smaller(repo, small, wanted.length > 0)].flat(3).filter(Boolean));
    count.textContent = narrowed ? `${plural(found.length + small.length, "result")}` : "";
  }
  const change = (what) => { Object.assign(sought, what); draw(); };
  const input = el("input", { id: "sought", type: "search", class: "find", placeholder: kind.seek, "aria-label": kind.seek, value: sought.words, autocomplete: "off", spellcheck: false, oninput: () => change({ words: input.value }) });
  const only = due > 0 && el("button", { type: "button", id: "only", "aria-pressed": String(sought.check), onclick: () => { change({ check: !sought.check }); only.setAttribute("aria-pressed", String(sought.check)); } }, `${due} to check`);
  draw();
  return { title: path && picked ? nameOf(picked) : kind.title, node: el("div", { class: `pane${path ? " picked" : ""}` },
    el("section", { class: "list", "aria-label": kind.title }, el("header", {}, el("h1", {}, kind.title)),
      el("div", { class: "tools" }, input, (areas.length > 1 || only) && el("div", {}, areas.length > 1 && el("select", { id: "area", "aria-label": "Area", onchange: (event) => change({ area: event.target.value }) },
        el("option", { value: "" }, "All areas"), areas.map((name) => el("option", { value: name, selected: name === sought.area }, name))), only)), count, list),
    el("section", { class: "doc", id: "doc", tabIndex: -1, "aria-label": "Document" }, el("a", { class: "up", href: `#/${page}` }, icon("back"), kind.title),
      first ? article(repo, first) : path ? empty("This document is not in the repository.", path) : empty(kind.none, kind.how))) };
}

function sections(page, docs) {
  if (page === "docs") return grouped(docs).map((group) => [group.name, group.docs]);
  const groups = Map.groupBy(docs, (doc) => { const { key, label } = lifeOf(doc); return key === "due" ? (doc.standing === "draft" ? "draft" : "current") : key === "unknown" ? label : key; }), names = KINDS[page].groups;
  return [...Object.keys(names), ...[...groups.keys()].filter((key) => !(key in names)).sort()].filter((key) => groups.has(key)).map((key) => [names[key] ?? `Status “${key}”`, groups.get(key)]);
}
const sorted = (page, docs) => sections(page, docs).flatMap(([, list]) => list);

function row(repo, page, doc, here) {
  const life = lifeOf(doc), met = page === "specs" && life.key !== "past" && criteria(doc), next = doc.superseded_by && find(repo, doc.superseded_by);
  const below = next ? `Now: ${nameOf(next)}` : page === "docs" ? plain(doc.description) || (doc.kind === "entry" ? "What an agent reads first" : "") : [numberOf(doc), dated(doc) && date(dated(doc))].filter(Boolean).join(", ");
  return el("li", {}, el("a", { href: href(repo, doc.path), "aria-current": here && "page", class: life.key === "past" ? "past" : "" },
    el("span", { class: "top" }, el("b", {}, nameOf(doc)), life.key === "due" && el("span", { class: "state late" }, life.label)),
    met ? el("span", { class: "meter" }, meter(met.done, met.total, "criterion", "criteria"), el("small", {}, `${met.done} of ${met.total}`)) : below && el("small", {}, below)));
}

/** What was chosen inside plans: not worth a document of its own, but worth finding again. */
function smaller(repo, made, open) {
  if (!made.length) return null;
  const list = el("ul", {}), fill = () => { if (!list.childNodes.length) list.append(...made.map(({ plan, entry }) => el("li", {}, el("a", { href: href(repo, plan.path, entry.later ? "decision-log" : "decisions") },
    el("b", {}, plain(entry.choice || entry.question)), el("small", {}, [entry.choice && plain(entry.question), `Plan: ${planDoc(repo, plan).title}`].filter(Boolean).join(" · ")))))); };
  if (open) fill();
  return el("details", { open, ontoggle: (event) => event.target.open && fill() }, el("summary", {}, "Smaller choices, made in plans ", el("small", {}, String(made.length))), list);
}
