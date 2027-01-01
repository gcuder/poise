// poise.json as a form, one page per subject. Edits are kept here until they
// are saved, also while the reader goes from one subject to the next.

import { dialog, el, icon, plural, toast } from "../dom.js";
import { post } from "../api.js";
import { at, join, split } from "../model.js";
import { callout, empty, heading, way, ways } from "../parts.js";

const edits = new Map(), errors = new Map();
let digest = "", saved = null, sought = ""; // saved: what the server said, until the next edit or page
export const unsaved = () => edits.size > 0;
const changes = () => [...edits].map(([path, value]) => ({ path, value }));
const clear = () => { edits.clear(); errors.clear(); };

const AGENTS = [["claude-code", "Claude Code"], ["codex", "Codex"], ["opencode", "OpenCode"], ["pi", "Pi"]];
const COMMANDS = [["run", "Run"], ["test", "Test"], ["lint", "Lint"], ["typecheck", "Check types"], ["format", "Format"], ["deploy", "Deploy"]];
const KINDS = [["class", "Classes"], ["function", "Functions"], ["filename", "File names"]];
// slop-guard's rule groups: key, name, and what the group catches in which languages.
const SLOP_GROUPS = [["evidence", "Evidence", "Untyped inputs and returns, unchecked casts, swallowed exceptions. Python, TypeScript and JavaScript."],
  ["correctness", "Correctness", "Code that misbehaves at runtime: bare except, mutable defaults, shadowed builtins. Python."], ["security", "Security", "Calls to exec. Python."],
  ["maintainability", "Maintainability", "global, wildcard imports, single-letter names. Python."], ["readability", "Readability", "Comparisons to None and True, loops that should be comprehensions. Python."],
  ["performance", "Performance", "Membership tests against a list or tuple. Python."], ["smells", "Code smells", "Long methods and parameter lists, large classes, duplicate code. Python, TypeScript and JavaScript."],
  ["effect", "Effect services", "Service constructors imported directly. TypeScript with Effect."]];
const and = (list, word = "and") => list.join(", ").replace(/, ([^,]*)$/, ` ${word} $1`);

// What can be set. A block is a heading with its fields; a list of rows is edited in a dialog, one row at a time.
const GROUPS = [["General", [
  { id: "project", sign: "folder", title: "Project details", blocks: [
    { fields: [{ path: "repo_name", label: "Project name" }, { path: "description", label: "Description" }] },
    { title: "Documentation", fields: [{ path: "docs.frontmatter", kind: "toggle", label: "OKF frontmatter", hint: "Type, tags, status and review dates at the top of each document. This dashboard uses them." }], ways: [["#/docs", "Open project docs"], ["#/settings/agents", "Configure agents and project commands"]] }] },
  { id: "agents", sign: "terminal", title: "Agents & commands", lede: "Choose which agents follow these rules, and the commands they use here.", blocks: [
    { title: "Enabled agents", fields: [{ path: "agents", kind: "several", label: "Enabled agents", options: AGENTS, bare: true }] },
    { title: "Project commands", fields: COMMANDS.map(([key, label]) => ({ path: `commands.${key}`, label, side: true, placeholder: "Not configured" })) }] }]],
["Code rules", [
  { id: "layers", sign: "layers", title: "Layers", lede: "A layer can import from any layer above it. Drag a row to change the order.", blocks: [
    { fields: [{ path: "layers", kind: "order", label: "Layers" }] },
    { title: "Shared folders", hint: "Every layer can import from these folders.", fields: [{ path: "cross_cutting", kind: "words", label: "Shared folders", bare: true, placeholder: "core, utils", add: "Add folder" }] }] },
  { id: "packages", sign: "package", title: "Packages", lede: "Decide where a package can be imported.", blocks: [
    { path: "restricted_packages", title: "Restricted imports", hint: "Only the chosen layers can import these packages.", add: "Add package", none: "No package is restricted.", over: "Restrict package imports",
      name: (row) => row.package, text: (row) => `Allowed in ${and(row.allowed_layers ?? []) || "no layer"}. ${row.remediation ?? ""}`, blank: { package: "", allowed_layers: [], remediation: "" },
      columns: [{ key: "package", label: "Package name" }, { key: "allowed_layers", label: "Allow imports in", kind: "layers" }, { key: "remediation", label: "Message for blocked imports" }] },
    { path: "forbidden_packages", title: "Blocked everywhere", add: "Block package", none: "No package is blocked.", over: "Block a package", name: (row) => row.package, text: (row) => row.remediation, blank: { package: "", remediation: "" },
      columns: [{ key: "package", label: "Package name" }, { key: "remediation", label: "Message for blocked imports" }], ways: [["#/settings/layers", "View layer order"]] }] },
  { id: "style", sign: "braces", title: "Code style", lede: "These rules are checked after every edit.", blocks: [
    { title: "File limits", fields: [{ path: "style.max_file_lines", kind: "number", label: "Maximum file length", unit: "lines" }, { path: "style.source_extensions", kind: "words", label: "File extensions", hint: "The files these rules apply to.", placeholder: ".py, .ts" }] },
    { path: "style.banned_logging", title: "Logging", add: "Add call", none: "No call is blocked.", over: "Block a call", name: (row) => `Block ${row.label}`, text: (row) => row.pattern, blank: { pattern: "", label: "" },
      columns: [{ key: "label", label: "Name of the call", placeholder: "print()" }, { key: "pattern", label: "Regular expression that finds it" }], fields: [{ path: "style.logger_hint", label: "What to use instead" }] },
    { path: "style.naming_rules", title: "Naming", add: "Add rule", none: "No naming rules configured.", over: "Naming rule", name: (row) => `${KINDS.find(([key]) => key === (row.check ?? "class"))?.[1] ?? row.check} in ${row.glob}`, text: (row) => `Must match ${row.symbol_regex}. ${row.hint ?? ""}`, blank: { glob: "", symbol_regex: "", check: "class", hint: "" },
      columns: [{ key: "glob", label: "In files", placeholder: "app/services/*.py" }, { key: "check", label: "Applies to", kind: "choice", options: KINDS, fallback: "class" }, { key: "symbol_regex", label: "Regular expression it must match" }, { key: "hint", label: "Message when it does not" }] },
    { path: "style.component_rules", title: "Required code", add: "Add rule", none: "No required snippets configured.", over: "Required code", name: (row) => row.glob, text: (row) => `Must contain ${row.required}. ${row.hint ?? ""}`, blank: { glob: "", required: "", hint: "" },
      columns: [{ key: "glob", label: "In files" }, { key: "required", label: "Regular expression for the code they must contain" }, { key: "hint", label: "Message when it is missing" }] }] },
  { id: "slop", sign: "ban", title: "slop-guard", lede: "Rules against code that proves less than it could, for Python, TypeScript and JavaScript. Off until a group is enabled.", blocks: [
    { title: "Rule groups", hint: "Every finding in an edited file is reported, old ones too. Start with the groups that find nothing.", fields: [{ path: "slop_guard.groups", kind: "switches", label: "Rule groups", options: SLOP_GROUPS }] },
    { title: "Exceptions", fields: [{ path: "slop_guard.ignore", kind: "words", label: "Rules left out", hint: "Names of rules that are not checked.", placeholder: "no-runtime-isinstance" },
      { path: "slop_guard.tests", kind: "toggle", label: "Check test files", hint: "Tests are left out unless this is on." }], ways: [["#/quality?at=slop", "View slop-guard findings"]] }] }]],
["Agent workflow", [
  { id: "plans", sign: "list-checks", title: "Plan approval", lede: "Set when an agent must stop and ask for approval.", blocks: [
    { fields: [{ path: "plan_gate.threshold", kind: "number", label: "Files allowed without a plan", unit: "files", hint: "An agent can edit this many source files in one task. The next one requires a plan." },
      { path: "plan_gate.review", kind: "toggle", label: "Require approval before editing", hint: "Agents wait until you approve the plan." },
      { path: "plan_gate.commit", kind: "choice", label: "Commits without a plan", hint: "Choose how to handle commits that skip review.", options: [["agent", "Block agents, warn people"], ["block", "Block everyone"]] },
      { path: "plan_gate.stale_days", kind: "number", label: "Mark inactive plans as abandoned", unit: "days", hint: "Count from the last change to the plan." }], ways: [["#/plans", "Review pending plans"]] }] },
  { id: "checks", sign: "file-check", title: "After each edit", lede: "These commands run on the edited file, in this order.", blocks: [
    { path: "checks", sorted: true, title: "Commands", add: "Add command", none: "No command runs.", over: "Command after each edit", name: (row) => join([row.command, ...(row.args ?? [])]), text: (row) => `Runs on ${and(row.extensions ?? []) || "no"} files`, blank: { extensions: [], command: "", args: ["{file}"] },
      columns: [{ key: "command", label: "Command", kind: "command", hint: "{file} stands for the edited file." }, { key: "extensions", label: "File extensions", kind: "words", placeholder: ".py" }] },
    { title: "Limits", fields: [{ path: "check_timeout_seconds", kind: "number", label: "Timeout per command", unit: "seconds" }] }] },
  { id: "guard", sign: "shield", title: "Shell guard", lede: "Stops an agent before it runs a command that can do harm. Use one regular expression per line.", blocks: [
    { title: "Commands to block", hint: "rm -rf / and DROP DATABASE are always blocked.", fields: [{ path: "guard.dangerous", kind: "lines", label: "Commands to block", bare: true }] },
    { title: "Protect secret output", hint: "Commands that would print a secret. Printing .env is always blocked.", fields: [{ path: "guard.secrets", kind: "lines", label: "Protect secret output", bare: true }] }] }]]];
const PARTS = GROUPS.flatMap(([, parts]) => parts);

// ── saving ──────────────────────────────────────────────────────────────────

/** What the server would write, and where it objects. The digest says which file that was compared with. */
const preview = (list = changes()) => post("api/settings/preview", { changes: list });
async function write() {
  if (!digest) digest = (await preview()).digest;
  try { const answer = await post("api/settings", { changes: changes(), digest }); clear(); digest = ""; return answer; } catch (error) { digest = ""; throw error; }
}
/** Asks what to do with edits before the reader leaves the settings. */
export function leaving(to) {
  const go = () => { over.close(); if (to.startsWith("#")) location.hash = to; else location.assign(to); };
  const wrong = el("p", { class: "wrong", role: "alert" });
  const keep = el("button", { type: "button", class: "button main", onclick: async () => { keep.disabled = true; try { const { upgrade } = await write(); toast(finish(upgrade)); go(); } catch (error) { wrong.textContent = error.message; keep.disabled = false; } } }, "Save and leave");
  const over = dialog("Save changes before leaving?", el("p", { class: "lede" }, `${plural(edits.size, "setting")} changed, but not saved to poise.json.`), wrong,
    el("div", { class: "actions end" }, el("button", { type: "button", class: "button", onclick: () => over.close() }, "Keep editing"), el("button", { type: "button", class: "button", onclick: () => { clear(); digest = ""; go(); } }, "Discard"), keep));
}
const finish = (upgrade) => (upgrade ? "Saved. Say “upgrade harness” to your agent to finish." : "Saved.");
const diff = (lines) => el("pre", { class: "diff", tabIndex: 0 }, lines.map((line) => el("span", { class: { "+": "added", "-": "removed", "@": "jump" }[line[0]] ?? "" }, line[0] === "@" ? "⋯" : line)));

// ── the page ────────────────────────────────────────────────────────────────

export function settings({ repo, refresh, query }, id) {
  const part = id ? PARTS.find((item) => item.id === id) : PARTS[0], locked = repo.view_only || Boolean(repo.config_problem);
  const now = (path) => (edits.has(path) ? edits.get(path) : at(repo.config, path)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (saved && saved.part !== part?.id) saved = null;
  let asking = 0, turn = 0, page = null; // the lists are drawn before there is a page
  function set(path, value) {
    if (same(value, at(repo.config, path))) edits.delete(path); else edits.set(path, value);
    saved = null;
    dispatchEvent(new Event("poise:redraw"));
    drawSave();
    clearTimeout(asking);
    asking = setTimeout(check, 250);
  }
  // The server knows what Poise accepts; the page only shows where it objects.
  async function check() {
    const mine = ++turn;
    let found = {};
    try { if (edits.size) ({ problems: found, digest } = await preview()); } catch (error) { toast(error.message); }
    if (mine !== turn) return;
    errors.clear();
    for (const [path, message] of Object.entries(found)) errors.set(path, message);
    showErrors();
    drawSave();
  }
  function showErrors() {
    for (const node of page.querySelectorAll("[data-error]")) {
      const path = node.dataset.error;
      node.textContent = errors.get(path) ?? (node.dataset.under ? [...errors].find(([key]) => key.startsWith(`${path}.`))?.[1] : "") ?? "";
      node.parentElement.querySelectorAll("input, textarea, select").forEach((input) => input.toggleAttribute("aria-invalid", Boolean(node.textContent)));
    }
  }
  const wrong = (path, under) => el("p", { class: "wrong", data: { error: path, ...(under && { under: "1" }) }, role: "status" });

  // ── one control per kind ──────────────────────────────────────────────────
  const text = (value, change, { label, placeholder, ...more }) => el("input", { type: "text", value: value ?? "", disabled: locked, "aria-label": label, placeholder, spellcheck: false, autocomplete: "off", oninput: (event) => change(event.target.value), ...more });
  const list = (words) => [...new Set(words.split(/[\s,]+/).filter(Boolean))];
  const choice = (value, options, change, label) => el("span", { class: "button picker" }, el("select", { disabled: locked, "aria-label": label, onchange: (event) => change(event.target.value) }, options.map(([key, name]) => el("option", { value: key, selected: key === value }, name))), el("i", { "aria-hidden": "true" }, "▾"));
  const several = (value, options, change) => el("div", { class: "several" }, options.map(([key, name]) => el("label", {}, el("input", { type: "checkbox", checked: value.includes(key), disabled: locked,
    onchange: (event) => { value = event.target.checked ? options.map(([other]) => other).filter((other) => other === key || value.includes(other)) : value.filter((other) => other !== key); change(value); } }), name)));
  const add = (name, act) => el("button", { type: "button", class: "button", disabled: locked, onclick: act }, icon("plus"), name);

  /** The handle a row is dragged by. The arrow keys move the row too. */
  function grip(name, n, count, move) {
    const host = el("button", { type: "button", class: "grip", disabled: locked, "aria-label": `Move ${name}: use the up and down keys`, title: "Drag to move, or use the up and down keys",
      onkeydown: (event) => { const to = n + ({ ArrowUp: -1, ArrowDown: 1 }[event.key] ?? 0); if (to !== n) { event.preventDefault(); if (to >= 0 && to < count) move(n, to); } },
      onpointerdown: (event) => {
        if (locked || event.button) return;
        event.preventDefault();
        host.focus();
        const row = host.closest("li"), all = [...row.parentElement.children];
        let to = n;
        host.setPointerCapture(event.pointerId);
        row.classList.add("dragged");
        const over = (moved) => { to = all.findIndex((other) => moved.clientY < other.getBoundingClientRect().bottom); if (to < 0) to = all.length - 1; all.forEach((other, k) => { other.classList.toggle("before", k === to && to < n); other.classList.toggle("after", k === to && to > n); }); };
        const stop = (ended) => { host.removeEventListener("pointermove", over); all.forEach((other) => other.classList.remove("before", "after", "dragged")); if (ended.type === "pointerup" && to !== n) move(n, to); };
        host.addEventListener("pointermove", over);
        host.addEventListener("pointerup", stop, { once: true });
        host.addEventListener("pointercancel", stop, { once: true });
      } }, icon("grip-vertical"));
    return host;
  }
  const moved = (items, from, to) => { const next = [...items]; next.splice(to, 0, ...next.splice(from, 1)); return next; };

  function order(path) {
    const host = el("div", { class: "stack small" });
    const draw = (focus) => {
      const layers = now(path) ?? [], put = (next, where) => { set(path, next); draw(where); }, move = (from, to) => put(moved(layers, from, to), to);
      const menu = (name, n) => el("details", { class: "options", onfocusout: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }, onkeydown: (event) => { if (event.key === "Escape") event.currentTarget.open = false; } },
        el("summary", { class: "tool", "aria-label": `Change ${name}` }, icon("ellipsis")), el("div", {}, [["Move up", n > 0, () => move(n, n - 1)], ["Move down", n < layers.length - 1, () => move(n, n + 1)], ["Remove", true, () => put(layers.filter((_, other) => other !== n))]]
          .map(([label, can, act]) => el("button", { type: "button", disabled: locked || !can, onclick: act }, label))));
      host.replaceChildren(...[layers.length ? el("ol", { class: "sorter" }, layers.map((name, n) => el("li", {}, grip(name, n, layers.length, move), el("span", { class: "sub" }, String(n + 1)), el("span", { class: "name" }, name),
        el("span", { class: "sub may" }, n ? `Can import ${and(layers.slice(0, n))}` : "No layer imports"), menu(name, n)))) : el("p", { class: "lede" }, "No layers are set yet, so imports are not checked."),
      el("div", {}, add("Add layer", () => ask("Add a layer", [{ key: "name", label: "Folder name", placeholder: "services" }], { name: "" }, async ({ name }) => {
        if (!name.trim()) return { name: "Fill this in." };
        put([...layers, name.trim()]);
      })))]);
      if (focus !== undefined) host.querySelectorAll(".grip")[focus]?.focus();
    };
    draw();
    return host;
  }

  /** A dialog with one field per column. `done` gives back what is wrong, by column, or nothing. */
  function ask(title, columns, row, done, remove) {
    const notes = new Map(columns.map((column) => [column.key, el("p", { class: "wrong", role: "alert" })]));
    const field = (column) => {
      const change = (value) => { row = { ...row, [column.key]: value }; }, value = row[column.key];
      if (column.kind === "choice") return choice(value ?? column.fallback, column.options, change, column.label);
      if (column.kind === "layers") return several(value ?? [], [...new Set([...(now("layers") ?? []), ...(now("cross_cutting") ?? []), ...(value ?? [])])].map((name) => [name, name]), change);
      if (column.kind === "words") return text((value ?? []).join(", "), (words) => change(list(words)), column);
      if (column.kind === "command") return text(join([row.command, ...(row.args ?? [])].filter((word, n) => n || word)), (line) => { const [command = "", ...args] = split(line); row = { ...row, command, args }; }, column);
      return text(value, change, column);
    };
    const over = dialog(title, el("form", { onsubmit: async (event) => {
      event.preventDefault();
      let found;
      try { found = await done(row); } catch (error) { return toast(error.message); }
      for (const [key, note] of notes) note.textContent = found?.[key] ?? "";
      if (!found) over.close();
    } }, columns.map((column) => el("div", { class: "entry" }, el("p", { class: "label" }, column.label), column.hint && el("p", { class: "sub" }, column.hint), field(column), notes.get(column.key))),
    el("div", { class: "actions end" }, remove && el("button", { type: "button", class: "button away", onclick: () => { over.close(); remove(); } }, "Remove"), el("button", { type: "button", class: "button", onclick: () => over.close() }, "Cancel"), el("button", { class: "button main" }, "Apply changes"))));
    over.querySelector("form input")?.focus();
  }
  function rows(block) {
    const host = el("ul", { class: "rows" }), { path } = block;
    const draw = (focus) => {
      const all = now(path) ?? [], put = (next, where) => { set(path, next); draw(where); };
      host.replaceChildren(...(all.length ? all.map((row, n) => el("li", { class: "row" }, block.sorted && grip(block.name(row), n, all.length, (from, to) => put(moved(all, from, to), to)),
        el("div", { class: "about" }, el("p", { class: "name" }, block.name(row)), el("p", { class: "sub" }, block.text(row)), wrong(`${path}.${n}`, true)), el("button", { type: "button", class: "button", disabled: locked, "aria-label": `Edit ${block.name(row)}`, onclick: () => edit(n) }, "Edit"))) : [el("li", { class: "lede" }, block.none)]));
      if (focus !== undefined) host.querySelectorAll(".grip")[focus]?.focus();
      if (page) showErrors();
    };
    const edit = (n) => {
      const all = now(path) ?? [], fresh = n === all.length;
      ask(block.over, block.columns, structuredClone(all[n] ?? block.blank), async (row) => {
        const next = fresh ? [...all, row] : all.map((other, k) => (k === n ? row : other));
        const { problems } = await preview([...changes().filter((item) => item.path !== path), { path, value: next }]);
        const mine = Object.entries(problems).filter(([key]) => key.startsWith(`${path}.${n}.`)).map(([key, message]) => [key.slice(`${path}.${n}.`.length), message]);
        if (mine.length) return Object.fromEntries(mine);
        set(path, next);
        draw();
      }, fresh ? null : () => { set(path, all.filter((_, k) => k !== n)); draw(); });
    };
    draw();
    return { host, more: add(block.add, () => edit((now(path) ?? []).length)) };
  }
  function control(field) {
    const value = now(field.path), change = (next) => set(field.path, next);
    switch (field.kind) {
      case "order": return order(field.path);
      case "words": {
        const input = text((value ?? []).join(", "), (words) => change(list(words)), field);
        return field.add ? el("div", { class: "with" }, input, add(field.add, () => { if (input.value.trim() && !/,\s*$/.test(input.value)) input.value += ", "; input.focus(); input.setSelectionRange(input.value.length, input.value.length); })) : input;
      }
      case "several": return several(value ?? [], field.options, change);
      case "choice": return choice(value, field.options, change, field.label);
      case "toggle": return el("input", { type: "checkbox", role: "switch", class: "switcher", checked: value === true, disabled: locked, "aria-label": field.label, onchange: (event) => change(event.target.checked) });
      case "lines": return el("textarea", { rows: Math.max(3, (value ?? []).length + 1), disabled: locked, spellcheck: false, "aria-label": field.label, value: (value ?? []).join("\n"), oninput: (event) => change(event.target.value.split("\n").map((line) => line.trim()).filter(Boolean)) });
      case "number": return el("label", { class: "unit" }, text(value, (typed) => change(/^\d+$/.test(typed.trim()) ? Number(typed) : typed), { label: `${field.label}, ${field.unit}`, inputmode: "numeric" }), field.unit);
      default: return text(value, change, field);
    }
  }
  const beside = (field) => ["toggle", "choice", "number"].includes(field.kind);
  /** One switch per option, for a list that holds the options switched on, in the order they are offered. */
  const switches = (field) => el("div", { class: "form" }, field.options.map(([key, name, hint]) => el("div", { class: "setting beside" }, el("div", { class: "about" }, el("p", { class: "name" }, name), hint && el("p", { class: "sub" }, hint)),
    el("div", {}, el("input", { type: "checkbox", role: "switch", class: "switcher", checked: (now(field.path) ?? []).includes(key), disabled: locked, "aria-label": name,
      onchange: (event) => { const on = now(field.path) ?? []; set(field.path, field.options.map(([other]) => other).filter((other) => (other === key ? event.target.checked : on.includes(other)))); } })))), wrong(field.path));
  const show = (field) => (field.kind === "switches" ? switches(field) : field.bare || field.kind === "order" ? el("div", {}, control(field), wrong(field.path))
    : el("div", { class: `setting${beside(field) ? " beside" : field.side ? " side" : ""}` }, el("div", { class: "about" }, el("p", { class: "name" }, field.label), field.hint && el("p", { class: "sub" }, field.hint), beside(field) && wrong(field.path)), el("div", {}, control(field), !beside(field) && wrong(field.path))));
  function section(block) {
    const made = block.path && rows(block);
    return el("section", { class: "block" }, block.title && el("div", { class: "title" }, el("h2", {}, block.title), made?.more), block.hint && el("p", { class: "lede" }, block.hint), made?.host, block.fields && el("div", { class: "form" }, block.fields.map(show)),
      block.ways && ways(block.ways.map(([to, name]) => way(to, name))));
  }

  // ── the line under the form ───────────────────────────────────────────────
  const bar = el("footer", { class: "save", role: "region", "aria-label": "Save" });
  const button = (name, act, main, off) => el("button", { type: "button", class: `button${main ? " main" : ""}`, disabled: off, onclick: act }, name);
  function drawSave() {
    bar.classList.toggle("open", edits.size > 0);
    bar.replaceChildren(...(edits.size ? [icon("file-text"), el("span", {}, "Unsaved changes", errors.size > 0 && el("span", { class: "bad" }, `, ${errors.size} to correct`)), button("View changes", () => view(true)), button("Discard", () => { clear(); digest = ""; redraw(); }), button("Save changes", save, true, errors.size > 0)]
      : [icon(saved ? "circle-check" : "file-text"), el("span", { class: saved ? "good" : "", role: "status" }, saved ? "Saved to poise.json" : "poise.json", repo.worktree && el("small", {}, ` in the worktree ${repo.branch}. Others get it when you merge`)), !locked && button("View config", () => view(false))]));
    after.replaceChildren(...[saved?.upgrade && callout("yours", "One step is left", "Say “upgrade harness” to your agent. Poise then rewrites the files that depend on these settings."),
      saved?.prose && el("p", { class: "sub" }, "The checks use the new rules from the next edit on. AGENTS.md repeats some rules in words, so ask your agent to update it.")].filter(Boolean));
  }
  const after = el("div", { class: "stack small" });
  async function view(change) {
    try {
      const answer = await preview();
      const over = dialog(change ? "Changes to poise.json" : "poise.json", change ? diff(answer.diff) : el("pre", { class: "diff plain", tabIndex: 0 }, answer.text), el("div", { class: "actions end" }, button("Close", () => over.close())));
      over.classList.add("large");
    } catch (error) { toast(error.message); }
  }
  async function save(event) {
    event.target.disabled = true;
    try {
      saved = { ...(await write()), part: part.id };
      delete page.dataset.live;
      await refresh();
      redraw();
    } catch (error) { toast(error.message); await check(); }
  }
  const redraw = () => { dispatchEvent(new Event("poise:redraw")); dispatchEvent(new HashChangeEvent("hashchange")); };

  // ── the list beside it ────────────────────────────────────────────────────
  const nav = el("nav", { "aria-label": "Settings" });
  function drawNav() {
    const words = sought.toLowerCase().split(/\s+/).filter(Boolean), names = (item) => item.blocks.flatMap((block) => [block.title, ...(block.fields ?? []).map((field) => field.label)]).filter(Boolean), fits = (name) => words.every((word) => name.toLowerCase().includes(word));
    const groups = GROUPS.map(([name, parts]) => [name, parts.map((item) => ({ item, hit: fits(item.title) ? "" : names(item).find(fits) })).filter(({ hit }) => hit !== undefined)]).filter(([, parts]) => parts.length);
    nav.replaceChildren(...(groups.length ? groups.flatMap(([name, parts]) => [el("h2", {}, name), el("ul", {}, parts.map(({ item, hit }) => el("li", {}, el("a", { href: `#/settings/${item.id}`, "aria-current": item === part && "page" }, icon(item.sign), el("span", {}, item.title, words.length > 0 && hit && el("small", {}, hit))))))]) : [el("p", { class: "none" }, "Nothing matches.")]));
  }
  const input = el("input", { id: "sought", type: "search", value: sought, placeholder: "Find a setting", "aria-label": "Find a setting", autocomplete: "off", spellcheck: false, oninput: () => { sought = input.value; drawNav(); } });
  drawNav();

  page = el("div", { class: `pane settings${id ? " picked" : ""}`, data: edits.size ? { live: "" } : {} },
    el("section", { class: "list", "aria-label": "Settings" }, el("h1", {}, "Settings"), el("label", { class: "field" }, icon("search"), input), nav),
    el("section", { class: "doc", id: "doc", tabIndex: -1, "aria-label": part?.title ?? "Settings" }, el("a", { class: "up", href: "#/settings" }, icon("arrow-left"), "Settings"),
      part ? el("article", {}, el("div", { class: "intro" }, heading(part.title), part.lede && el("p", { class: "lede" }, part.lede)),
        repo.view_only && callout("late", "View only", "An agent started this dashboard. Run poise in your own terminal to change settings."),
        repo.config_problem && callout("late", "poise.json cannot be read", "These are the defaults. Correct the file in your editor first."),
        part.blocks.map(section), bar, after) : empty("There is no such setting.", "")));
  // While something is typed or unsaved, news from the repository must not rebuild the form.
  page.addEventListener("focusin", () => { page.dataset.live = ""; });
  page.addEventListener("focusout", () => { if (!edits.size) delete page.dataset.live; });
  drawSave();
  if (edits.size) check();
  return { title: part && id ? `${part.title}, Settings` : "Settings", crumbs: [["Settings"]], action: query.get("from") === "quality" && el("a", { class: "button", href: "#/quality" }, icon("arrow-left"), "Back to quality"), node: page };
}
