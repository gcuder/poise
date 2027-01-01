// The server's answers. The token comes with the link and stays in this tab.

const given = /^#([\w-]{40,})$/.exec(location.hash);
if (given) {
  sessionStorage.setItem("poise-token", given[1]);
  history.replaceState(null, "", "#/");
}
/** The worktree this page is about, or "" on the page of all projects. Its answers are below its address. */
export const here = /^\/p\/([^/]+)\/$/.exec(location.pathname)?.[1] ?? "";
export const token = sessionStorage.getItem("poise-token") ?? "";

async function ask(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET", cache: "no-store",
    headers: { "X-Poise-Token": token, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error || "The request failed."), { status: response.status });
  }
  return response;
}
export const get = async (path) => (await ask(path)).json();
export const post = async (path, body) => (await ask(path, body)).json();

const pictures = new Map();
export function image(path) {
  if (!pictures.has(path)) pictures.set(path, ask(`api/image?path=${encodeURIComponent(path)}`).then((answer) => answer.blob()).then((blob) => URL.createObjectURL(blob)));
  return pictures.get(path);
}

// Figures in plans are drawn with the same style sheets as the page.
let kit = "";
export const sheets = () => kit;
export async function loadSheets() {
  const texts = await Promise.all(["fonts.css", "kit.css"].map((name) => fetch(`/${name}`).then((answer) => answer.text())));
  kit = texts.map((text) => `<style>${text}</style>`).join("");
}
