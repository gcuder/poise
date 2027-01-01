// The library: every document by type, as a list or as a map of its links, and one document to read.

import { actor, contents, copier, copy, date, el, time } from "../dom.js";
import { blocksOf, concepts, find, groupOf, grouped, href, linkedFrom, nameOf, TRUST } from "../model.js";
import { plain } from "../markdown.js";
import { empty, head, ring } from "../parts.js";
import { show } from "../reader.js";
import { map } from "./map.js";

const link = (query, change) => {
  const next = new URLSearchParams(query);
  for (const [key, value] of Object.entries(change)) if (value) next.set(key, value); else next.delete(key);
  return `#/docs${next.size ? `?${next}` : ""}`;
};

export function docs({ repo, query }) {
  const all = concepts(repo), asMap = query.get("view") === "map", tag = query.get("tag"), trust = query.get("trust");
  const fits = (doc) => (!tag || doc.tags.includes(tag)) && (!trust || (trust === "stale" ? doc.stale : doc.trust === trust && doc.type !== "Exec Plan" && doc.kind === "concept"));
  const tags = new Map();
  for (const doc of all) for (const name of doc.tags) tags.set(name, (tags.get(name) ?? 0) + 1);
  const list = all.filter(fits), chip = (label, change, on, n) => el("a", { href: link(query, change), class: "filter", "aria-pressed": String(on), role: "button" }, label, n && el("small", {}, String(n)));
  const common = [...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), shown = common.filter(([name], n) => n < 14 || name === tag);

  return { title: "Docs", node: el("div", { class: "page" },
    head("Docs", "What people and agents know about this repository.", el("div", { class: "switch", role: "group", "aria-label": "Show as" },
      el("a", { href: link(query, { view: "" }), "aria-current": !asMap && "true" }, "List"), el("a", { href: link(query, { view: "map" }), "aria-current": asMap && "true" }, "Map"))),
    el("div", { class: "filters" }, trust && chip(trust === "stale" ? "Past the review date" : TRUST[trust]?.label ?? trust, { trust: "" }, true),
      shown.map(([name, n]) => chip(name, { tag: tag === name ? "" : name }, tag === name, n))),
    asMap ? map(repo, all, tag || trust ? new Set(list.map((doc) => doc.path)) : null)
      : list.length ? grouped(list).map((group) => el("section", { class: "block" }, el("div", { class: "title" }, el("h2", {}, group.name)), el("ul", { class: "shelf" }, group.docs.map((doc) => entry(repo, doc)))))
        : empty("No document matches.", "", el("a", { href: "#/docs" }, "Show all documents"))) };
}
function entry(repo, doc) {
  return el("li", {}, el("a", { href: href(repo, doc.path) },
    el("div", {}, el("b", { class: doc.status === "deprecated" ? "past" : "" }, nameOf(doc)), el("p", { class: "sub" }, doc.description || (doc.kind === "entry" ? "What an agent reads first" : doc.path))),
    el("div", { class: "facts" }, doc.status === "deprecated" && el("span", { class: "state" }, doc.decision_status || "deprecated"), doc.status === "draft" && doc.type !== "Exec Plan" && el("span", { class: "state" }, "draft"),
      doc.stale && el("span", { class: "state late" }, "review due"), doc.kind === "concept" && el("span", { class: "trust" }, ring(doc.trust), TRUST[doc.trust].short), doc.changed && time(doc.changed.at))));
}

// ── one document ────────────────────────────────────────────────────────────

export function read({ repo }, path) {
  const doc = find(repo, path);
  if (!doc) return { title: "Not found", node: el("div", { class: "page" }, empty("This document is not in the repository.", path, el("a", { href: "#/docs" }, "Show all documents"))) };
  return { title: doc.title, node: el("div", { class: "page reading" }, el("article", {},
    head(doc.title, doc.description), notices(doc), body(repo, doc)), aside(repo, doc)) };
}

export function notices(doc) {
  const note = (...text) => el("p", { class: "notice" }, text);
  return [
    doc.problem && note("The frontmatter of this file cannot be read: ", doc.problem, "."),
    doc.stale && note(`This was due for a review on ${date(doc.stale_after)}. It may no longer match the code. `,
      copier("Copy a request for your agent", () => `Check ${doc.path} against the code and correct what is no longer true. Then set a new \`stale_after\` in its frontmatter.\n`, "Copied. Paste it to your agent.")),
    doc.status === "deprecated" && note(doc.decision_status === "superseded" ? "Another decision replaced this one. It is kept for the history." : "No longer current. It is kept for the history."),
  ];
}
/** The text without its first heading, which the page already shows. */
export function body(repo, doc, leave = () => false) {
  const blocks = blocksOf(doc).filter((block, n, all) => !(block.kind === "heading" && block.level === 1 && all.findIndex((item) => item.kind === "heading") === n) && !leave(block));
  return el("div", { class: "prose" }, show(blocks, { repo, path: doc.path }));
}

export function aside(repo, doc, ...extra) {
  const from = linkedFrom(repo, doc.path), to = doc.links.map((item) => find(repo, item.path)).filter((item) => item && ["concept", "entry"].includes(item.kind) && !from.includes(item)), broken = doc.links.filter((item) => !item.exists);
  const fact = (name, ...value) => value.some(Boolean) && [el("dt", {}, name), el("dd", {}, value)];
  const last = doc.verified.toSorted((a, b) => b.at.localeCompare(a.at))[0];
  const links = (name, list) => list.length > 0 && el("div", { class: "links" }, el("h2", {}, name), list.map((item) => el("a", { href: href(repo, item.path) }, nameOf(item), el("small", {}, groupOf(item).replace(/s$/, "")))));
  return el("aside", {},
    contents(blocksOf(doc).filter((block) => block.kind === "heading" && (block.level === 2 || block.level === 3)).map((block) => ({ id: block.id, text: plain(block.text), level: block.level }))),
    extra,
    el("div", { class: "about" }, el("h2", {}, "About this page"), el("dl", {},
      doc.kind === "concept" && fact("Trust", ring(doc.trust), " ", TRUST[doc.trust].label, last && el("small", {}, `${actor(last.by)}, `, time(last.at))),
      fact("Written by", doc.generated.by && actor(doc.generated.by), doc.generated.at && el("small", {}, time(doc.generated.at))),
      fact("Changed", doc.changed && time(doc.changed.at), doc.changed && el("small", {}, doc.changed.subject)),
      fact("Review by", doc.stale_after && date(doc.stale_after)),
      fact("Decision", doc.decision_status),
      fact("Affects", doc.affects.join(", ")),
      /^https?:\/\//.test(doc.resource) && fact("Source", el("a", { href: doc.resource, target: "_blank", rel: "noopener noreferrer" }, doc.resource.replace(/^https?:\/\//, ""))),
      Object.entries(doc.extra).filter(([, value]) => typeof value === "string" && value).map(([key, value]) => fact(key.replaceAll("_", " "), value)),
      fact("File", el("button", { type: "button", class: "file", title: "Copy the path", onclick: () => copy(doc.path, "Path copied.") }, doc.path)),
      doc.tags.length > 0 && fact("Tags", el("span", { class: "tags" }, doc.tags.map((tag) => el("a", { href: `#/docs?tag=${encodeURIComponent(tag)}` }, tag)))))),
    links("Linked from", from), links("Links to", to),
    broken.length > 0 && el("div", { class: "links" }, el("h2", {}, "Broken links"), broken.map((item) => el("span", { class: "missing" }, item.path))));
}
