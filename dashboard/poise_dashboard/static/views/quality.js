// What the checks say about the code, what the sweep says about the docs, and
// what people wrote down in docs/quality.md.

import { copier, date, el, icon, plural, when } from "../dom.js";
import { brief, docFindings, find, findings, href, nameOf, pageOf, register } from "../model.js";
import { button, finding, heading, row, rows, section, way, ways } from "../parts.js";
import { words } from "../reader.js";

const passed = (text) => el("p", { class: "fine" }, icon("circle-check"), text);
const back = { crumbs: (name) => [["Quality", "#/quality"], [name]], action: () => el("a", { class: "button", href: "#/quality" }, icon("arrow-left"), "Back to quality") };
const many = (text, n) => (n ? `${text} · ${n}` : text);

export function quality({ repo, quality: found, problem, checked, check }, part) {
  const context = { repo, path: "docs/quality.md" };
  const again = el("button", { type: "button", class: "text", onclick: async () => { again.disabled = true; try { await check(); } catch { again.disabled = false; } } }, "Check again");
  if (!found) return { title: "Quality", node: el("div", { class: "page" }, heading("Quality"), el("p", { class: "lede" }, problem ? [`The checks could not run. ${problem} `, again] : "Checking the code…")) };

  const { boundaries, style, largest } = found, slop = found.slop ?? { on: false, groups: [], files: 0, violations: [], notes: [] }, docs = docFindings(found), code = findings(found), due = docs.filter((item) => item.code === "OKF_STALE" && find(repo, item.path)), other = docs.filter((item) => !due.includes(item));
  const known = find(repo, "docs/quality.md"), noted = known ? register(known.body) : [], names = noted.map((item, n) => (n ? item.title.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase()) : item.title));
  if (part === "size") return { title: "Largest files", crumbs: back.crumbs("Largest files"), action: back.action(), node: el("div", { class: "page" }, heading("Largest files"), el("p", { class: "lede" }, `The limit is ${plural(style.max_file_lines, "line")}.`), sizes(largest, style.max_file_lines)) };
  if (part === "known") return { title: "Known issues", crumbs: back.crumbs("Known issues"), action: back.action(), node: el("div", { class: "page" }, heading("Known issues"),
    el("p", { class: "lede" }, "Written down by your team in ", known ? el("a", { href: href(repo, known.path) }, known.path) : "docs/quality.md", "."), noted.map((item) => section(`known-${item.id}`, item.title, null, entries(item, context)))) };

  const problems = [code.length && plural(code.length, "code issue"), due.length && `${due.length} overdue ${due.length === 1 ? { specs: "spec", decisions: "decision" }[pageOf(find(repo, due[0].path))] ?? "document" : "documents"}`, other.length && `${plural(other.length, "problem")} in the docs`].filter(Boolean);
  return { title: "Quality", node: el("div", { class: "page" },
    heading("Quality", code.length > 0 && copier(`Copy ${plural(code.length, "code finding")}`, () => brief(code), undefined, true)),
    el("p", { class: "lede" }, `${plural(Math.max(boundaries.files, style.files), "file")} checked ${when(checked)}. ${problems.length ? `${problems.join(" and ").replace(/ and (?=.* and )/, ", ")}.` : "No issues."} `, again),
    section("boundaries", many("Import violations", boundaries.violations.length), null,
      boundaries.violations.length ? rows(boundaries.violations.map((item) => finding(item, context, "triangle-alert"))) : found.layers.length ? passed("Every import is allowed.") : el("p", { class: "lede" }, "No layers are set, so the order of imports is not checked."),
      boundaries.unread.length > 0 && el("p", { class: "sub" }, `Imports in ${boundaries.unread.join(", ")} files are not checked. Poise cannot read them.`), ways(way("#/settings/layers?from=quality", found.layers.length ? "Review layer order in settings" : "Set the layers in settings"))),
    section("style", many("Style", style.violations.length), null, style.violations.length ? rows(style.violations.map((item) => finding(item, context, /\blines\b/.test(item.text) ? "file-code" : "code-xml"))) : passed("No rule is broken."), ways(way("#/settings/style?from=quality", "Edit code style rules"))),
    section("slop", many("slop-guard", slop.violations.length), null,
      !slop.on ? el("p", { class: "lede" }, "Off. Rules against code that proves less than it could, for Python, TypeScript and JavaScript.")
        : slop.violations.length ? rows(slop.violations.map((item) => finding(item, context, "ban"))) : !slop.notes.length && passed(`Nothing found by ${slop.groups.join(", ").replace(/, ([^,]*)$/, " and $1")}.`),
      slop.notes.map((note) => el("p", { class: "sub" }, note)), ways(way("#/settings/slop?from=quality", slop.on ? "Edit slop-guard rule groups" : "Enable rule groups in settings"))),
    section("docs", many("Documentation", docs.length), null, docs.length ? rows(due.map((item) => {
      const doc = find(repo, item.path);
      return row({ sign: "calendar-days", title: nameOf(doc), text: Number.isNaN(Date.parse(doc.stale_after)) ? `Its review date cannot be read: “${doc.stale_after}”.` : `Review overdue since ${date(doc.stale_after)}.`, action: button(href(repo, doc.path), `Review ${{ specs: "spec", decisions: "decision" }[pageOf(doc)] ?? "document"}`) });
    }), other.map((item) => finding(item, context, "file-text"))) : passed("Links, listings and frontmatter are in order.")),
    ways(largest.length > 0 && way("#/quality/size", "Largest files"), noted.length > 0 && way("#/quality/known", names.join(", ").replace(/, ([^,]*)$/, " and $1")))) };
}

/** Lines of code against the limit: the tick is where a file is too long. */
function sizes(largest, limit) {
  const most = Math.max(limit * 1.1, ...largest.map((file) => file.lines));
  return el("div", { class: "sizes", css: { "--limit": `${(limit / most) * 100}%` } }, el("div", { class: "size top", "aria-hidden": "true" }, el("span"), el("span", { class: "scale" }, el("b", {}, `limit ${limit}`)), el("span")),
    largest.map((file) => el("div", { class: `size${file.lines > limit ? " over" : ""}` }, el("span", { class: "path", title: file.path }, file.path), el("span", { class: "bar" }, el("i", { css: { width: `${(file.lines / most) * 100}%` } })),
      el("span", { class: "number" }, file.lines.toLocaleString("en-US"), file.lines > limit && el("span", { class: "hidden" }, " lines, over the limit")))));
}
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
function entries(part, context) {
  const sorted = part.entries.toSorted((a, b) => (RANK[a.priority.toLowerCase()] ?? 9) - (RANK[b.priority.toLowerCase()] ?? 9));
  return rows(sorted.map((item) => row({ title: words(item.text || item.area, context), text: item.text && item.area && words(item.area, context), action: item.priority && el("span", { class: `level${/^(high|critical)$/i.test(item.priority) ? " late" : ""}` }, item.priority) })));
}
