// All projects: where the dashboard always starts. Open one to be in it.

import { copier, dialog, el, icon, plural, toast } from "../dom.js";
import { post } from "../api.js";
import { branchOf, standing, yours } from "../model.js";
import { plain } from "../markdown.js";
import { button, empty, heading, row, rows, section } from "../parts.js";

const ASK = "Use the poise skill: generate harness for this repo\n";
export const pageOf = (checkout, plan) => `/p/${checkout.id}/${plan ? `#/plans/${encodeURIComponent(plan.slug)}${standing(plan).key === "waiting" ? "/review" : ""}` : ""}`;

let sought = ""; // stays while the page follows the files

export function projects({ projects: all, view_only, look }) {
  const ready = all.filter((project) => project.checkouts.some((item) => item.harness)), rest = all.filter((project) => !ready.includes(project));
  const lists = el("div", { class: "stack" });
  function draw() {
    const words = sought.toLowerCase().split(/\s+/).filter(Boolean), fits = (project) => words.every((word) => `${project.name} ${project.description} ${project.path}`.toLowerCase().includes(word));
    const open = ready.filter(fits), setup = rest.filter(fits);
    lists.replaceChildren(...[open.length > 0 && section("recent", "Recent projects", null, rows(open.map((project) => opened(project, view_only, look)))),
      setup.length > 0 && section("setup", "Setup required", null, rows(setup.map((project) => bare(project, view_only, look))),
        el("p", { class: "lede" }, "Paste the instructions into your coding agent in the repository. Then refresh to check for poise.json."),
        el("button", { type: "button", class: "way", onclick: async () => { try { await look(); toast("Checked just now."); } catch (error) { toast(error.message); } } }, el("span", {}, "Refresh project status"), icon("arrow-right"))),
      !all.length ? empty("No projects yet.", "A project is a repository on this machine. Its worktrees come along.") : !open.length && !setup.length && el("p", { class: "lede" }, "No project matches.")].filter(Boolean));
  }
  const input = el("input", { id: "find", type: "search", value: sought, placeholder: "Find a repository", "aria-label": "Find a repository", autocomplete: "off", spellcheck: false, oninput: () => { sought = input.value; draw(); } });
  draw();
  return { title: "Projects", node: el("div", { class: "page start" },
    heading("Projects", !view_only && el("button", { type: "button", class: "button main", onclick: () => add(look) }, icon("plus"), "Add project")),
    all.length > 0 && el("label", { class: "field" }, icon("search"), input), lists) };
}

function forget(project, locked, look) {
  return !locked && el("button", { type: "button", class: "tool faint", title: "Take off the list", "aria-label": `Take ${project.name} off the list`, onclick: async () => {
    try { await post("/api/projects/remove", { path: project.path }); toast(`${project.name} is off the list. Its files are untouched.`); await look(); } catch (error) { toast(error.message); }
  } }, icon("x"));
}
/** Opens the main checkout, or the first worktree when only that one has a harness. */
function opened(project, locked, look) {
  const ready = project.checkouts.filter((item) => item.harness), to = ready.find((item) => item.main) ?? ready[0], turn = ready.flatMap(yours).length, check = to.documents.check ?? 0;
  const said = to.reading ? "Reading…" : to.problem ? el("span", { class: "bad" }, `Cannot be read. ${to.problem}`)
    : [plain(project.description).replace(/\.$/, ""), turn ? `${plural(turn, "plan")} to review` : to.plans.length > 0 && plural(to.plans.length, "open plan"), check > 0 && `${check} to check`, !to.main && `only in the worktree ${branchOf(to)}`].filter(Boolean).join(" · ") || to.path;
  return row({ sign: "folder-git-2", title: project.name, text: said, action: el("div", { class: "actions" }, forget(project, locked, look), button(pageOf(to), "Open project")) });
}
function bare(project, locked, look) {
  const there = project.checkouts.length > 0;
  return row({ sign: "folder", title: project.name, text: there ? `${project.path} · No Poise configuration found` : `There is no folder at ${project.path} any more.`,
    action: el("div", { class: "actions" }, forget(project, locked, look), there && copier("Copy setup instructions", () => ASK, "Copied. Paste it to your agent in this repository.")) });
}

function add(look) {
  const wrong = el("p", { class: "wrong", role: "alert" });
  const input = el("input", { id: "path", placeholder: "~/code/shop", autocomplete: "off", spellcheck: false, oninput: () => { wrong.textContent = ""; } });
  const over = dialog("Add a local project", el("form", { onsubmit: async (event) => {
    event.preventDefault();
    try { await post("/api/projects/add", { path: input.value }); over.close(); toast("Added."); await look(); } catch (error) { wrong.textContent = error.message; }
  } }, el("div", { class: "entry" }, el("label", { for: "path" }, "Repository path"), input, wrong),
  el("p", { class: "lede" }, "Only add repositories you trust. Poise runs check scripts from the project and its worktrees."),
  el("div", { class: "actions end" }, el("button", { type: "button", class: "button", onclick: () => over.close() }, "Cancel"), el("button", { class: "button main" }, "Add project"))));
  input.focus();
}
