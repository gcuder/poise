// Search over every document, plan and worktree: ⌘K, Ctrl K or / from any page.

import { el, icon, picker, plural } from "../dom.js";
import { here } from "../api.js";
import { branchOf, groupOf, href, lifeOf, nameOf, search, standing, worktreesOf } from "../model.js";
import { button, row } from "../parts.js";
import { pageOf } from "./projects.js";

const PAGES = [["Overview", "#/"], ["Plans", "#/plans"], ["Decisions", "#/decisions"], ["Specs", "#/specs"], ["Docs", "#/docs"], ["Quality", "#/quality"], ["Settings", "#/settings"]];
const TYPES = [["", "All types"], ["Plan", "Plans"], ["Decision", "Decisions"], ["Spec", "Specs"], ["Document", "Docs"], ["Worktree", "Worktrees"], ["Project", "Projects"], ["Page", "Pages"]];
const SIGNS = { Plan: "list-checks", Decision: "git-fork", Spec: "clipboard-check", Document: "file-text", Worktree: "git-branch", Project: "folder-git-2", Page: "arrow-right" };
// What was looked for stays while the page follows the files, and when the reader comes back from a result.
const sought = { words: "", type: "", tree: "" };

export function find({ repo, projects }, before) {
  const trees = worktreesOf(projects, here), mine = trees.find((item) => item.id === here);
  let found = [], chosen = 0;
  if (!trees.some((item) => item.id === sought.tree)) sought.tree = "";

  function results() {
    const words = sought.words.toLowerCase().split(/\s+/).filter(Boolean), fits = (...texts) => words.every((word) => texts.join(" ").toLowerCase().includes(word));
    const pages = PAGES.filter(([name]) => fits(name)).map(([title, to]) => ({ kind: "Page", title, to, action: "Open", said: [] }));
    if (!words.length) return pages;
    const docs = search(repo, sought.words).map((hit) => {
      const plan = repo.plans.find((item) => item.path === hit.doc.path), group = groupOf(hit.doc), kind = plan ? "Plan" : { Decisions: "Decision", Specs: "Spec" }[group] ?? "Document";
      const waits = plan && standing(plan).key === "waiting", to = href(repo, hit.doc.path, hit.at);
      const inside = hit.title !== nameOf(hit.doc) ? `In ${hit.text}` : fits(hit.title) ? "" : hit.text;
      return { kind, tree: here, title: hit.title, said: [kind, plan ? standing(plan).label : lifeOf(hit.doc).label, inside], main: waits, to: waits ? `${to.split("?")[0]}/review` : to, action: waits ? "Review plan" : plan ? "Open plan" : `Read ${kind.toLowerCase()}` };
    });
    const elsewhere = trees.filter((tree) => tree !== mine).flatMap((tree) => [...tree.plans, ...tree.finished].filter((plan) => fits(plan.title)).map((plan) => {
      const waits = standing(plan).key === "waiting";
      return { kind: "Plan", tree: tree.id, title: plan.title, said: ["Plan", standing(plan).label, branchOf(tree)], main: waits, to: pageOf(tree, plan), action: waits ? "Review plan" : "Open plan" };
    }));
    const name = repo.config.repo_name, places = trees.length > 1 ? trees.filter((tree) => fits(branchOf(tree))).map((tree) => ({ kind: "Worktree", tree: tree.id, title: branchOf(tree), said: ["Worktree", name], to: pageOf(tree), action: tree === mine ? "Open" : "Switch worktree" })) : [];
    const others = projects.filter((project) => !project.checkouts.includes(mine)).map((project) => ({ project, to: project.checkouts.find((item) => item.harness && item.main) ?? project.checkouts.find((item) => item.harness) }))
      .filter(({ project, to }) => to && fits(project.name, project.description)).map(({ project, to }) => ({ kind: "Project", title: project.name, said: ["Project", project.description], to: pageOf(to), action: "Open project" }));
    return [...docs, ...elsewhere, ...places, ...others, ...pages];
  }

  const list = el("ul", { class: "rows", id: "found", "aria-label": "Results" }), count = el("h2", { role: "status" });
  const clear = el("button", { type: "button", class: "tool", "aria-label": "Clear the search", onclick: () => { input.value = ""; change({ words: "" }); input.focus(); } }, icon("x"));
  function draw() {
    found = results().filter((item) => (!sought.type || item.kind === sought.type) && (!sought.tree || item.tree === sought.tree));
    chosen = 0;
    count.textContent = sought.words.trim() ? plural(found.length, "result") : "Go to";
    clear.hidden = !sought.words;
    list.replaceChildren(...found.map((item) => row({ sign: SIGNS[item.kind], title: item.title, text: item.said.filter(Boolean).join(" · "), action: button(item.to, item.action, item.main) })));
    mark();
  }
  const mark = () => [...list.children].forEach((node, n) => node.classList.toggle("chosen", n === chosen && found.length > 1));
  const change = (what) => { Object.assign(sought, what); draw(); };
  const input = el("input", { id: "query", type: "search", value: sought.words, placeholder: "Search plans, decisions, specs and docs", "aria-label": "Search", "aria-controls": "found", autocomplete: "off", spellcheck: false, oninput: () => change({ words: input.value }),
    onkeydown: (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step && found.length) { event.preventDefault(); chosen = (chosen + step + found.length) % found.length; mark(); list.children[chosen].scrollIntoView({ block: "nearest" }); }
      if (event.key === "Enter" && found[chosen]) { event.preventDefault(); list.children[chosen].querySelector("a").click(); }
      if (event.key === "Escape") { event.preventDefault(); location.hash = before.hash; }
    } });
  draw();
  queueMicrotask(() => { if (!document.activeElement || !/^(INPUT|SELECT)$/.test(document.activeElement.tagName)) { input.focus(); input.select(); } });
  return { title: "Search", action: el("a", { class: "button", href: before.hash }, icon("arrow-left"), `Back to ${before.name}`),
    node: el("div", { class: "page finder" }, el("div", { class: "query" }, icon("search"), input, clear),
      el("div", { class: "title" }, count, el("div", { class: "actions" }, picker("type", "Type", TYPES, sought.type, (type) => change({ type })),
        trees.length > 1 && picker("where", "Worktree", [["", "All worktrees"], ...trees.map((tree) => [tree.id, branchOf(tree)])], sought.tree, (tree) => change({ tree })))),
      list, el("p", { class: "keys" }, el("span", {}, "↑ ↓  Select result"), el("span", {}, "↵  Open"), el("span", {}, `Esc  Return to ${before.name}`))) };
}
