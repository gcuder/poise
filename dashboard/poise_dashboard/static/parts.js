// Pieces that more than one view shows.

import { copier, copy, el, icon, plural } from "./dom.js";
import { brief, href, progress } from "./model.js";

export const heading = (title, ...actions) => el("header", { class: "heading" }, el("h1", {}, title), actions);
export const section = (id, title, side, ...children) => el("section", { id, class: "block" }, el("div", { class: "title" }, el("h2", {}, title), side), children);
export const empty = (title, text, ...more) => el("div", { class: "empty" }, el("p", { class: "strong" }, title), text && el("p", {}, text), more);
export const button = (to, label, main) => el("a", { href: to, class: `button${main ? " main" : ""}` }, label);

/** One line of a list: what it is, something about it, and what to do with it. */
export const row = ({ sign, title, text, action, more, ...props }) => el("li", { class: "row", ...props }, sign && icon(sign),
  el("div", { class: "about" }, el("p", { class: "name" }, title), text && el("p", { class: "sub" }, text), more), action);
export const rows = (...items) => el("ul", { class: "rows" }, items);
/** A way to another page, over the whole width. */
export const way = (to, text) => el("li", {}, el("a", { class: "way", href: to }, el("span", {}, text), icon("arrow-right")));
export const ways = (...items) => items.flat().some(Boolean) && el("ul", { class: "ways" }, items);
export const all = (to, text) => el("a", { class: "all", href: to }, text, icon("arrow-right"));

/** What a person has to know or do before the rest. `kind`: "yours" when it is their turn. */
export const callout = (kind, title, text, ...actions) => el("div", { class: `callout ${kind}` }, el("div", {}, title && el("p", { class: "name" }, title), text && el("p", { class: "sub" }, text)), actions.some(Boolean) && el("div", { class: "actions" }, actions));
export const calm = (title, text) => el("div", { class: "callout calm" }, icon("circle-check"), el("p", { class: "name" }, title), text && el("p", { class: "sub" }, text));

/** Who wrote a file and where it is. `more`: what else is known about it. */
export const source = (said, path, more) => el("footer", { class: "source" }, said && el("p", {}, said),
  el("button", { type: "button", title: "Copy the path", onclick: () => copy(path, "Path copied.") }, icon("file-text"), el("span", {}, path), icon("copy")), more);

/** One segment per step, so the length of the work is seen with its progress. */
export function track(plan) {
  const { done, total } = progress(plan);
  return total ? meter(plan.steps.map((step) => step.done), steps(plan)) : null;
}
/** The same for the criteria of a spec, the met ones first. */
export const met = (done, total) => meter(Array.from({ length: total }, (_, n) => n < done), `${done} of ${total} met`);
function meter(each, label) {
  const done = each.filter(Boolean).length, many = each.length > 20;
  return el("div", { class: "meter" }, el("span", { class: "track", "aria-hidden": "true" },
    many ? [el("i", { class: "on", css: { flex: String(done) } }), el("i", { css: { flex: String(each.length - done) } })] : each.map((on) => el("i", { class: on ? "on" : "" }))), el("span", {}, label));
}
export const steps = (plan) => { const { done, total } = progress(plan); return total ? `${done} of ${plural(total, "step")}` : "No steps yet"; };

// ── findings ────────────────────────────────────────────────────────────────

/** What a script says, as a sentence. Only `code` is marked up: `__name__` is not bold here. */
const sentence = (text) => text.replace(/^[a-z]/, (letter) => letter.toUpperCase()).replace(/\[((?:'[^']*'(?:, )?)+)\]/g, (_, list) => list.replaceAll("'", ""));
const marked = (text) => text.split(/`([^`]+)`/).map((part, n) => (n % 2 ? el("code", {}, part) : part));
const SAID = { BROKEN_LINK: (text) => `Links to ${text}, which does not exist.`, OKF_STALE: (text) => `The review date has passed: ${text.replace(/^past stale_after /, "")}` };

/** A `docs/…#section` at the end of a fix is where the rule is explained. */
function fix(text, context) {
  return sentence(text).split(/(docs\/[\w./-]+\.md(?:#[\w-]+)?)/).map((part, n) => {
    if (n % 2 === 0) return marked(part);
    const [path, at] = part.split("#"), to = href(context.repo, path, at);
    return to ? el("a", { href: to }, path.split("/").at(-1).replace(/\.md$/, ""), at && `, ${at.replaceAll("-", " ")}`) : el("code", {}, part);
  });
}
export function finding(item, context, sign) {
  const [first, ...more] = item.text.split("\n"), to = href(context.repo, item.path), place = [item.path, item.line > 0 && item.line].filter(Boolean).join(":");
  const said = SAID[item.code]?.(first) ?? sentence(first.replace(/, a later layer\.$/, ", which comes later."));
  return row({ sign, title: to ? el("a", { href: to }, place) : place, text: [marked(/[.!?]$/.test(said) ? said : `${said}.`), item.fix && [" ", fix(item.fix, context)]],
    more: more.length > 0 && el("details", {}, el("summary", {}, "The rule"), more.map((line) => el("p", { class: "sub" }, sentence(line)))), action: copier("Copy fix", () => brief([item])) });
}
