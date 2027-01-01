// All projects: where the dashboard always starts. Click one to be in it.

import { copier, el, icon, plural, toast, when } from "../dom.js";
import { post } from "../api.js";
import { branchOf, standing, yours } from "../model.js";
import { plain } from "../markdown.js";
import { section } from "../parts.js";

const ASK = "Use the poise skill: generate harness for this repo\n";
export const pageOf = (checkout, plan) => `/p/${checkout.id}/${plan ? `#/plans/${encodeURIComponent(plan.slug)}${standing(plan).key === "waiting" ? "/review" : ""}` : ""}`;

let typed = "", wrong = ""; // what is being added stays while the page follows the files
export const adding = () => typed.trim() !== "";

export function projects({ projects: all, view_only, look }) {
  return { title: "Projects", node: el("div", { class: "page narrow" },
    el("header", { class: "head" }, el("div", {}, el("h1", {}, all.length ? "Projects" : "Add your first project"), !all.length && el("p", { class: "lede" }, "A project is a repository on this machine. Its worktrees come along."))),
    all.length > 0 && el("ul", { class: "projects" }, all.map((project) => row(project, view_only, look))),
    !view_only && form(look)) };
}

/** A click opens the main checkout, or the first worktree when only that one has a harness. */
function row(project, locked, look) {
  const { checkouts } = project, ready = checkouts.filter((item) => item.harness), to = ready.find((item) => item.main) ?? ready[0];
  const forget = async () => {
    try { await post("/api/projects/remove", { path: project.path }); toast(`${project.name} is off the list. Its files are untouched.`); await look(); } catch (error) { toast(error.message); }
  };
  const off = !locked && el("button", { type: "button", class: "grab", title: "Take off the list", "aria-label": `Take ${project.name} off the list`, onclick: forget }, icon("close"));
  const about = (text, ...more) => el("div", {}, el("b", {}, project.name), project.description && el("p", {}, plain(project.description)), el("p", { class: "sub" }, text), more);
  if (!to) {
    return el("li", {}, el("div", { class: "project" }, about(checkouts.length ? project.path : `There is no folder at ${project.path} any more.`, checkouts.length > 0 && el("p", { class: "sub" }, "No harness yet. Open the repository in your agent and paste the instruction. It reads the code, then writes the rules and the docs.")),
      checkouts.length > 0 && el("span", { class: "waits" }, copier("Copy the instruction", () => ASK, "Copied. Paste it to your agent in this repository."))), off);
  }
  const { documents: { specs = 0, decisions = 0, check = 0 }, plans, changed } = to, turn = ready.flatMap(yours).length, others = ready.length - 1;
  const said = to.reading ? "Reading…" : to.problem ? [el("span", { class: "bad" }, "Cannot be read. "), to.problem]
    : `${[plural(specs, "spec"), plural(decisions, "decision"), plural(plans.length, "open plan"), others > 0 && plural(others, "worktree")].filter(Boolean).join(", ")}.${changed ? ` Last commit ${when(changed)}.` : ""}`;
  return el("li", {}, el("a", { class: "project", href: pageOf(to), title: to.path }, about(said, !to.main && el("p", { class: "sub" }, `Only the worktree ${branchOf(to)} has a harness.`)),
    el("span", { class: "waits" }, turn > 0 && el("span", { class: "state yours" }, `${plural(turn, "plan")} to review`), check > 0 && el("span", { class: "state late" }, `${check} to check`))), off);
}

function form(look) {
  const said = el("p", { class: "sub bad", role: "alert" }, wrong);
  const input = el("input", { id: "add", class: "find mono", value: typed, placeholder: "~/code/shop", "aria-label": "Path of the repository", autocomplete: "off", spellcheck: false, oninput: () => { typed = input.value; said.textContent = wrong = ""; } });
  const add = async (event) => {
    event.preventDefault();
    try { await post("/api/projects/add", { path: typed }); typed = wrong = input.value = ""; toast("Added."); await look(); } catch (error) { said.textContent = wrong = error.message; }
  };
  return section("more", "Add a project", null, el("form", { class: "adder", onsubmit: add }, input, el("button", { class: "button" }, "Add")), said,
    el("p", { class: "sub" }, "The path of a repository on this machine. The dashboard runs the check scripts of the projects you add, and of their worktrees."));
}
