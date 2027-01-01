// Shows a parsed document. Figures in plans come from an agent: they get a
// frame without scripts or network, as on the plan review page.

import { el, icon, copy } from "./dom.js";
import { inline, plain } from "./markdown.js";
import { href, resolve } from "./model.js";
import { image, sheets } from "./api.js";

const frames = new Set();

export function words(text, context) {
  return inline(text).map((token) => token_(token, context));
}
function token_(token, context) {
  const inside = () => token.children.map((child) => token_(child, context));
  switch (token.kind) {
    case "text": return token.text.split("\n").flatMap((line, n) => (n ? [el("br"), line] : [line]));
    case "code": return code(token.text, context);
    case "strong": return el("strong", {}, inside());
    case "soft": return el("em", {}, inside());
    case "gone": return el("s", {}, inside());
    case "image": return picture(token, context);
    default: return link(token, inside(), context);
  }
}
/** A path in code that names a document is a way to it. */
function code(text, { repo }) {
  const [path, at] = text.split("#"), to = /\.md$/.test(path) && href(repo, path, at);
  return to ? el("a", { href: to, class: "path" }, el("code", {}, text)) : el("code", {}, text);
}
function link(token, children, { repo, path }) {
  if (/^https?:\/\//i.test(token.to)) return el("a", { href: token.to, target: "_blank", rel: "noopener noreferrer" }, children);
  if (/^mailto:/i.test(token.to)) return el("a", { href: token.to }, children);
  if (/^[a-z][a-z0-9+.-]*:/i.test(token.to)) return el("span", {}, children);
  const target = resolve(path, token.to), to = href(repo, target.path, target.at);
  if (to) return el("a", { href: to }, children);
  const missing = target.path.endsWith(".md");
  return el("span", { class: missing ? "missing" : "", title: missing ? `There is no ${target.path}` : target.path }, children);
}
function picture(token, { path }) {
  const node = el("img", { alt: token.text, loading: "lazy" });
  if (token.to.startsWith("data:image/")) node.src = token.to;
  else if (!/^[a-z]+:/i.test(token.to)) image(resolve(path, token.to).path).then((src) => { node.src = src; }, () => node.replaceWith(el("span", { class: "missing" }, token.text || token.to)));
  else return el("a", { href: token.to, target: "_blank", rel: "noopener noreferrer" }, token.text || token.to);
  return node;
}

function figure(html) {
  const frame = el("iframe", { title: "Figure", sandbox: "allow-same-origin", referrerPolicy: "no-referrer", class: "figure" });
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${sheets()}${html}`;
  frames.add(frame);
  return el("div", { class: "card" }, frame);
}
// A figure may animate or switch states without telling us, so look again now and then.
setInterval(() => {
  for (const frame of frames) {
    if (!frame.isConnected) { frames.delete(frame); continue; }
    const inner = frame.contentDocument;
    if (!inner?.body?.childNodes.length) continue;
    const height = Math.ceil(inner.documentElement.getBoundingClientRect().height);
    if (height > 8 && Math.abs(height - frame.offsetHeight) > 1) frame.style.height = `${height}px`;
  }
}, 200);

const COMMENT = /^(\s*)(#|\/\/|--)(?=\s|$)|(\s)(#|\/\/)\s/;
function listing(block) {
  const shell = /^(ba|z)?sh$|^console$/.test(block.language), colour = block.language && !/^(text|txt|md|markdown)$/.test(block.language);
  const lines = block.text.split("\n").map((line) => {
    const mark = colour && COMMENT.exec(line), from = mark ? mark.index + (mark[3]?.length ?? 0) : line.length;
    return [line.slice(0, from), from < line.length && el("span", { class: "remark" }, line.slice(from)), "\n"];
  });
  return el("div", { class: "listing" }, el("pre", { tabIndex: 0 }, el("code", {}, lines)),
    el("button", { type: "button", class: "grab", title: "Copy", "aria-label": shell ? "Copy the commands" : "Copy the code", onclick: () => copy(block.text, "Copied.") }, icon("copy")));
}

/** Blocks → nodes. `context` is the repository and the path links start from. */
export function show(blocks, context) {
  return blocks.map((block) => {
    switch (block.kind) {
      case "heading": return el(`h${Math.min(6, Math.max(2, block.level))}`, { id: block.id }, words(block.text, context));
      case "text": return el("p", {}, words(block.text, context));
      case "code": return block.language === "poise-figure" ? figure(block.text) : listing(block);
      case "rule": return null; // headings already separate what these separate
      case "quote": return el("blockquote", {}, show(block.blocks, context));
      case "table": return table(block, context);
      default: return list(block, context);
    }
  });
}
function table(block, context) {
  const cell = (tag) => (text, n) => el(tag, { css: block.align[n] && { "text-align": block.align[n] } }, words(text, context));
  return el("div", { class: "card table", tabIndex: 0, role: "group", "aria-label": plain(block.header.join(", ")) }, el("table", {},
    el("thead", {}, el("tr", {}, block.header.map(cell("th")))), el("tbody", {}, block.rows.map((row) => el("tr", {}, block.header.map((_, n) => cell("td")(row[n] ?? "", n)))))));
}
function list(block, context) {
  const tasks = block.items.some((item) => item.task !== null);
  return el(block.ordered ? "ol" : "ul", { class: tasks ? "tasks" : "", start: block.ordered && block.start !== 1 ? block.start : null }, block.items.map((item) => {
    const body = item.blocks.length === 1 && item.blocks[0].kind === "text" ? words(item.blocks[0].text, context)
      : item.blocks.map((part, n) => (n === 0 && part.kind === "text" ? el("div", {}, words(part.text, context)) : show([part], context)));
    return el("li", { class: item.task ? "done" : "" }, item.task !== null && el("span", { class: "tick", role: "img", "aria-label": item.task ? "Done" : "Open" }, item.task ? "✓" : ""),
      tasks ? el("div", {}, body) : body);
  }));
}
