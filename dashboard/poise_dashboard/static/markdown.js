// Markdown as data. Parses what people and agents write in docs/: headings,
// lists with tasks, tables, code, quotes, links. HTML is kept as plain text.

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** The anchor GitHub gives a heading, which is what links in docs/ point at. */
export const anchor = (text) => text.toLowerCase().replace(/[`*~]/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

export const plain = (text) => inline(text).map(function read(token) { return token.children ? token.children.map(read).join("") : token.text ?? ""; }).join("");

/** Comments out, except inside code. */
function uncomment(source) {
  const out = [];
  let fence = "", hidden = false;
  for (let line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (!hidden) {
      const mark = FENCE.exec(line);
      if (mark && !fence) fence = mark[1];
      else if (fence && closes(line, fence)) { fence = ""; out.push(line); continue; }
      if (fence) { out.push(line); continue; }
    }
    let kept = "", rest = line;
    const touched = hidden || rest.includes("<!--");
    while (rest) {
      if (hidden) {
        const end = rest.indexOf("-->");
        if (end < 0) break;
        hidden = false;
        rest = rest.slice(end + 3);
      } else {
        const start = /`[^`]*<!--[^`]*`/.test(rest) ? -1 : rest.indexOf("<!--");
        if (start < 0) { kept += rest; break; }
        kept += rest.slice(0, start);
        hidden = true;
        rest = rest.slice(start + 4);
      }
    }
    if (!touched || kept.trim()) out.push(kept);
  }
  return out;
}
const closes = (line, fence) => line.trim().startsWith(fence) && !line.trim().replaceAll(fence[0], "");

const cells = (line) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));
const depth = (line) => /^\s*/.exec(line.replaceAll("\t", "    "))[0].length;

function blocks(lines, taken, level = 0) {
  if (level > 40) return [{ kind: "text", text: lines.join(" ") }];
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = FENCE.exec(line), heading = HEADING.exec(line), item = ITEM.exec(line);
    if (fence) {
      const code = [], indent = depth(line);
      for (i++; i < lines.length && !closes(lines[i], fence[1]); i++) code.push(lines[i].slice(Math.min(indent, depth(lines[i]))));
      i++;
      out.push({ kind: "code", language: fence[2], text: code.join("\n") });
    } else if (heading) {
      const base = anchor(heading[2]) || "section", seen = taken.get(base) ?? 0;
      taken.set(base, seen + 1);
      out.push({ kind: "heading", level: heading[1].length, text: heading[2], id: seen ? `${base}-${seen}` : base });
      i++;
    } else if (RULE.test(line)) {
      out.push({ kind: "rule" });
      i++;
    } else if (/^ {0,3}>/.test(line)) {
      const quote = [];
      for (; i < lines.length && lines[i].trim() && (/^ {0,3}>/.test(lines[i]) || quote.length); i++) quote.push(lines[i].replace(/^ {0,3}> ?/, ""));
      out.push({ kind: "quote", blocks: blocks(quote, taken, level + 1) });
    } else if (line.includes("|") && DIVIDER.test(lines[i + 1] ?? "") && lines[i + 1].includes("-") && lines[i + 1].includes("|")) {
      const header = cells(line), rows = [];
      const align = cells(lines[i + 1]).map((cell) => (cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : ""));
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      out.push({ kind: "table", header, align, rows });
    } else if (item) {
      const list = { kind: "list", ordered: /\d/.test(item[2]), start: parseInt(item[2], 10) || 1, items: [] }, left = depth(line);
      while (i < lines.length) {
        const next = ITEM.exec(lines[i]);
        if (!next || depth(lines[i]) > left + 1 || depth(lines[i]) < left || /\d/.test(next[2]) !== list.ordered || RULE.test(lines[i])) break;
        const task = /^\[([ xX])\](?:\s+|$)(.*)$/.exec(next[4]), inner = [task ? task[2] : next[4]], text = left + next[2].length + 1;
        for (i++; i < lines.length; i++) {
          if (!lines[i].trim()) {
            const after = lines.slice(i).find((rest) => rest.trim());
            if (!after || depth(after) < text) break;
            inner.push("");
          } else if (depth(lines[i]) >= Math.min(text, left + 2)) inner.push(lines[i].replaceAll("\t", "    ").slice(Math.min(text, depth(lines[i]))));
          else if (!ITEM.test(lines[i]) && !HEADING.test(lines[i]) && !FENCE.test(lines[i]) && inner.at(-1)) inner.push(lines[i].trim());
          else break;
        }
        list.items.push({ task: task ? task[1] !== " " : null, blocks: blocks(inner, taken, level + 1) });
        while (i < lines.length && !lines[i].trim() && ITEM.test(lines.slice(i).find((rest) => rest.trim()) ?? "") ) i++;
      }
      out.push(list);
    } else {
      const words = [line.trim()];
      for (i++; i < lines.length && lines[i].trim() && ![FENCE, HEADING, RULE, /^ {0,3}>/].some((mark) => mark.test(lines[i])) && !/^\s*([-*+]|1[.)])\s/.test(lines[i])
        && !(lines[i].includes("|") && DIVIDER.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("|")); i++) words.push(lines[i].replace(/^\s+/, ""));
      out.push({ kind: "text", text: words.map((word, n) => (n < words.length - 1 && / {2,}$|\\$/.test(word) ? `${word.replace(/\\$| +$/, "")}\n` : `${word.trim()}${n < words.length - 1 ? " " : ""}`)).join("") });
    }
  }
  return out;
}
export const parse = (source) => blocks(uncomment(source), new Map());

const INLINE = new RegExp([
  /\\([\\`*_{}[\]()#+.!|<>~-])/, // 1 escaped
  /(?<!`)(`+)(?!`)(.+?)(?<!`)\2(?!`)/, // 2, 3 code
  /(!?)\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/, // 4-6 image or link
  /<(https?:\/\/[^>\s]+)>/, // 7
  /\b(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*`])/, // 8
  /\*\*(?=\S)(.+?)(?<=\S)\*\*/, // 9
  /(?<![\w_])__(?=\S)(.+?)(?<=\S)__(?![\w_])/, // 10
  /~~(?=\S)(.+?)(?<=\S)~~/, // 11
  /\*(?=[^\s*])(.+?)(?<=[^\s*])\*/, // 12
  /(?<![\w_])_(?=\S)(.+?)(?<=\S)_(?![\w_])/, // 13
].map((part) => part.source).join("|"), "gs");

export function inline(text) {
  const out = [];
  let from = 0;
  const say = (words) => { if (words) out.push({ kind: "text", text: words }); };
  for (const match of text.matchAll(INLINE)) {
    say(text.slice(from, match.index));
    from = match.index + match[0].length;
    const strong = match[9] ?? match[10], soft = match[12] ?? match[13], bare = match[7] ?? match[8];
    if (match[1]) say(match[1]);
    else if (match[2]) out.push({ kind: "code", text: match[3].trim() || match[3] });
    else if (match[6]) out.push(match[4] ? { kind: "image", text: match[5], to: match[6] } : { kind: "link", to: match[6], children: inline(match[5]) });
    else if (bare) out.push({ kind: "link", to: bare, children: [{ kind: "text", text: bare }] });
    else if (strong) out.push({ kind: "strong", children: inline(strong) });
    else if (match[11]) out.push({ kind: "gone", children: inline(match[11]) });
    else if (soft) out.push({ kind: "soft", children: inline(soft) });
  }
  say(text.slice(from));
  return out;
}
