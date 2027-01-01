// Search over every document, from anywhere: ⌘K, Ctrl K or /.

import { el, icon } from "./dom.js";
import { groupOf, href, search } from "./model.js";

const PAGES = [["Overview", "#/"], ["Docs", "#/docs"], ["Map of the docs", "#/docs?view=map"], ["Plans", "#/plans"], ["Decisions from all plans", "#/plans?view=decisions"], ["Quality", "#/quality"], ["Settings", "#/settings"]];

export function openPalette(repo) {
  if (document.querySelector("dialog.palette")) return;
  let found = [], chosen = 0;
  const list = el("ul", { role: "listbox", id: "found", "aria-label": "Results" });
  const input = el("input", { type: "search", placeholder: "Search docs, plans and headings", "aria-label": "Search", role: "combobox", "aria-controls": "found", "aria-expanded": "true", autocomplete: "off", spellcheck: false,
    oninput: () => { chosen = 0; draw(); } });
  const dialog = el("dialog", { class: "palette", "aria-label": "Search", onclose: () => dialog.remove(), onclick: (event) => { if (event.target === dialog) dialog.close(); } },
    el("div", { class: "field" }, icon("search"), input), list);

  const go = (item) => { dialog.close(); location.hash = item.to; };
  function draw() {
    const query = input.value.trim();
    const pages = PAGES.filter(([name]) => !query || name.toLowerCase().includes(query.toLowerCase())).map(([title, to]) => ({ title, to, text: "", group: "Page" }));
    const docs = search(repo, query).map((hit) => ({ title: hit.title, text: hit.text, group: groupOf(hit.doc).replace(/s$/, ""), to: href(repo, hit.doc.path, hit.at) }));
    found = query ? [...docs, ...pages] : pages;
    chosen = Math.min(chosen, Math.max(0, found.length - 1));
    list.replaceChildren(...(found.length ? found.map((item, n) => el("li", { role: "option", id: `found-${n}`, "aria-selected": String(n === chosen),
      onpointermove: () => { if (chosen !== n) { chosen = n; mark(); } }, onclick: () => go(item) },
    el("div", {}, el("b", {}, item.title), item.text && el("span", {}, item.text)), el("small", {}, item.group)))
      : [el("li", { class: "none" }, `Nothing mentions “${query}”.`)]));
    mark();
  }
  function mark() {
    [...list.children].forEach((node, n) => node.setAttribute("aria-selected", String(n === chosen)));
    input.setAttribute("aria-activedescendant", `found-${chosen}`);
    list.children[chosen]?.scrollIntoView({ block: "nearest" });
  }
  input.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && found.length) { event.preventDefault(); chosen = (chosen + step + found.length) % found.length; mark(); }
    // A search field would use the first Escape to empty itself.
    if (event.key === "Escape") { event.preventDefault(); dialog.close(); }
    if (event.key === "Enter" && found[chosen]) { event.preventDefault(); go(found[chosen]); }
  });
  addEventListener("hashchange", () => dialog.close(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  draw();
}
