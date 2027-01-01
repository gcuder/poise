// Specs, decisions and the other documents: a list, and the one you picked beside it.

import { el, icon, plural } from "../dom.js";
import { choices, criteria, find, grouped, href, lifeOf, listed, nameOf, newest, numberOf, planDoc } from "../model.js";
import { plain } from "../markdown.js";
import { empty, heading } from "../parts.js";
import { article } from "./document.js";

const KINDS = {
  specs: { title: "Specs", none: "No specs yet.", how: "A spec says what one part of the product has to do, with criteria to tick off. Ask your agent to write one in docs/product-specs/.", groups: { current: "Current", draft: "Drafts", past: "Superseded" } },
  decisions: { title: "Decisions", none: "No decisions yet.", how: "A decision says what was chosen, why, and what not to do. Ask your agent to write one in docs/decisions/.", groups: { draft: "Proposed", current: "In effect", past: "Superseded" } },
  docs: { title: "Docs", none: "No other documents yet.", how: "Guides and references in docs/ are listed here." },
};
// What the reader looks for stays while the page follows the files, and while they read one after another.
const kept = Object.fromEntries(Object.keys(KINDS).map((page) => [page, { words: "", area: "" }]));

/** The text of a document to look in, made once. */
const texts = new WeakMap();
const textOf = (doc) => { if (!texts.has(doc)) texts.set(doc, `${doc.title} ${numberOf(doc)} ${doc.description} ${doc.tags.join(" ")} ${doc.path} ${doc.body}`.toLowerCase()); return texts.get(doc); };

export function library(page, { repo, quality }, path) {
  const kind = KINDS[page], all = page === "docs" ? listed(repo, page) : newest(listed(repo, page)), made = page === "decisions" ? choices(repo) : [], sought = kept[page], seek = `Search ${page}`;
  const picked = path ? find(repo, path) : null, first = picked || path ? picked : (page !== "docs" && all.find((doc) => lifeOf(doc).check)) || sorted(page, all)[0];
  if (!all.length && !made.length && !path) return { title: kind.title, node: el("div", { class: "page" }, heading(kind.title), empty(kind.none, kind.how)) };

  const areas = [...new Set(all.flatMap((doc) => doc.tags))].sort((a, b) => a.localeCompare(b)), list = el("div", {}), count = el("p", { class: "hidden", role: "status" });
  if (!areas.includes(sought.area)) sought.area = "";
  function draw() {
    const wanted = sought.words.toLowerCase().split(/\s+/).filter(Boolean), has = (text) => wanted.every((word) => text.includes(word)), narrowed = wanted.length > 0 || sought.area;
    const found = all.filter((doc) => (!sought.area || doc.tags.includes(sought.area)) && has(textOf(doc)));
    const small = sought.area ? [] : made.filter(({ plan, entry }) => !wanted.length || has(plain([planDoc(repo, plan).title, entry.question, entry.choice, entry.why, entry.rejected].join(" ")).toLowerCase()));
    list.replaceChildren(...[sections(page, found).map(([title, docs]) => [title && el("h2", {}, page === "docs" ? title : `${title} · ${docs.length}`), el("ul", {}, docs.map((doc) => entry(repo, page, doc, doc === first)))]),
      !found.length && !small.length && el("p", { class: "none" }, narrowed ? "Nothing matches." : kind.none), smaller(repo, small, wanted.length > 0)].flat(3).filter(Boolean));
    count.textContent = narrowed ? `${plural(found.length + small.length, "result")}` : "";
  }
  const change = (what) => { Object.assign(sought, what); draw(); };
  const input = el("input", { id: "sought", type: "search", placeholder: seek, "aria-label": seek, value: sought.words, autocomplete: "off", spellcheck: false, oninput: () => change({ words: input.value }) });
  draw();
  return { title: path && picked ? nameOf(picked) : kind.title, crumbs: [[kind.title]], node: el("div", { class: `pane${path ? " picked" : ""}` },
    el("section", { class: "list", "aria-label": kind.title }, el("h1", {}, kind.title), el("label", { class: "field" }, icon("search"), input),
      areas.length > 1 && el("label", { class: "areas" }, el("select", { id: "area", "aria-label": "Area", onchange: (event) => change({ area: event.target.value }) },
        el("option", { value: "" }, "All areas"), areas.map((name) => el("option", { value: name, selected: name === sought.area }, name))), icon("chevron-down")), count, list),
    el("section", { class: "doc", id: "doc", tabIndex: -1, "aria-label": "Document" }, el("a", { class: "up", href: `#/${page}` }, icon("arrow-left"), kind.title),
      first ? article(repo, first, quality) : path ? empty("This document is not in the repository.", path) : empty(kind.none, kind.how))) };
}

function sections(page, docs) {
  if (page === "docs") return grouped(docs).map((group) => [group.name, group.docs]);
  const groups = Map.groupBy(docs, (doc) => { const { key, label } = lifeOf(doc); return key === "due" ? (doc.standing === "draft" ? "draft" : "current") : key === "unknown" ? label : key; }), names = KINDS[page].groups;
  return [...Object.keys(names), ...[...groups.keys()].filter((key) => !(key in names)).sort()].filter((key) => groups.has(key)).map((key) => [names[key] ?? `Status “${key}”`, groups.get(key)]);
}
const sorted = (page, docs) => sections(page, docs).flatMap(([, list]) => list);

const SIGNS = { due: "calendar-days", draft: "file-pen", past: "file-text", unknown: "file-text" };
function entry(repo, page, doc, here) {
  const life = lifeOf(doc), met = page === "specs" && criteria(doc), group = page === "docs" && grouped([doc])[0].name;
  const sign = page === "decisions" ? life.key === "due" && "calendar-days" : SIGNS[life.key] ?? (page === "docs" ? (group === "Guides" ? "file-text" : "book-open") : met && met.done === met.total ? "circle-check" : "circle-dashed");
  const about = [numberOf(doc), life.label, met && `${met.done} of ${met.total} criteria met`, plain(doc.description)].filter(Boolean).join(" · ");
  return el("li", {}, el("a", { href: href(repo, doc.path), title: about, "aria-current": here && "page" }, sign && icon(sign), el("span", {}, nameOf(doc)), life.key === "due" && el("span", { class: "hidden" }, ", review overdue")));
}

/** What was chosen inside plans: not worth a document of its own, but worth finding again. */
function smaller(repo, made, open) {
  if (!made.length) return null;
  const list = el("ul", {}), fill = () => { if (!list.childNodes.length) list.append(...made.map(({ plan, entry: one }) => el("li", {}, el("a", { href: href(repo, plan.path, one.later ? "decision-log" : "decisions") },
    el("span", {}, plain(one.choice || one.question), el("small", {}, [one.choice && plain(one.question), planDoc(repo, plan).title].filter(Boolean).join(" · "))))))); };
  if (open) fill();
  return el("details", { open, ontoggle: (event) => event.target.open && fill() }, el("summary", {}, icon("chevron-right"), `Plan decisions (${made.length})`), list);
}
