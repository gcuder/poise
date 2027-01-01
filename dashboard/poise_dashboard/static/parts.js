// Pieces that more than one view shows.

import { el, icon, copier, plural } from "./dom.js";
import { brief, href, progress, standing } from "./model.js";

export const head = (title, text, ...actions) => el("header", { class: "head" }, el("div", {}, el("h1", {}, title), text && el("p", { class: "lede" }, text)),
  actions.some(Boolean) && el("div", { class: "actions" }, actions));
export const section = (id, title, side, ...children) => el("section", { id, class: "block" }, el("div", { class: "title" }, el("h2", {}, title), side), children);
export const empty = (title, text, ...more) => el("div", { class: "empty" }, el("p", { class: "strong" }, title), text && el("p", {}, text), more);

const TONE = { waiting: "yours", unapproved: "yours", stale: "late", finished: "late", revising: "", completed: "", live: "", cancelled: "late" };
export function state(plan) {
  const { key, label } = standing(plan);
  return el("span", { class: `state ${TONE[key] ?? ""}` }, label);
}
/** One segment per step, so the length of the work is seen with its progress. */
export function track(plan) {
  const { done, total } = progress(plan);
  return total ? segments(plan.steps.map((step) => step.done), `${done} of ${plural(total, "step")} done`) : null;
}
/** The same for the criteria of a spec, the met ones first. */
export const meter = (done, total, one, many) => segments(Array.from({ length: total }, (_, n) => n < done), `${done} of ${plural(total, one, many)} met`);
function segments(each, label) {
  const done = each.filter(Boolean).length, many = each.length > 20;
  return el("span", { class: "track", role: "img", "aria-label": label },
    many ? [el("i", { class: "on", css: { flex: String(done) } }), el("i", { css: { flex: String(each.length - done) } })] : each.map((on) => el("i", { class: on ? "on" : "" })));
}
export const steps = (plan) => { const { done, total } = progress(plan); return total ? `${done} of ${plural(total, "step")}` : "No steps yet"; };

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
export function finding(item, context) {
  const [first, ...more] = item.text.split("\n"), to = href(context.repo, item.path);
  const place = [item.path, item.line > 0 && item.line].filter(Boolean).join(":");
  return el("li", { class: "finding" },
    el("div", { class: "where" }, to ? el("a", { href: to }, el("span", { class: "mono" }, place)) : el("span", { class: "mono" }, place),
      el("button", { type: "button", class: "grab", title: "Copy for your agent", "aria-label": `Copy ${place} for your agent`,
        onclick: () => copier("", () => brief([item]), "Copied. Paste it to your agent.").click() }, icon("copy"))),
    el("p", {}, marked(SAID[item.code]?.(first) ?? sentence(first.replace(/, a later layer\.$/, ", which comes later.")))),
    item.fix && el("p", { class: "fix" }, fix(item.fix, context)),
    more.length > 0 && el("details", {}, el("summary", {}, "The rule"), more.map((line) => el("p", { class: "fix" }, sentence(line)))));
}
export const findingList = (items, context) => el("ul", { class: "findings" }, items.map((item) => finding(item, context)));
