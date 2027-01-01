// poise.json as a form. Edits are kept here until they are saved, so looking
// something up on another page does not lose them.

import { contents, el, icon, plural, toast } from "../dom.js";
import { post } from "../api.js";
import { at, join, split } from "../model.js";
import { head, section } from "../parts.js";

const AGENTS = [["claude-code", "Claude Code"], ["codex", "Codex"], ["opencode", "OpenCode"], ["pi", "Pi"]];
const edits = new Map();
export const unsaved = () => edits.size > 0;
const changes = () => [...edits].map(([path, value]) => ({ path, value }));

// What can be set, in the order a person thinks about it. Each list of rows names its columns.
const SECTIONS = [
  { id: "layers", title: "Layers", fields: [
    { path: "layers", kind: "order", label: "Order", hint: "Folder names, most basic first. A layer may import from the ones above it in this list." },
    { path: "cross_cutting", kind: "words", label: "Any layer may use", hint: "Folders outside the order, such as core or utils.", placeholder: "core" }] },
  { id: "packages", title: "Packages", fields: [
    { path: "restricted_packages", kind: "rows", label: "Only in some layers", add: "Add a package", blank: { package: "", allowed_layers: [], remediation: "" }, columns: [
      { key: "package", label: "Package", mono: true }, { key: "allowed_layers", label: "Allowed in", kind: "layers" }, { key: "remediation", label: "What to do instead", wide: true }] },
    { path: "forbidden_packages", kind: "rows", label: "Nowhere", add: "Add a package", blank: { package: "", remediation: "" }, columns: [
      { key: "package", label: "Package", mono: true }, { key: "remediation", label: "What to do instead", wide: true }] }] },
  { id: "style", title: "Style", fields: [
    { path: "style.max_file_lines", kind: "number", label: "Longest file", unit: "lines" },
    { path: "style.source_extensions", kind: "words", label: "File endings", hint: "The files these rules apply to.", placeholder: ".py" },
    { path: "style.banned_logging", kind: "rows", label: "Calls not to use for logging", add: "Add a call", blank: { pattern: "", label: "" }, columns: [
      { key: "pattern", label: "Pattern", mono: true }, { key: "label", label: "Shown as", mono: true }] },
    { path: "style.logger_hint", kind: "text", label: "How to log instead" },
    { path: "style.naming_rules", kind: "rows", label: "Names", add: "Add a naming rule", blank: { glob: "", symbol_regex: "", check: "class", hint: "" }, columns: [
      { key: "glob", label: "In files", mono: true }, { key: "check", label: "Applies to", kind: "choice", options: [["class", "Classes"], ["function", "Functions"], ["filename", "File names"]], fallback: "class" },
      { key: "symbol_regex", label: "Must match", mono: true }, { key: "hint", label: "What to do", wide: true }] },
    { path: "style.component_rules", kind: "rows", label: "Required code", add: "Add a rule", blank: { glob: "", required: "", hint: "" }, columns: [
      { key: "glob", label: "In files", mono: true }, { key: "required", label: "Must contain", mono: true }, { key: "hint", label: "What to do", wide: true }] }] },
  { id: "plans", title: "Plans", fields: [
    { path: "plan_gate.threshold", kind: "number", label: "Files without a plan", unit: "source files", hint: "An agent may edit this many in one task. The next one needs a plan." },
    { path: "plan_gate.review", kind: "toggle", label: "Plans need your approval", hint: "Agents wait until you approve the plan, here or in the tab they open." },
    { path: "plan_gate.commit", kind: "choice", label: "Commits without a plan", options: [["agent", "Stop agents, warn people"], ["block", "Stop everyone"]] },
    { path: "plan_gate.stale_days", kind: "number", label: "A plan is left behind after", unit: "days without a change" }] },
  { id: "checks", title: "After every edit", fields: [
    { path: "checks", kind: "rows", label: "Commands to run on the file", add: "Add a command", blank: { extensions: [], command: "", args: ["{file}"] }, columns: [
      { key: "line", label: "Command", kind: "command", mono: true, wide: true }, { key: "extensions", label: "For files ending in", kind: "words", placeholder: ".py" }], hint: "{file} stands for the edited file. They run in this order." },
    { path: "check_timeout_seconds", kind: "number", label: "Stop a command after", unit: "seconds" },
    { path: "vendored", kind: "lines", label: "Folders of copied-in code", hint: "One per line, such as tools/slop_guard. No check runs on their files, and they never count towards a plan." }] },
  { id: "guard", title: "Shell guard", fields: [
    { path: "guard.dangerous", kind: "lines", label: "Commands to block", hint: "Regular expressions, one per line. rm -rf / and DROP DATABASE are always blocked." },
    { path: "guard.secrets", kind: "lines", label: "Secrets to keep out of the output", hint: "Regular expressions for commands that would print a secret. Printing .env is always blocked." }] },
  { id: "project", title: "Project", fields: [
    { path: "repo_name", kind: "text", label: "Name" }, { path: "description", kind: "text", label: "What it does" },
    { path: "agents", kind: "several", label: "Agents", options: AGENTS },
    { path: "docs.frontmatter", kind: "toggle", label: "Docs carry OKF frontmatter", hint: "Type, tags, status and check dates. This dashboard uses them." },
    ...[["run", "Run"], ["test", "Test"], ["lint", "Lint"], ["typecheck", "Check types"], ["format", "Format"], ["deploy", "Deploy"]].map(([key, label]) => ({ path: `commands.${key}`, kind: "text", mono: true, label }))] },
];

export function settings({ repo, refresh }) {
  const locked = repo.view_only || Boolean(repo.config_problem), errors = new Map();
  let asking = 0, turn = 0;
  const now = (path) => (edits.has(path) ? edits.get(path) : at(repo.config, path)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function set(path, value) {
    if (same(value, at(repo.config, path))) edits.delete(path); else edits.set(path, value);
    dispatchEvent(new Event("poise:redraw"));
    drawSave();
    clearTimeout(asking);
    asking = setTimeout(check, 250);
  }
  // The server knows what Poise accepts; the page only shows where it objects.
  async function check() {
    const mine = ++turn;
    let found = {};
    try { if (edits.size) found = (await post("api/settings/preview", { changes: changes() })).problems; } catch (error) { toast(error.message); }
    if (mine !== turn) return;
    errors.clear();
    for (const [path, message] of Object.entries(found)) errors.set(path, message);
    showErrors();
    drawSave();
  }
  function showErrors() {
    for (const node of page.querySelectorAll("[data-error]")) {
      node.textContent = errors.get(node.dataset.error) ?? "";
      node.previousElementSibling?.querySelectorAll?.("input, textarea, select").forEach((input) => input.toggleAttribute("aria-invalid", Boolean(node.textContent)));
    }
  }
  const error = (path) => el("p", { class: "wrong", data: { error: path }, role: "status" });

  // ── one control per kind ──────────────────────────────────────────────────
  const input = (value, change, { mono, label, placeholder, ...more } = {}) => el("input", { type: "text", value: value ?? "", disabled: locked, class: mono ? "mono" : "", "aria-label": label, placeholder, spellcheck: !mono, oninput: (event) => change(event.target.value), ...more });
  const select = (value, options, change, label) => el("select", { disabled: locked, "aria-label": label, onchange: (event) => change(event.target.value) }, options.map(([key, name]) => el("option", { value: key, selected: key === value }, name)));
  const small = (sign, label, act, off) => el("button", { type: "button", class: "tool", "aria-label": label, title: label, disabled: locked || off, onclick: act }, icon(sign));

  function words(list, change, label, placeholder) {
    const host = el("div", { class: "words" });
    const draw = (focus) => {
      const box = el("input", { type: "text", class: "mono", placeholder: list.length ? "Add" : placeholder, "aria-label": `Add to ${label}`, disabled: locked, spellcheck: false, size: 8,
        onkeydown: (event) => {
          if ((event.key === "Enter" || event.key === ",") && box.value.trim()) { event.preventDefault(); add(); }
          if (event.key === "Backspace" && !box.value && list.length) { list = list.slice(0, -1); change(list); draw(true); }
        }, onblur: () => box.value.trim() && add(false) });
      const add = (stay = true) => { list = [...new Set([...list, ...box.value.split(/[\s,]+/).filter(Boolean)])]; box.value = ""; change(list); draw(stay); };
      host.replaceChildren(...list.map((word) => el("span", { class: "word" }, word, el("button", { type: "button", disabled: locked, "aria-label": `Remove ${word}`, onclick: () => { list = list.filter((other) => other !== word); change(list); draw(true); } }, icon("close")))), box);
      if (focus) box.focus();
    };
    draw();
    return host;
  }
  function order(list, change) {
    const host = el("ol", { class: "order" });
    const draw = (focus) => {
      const put = (next, where) => { list = next; change(list); draw(where); };
      const move = (from, to) => { const next = [...list]; next.splice(to, 0, ...next.splice(from, 1)); put(next, [to, to < from ? "up" : "down"]); };
      const box = el("input", { type: "text", class: "mono", placeholder: "Add a layer", "aria-label": "Add a layer", disabled: locked, spellcheck: false,
        onkeydown: (event) => { if (event.key === "Enter" && box.value.trim()) { event.preventDefault(); add(); } }, onblur: () => box.value.trim() && add(false) });
      const add = (stay = true) => put([...list, box.value.trim()], stay ? "box" : null);
      host.replaceChildren(...list.map((name, n) => el("li", {}, el("i", { class: "station" }), el("span", { class: "mono" }, name),
        small("up", `Move ${name} up`, () => move(n, n - 1), n === 0), small("down", `Move ${name} down`, () => move(n, n + 1), n === list.length - 1), small("close", `Remove ${name}`, () => put(list.filter((_, other) => other !== n), "box")))),
      el("li", { class: "add" }, el("i", { class: "station" }), box));
      if (focus === "box") box.focus();
      else if (focus) { const tools = host.children[focus[0]].querySelectorAll(".tool"); (tools[focus[1] === "up" ? 0 : 1].disabled ? tools[focus[1] === "up" ? 1 : 0] : tools[focus[1] === "up" ? 0 : 1]).focus(); }
    };
    draw();
    return host;
  }
  const several = (list, options, change) => el("div", { class: "several" }, options.map(([key, name]) => el("label", {}, el("input", { type: "checkbox", checked: list.includes(key), disabled: locked,
    onchange: (event) => { list = event.target.checked ? options.map(([other]) => other).filter((other) => other === key || list.includes(other)) : list.filter((other) => other !== key); change(list); } }), name)));
  function rows(field) {
    const host = el("div", { class: "entries" });
    const draw = (focus = -1) => {
      const list = now(field.path) ?? [], put = (next, where) => { set(field.path, next); draw(where); };
      host.replaceChildren(...list.map((row, n) => {
        // The newest list, not the one this row was drawn from: other cells may have changed since.
        const edit = (values) => set(field.path, now(field.path).map((other, k) => (k === n ? { ...other, ...values } : other)));
        const cell = (column) => {
          const change = (value) => edit({ [column.key]: value });
          if (column.kind === "choice") return select(row[column.key] ?? column.fallback, column.options, change, column.label);
          if (column.kind === "words") return words(row[column.key] ?? [], change, column.label, column.placeholder);
          if (column.kind === "layers") return several(row[column.key] ?? [], [...new Set([...(now("layers") ?? []), ...(now("cross_cutting") ?? []), ...(row[column.key] ?? [])])].map((name) => [name, name]), change);
          if (column.kind === "command") return input(join([row.command, ...(row.args ?? [])].filter((word, k) => k || word)), (line) => { const [command = "", ...args] = split(line); edit({ command, args }); }, { ...column });
          return input(row[column.key], change, column);
        };
        return el("fieldset", {}, el("legend", { class: "hidden" }, `${field.label}, ${n + 1}`), field.columns.map((column) => el("div", { class: `cell${column.wide ? " wide" : ""}` }, el("span", { class: "name", "aria-hidden": "true" }, column.label), el("div", {}, cell(column)),
          error(`${field.path}.${n}.${column.kind === "command" ? "command" : column.key}`))), small("close", `Remove ${field.label.toLowerCase()} ${n + 1}`, () => put(list.filter((_, other) => other !== n))));
      }), el("button", { type: "button", class: "button quiet", disabled: locked, onclick: () => put([...list, structuredClone(field.blank)], list.length) }, icon("plus"), field.add));
      if (focus >= 0) host.children[focus]?.querySelector("input")?.focus();
      showErrorsSoon();
    };
    draw();
    return host;
  }
  const showErrorsSoon = () => queueMicrotask(() => page && showErrors());
  function control(field) {
    const value = now(field.path), change = (next) => set(field.path, next), id = `set-${field.path}`;
    switch (field.kind) {
      case "order": return order(value ?? [], change);
      case "words": return words(value ?? [], change, field.label, field.placeholder);
      case "rows": return rows(field);
      case "several": return several(value ?? [], field.options, change);
      case "choice": return select(value, field.options, change, field.label);
      case "toggle": return el("input", { type: "checkbox", role: "switch", class: "switcher", id, checked: value === true, disabled: locked, "aria-label": field.label, onchange: (event) => change(event.target.checked) });
      case "lines": return el("textarea", { class: "mono", rows: Math.max(2, (value ?? []).length + 1), disabled: locked, spellcheck: false, "aria-label": field.label, value: (value ?? []).join("\n"), oninput: (event) => change(event.target.value.split("\n").map((line) => line.trim()).filter(Boolean)) });
      case "number": return el("span", { class: "number" }, input(value, (text) => change(/^\d+$/.test(text.trim()) ? Number(text) : text), { label: `${field.label}, ${field.unit}`, inputmode: "numeric", size: 5 }), field.unit);
      default: return input(value, change, { label: field.label, mono: field.mono });
    }
  }

  // ── saving ────────────────────────────────────────────────────────────────
  const bar = el("div", { class: "save", role: "region", "aria-label": "Unsaved changes" });
  function drawSave() {
    bar.hidden = !edits.size;
    bar.replaceChildren(el("span", {}, `${plural(edits.size, "setting")} changed`, errors.size > 0 && el("span", { class: "bad" }, `, ${errors.size} to correct`)),
      el("button", { type: "button", class: "button quiet", onclick: () => { edits.clear(); errors.clear(); redraw(); } }, "Discard"),
      el("button", { type: "button", class: "button main", disabled: errors.size > 0, onclick: review }, "Review and save"));
  }
  async function review() {
    let preview;
    try { preview = await post("api/settings/preview", { changes: changes() }); } catch (problem) { return toast(problem.message); }
    if (Object.keys(preview.problems).length) return check();
    const dialog = el("dialog", { class: "compare", "aria-labelledby": "compare", onclose: () => dialog.remove() }, el("h2", { id: "compare" }, "Save to poise.json"),
      el("pre", { class: "diff", tabIndex: 0 }, preview.diff.map((line) => el("span", { class: { "+": "added", "-": "removed", "@": "jump" }[line[0]] ?? "" }, line[0] === "@" ? "⋯" : line))),
      afterwards(preview),
      el("div", { class: "actions" }, el("button", { type: "button", class: "button", onclick: () => dialog.close() }, "Back"), el("button", { type: "button", class: "button main", onclick: (event) => save(event.target, preview.digest, dialog) }, "Save")));
    document.body.append(dialog);
    dialog.showModal();
  }
  async function save(button, digest, dialog) {
    button.disabled = true;
    try {
      const { upgrade } = await post("api/settings", { changes: changes(), digest });
      edits.clear();
      dialog.close();
      toast(upgrade ? "Saved. Say “upgrade harness” to your agent to finish." : "Saved.");
      await refresh();
      redraw();
    } catch (problem) { dialog.close(); toast(problem.message); }
  }
  const redraw = () => { dispatchEvent(new Event("poise:redraw")); dispatchEvent(new HashChangeEvent("hashchange")); };

  const page = el("div", { class: "page reading settings", data: edits.size ? { live: "" } : {} }, el("article", {},
    head("Settings", `The rules Poise enforces here. They are saved in poise.json${repo.worktree ? ` of this worktree, ${repo.branch || "which has no branch"}. Others get them when you merge it` : ""}.`),
    repo.view_only && el("p", { class: "notice" }, "An agent started this dashboard, so settings can only be read. Run poise in your own terminal to change them."),
    repo.config_problem && el("p", { class: "notice" }, "poise.json cannot be read, so these are the defaults. Correct the file in your editor first."),
    SECTIONS.map((part) => section(part.id, part.title, null, el("div", { class: "form" }, part.fields.map((field) => el("div", { class: `setting is-${field.kind}` },
      el("div", { class: "label" }, el("span", { class: "strong" }, field.label), field.hint && el("p", { class: "sub" }, field.hint)), el("div", { class: "value" }, el("div", {}, control(field)), error(field.path))))))),
  bar), el("aside", {}, contents(SECTIONS.map((part) => ({ id: part.id, text: part.title })), "Settings")));
  // While something is typed or unsaved, news from the repository must not rebuild the form.
  page.addEventListener("focusin", () => { page.dataset.live = ""; });
  page.addEventListener("focusout", () => { if (!edits.size) delete page.dataset.live; });
  drawSave();
  if (edits.size) check();
  return { title: "Settings", node: page };
}

function afterwards({ upgrade, prose }) {
  return [
    upgrade && el("p", {}, "One step is left after saving: say ", el("b", {}, "upgrade harness"), " to your agent. Poise then rewrites the files that depend on these settings."),
    prose && el("p", {}, "The checks use the new rules from the next edit on. ", el("code", {}, "AGENTS.md"), " repeats some rules in words, so ask your agent to update it."),
    !upgrade && !prose && el("p", {}, "This counts from the next edit on."),
  ];
}
