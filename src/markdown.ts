import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import type { Sizes } from "./shares";

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const CALLOUTS: Record<string, string> = {
  NOTE: "Note",
  TIP: "Tip",
  IMPORTANT: "Important",
  WARNING: "Warning",
  CAUTION: "Caution",
};
const VIDEO = /\.(mp4|webm|mov)$/i;

// `html: false` escapes raw HTML in the Markdown, so a doc cannot carry scripts.
const md = new MarkdownIt({ html: false, linkify: true, typographer: false }).use(taskLists);

/** GitHub callouts: a blockquote whose first line is `[!NOTE]`. */
md.core.ruler.after("inline", "callouts", (state) => {
  state.tokens.forEach((open, i) => {
    const inline = state.tokens[i + 2];
    const paragraph = state.tokens[i + 1];
    if (open.type !== "blockquote_open" || paragraph?.type !== "paragraph_open" || inline?.type !== "inline") return;
    const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/.exec(inline.content.split("\n")[0] ?? "");
    if (!match) return;
    const end = inline.children?.findIndex((child) => child.type === "softbreak" || child.type === "hardbreak") ?? -1;
    inline.children = end < 0 ? [] : (inline.children ?? []).slice(end + 1);
    if (end < 0) paragraph.hidden = state.tokens[i + 3]!.hidden = true;
    open.attrJoin("class", "callout");
    open.meta = { callout: match[1] };
  });
});

/** Stable, unique heading IDs, so a section can be linked to. */
md.core.ruler.push("heading_ids", (state) => {
  const seen = new Set<string>();
  state.tokens.forEach((token, i) => {
    if (token.type !== "heading_open") return;
    const text = (state.tokens[i + 1]?.children ?? []).map((child) => child.content).join("");
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
    let id = base;
    for (let n = 2; seen.has(id); n++) id = `${base}-${n}`;
    seen.add(id);
    token.attrSet("id", id);
  });
});

md.renderer.rules.blockquote_open = (tokens, i, options, _env, self) => {
  const callout = tokens[i]?.meta?.callout as string | undefined;
  if (!callout) return self.renderToken(tokens, i, options);
  return `<blockquote class="callout" data-kind="${callout.toLowerCase()}"><p class="callout-title">${CALLOUTS[callout]}</p>\n`;
};
md.renderer.rules.table_open = () => '<div class="table"><table>\n';
md.renderer.rules.table_close = () => "</table></div>\n";
md.renderer.rules.image = (tokens, i, _options, env) => {
  const token = tokens[i]!;
  // The CLI uploads local media and rewrites its path to `a/<name>`.
  const source = String(token.attrGet("src") ?? "");
  const src = escapeHtml(source.startsWith("a/") ? `/${env?.id}/${source}` : source);
  const alt = escapeHtml(token.content);
  // Lets the browser reserve the space before the media loads.
  const [width, height] = (env?.sizes as Sizes)[source.replace(/^a\//, "")] ?? [];
  const size = width ? ` width="${width}" height="${height}"` : "";
  return VIDEO.test(source)
    ? `<video src="${src}"${size} aria-label="${alt}" controls playsinline preload="metadata"></video>`
    : `<img src="${src}"${size} alt="${alt}" loading="lazy">`;
};

export function renderMarkdown(source: string, id: string, title: string, sizes: Sizes): string {
  const body = source.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, "");
  const html = md.render(body, { id, sizes });
  return /<h1[ >]/.test(html) ? html : `<h1>${escapeHtml(title)}</h1>\n${html}`;
}
