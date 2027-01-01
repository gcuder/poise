// Every document in its group, and a line for every link between two of them.

import { el, plural } from "../dom.js";
import { grouped, href, nameOf } from "../model.js";

export function map(repo, docs, lit) {
  const svg = el("svg", { "aria-hidden": "true" }), nodes = new Map(), known = new Set(docs.map((doc) => doc.path));
  const all = docs.flatMap((doc) => doc.links.filter((link) => known.has(link.path)).map((link) => ({ from: doc.path, to: link.path })));
  // Two documents that link to each other share one line.
  const links = all.filter((link, n) => !all.slice(0, n).some((other) => other.from === link.to && other.to === link.from));
  const degree = (path) => links.filter((link) => link.from === path || link.to === path).length;
  const lanes = grouped(docs).map((group) => el("div", { class: "lane" }, el("h2", {}, group.name), group.docs.map((doc) => {
    const broken = doc.links.filter((link) => !link.exists).length, n = degree(doc.path);
    const node = el("a", { href: href(repo, doc.path), class: `node${lit && !lit.has(doc.path) ? " out" : ""}${doc.stale ? " stale" : ""}`, title: doc.description,
      onpointerenter: () => focus(doc.path), onpointerleave: () => focus(null), onfocus: () => focus(doc.path), onblur: () => focus(null) },
    nameOf(doc), el("small", { class: broken ? "bad" : "" }, broken ? plural(broken, "broken link") : n ? plural(n, "link") : "No links"));
    nodes.set(doc.path, node);
    return node;
  })));
  const host = el("div", { class: "map" }, svg, lanes);

  function focus(path) {
    const near = new Set([path, ...links.flatMap((link) => (link.from === path ? [link.to] : link.to === path ? [link.from] : []))]);
    host.classList.toggle("focused", Boolean(path));
    for (const [key, node] of nodes) node.classList.toggle("near", near.has(key));
    for (const line of svg.children) line.classList.toggle("near", line.dataset.from === path || line.dataset.to === path);
  }
  function draw() {
    const base = host.getBoundingClientRect(), left = host.scrollLeft;
    const box = (path) => { const r = nodes.get(path).getBoundingClientRect(); return { l: r.left - base.left + left, r: r.right - base.left + left, y: r.top - base.top + r.height / 2 }; };
    svg.setAttribute("width", host.scrollWidth);
    svg.setAttribute("height", host.scrollHeight);
    svg.replaceChildren(...links.map((link) => {
      const a = box(link.from), b = box(link.to), same = Math.abs(a.l - b.l) < 4, right = b.l > a.l;
      const [x1, x2] = same ? [a.r, b.r] : right ? [a.r, b.l] : [a.l, b.r], reach = same ? 26 : Math.max(24, Math.abs(x2 - x1) / 2);
      const line = el("path", { d: `M${x1} ${a.y}C${x1 + (same || right ? reach : -reach)} ${a.y} ${x2 + (same ? reach : right ? -reach : reach)} ${b.y} ${x2} ${b.y}`, data: link });
      line.classList.toggle("out", Boolean(lit) && !(lit.has(link.from) && lit.has(link.to)));
      return line;
    }));
  }
  new ResizeObserver(draw).observe(host);
  return host;
}
