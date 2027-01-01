// What the dashboard knows, and the questions views ask about it.
// Pure functions over the server's answers: no DOM, no network.

import { anchor, parse, plain } from "./markdown.js";

const parsed = new WeakMap();
/** A document's blocks. Parsed once: the server sends new objects when a file changes. */
export function blocksOf(doc) {
  if (!parsed.has(doc)) parsed.set(doc, parse(doc.body));
  return parsed.get(doc);
}

/** Where each type of document is listed. Types this does not name get a group of their own. */
const GROUPS = { Architecture: "Guides", Conventions: "Guides", Workflow: "Guides", "Quality Register": "Guides",
  Decision: "Decisions", "Product Spec": "Specs", Reference: "References", "Exec Plan": "Plans", "": "Other" };
const ORDER = ["Guides", "Decisions", "Specs", "Plans", "References"];
/** The page that lists a type. Every other document is under Docs. */
const PAGES = { "Product Spec": "specs", Decision: "decisions", "Exec Plan": "plans" };
const GUIDES = ["AGENTS.md", "docs/architecture.md", "docs/conventions.md", "docs/workflows.md", "docs/quality.md"];

/** What a document is called in lists. AGENTS.md is known by its file name, and a decision
 *  by what it says: "ADR 0002: Stripe sits behind one module" → "Stripe sits behind one module". */
export const nameOf = (doc) => (doc.kind === "entry" ? doc.path : doc.title.replace(/^ADR[ -]?\d+\s*[:.–—-]\s*(?=\S)/i, ""));

/** "ADR 0002" when the title or the file name numbers it. */
export function numberOf(doc) {
  const said = /^ADR[ -]?(\d+)/i.exec(doc.title)?.[1] ?? /(?:^|\/)(?:ADR-?)?(\d{2,})[-_][^/]*$/i.exec(doc.path)?.[1];
  return doc.type === "Decision" && said ? `ADR ${said}` : "";
}

export const pageOf = (doc) => PAGES[doc.type] ?? "docs";
export const groupOf = (doc) => (doc.kind === "entry" ? "Guides" : GROUPS[doc.type] ?? `${doc.type}${doc.type.endsWith("s") ? "" : "s"}`);

/** Documents a person would read: no generated listings, no templates. */
export const concepts = (repo) => repo.documents.filter((doc) => doc.kind === "concept" || doc.kind === "entry");

export function grouped(docs) {
  const groups = new Map();
  for (const doc of docs) groups.set(groupOf(doc), [...(groups.get(groupOf(doc)) ?? []), doc]);
  const rank = (name) => { const n = ORDER.indexOf(name); return n < 0 ? (name === "Other" ? 99 : 50) : n; };
  const place = (doc) => { const n = GUIDES.indexOf(doc.path); return n < 0 ? 99 : n; };
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([name, list]) => ({ name, docs: list.sort((a, b) => place(a) - place(b) || a.path.localeCompare(b.path)) }));
}

export const find = (repo, path) => repo.documents.find((doc) => doc.path === path);
export const planDoc = (repo, plan) => find(repo, plan.path);

/** The page that shows a file of the repository, or "" when none does. */
export function href(repo, path, at = "") {
  const plan = repo.plans.find((item) => item.path === path), doc = plan ? null : find(repo, path), place = at ? `?at=${encodeURIComponent(at)}` : "";
  if (plan) return `#/plans/${encodeURIComponent(plan.slug)}${place}`;
  return doc ? `#/${pageOf(doc) === "plans" ? "docs" : pageOf(doc)}/${path.split("/").map(encodeURIComponent).join("/")}${place}` : "";
}
/** A link written in a document → the file it means, from the repository's root. */
export function resolve(from, to) {
  const [path, at = ""] = to.split("#");
  if (!path) return { path: from, at };
  const base = path.startsWith("/") ? ["docs"] : from.split("/").slice(0, -1);
  let name = path;
  try { name = decodeURIComponent(path); } catch { /* a stray % is part of the name */ }
  for (const part of name.split("/")) {
    if (part === "..") base.pop();
    else if (part && part !== ".") base.push(part);
  }
  return { path: base.join("/"), at };
}
export const linkedFrom = (repo, path) => concepts(repo).filter((doc) => doc.links.some((link) => link.path === path));

// ── specs, decisions and the other documents ────────────────────────────────

/** The documents of one page, without templates and generated listings. */
export const listed = (repo, page) => concepts(repo).filter((doc) => pageOf(doc) === page);

/** Where a document stands, in the words of its kind. `check`: a person has to look at it. */
export function lifeOf(doc) {
  const decision = doc.type === "Decision";
  if (doc.standing === "deprecated") return { key: "past", label: doc.superseded_by ? "Replaced" : decision ? "No longer in force" : "No longer current" };
  if (doc.standing === "draft" && decision) return { key: "draft", label: "Proposed", check: true };
  if (doc.stale) return { key: "due", label: "Check is due", check: true };
  if (doc.standing === "draft") return { key: "draft", label: "Draft" };
  if (doc.standing !== "stable") return { key: "unknown", label: doc.standing };
  return { key: "current", label: decision ? "In force" : "Current" };
}
export const toCheck = (repo, page) => listed(repo, page).filter((doc) => lifeOf(doc).check);

/** When it was decided or written. What nobody wrote down comes from git. */
export const dated = (doc) => [doc.extra.decided_at, doc.extra.date, doc.generated.at, doc.changed?.at].find((at) => typeof at === "string" && !Number.isNaN(Date.parse(at))) ?? "";
export const newest = (docs) => docs.toSorted((a, b) => dated(b).localeCompare(dated(a)) || b.path.localeCompare(a.path, "en", { numeric: true }));

/** A document in parts: what comes before its first section, then the sections. Without the
 *  title, and without the description and the successor, which the page says itself. */
export function partsOf(doc) {
  const parts = [{ title: "", id: "", blocks: [] }], said = doc.description.replace(/\s+/g, " ");
  let titled = false;
  for (const block of blocksOf(doc)) {
    if (block.kind === "heading" && block.level === 1 && !titled) { titled = true; continue; }
    if (block.kind === "heading" && block.level === 2) { parts.push({ title: block.text, id: block.id, blocks: [] }); continue; }
    const first = parts.length === 1, text = first && plain(block.kind === "quote" ? block.blocks.map((item) => item.text ?? "").join(" ") : block.kind === "text" ? block.text : "");
    if (first && text && (text === said || (doc.superseded_by && /^(superseded|replaced) by\b/i.test(text) && text.length < 400))) continue;
    parts.at(-1).blocks.push(block);
  }
  return parts.filter((part) => part.title || part.blocks.length);
}

const named = (part) => plain(part.title).toLowerCase().replace(/^\d+[.)]\s*/, "").trim();
const CRITERIA = /^(acceptance )?criteria$/;
/** The acceptance criteria of a spec, or null when it has none to tick off. */
export function criteria(doc) {
  const part = doc.type === "Product Spec" && partsOf(doc).find((item) => CRITERIA.test(named(item)));
  const items = part ? part.blocks.flatMap((block) => (block.kind === "list" ? block.items.filter((item) => item.task !== null) : [])) : [];
  return items.length ? { part, items, done: items.filter((item) => item.task).length, total: items.length } : null;
}

// What a decision says first is what holds. The story of how it came about follows.
const RANK = [/^(the )?decision( outcome)?$/, /^(what not to do|do not|don'ts?)$/, /^(rationale|why|reasons?|context|background|problem|context and problem statement)$/, /^(consequences|impact)$/, /^(turned down|rejected|(considered )?(alternatives|options)( considered| rejected)?)$/];
/** The sections of a decision in the order to read them in. Without a section called "Decision" they stay as written. */
export function ordered(doc) {
  const parts = partsOf(doc), place = (part) => { const n = RANK.findIndex((rule) => rule.test(named(part))); return part.title ? (n < 0 ? 3 : n) : -1; };
  return doc.type === "Decision" && parts.some((part) => RANK[0].test(named(part))) ? parts.toSorted((a, b) => place(a) - place(b)) : parts;
}
export const warns = (part) => RANK[1].test(named(part));

/** What a document has to do with others, whichever of the two links to the other. */
export function relations(repo, doc) {
  const from = linkedFrom(repo, doc.path), to = doc.links.map((link) => find(repo, link.path)).filter((item) => item && ["concept", "entry"].includes(item.kind) && item !== doc);
  const next = doc.superseded_by && find(repo, doc.superseded_by), before = concepts(repo).filter((item) => item !== doc && item.superseded_by === doc.path);
  const both = [...new Set([...to, ...from])].filter((item) => item !== next && !before.includes(item)), of = (page) => newest(both.filter((item) => pageOf(item) === page)), decisions = of("decisions");
  const plans = repo.plans.filter((plan) => both.some((item) => item.path === plan.path));
  return {
    next: next || null, before: newest(before), specs: of("specs"), decisions,
    builds: decisions.filter((item) => to.includes(item)), built: decisions.filter((item) => !to.includes(item)),
    plans: plans.toSorted((a, b) => Number(b.active) - Number(a.active) || settled(repo, b).localeCompare(settled(repo, a))),
    docs: both.filter((item) => pageOf(item) === "docs"),
  };
}

// ── plans ───────────────────────────────────────────────────────────────────

/** One word on where a plan stands, and whether it is the reader's turn. */
export function standing(plan) {
  const { review, state } = plan;
  if (!plan.active) return { key: "completed", label: "Completed" };
  // Every worktree has the plans of its repository. Whoever works on one has changed it or sent it for review.
  if (plan.copy) return { key: "copy", label: "Not changed here" };
  if (state === "finished") return { key: "finished", label: "All steps done" };
  if (state === "stale") return { key: "stale", label: `No change for ${plan.age_days} days` };
  if (review) {
    if (review.current && review.status === "pending") return { key: "waiting", label: "Needs review", yours: true };
    if (review.current && review.status === "changes_requested") return { key: "revising", label: "Being revised" };
    if (review.current && review.status === "cancelled") return { key: "cancelled", label: "Review cancelled" };
    if (review.approval === "changed") return { key: "unapproved", label: "Changed after approval", yours: true };
    if (review.approval !== "approved") return { key: "unapproved", label: "Not approved", yours: true };
  }
  return { key: "live", label: "In progress" };
}
export const progress = (plan) => ({ done: plan.steps.filter((step) => step.done).length, total: plan.steps.length, next: plan.steps.find((step) => !step.done)?.text ?? "" });

/** The plans that wait for the reader in the other worktrees of the project that `id` belongs to. */
export const waiting = (projects, id) => worktreesOf(projects, id).filter((item) => item.id !== id).flatMap((checkout) => yours(checkout).map((plan) => ({ checkout, plan })));
export const yours = (checkout) => checkout.plans.filter((plan) => standing(plan).yours);
/** The worktrees to look at together: those of one project that have a harness. */
export const worktreesOf = (projects, id) => (projects.find((project) => project.checkouts.some((item) => item.id === id))?.checkouts ?? []).filter((item) => item.harness);
/** What a checkout is called next to others of its project. */
export const branchOf = (checkout) => checkout.branch || checkout.folder;

/** What a plan decided: its Decisions table, and what was added while the work went on. */
export function decided(repo, plan) {
  const out = [];
  let part = "";
  for (const block of blocksOf(planDoc(repo, plan))) {
    if (block.kind === "heading" && block.level <= 2) part = plain(block.text).toLowerCase();
    if (block.kind !== "table" || (part !== "decisions" && part !== "decision log")) continue;
    const at = (...names) => block.header.findIndex((name) => names.includes(plain(name).toLowerCase()));
    const log = part === "decision log", columns = log ? { question: -1, choice: at("decision"), why: at("rationale", "why", "reason"), rejected: -1, date: at("date") }
      : { question: at("question"), choice: at("choice", "decision"), why: at("why", "reason", "rationale"), rejected: at("rejected", "alternatives"), date: -1 };
    for (const row of block.rows) {
      const cell = (name) => { const text = row[columns[name]] ?? ""; return EMPTY.test(text) ? "" : text; };
      const entry = { question: cell("question"), choice: cell("choice"), why: cell("why"), rejected: cell("rejected"), date: cell("date"), later: log };
      if (entry.question || entry.choice) out.push(entry);
    }
  }
  return out;
}
/** Every choice that was made in a plan, the newest plan first. */
export const choices = (repo) => repo.plans.toSorted((a, b) => settled(repo, b).localeCompare(settled(repo, a))).flatMap((plan) => decided(repo, plan).map((entry) => ({ plan, entry })));
/** When a plan was last settled: completed, else approved, else written or changed. */
export const settled = (repo, plan) => { const doc = planDoc(repo, plan); return doc.completed_at || plan.approved?.at || doc.generated.at || doc.changed?.at || ""; };

/** Review rounds, the approval and the commits of a plan as one story, oldest first. */
export function story(plan) {
  const events = (plan.review?.rounds ?? []).flatMap((round) => [{ kind: "sent", at: round.at, round },
    round.status === "cancelled" && { kind: "cancelled", at: round.decided_at }]);
  if (plan.approved) events.push({ kind: "approved", at: plan.approved.at, by: plan.approved.by });
  events.push(...plan.commits.map((commit) => ({ kind: "commit", at: commit.at, commit })));
  const time = (event) => new Date(event.at).getTime() || 0;
  return events.filter(Boolean).sort((a, b) => time(a) - time(b));
}

// ── what needs attention ────────────────────────────────────────────────────

export const findings = (quality) => (quality ? [...quality.boundaries.violations, ...quality.style.violations, ...(quality.slop?.violations ?? [])] : []);
// Plans have their own rows, so the sweep's plan findings are not said twice.
export const docFindings = (quality) => (quality ? quality.docs.flatMap((group) => group.findings).filter((item) => !item.code.startsWith("PLAN_")) : []);

/** The findings as a task an agent can start on. */
export function brief(items, intro = "Fix these findings from the Poise checks. Change the code, not the rules.") {
  return `${intro}\n\n${items.map((item) => `- ${[item.path, item.line].filter(Boolean).join(":")}: ${item.text.split("\n")[0]}${item.fix ? `\n  Fix: ${item.fix}` : ""}`).join("\n")}\n`;
}

// ── docs/quality.md ─────────────────────────────────────────────────────────

const EMPTY = /^[\s—–-]*$/;
/** The register as entries: a table row or a list item under each heading. */
export function register(body) {
  const sections = [];
  for (const block of parse(body)) {
    if (block.kind === "heading" && block.level === 2) sections.push({ title: block.text, id: anchor(block.text), entries: [] });
    const entries = sections.at(-1)?.entries;
    if (!entries) continue;
    if (block.kind === "table") {
      const level = block.header.findIndex((name) => /priority|severity/i.test(name));
      for (const row of block.rows) {
        if (row.every((cell) => EMPTY.test(cell))) continue;
        const rest = row.filter((_, n) => n !== level);
        entries.push({ area: rest[0], text: rest.slice(1).join(". "), priority: level < 0 ? "" : row[level] });
      }
    }
    if (block.kind === "list") for (const item of block.items) {
      const text = item.blocks.find((part) => part.kind === "text")?.text;
      if (text) entries.push({ area: "", text, priority: "" });
    }
  }
  return sections.filter((section) => section.entries.length);
}

// ── search ──────────────────────────────────────────────────────────────────

/** Documents, their headings and their text, best match first. */
export function search(repo, query, limit = 24) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = (text) => words.every((word) => text.toLowerCase().includes(word));
  const found = [];
  for (const doc of concepts(repo)) {
    const title = nameOf(doc).toLowerCase();
    const score = all(`${doc.title} ${nameOf(doc)}`) ? (title.startsWith(words[0]) ? 100 : 80) : all(`${doc.title} ${doc.description} ${doc.tags.join(" ")} ${doc.path}`) ? 60 : 0;
    if (score) { found.push({ score, doc, title: nameOf(doc), text: doc.description || doc.path, at: "" }); continue; }
    let section = null, hits = 0;
    for (const block of blocksOf(doc)) {
      if (block.kind === "heading") {
        section = block;
        if (block.level > 1 && all(plain(block.text)) && hits++ < 2) found.push({ score: 50, doc, title: plain(block.text), text: nameOf(doc), at: block.id });
        continue;
      }
      if (block.kind === "code" && block.language === "poise-figure") continue;
      const text = words_of(block);
      if (hits < 1 && all(text)) {
        hits++;
        const at = Math.max(0, text.toLowerCase().indexOf(words[0]) - 30);
        found.push({ score: 30, doc, title: nameOf(doc), text: `${at ? "…" : ""}${text.slice(at, at + 110)}${text.length > at + 110 ? "…" : ""}`, at: section?.level > 1 ? section.id : "" });
      }
    }
  }
  return found.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}
function words_of(block) {
  if (block.kind === "table") return [block.header, ...block.rows].flat().map(plain).join(" ");
  if (block.kind === "list") return block.items.flatMap((item) => item.blocks.map(words_of)).join(" ");
  if (block.kind === "quote") return block.blocks.map(words_of).join(" ");
  return block.kind === "text" ? plain(block.text) : block.text ?? "";
}

// ── settings ────────────────────────────────────────────────────────────────

export const at = (config, path) => path.split(".").reduce((value, key) => value?.[key], config);

/** `ruff format "{file}"` ⇄ ["ruff", "format", "{file}"]. Quotes group, nothing else is special. */
export function split(line) {
  return [...line.matchAll(/(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|[^\s"']+)+/g)].map((match) =>
    match[0].replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, double, single) => (double !== undefined ? double.replace(/\\(["\\])/g, "$1") : single)));
}
export const join = (words) => words.map((word) => (word && !/[\s"']/.test(word) ? word : `"${word.replace(/(["\\])/g, "\\$1")}"`)).join(" ");
