// slop-guard's rules as a list to search and filter: a section per language,
// its groups, and under each group the rules it holds. A group is switched on
// or off as a whole; a single rule of a group that is on can be left out.

import { el, icon, picker, plural } from "../dom.js";
import catalog from "../slop-rules.js";

const NAMES = { evidence: "Evidence", correctness: "Correctness", maintainability: "Maintainability", readability: "Readability", security: "Security", performance: "Performance", smells: "Code smells", effect: "Effect services" };
/** `code` in a rule's description, as the rules write it. */
const marked = (text) => text.split(/`([^`]+)`/).map((part, n) => (n % 2 ? el("code", {}, part) : part));
const total = catalog.reduce((sum, language) => sum + language.groups.reduce((n, group) => n + group.rules.length, 0), 0);
// What is typed and picked stays while the reader goes to another settings page and back.
const view = { text: "", language: "", show: "" }, opened = new Set();

/**
 * `now(path)` is the value as edited, `set(path, value)` edits it, `wrong(path)` is where the server's objection to it is shown.
 * `extensions` are the file endings the project calls source.
 */
export function ruleBrowser({ now, set, wrong, locked, extensions }) {
  const path = (language) => `slop_guard.${language.id}`;
  const chosen = (language) => { const value = now(path(language)); return { groups: [], ignore: [], options: {}, ...(value && typeof value === "object" ? value : {}) }; };
  const isOn = (language, group, rule) => chosen(language).groups.includes(group.id) && !chosen(language).ignore.includes(rule.name);
  const count = (language, groups = language.groups) => groups.reduce((sum, group) => sum + group.rules.filter((rule) => isOn(language, group, rule)).length, 0);
  const change = (language, next, key) => { set(path(language), { ...chosen(language), ...next }); draw(key); };
  const switchGroup = (language, group, key) => { const { groups } = chosen(language), on = !groups.includes(group.id); change(language, { groups: language.groups.map((other) => other.id).filter((id) => (id === group.id ? on : groups.includes(id))) }, key); };
  const switchRule = (language, rule, key) => { const { ignore } = chosen(language); change(language, { ignore: ignore.includes(rule.name) ? ignore.filter((name) => name !== rule.name) : [...ignore, rule.name].sort() }, key); };

  const host = el("div", { class: "stack" }), summary = el("p", { class: "sub", role: "status" });
  const fits = (group, rule) => {
    const words = view.text.toLowerCase().split(/\s+/).filter(Boolean), text = `${rule.name} ${rule.about} ${NAMES[group.id] ?? group.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };

  function ruleLine(language, group, rule, on) {
    const key = `${language.id}/${rule.name}`, out = chosen(language).ignore.includes(rule.name), limits = chosen(language).options?.[rule.name];
    return el("li", { class: `row rule${on && !out ? "" : " is-off"}` },
      el("div", { class: "about" }, el("p", { class: "name" }, el("span", { class: "id" }, rule.name), limits && el("span", { class: "pill", title: "Set under options in poise.json" }, Object.entries(limits).map(([name, value]) => `${name.replaceAll("_", " ")} ${value}`).join(", "))), el("p", { class: "sub" }, marked(rule.about))),
      on && out && el("span", { class: "level" }, "Left out"),
      on && el("button", { type: "button", class: `button${out ? "" : " faint"}`, disabled: locked, data: { key }, "aria-label": `${out ? "Include" : "Leave out"} ${rule.name}`, onclick: () => switchRule(language, rule, key) }, out ? "Include" : "Leave out"));
  }

  function groupItem(language, group, rules) {
    const key = `${language.id}/${group.id}`, on = chosen(language).groups.includes(group.id), live = group.rules.filter((rule) => isOn(language, group, rule)).length, name = NAMES[group.id] ?? group.id;
    const state = on ? (live < group.rules.length ? `On · ${live} of ${plural(group.rules.length, "rule")}` : `On · ${plural(live, "rule")}`) : plural(group.rules.length, "rule");
    return el("li", { class: `group${on ? " is-on" : ""}` }, el("details", { open: view.text !== "" || view.show !== "" || opened.has(key), ontoggle: (event) => { if (!view.text && !view.show) opened[event.target.open ? "add" : "delete"](key); } },
      el("summary", {}, icon("chevron-right"), el("span", { class: "what" }, el("span", { class: "line" }, el("b", {}, name), el("span", { class: `pill${on ? " new" : ""}` }, state)), el("span", { class: "sub" }, group.about)),
        el("button", { type: "button", class: "button", disabled: locked, data: { key }, "aria-label": `Turn ${name} ${on ? "off" : "on"} for ${language.name}`, onclick: (event) => { event.preventDefault(); switchGroup(language, group, key); } }, on ? "Turn off" : "Turn on")),
      el("ul", { class: "rows" }, rules.map((rule) => ruleLine(language, group, rule, on)))));
  }

  function draw(focus) {
    const shown = catalog.filter((language) => !view.language || language.id === view.language).map((language) => ({ language,
      groups: language.groups.map((group) => ({ group, rules: group.rules.filter((rule) => fits(group, rule) && (!view.show || (view.show === "on") === isOn(language, group, rule))) })).filter(({ rules }) => rules.length) }));
    const hits = shown.reduce((sum, { groups }) => sum + groups.reduce((n, { rules }) => n + rules.length, 0), 0), on = catalog.reduce((sum, language) => sum + count(language), 0);
    summary.textContent = view.text || view.show || view.language ? `${plural(hits, "rule")} shown. ${on} of ${total} are on.` : `${on} of ${plural(total, "rule")} on.`;
    host.replaceChildren(...shown.map(({ language, groups }) => {
      const used = language.extensions.some((ending) => extensions.includes(ending)), all = language.groups.reduce((sum, group) => sum + group.rules.length, 0);
      return el("section", { class: "block language" }, el("div", { class: "title" }, el("h2", {}, language.name), el("span", { class: "sub" }, `${count(language)} of ${all} on`)),
        !used && el("p", { class: "sub" }, `This project has no ${language.name} source: none of ${language.extensions.join(", ")} is among its `, el("a", { href: "#/settings/style" }, "file extensions"), "."),
        groups.length ? el("ul", { class: "work groups" }, groups.map(({ group, rules }) => groupItem(language, group, rules))) : el("p", { class: "lede" }, "No rule matches."), wrong(path(language)));
    }));
    if (focus) host.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
  }

  const input = el("input", { type: "search", value: view.text, placeholder: "Find a rule", "aria-label": "Find a rule", autocomplete: "off", spellcheck: false, oninput: () => { view.text = input.value; draw(); } });
  const filters = el("div", { class: "filters" }, el("label", { class: "field" }, icon("search"), input),
    picker("slop-language", "Language", [["", "All languages"], ...catalog.map((language) => [language.id, language.name])], view.language, (language) => { view.language = language; draw(); }),
    picker("slop-show", "Show", [["", "On and off"], ["on", "On"], ["off", "Off"]], view.show, (show) => { view.show = show; draw(); }));
  draw();
  return el("section", { class: "block slop" }, filters, summary, host);
}
