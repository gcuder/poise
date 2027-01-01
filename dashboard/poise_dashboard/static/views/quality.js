// What the checks say about the code, what the sweep says about the docs, and
// what people wrote down in docs/quality.md.

import { contents, copier, counted, el, plural, when } from "../dom.js";
import { brief, docFindings, find, findings, href, register } from "../model.js";
import { layerLine } from "../line.js";
import { findingList, head, section } from "../parts.js";
import { words } from "../reader.js";

const passed = (text) => el("p", { class: "passed" }, el("span", { "aria-hidden": "true" }, "✓"), text);
const agent = (items, intro) => items.length > 0 && copier("Copy for your agent", () => brief(items, intro), "Copied. Paste it to your agent.");

export function quality({ repo, quality: found, problem, checked, check }) {
  const context = { repo, path: "docs/quality.md" }, again = el("button", { type: "button", class: "button", onclick: async () => { again.disabled = true; await check(); } }, "Check again");
  if (!found) return { title: "Quality", node: el("div", { class: "page" }, head("Quality", problem ? `The checks could not run. ${problem}` : "Checking the code…", problem && again)) };

  const { boundaries, style, largest } = found, docs = docFindings(found), total = findings(found).length + docs.length, known = find(repo, "docs/quality.md"), sections = known ? register(known.body) : [];
  const parts = [
    { id: "boundaries", text: "Boundaries", count: boundaries.violations.length, side: agent(boundaries.violations), node: [
      found.layers.length > 0 && el("div", { class: "card wide" }, layerLine(found)),
      !found.layers.length && el("p", { class: "sub" }, "No layers are set, so the order of imports is not checked. ", el("a", { href: "#/settings" }, "Add them in Settings"), "."),
      boundaries.violations.length ? findingList(boundaries.violations, context) : passed(`${plural(boundaries.files, "file")} checked, every import is allowed.`),
      boundaries.unread.length > 0 && el("p", { class: "sub" }, `Imports in ${boundaries.unread.join(", ")} files are not checked. Poise cannot read them.`)] },
    { id: "style", text: "Style", count: style.violations.length, side: agent(style.violations), node: [
      style.violations.length ? findingList(style.violations, context) : passed(`${plural(style.files, "file")} checked, no rule is broken.`)] },
    largest.length > 0 && { id: "size", text: "Largest files", node: sizes(largest, style.max_file_lines) },
    { id: "docs", text: "Docs", count: docs.length, side: agent(docs, "Fix these problems in docs/."), node: docs.length ? findingList(docs, context) : passed("Links, listings and frontmatter are in order.") },
    ...sections.map((part) => ({ id: `known-${part.id}`, text: part.title, node: entries(part, context) })),
  ].filter(Boolean);
  const first = sections.length && parts.find((part) => part.id.startsWith("known-"));
  return { title: "Quality", node: el("div", { class: "page reading" }, el("article", {},
    head(total ? `${counted(total, "finding")}.` : "No findings.", `Checked ${plural(Math.max(boundaries.files, style.files), "file")} ${when(checked)}.`, again),
    parts.map((part) => [part === first && el("p", { class: "from" }, "Written down by your team in ", el("a", { href: href(repo, known.path) }, "Quality")), section(part.id, part.text, part.side, part.node)])),
  el("aside", {}, contents(parts, "Checks"))) };
}

/** Lines of code against the limit: the tick is where a file is too long. */
function sizes(largest, limit) {
  const most = Math.max(limit * 1.1, ...largest.map((file) => file.lines));
  return el("div", { class: "card sizes", css: { "--limit": `${(limit / most) * 100}%` } }, el("div", { class: "size top", "aria-hidden": "true" }, el("span"), el("span", { class: "scale" }, el("b", {}, `limit ${limit}`)), el("span")),
    largest.map((file) => el("div", { class: `size${file.lines > limit ? " over" : ""}` }, el("span", { class: "mono", title: file.path }, file.path), el("span", { class: "bar" }, el("i", { css: { width: `${(file.lines / most) * 100}%` } })),
      el("span", { class: "number" }, file.lines.toLocaleString("en-GB"), file.lines > limit && el("span", { class: "hidden" }, " lines, over the limit")))));
}
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
function entries(part, context) {
  const sorted = part.entries.toSorted((a, b) => (RANK[a.priority.toLowerCase()] ?? 9) - (RANK[b.priority.toLowerCase()] ?? 9));
  return el("ul", { class: "register" }, sorted.map((item) => el("li", {}, el("div", {}, item.text && el("p", {}, words(item.text, context)), item.area && el("p", { class: "sub" }, words(item.area, context))),
    item.priority && el("span", { class: `state ${/^(high|critical)$/i.test(item.priority) ? "late" : ""}` }, item.priority))));
}
