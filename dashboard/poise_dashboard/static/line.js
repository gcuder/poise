// The layers on one straight line, in the order that imports may look back
// along. Allowed imports are quiet arcs; the ones that break the order leave
// the line on the other side, in red.

import { el, plural } from "./dom.js";

// How far an arc leaves the line: more for each layer it skips. The red ones
// go deep enough to pass beside the names under the line.
const bend = (arc) => (arc.allowed ? 30 : 74) + 24 * Math.abs(arc.a - arc.b);

/** `touched`: layer → the files a plan changes there. Those layers are filled, and only their imports are drawn. */
export function layerLine(all, touched = null) {
  const quality = touched ? { ...all, touched, imports: all.imports.filter((item) => touched.has(item.from) || touched.has(item.to)) } : all;
  const host = el("div", { class: "layers" });
  const draw = () => {
    const width = host.clientWidth;
    if (!width || host.dataset.width === String(width)) return;
    host.dataset.width = String(width);
    const narrow = width < 120 * quality.layers.length;
    host.replaceChildren(narrow ? upright(quality, width) : flat(quality, width));
  };
  new ResizeObserver(draw).observe(host);
  return [host, notes(quality)];
}

function notes({ cross_cutting: cross, imports, layers, touched }) {
  const wrong = imports.filter((item) => !item.allowed), names = new Set(layers.map((layer) => layer.name));
  const any = imports.some((item) => item.allowed && names.has(item.from) && names.has(item.to));
  return el("div", { class: "legend" },
    touched && el("span", {}, el("i", { class: "key filled" }), "Changed by this plan"),
    any && el("span", {}, el("i", { class: "key" }), touched ? "Imports as they are today" : "Imports, always towards the start"),
    wrong.length > 0 && el("span", {}, el("i", { class: "key wrong" }), "Against the order"),
    !touched && cross.length > 0 && el("span", {}, "Any layer may use ", cross.map((item, n) => [n > 0 && ", ", el("code", {}, item.name)])));
}

/** Arcs between layers: the thicker, the more imports. */
function arcs({ layers, imports }) {
  const place = new Map(layers.map((layer, n) => [layer.name, n])), most = Math.max(1, ...imports.map((item) => item.count));
  return imports.filter((item) => place.has(item.from) && place.has(item.to))
    .map((item) => ({ ...item, a: place.get(item.from), b: place.get(item.to), weight: 1.5 + 3 * Math.sqrt(item.count / most) }))
    .sort((a, b) => Number(b.allowed) - Number(a.allowed));
}
const said = (arc) => `${arc.from} imports from ${arc.to}, ${plural(arc.count, "time")}${arc.allowed ? "" : ". This is against the order"}`;

function light(svg) {
  const set = (name) => svg.querySelectorAll("[data-ends]").forEach((node) => node.classList.toggle("dim", Boolean(name) && !node.dataset.ends.split(" ").includes(name)));
  svg.addEventListener("pointerover", (event) => set(event.target.closest("[data-layer]")?.dataset.layer));
  svg.addEventListener("pointerleave", () => set(""));
  svg.addEventListener("focusin", (event) => set(event.target.closest("[data-layer]")?.dataset.layer));
  svg.addEventListener("focusout", () => set(""));
  return svg;
}
const label = ({ layers, imports, touched }) => touched ? `Layers in order: ${layers.map((layer) => `${layer.name}${touched.has(layer.name) ? ` (${plural(touched.get(layer.name).length, "file")} in this plan)` : ""}`).join(", ")}.` : `Layers in order: ${layers.map((layer) => layer.name).join(", ")}. ${imports.filter((item) => !item.allowed).map(said).join(". ") || "No import is against the order"}.`;
const drawn = (arc, d, node) => el("g", { class: `arc${arc.allowed ? "" : " wrong"}`, data: { ends: `${arc.from} ${arc.to}` } },
  el("title", {}, said(arc)), el("path", { d, "stroke-width": arc.weight, class: "stroke" }), el("path", { d, class: "reach" }), node);
const under = ({ touched }, layer) => (!touched ? plural(layer.files, "file") : touched.has(layer.name) ? plural(touched.get(layer.name).length, "file") : "");
const stop = (quality, layer, x, y, ...texts) => el("g", { class: `stop${quality.touched?.has(layer.name) ? " touched" : quality.touched ? " calm" : ""}`, tabindex: 0, data: { layer: layer.name, ends: layer.name },
  "aria-label": [layer.name, under(quality, layer)].filter(Boolean).join(", ") },
  el("circle", { cx: x, cy: y, r: 20, class: "reach" }), el("circle", { cx: x, cy: y, r: 8 }), texts);

function flat(quality, width) {
  const { layers } = quality, all = arcs(quality), pad = 70, step = layers.length > 1 ? (width - 2 * pad) / (layers.length - 1) : 0;
  const x = (n) => (layers.length > 1 ? pad + n * step : width / 2);
  const high = (allowed) => Math.max(0, ...all.filter((arc) => arc.allowed === allowed).map(bend));
  const y = high(true) + 22, low = high(false), height = y + (low ? low + 38 : 52);
  const path = (arc) => {
    const from = x(arc.a), to = x(arc.b), side = arc.allowed ? -1 : 1, h = bend(arc) * side * 4 / 3, off = side * 11;
    return `M${from} ${y + off}C${from} ${y + off + h} ${to} ${y + off + h} ${to} ${y + off}`;
  };
  return light(el("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": label(quality) },
    el("path", { d: `M12 ${y}H${width - 12}`, class: "spine" }),
    all.map((arc) => {
      const middle = (x(arc.a) + x(arc.b)) / 2, down = y + 11 + bend(arc);
      return drawn(arc, path(arc), !arc.allowed && el("text", { x: middle, y: down + 18, "text-anchor": "middle", class: "bad" }, plural(arc.count, "import")));
    }),
    layers.map((layer, n) => stop(quality, layer, x(n), y,
      el("text", { x: x(n) + 15, y: y + 25, class: "name" }, layer.name), el("text", { x: x(n) + 15, y: y + 42, class: "sub" }, under(quality, layer))))));
}

function upright(quality, width) {
  const { layers } = quality, all = arcs(quality), step = 84, x = Math.min(150, width * 0.42), y = (n) => 30 + n * step, height = y(layers.length - 1) + 40;
  const path = (arc) => {
    const from = y(arc.a), to = y(arc.b), h = Math.min(x - 16, bend({ ...arc, allowed: true })) * 4 / 3 * 0.95;
    return arc.allowed ? `M${x - 11} ${from}C${x - 11 - h} ${from} ${x - 11 - h} ${to} ${x - 11} ${to}` : `M${x + 11} ${from}C${x + 11 + h * 0.9} ${from} ${x + 11 + h * 0.9} ${to} ${x + 11} ${to}`;
  };
  return light(el("svg", { width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": label(quality) },
    el("path", { d: `M${x} 8V${height - 10}`, class: "spine" }), all.map((arc) => drawn(arc, path(arc))),
    layers.map((layer, n) => stop(quality, layer, x, y(n), el("text", { x: x + 62, y: y(n) + 1, class: "name" }, layer.name), el("text", { x: x + 62, y: y(n) + 18, class: "sub" }, under(quality, layer))))));
}

/** The layers as boxes in their order, with an arrow for every import that breaks it. */
export function layerBoxes(quality) {
  const host = el("div", { class: "boxes", tabIndex: 0, role: "group", "aria-label": label(quality) }), { layers } = quality, wrong = arcs(quality).filter((arc) => !arc.allowed);
  const draw = () => {
    const width = host.clientWidth;
    if (!width || host.dataset.width === String(width)) return;
    host.dataset.width = String(width);
    const step = Math.max(72, Math.min(132, layers.length > 1 ? (width - 76) / (layers.length - 1) : 0)), box = Math.min(76, step - 5), full = (layers.length - 1) * step + box;
    const high = Math.max(0, ...wrong.map((arc) => Math.abs(arc.a - arc.b) * 14 + 22)), x = (n) => n * step + box / 2, fit = (name) => (name.length * 7.4 > box ? `${name.slice(0, Math.floor(box / 7.4) - 1)}…` : name);
    host.replaceChildren(el("svg", { width: full, height: high + 50, viewBox: `0 0 ${full} ${high + 50}`, "aria-hidden": "true" },
      wrong.map((arc) => { const from = x(arc.a), to = x(arc.b), h = (Math.abs(arc.a - arc.b) * 14 + 20) * 4 / 3; return el("g", {}, el("title", {}, said(arc)), el("path", { class: "breach", d: `M${from} ${high - 2}C${from} ${high - h} ${to} ${high - h} ${to} ${high - 2}M${to - 5} ${high - 8}L${to} ${high - 1}L${to + 5} ${high - 8}` })); }),
      layers.map((layer, n) => el("g", {}, el("title", {}, layer.name), el("path", { class: "layer", d: `M${n * step + 7} ${high}h${box - 14}a7 7 0 0 1 7 7v34a7 7 0 0 1 -7 7h${14 - box}a7 7 0 0 1 -7 -7v-34a7 7 0 0 1 7 -7z` }),
        el("text", { x: x(n), y: high + 20, "text-anchor": "middle", class: "name" }, fit(layer.name)), el("text", { x: x(n), y: high + 38, "text-anchor": "middle", class: "sub" }, plural(layer.files, "file"))))));
  };
  new ResizeObserver(draw).observe(host);
  return host;
}
