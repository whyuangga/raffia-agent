/**
 * Kanvas direct edits (Desain stage 2): the user clicks a part of a board and changes it by hand. The page is served
 * with a number on every element that is in the HTML file (data-kv="N", counted in document order inside <body>);
 * an edit names that number and is applied to the file's source text in place, so the rest of the file stays
 * byte-for-byte the same. Elements made by scripts have no number: those are changed through the AI.
 */
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import type { UiLang } from "@raffia/shared";
import { blockHtml, freePartHtml, isBlockKind, isFreeKind, sanitizeTheme, type BlockKind, type FreeKind, type PartTheme } from "./kanvas_parts.js";
import { isAnimPreset, isScrollPreset, parseColor, recolorHtml, toHex, withFlow, withMotionRuntime, type AnimPreset, type FlowMode, type ScrollPreset } from "./kanvas_motion.js";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];

interface Located {
  el: Element;
  /** Start of `<tag` */
  start: number;
  /** End of the element (after `</tag>`, or after the start tag of void / unclosed elements) */
  end: number;
  /** End of the start tag (`>` + 1) */
  startTagEnd: number;
  /** Start of `</tag>`, when the element has one */
  endTagStart?: number;
}

/** Elements of <body> that come from the source, in document order: their index is the data-kv number */
export function boardElements(html: string): Located[] {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const out: Located[] = [];
  const walk = (node: Node, inBody: boolean) => {
    const kids = "childNodes" in node ? (node.childNodes as Node[]) : [];
    for (const child of kids) {
      if (!("tagName" in child)) continue;
      const el = child as Element;
      const loc = el.sourceCodeLocation;
      const body = inBody || el.tagName === "body";
      if (inBody && loc?.startTag) {
        out.push({ el, start: loc.startOffset, end: loc.endOffset, startTagEnd: loc.startTag.endOffset, endTagStart: loc.endTag?.startOffset });
      }
      walk(el, body);
    }
  };
  walk(doc, false);
  return out;
}

/** The page with data-kv="N" on every source element of <body> (what the Kanvas serves) */
export function tagBoardIds(html: string): string {
  let els: Located[];
  try {
    els = boardElements(html);
  } catch {
    return html;
  }
  let out = "";
  let at = 0;
  els.forEach((e, i) => {
    const after = e.start + 1 + e.el.tagName.length;
    // Only where the source really says `<tag` (case may differ)
    if (html.slice(e.start + 1, after).toLowerCase() !== e.el.tagName) return;
    out += html.slice(at, after) + ` data-kv="${i}"`;
    at = after;
  });
  return out + html.slice(at);
}

export type HeightMode = "auto" | "full" | "fixed";

export type BoardEdit =
  | { op: "text"; id: number; tag: string; text: string }
  | { op: "style"; id: number; tag: string; styles: Record<string, string | null> }
  | { op: "delete"; id: number; tag: string }
  | { op: "duplicate"; id: number; tag: string }
  | { op: "move"; id: number; tag: string; before?: number; after?: number }
  | { op: "reorder"; id: number; tag: string; dir: -1 | 1 }
  | { op: "height"; id: number; tag: string; mode: HeightMode; px?: number }
  | { op: "space"; after?: number; px: number; name: string }
  /** A free element at x/y (px) inside a section (into = its data-kv; -1 = the page itself, e.g. a graphic) */
  | { op: "insert"; kind: FreeKind; into: number; intoTag?: string; x: number; y: number; w?: number; h?: number; relative?: boolean; theme: PartTheme; src?: string }
  /** A ready-made section before / after a section (neither = at the end of the page) */
  | { op: "block"; kind: BlockKind; before?: number; after?: number; theme: PartTheme }
  /** Move / resize a free element (data-kv-free); cross = it now sticks out of its section, let it show over the edge */
  | { op: "place"; id: number; tag: string; x: number; y: number; w?: number; h?: number; cross?: boolean }
  /** Stage 3b: animation preset of an element (null = none) */
  | { op: "anim"; id: number; tag: string; value: AnimPreset | null }
  /** Stage 3b: scroll effect of a section (null = none) */
  | { op: "scroll"; id: number; tag: string; value: ScrollPreset | null }
  /** Stage 3b: a free element may show over the edge of its section (above the neighbouring sections) */
  | { op: "cross"; id: number; tag: string; on: boolean }
  /** Stage 3b: one background for the whole page (Latar menyambung); colours #hex */
  | { op: "flow"; mode: FlowMode; a?: string; b?: string }
  /** Stage 3b (Tweaks): one colour of the design becomes another everywhere in the page's CSS */
  | { op: "recolor"; from: string; to: string };

export class BoardEditError extends Error {
  constructor(
    readonly code: "stale" | "mixed" | "invalid" | "siblings",
    message = code
  ) {
    super(message);
  }
}

/** CSS properties a direct edit may set (inline style) */
export const EDIT_STYLE_PROPS = new Set([
  "color",
  "background",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-align",
  "text-decoration",
  "letter-spacing",
  "line-height",
  "height",
  "min-height",
  "overflow",
  "opacity",
  "border-radius",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "gap",
  "row-gap",
  "column-gap",
  "display",
]);

/** A value that cannot leave its declaration or load anything */
function safeCssValue(v: string): boolean {
  return v.length <= 200 && !/[<>{};\\`]/.test(v) && !/url\s*\(|expression\s*\(|@import/i.test(v);
}

/** `a: 1; b: url(x;y)` → [["a","1"],["b","url(x;y)"]] (semicolons in quotes / parentheses stay) */
export function parseStyle(style: string): [string, string][] {
  const out: [string, string][] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  const push = () => {
    const i = cur.indexOf(":");
    if (i > 0) out.push([cur.slice(0, i).trim().toLowerCase(), cur.slice(i + 1).trim()]);
    cur = "";
  };
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) {
      push();
      continue;
    }
    cur += ch;
  }
  push();
  return out.filter(([k, v]) => k && v);
}

const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Whitespace before `start` on its line (when nothing else is there), and whether a newline follows `end` */
function lineBlock(html: string, start: number, end: number): { a: number; b: number; indent: string } | null {
  let a = start;
  while (a > 0 && (html[a - 1] === " " || html[a - 1] === "\t")) a--;
  if (a > 0 && html[a - 1] !== "\n") return null;
  let b = end;
  while (b < html.length && (html[b] === " " || html[b] === "\t")) b++;
  if (html[b] === "\r") b++;
  if (html[b] !== "\n" && b < html.length) return null;
  return { a, b: Math.min(html.length, b + 1), indent: html.slice(a, start) };
}

function find(els: Located[], id: number, tag: string): Located {
  const e = Number.isInteger(id) ? els[id] : undefined;
  // The file changed since the page was shown (the AI or another edit): the numbers no longer match
  if (!e || e.el.tagName !== String(tag).toLowerCase()) throw new BoardEditError("stale");
  return e;
}

function withStyle(html: string, e: Located, styles: Record<string, string | null>, allowed: ReadonlySet<string> = EDIT_STYLE_PROPS): string {
  const cur = e.el.attrs.find((a) => a.name === "style")?.value ?? "";
  const set = Object.entries(styles).filter(([k]) => allowed.has(k));
  if (!set.length) throw new BoardEditError("invalid");
  for (const [, v] of set) if (v !== null && !safeCssValue(String(v))) throw new BoardEditError("invalid");
  // A property that is already there keeps its place (only its value changes); new ones go at the end
  const want = new Map(set.map(([k, v]) => [k, v === null ? "" : String(v).trim()]));
  const done = new Set<string>();
  const decls: [string, string][] = [];
  for (const [k, v] of parseStyle(cur)) {
    if (!want.has(k)) decls.push([k, v]);
    else if (!done.has(k)) {
      done.add(k);
      if (want.get(k)) decls.push([k, want.get(k)!]);
    }
  }
  for (const [k, v] of want) if (!done.has(k) && v) decls.push([k, v]);
  const value = decls.map(([k, v]) => `${k}: ${v}`).join("; ");
  const loc = e.el.sourceCodeLocation?.attrs?.style;
  if (loc) {
    return value ? html.slice(0, loc.startOffset) + `style="${escAttr(value)}"` + html.slice(loc.endOffset) : html.slice(0, loc.startOffset).replace(/\s+$/, "") + html.slice(loc.endOffset);
  }
  if (!value) return html;
  const at = e.start + 1 + e.el.tagName.length;
  return html.slice(0, at) + ` style="${escAttr(value)}"` + html.slice(at);
}

const PLACE_PROPS = new Set(["left", "top", "width", "height"]);
const FREE_ATTR = "data-kv-free";
const isFree = (e: Located) => e.el.attrs.some((a) => a.name === FREE_ATTR);
const styleOf = (e: Located) => new Map(parseStyle(e.el.attrs.find((a) => a.name === "style")?.value ?? ""));
const clampPos = (v: number) => Math.round(Math.min(20000, Math.max(-4000, v)));
const clampLen = (v: number) => Math.round(Math.min(8000, Math.max(8, v)));

/** Remove one attribute (with the space before it) from an element's start tag */
function withoutAttr(html: string, e: Located, name: string): string {
  const loc = e.el.sourceCodeLocation?.attrs?.[name];
  if (!loc) return html;
  return html.slice(0, loc.startOffset).replace(/\s+$/, "") + html.slice(loc.endOffset);
}

/** Set (or with null remove) one attribute on an element's start tag */
function withAttr(html: string, e: Located, name: string, value: string | null): string {
  const loc = e.el.sourceCodeLocation?.attrs?.[name];
  if (value === null) return loc ? withoutAttr(html, e, name) : html;
  const text = value === "" ? name : `${name}="${escAttr(value)}"`;
  if (loc) return html.slice(0, loc.startOffset) + text + html.slice(loc.endOffset);
  const at = e.start + 1 + e.el.tagName.length;
  return html.slice(0, at) + ` ${text}` + html.slice(at);
}

const CROSS_ATTR = "data-kv-cross";
const CROSS_PROPS = new Set(["z-index", "overflow", "position"]);

/**
 * A free element shows over the edge of its section (on) or stays inside it (off): the element is raised, and its
 * section lets it out (overflow: visible) and paints above the neighbouring sections (z-index).
 */
function withCross(html: string, id: number, on: boolean): string {
  let els = boardElements(html);
  const e = els[id]!;
  const parent = els.findIndex((x) => x.el === e.el.parentNode);
  let next = html;
  if (parent >= 0) {
    const box = els[parent]!;
    const st = styleOf(box);
    const styles: Record<string, string | null> = on ? { overflow: "visible", "z-index": "2", ...(st.has("position") ? {} : { position: "relative" }) } : { "z-index": null };
    next = withStyle(next, box, styles, CROSS_PROPS);
    els = boardElements(next);
  }
  next = withStyle(next, els[id]!, { "z-index": on ? "30" : "5" }, CROSS_PROPS);
  return withAttr(next, boardElements(next)[id]!, CROSS_ATTR, on ? "" : null);
}

/** Short random suffix for the scoped class of a ready-made section */
const salt = () => Math.random().toString(36).slice(2, 6).padEnd(4, "0");

/** Elements whose text is code or raw text, never retyped by hand */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "noscript", "template", "iframe", "xmp", "noembed", "noframes", "plaintext"]);

/** Can the text of this element be retyped (only text and line breaks inside)? */
export function textEditable(el: Element): boolean {
  if (RAW_TEXT.has(el.tagName)) return false;
  return el.childNodes.every((n) => n.nodeName === "#text" || n.nodeName === "#comment" || n.nodeName === "br");
}

const HEIGHT_STYLES: Record<HeightMode, (px?: number) => Record<string, string | null>> = {
  auto: () => ({ height: "auto", "min-height": "0", overflow: null }),
  full: () => ({ height: "auto", "min-height": "100vh", overflow: null }),
  fixed: (px) => ({ height: `${Math.round(Math.min(8000, Math.max(16, px ?? 400)))}px`, "min-height": "0", overflow: "hidden" }),
};

/**
 * Apply one edit to the HTML source. Returns the new source and the number of the element to keep selected (when
 * there is one). Throws BoardEditError when the edit no longer fits the file or is not allowed.
 */
export function applyBoardEdit(html: string, edit: BoardEdit, lang?: UiLang): { html: string; select: number | null } {
  const els = boardElements(html);
  const idAt = (next: string, offset: number) => {
    const i = boardElements(next).findIndex((x) => x.start === offset);
    return i >= 0 ? i : null;
  };
  switch (edit.op) {
    case "text": {
      const e = find(els, edit.id, edit.tag);
      if (!textEditable(e.el) || e.endTagStart === undefined) throw new BoardEditError("mixed");
      const text = String(edit.text ?? "").slice(0, 5000);
      const inner = escText(text).replace(/\r?\n/g, "<br>");
      return { html: html.slice(0, e.startTagEnd) + inner + html.slice(e.endTagStart), select: edit.id };
    }
    case "style": {
      const e = find(els, edit.id, edit.tag);
      return { html: withStyle(html, e, edit.styles ?? {}), select: edit.id };
    }
    case "height": {
      const e = find(els, edit.id, edit.tag);
      const mode = edit.mode in HEIGHT_STYLES ? edit.mode : "auto";
      return { html: withStyle(html, e, HEIGHT_STYLES[mode](edit.px)), select: edit.id };
    }
    case "delete": {
      const e = find(els, edit.id, edit.tag);
      const blk = lineBlock(html, e.start, e.end);
      const [a, b] = blk ? [blk.a, blk.b] : [e.start, e.end];
      return { html: html.slice(0, a) + html.slice(b), select: null };
    }
    case "duplicate": {
      const e = find(els, edit.id, edit.tag);
      const blk = lineBlock(html, e.start, e.end);
      const copy = html.slice(e.start, e.end);
      const insert = blk ? `\n${blk.indent}${copy}` : copy;
      const next = html.slice(0, e.end) + insert + html.slice(e.end);
      const sel = idAt(next, e.end + (blk ? 1 + blk.indent.length : 0));
      // A free element's copy lands a little lower right, so both can be seen (and dragged apart)
      if (isFree(e) && sel !== null) {
        const c = boardElements(next)[sel]!;
        const st = styleOf(c);
        const left = parseFloat(st.get("left") ?? "");
        const top = parseFloat(st.get("top") ?? "");
        if (Number.isFinite(left) && Number.isFinite(top)) return { html: withStyle(next, c, { left: `${clampPos(left + 24)}px`, top: `${clampPos(top + 24)}px` }, PLACE_PROPS), select: sel };
      }
      return { html: next, select: sel };
    }
    case "place": {
      const e = find(els, edit.id, edit.tag);
      if (!isFree(e)) throw new BoardEditError("invalid");
      const styles: Record<string, string> = { left: `${clampPos(edit.x)}px`, top: `${clampPos(edit.y)}px` };
      if (edit.w !== undefined) styles.width = `${clampLen(edit.w)}px`;
      if (edit.h !== undefined) styles.height = `${clampLen(edit.h)}px`;
      const placed = withStyle(html, e, styles, PLACE_PROPS);
      if (edit.cross && !e.el.attrs.some((a) => a.name === CROSS_ATTR)) return { html: withCross(placed, edit.id, true), select: edit.id };
      return { html: placed, select: edit.id };
    }
    case "anim":
    case "scroll": {
      const e = find(els, edit.id, edit.tag);
      const name = edit.op === "anim" ? "data-kv-anim" : "data-kv-scroll";
      if (edit.value !== null && !(edit.op === "anim" ? isAnimPreset(edit.value) : isScrollPreset(edit.value))) throw new BoardEditError("invalid");
      // The runtime goes in <head>, so the numbers of <body> stay the same
      return { html: withMotionRuntime(withAttr(html, e, name, edit.value)), select: edit.id };
    }
    case "cross": {
      const e = find(els, edit.id, edit.tag);
      if (!isFree(e)) throw new BoardEditError("invalid");
      return { html: withCross(html, edit.id, edit.on), select: edit.id };
    }
    case "flow":
      return { html: withFlow(html, { mode: edit.mode, a: edit.a, b: edit.b }), select: null };
    case "recolor": {
      const from = parseColor(edit.from);
      const to = parseColor(edit.to);
      if (!from || !to) throw new BoardEditError("invalid");
      return { html: recolorHtml(html, from, to).text, select: null };
    }
    case "insert": {
      const part = freePartHtml({ kind: edit.kind, x: clampPos(edit.x), y: clampPos(edit.y), w: edit.w, h: edit.h, theme: edit.theme, lang, src: edit.src });
      let next = html;
      let at: number;
      let indent: string;
      if (edit.into === -1) {
        // The page itself (graphics, pages without sections): before </body>
        const close = /<\/body\s*>/i.exec(next);
        at = close ? close.index : next.length;
        const lineStart = next.lastIndexOf("\n", at - 1) + 1;
        const onlySpace = /^[ \t]*$/.test(next.slice(lineStart, at));
        indent = "  ";
        if (onlySpace) at = lineStart;
        const insert = onlySpace ? `${indent}${part}\n` : `\n${indent}${part}\n`;
        next = next.slice(0, at) + insert + next.slice(at);
        return { html: next, select: idAt(next, at + (onlySpace ? 0 : 1) + indent.length) };
      }
      let box = find(els, edit.into, edit.intoTag ?? els[edit.into]?.el.tagName ?? "");
      if (box.endTagStart === undefined || /^(img|input|br|hr|textarea|select|script|style|svg|video|canvas|iframe)$/.test(box.el.tagName)) throw new BoardEditError("invalid");
      // An empty space the user made becomes a normal section once something is in it
      if (box.el.attrs.some((a) => a.name === "data-kv-space")) {
        next = withoutAttr(next, box, "data-kv-space");
        box = boardElements(next)[edit.into]!;
      }
      // Absolute children need a positioned section (only added when the page said it is not positioned)
      if (edit.relative && !styleOf(box).has("position")) {
        next = withStyle(next, box, { position: "relative" }, new Set(["position"]));
        box = boardElements(next)[edit.into]!;
      }
      const end = box.endTagStart!;
      const lineStart = next.lastIndexOf("\n", end - 1) + 1;
      const closeIndent = next.slice(lineStart, end);
      if (/^[ \t]*$/.test(closeIndent) && lineStart > box.startTagEnd) {
        at = lineStart;
        indent = closeIndent + "  ";
        next = next.slice(0, at) + `${indent}${part}\n` + next.slice(at);
        return { html: next, select: idAt(next, at + indent.length) };
      }
      const blk = lineBlock(next, box.start, box.end);
      indent = blk ? blk.indent + "  " : "";
      at = end;
      const insert = blk ? `\n${indent}${part}\n${blk.indent}` : part;
      next = next.slice(0, at) + insert + next.slice(at);
      return { html: next, select: idAt(next, at + (blk ? 1 + indent.length : 0)) };
    }
    case "block": {
      const refId = edit.before ?? edit.after;
      const ref = refId !== undefined && Number.isInteger(refId) ? els[refId] : undefined;
      if (refId !== undefined && !ref) throw new BoardEditError("stale");
      const make = (indent: string) => blockHtml(edit.kind, edit.theme, lang, salt(), indent);
      let at: number;
      let insert: string;
      let sel: number;
      if (ref) {
        const blk = lineBlock(html, ref.start, ref.end);
        const indent = blk?.indent ?? "";
        if (edit.before !== undefined) {
          at = blk ? blk.a : ref.start;
          insert = blk ? `${indent}${make(indent)}\n` : make("");
          sel = at + indent.length;
        } else {
          at = ref.end;
          insert = blk ? `\n${indent}${make(indent)}` : make("");
          sel = at + (blk ? 1 + indent.length : 0);
        }
      } else {
        const close = /<\/body\s*>/i.exec(html);
        at = close ? close.index : html.length;
        const lineStart = html.lastIndexOf("\n", at - 1) + 1;
        if (/^[ \t]*$/.test(html.slice(lineStart, at))) {
          at = lineStart;
          insert = `  ${make("  ")}\n`;
          sel = at + 2;
        } else {
          insert = `\n  ${make("  ")}\n`;
          sel = at + 3;
        }
      }
      const next = html.slice(0, at) + insert + html.slice(at);
      return { html: next, select: idAt(next, sel) };
    }
    case "move": {
      const e = find(els, edit.id, edit.tag);
      const refId = edit.before ?? edit.after;
      const ref = refId !== undefined && Number.isInteger(refId) ? els[refId] : undefined;
      if (!ref) throw new BoardEditError("stale");
      if (ref === e) return { html, select: edit.id };
      if (ref.el.parentNode !== e.el.parentNode) throw new BoardEditError("siblings");
      const blk = lineBlock(html, e.start, e.end);
      const refBlk = lineBlock(html, ref.start, ref.end);
      const [a, b] = blk ? [blk.a, blk.b] : [e.start, e.end];
      const block = html.slice(a, b);
      const before = edit.before !== undefined;
      const p = before ? (refBlk && blk ? refBlk.a : ref.start) : refBlk && blk ? refBlk.b : ref.end;
      const lead = blk ? blk.indent.length : 0;
      if (p >= b) {
        const next = html.slice(0, a) + html.slice(b, p) + block + html.slice(p);
        return { html: next, select: idAt(next, p - (b - a) + lead) };
      }
      if (p <= a) {
        const next = html.slice(0, p) + block + html.slice(p, a) + html.slice(b);
        return { html: next, select: idAt(next, p + lead) };
      }
      throw new BoardEditError("invalid");
    }
    case "reorder": {
      const e = find(els, edit.id, edit.tag);
      const siblings = els.filter((x) => x.el.parentNode === e.el.parentNode && !RAW_TEXT.has(x.el.tagName));
      const idx = siblings.indexOf(e);
      const targetIdx = idx + (edit.dir < 0 ? -1 : 1);
      if (idx < 0 || targetIdx < 0 || targetIdx >= siblings.length) throw new BoardEditError("siblings");
      const ref = siblings[targetIdx]!;
      const refKv = els.indexOf(ref);
      return applyBoardEdit(html, edit.dir < 0 ? { op: "move", id: edit.id, tag: edit.tag, before: refKv } : { op: "move", id: edit.id, tag: edit.tag, after: refKv }, lang);
    }
    case "space": {
      const px = Math.round(Math.min(4000, Math.max(16, Number(edit.px) || 0)));
      const name = String(edit.name || "Space").slice(0, 40);
      const tagText = `<section data-section="${escAttr(name)}" data-kv-space style="height: ${px}px"></section>`;
      const ref = edit.after !== undefined && Number.isInteger(edit.after) ? els[edit.after] : undefined;
      let at: number;
      let indent = "";
      if (ref) {
        at = ref.end;
        indent = lineBlock(html, ref.start, ref.end)?.indent ?? "";
      } else {
        const close = /<\/body\s*>/i.exec(html);
        at = close ? close.index : html.length;
      }
      const insert = `\n${indent}${tagText}`;
      const next = html.slice(0, at) + insert + html.slice(at);
      return { html: next, select: idAt(next, at + 1 + indent.length) };
    }
  }
  throw new BoardEditError("invalid");
}

/** Edits from the request body, checked (null = not a valid edit) */
export function sanitizeBoardEdit(raw: unknown): BoardEdit | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = Number(o.id);
  const tag = typeof o.tag === "string" ? o.tag.slice(0, 40) : "";
  const num = (v: unknown) => (v === undefined || v === null ? undefined : Number.isInteger(Number(v)) ? Number(v) : undefined);
  const hasEl = Number.isInteger(id) && id >= 0 && /^[a-z][a-z0-9-]*$/i.test(tag);
  switch (o.op) {
    case "text":
      return hasEl && typeof o.text === "string" ? { op: "text", id, tag, text: o.text } : null;
    case "style": {
      if (!hasEl || !o.styles || typeof o.styles !== "object") return null;
      const styles: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(o.styles as Record<string, unknown>)) {
        if (!EDIT_STYLE_PROPS.has(k)) continue;
        if (v === null || typeof v === "string") styles[k] = v;
      }
      return Object.keys(styles).length ? { op: "style", id, tag, styles } : null;
    }
    case "delete":
    case "duplicate":
      return hasEl ? { op: o.op, id, tag } : null;
    case "move": {
      const before = num(o.before);
      const after = num(o.after);
      return hasEl && (before !== undefined) !== (after !== undefined) ? { op: "move", id, tag, ...(before !== undefined ? { before } : { after }) } : null;
    }
    case "reorder":
      return hasEl && (o.dir === -1 || o.dir === 1) ? { op: "reorder", id, tag, dir: o.dir } : null;
    case "height":
      return hasEl && (o.mode === "auto" || o.mode === "full" || o.mode === "fixed")
        ? { op: "height", id, tag, mode: o.mode, ...(typeof o.px === "number" && Number.isFinite(o.px) ? { px: o.px } : {}) }
        : null;
    case "insert": {
      const into = Number(o.into);
      const x = Number(o.x);
      const y = Number(o.y);
      if (!isFreeKind(o.kind) || !Number.isInteger(into) || into < -1 || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      const intoTag = typeof o.intoTag === "string" && /^[a-z][a-z0-9-]*$/i.test(o.intoTag) ? o.intoTag.slice(0, 40) : undefined;
      if (into >= 0 && !intoTag) return null;
      const len = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
      const src = typeof o.src === "string" && /^img\/[a-z0-9][a-z0-9._-]{0,80}\.(png|jpe?g|webp|gif|avif)$/i.test(o.src) ? o.src : undefined;
      const w = len(o.w);
      const h = len(o.h);
      return {
        op: "insert",
        kind: o.kind,
        into,
        ...(intoTag ? { intoTag } : {}),
        x,
        y,
        ...(w !== undefined ? { w } : {}),
        ...(h !== undefined ? { h } : {}),
        relative: o.relative === true,
        theme: sanitizeTheme(o.theme),
        ...(src ? { src } : {}),
      };
    }
    case "block": {
      if (!isBlockKind(o.kind)) return null;
      const before = num(o.before);
      const after = num(o.after);
      if (before !== undefined && after !== undefined) return null;
      return { op: "block", kind: o.kind, theme: sanitizeTheme(o.theme), ...(before !== undefined ? { before } : after !== undefined ? { after } : {}) };
    }
    case "place": {
      const x = Number(o.x);
      const y = Number(o.y);
      if (!hasEl || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      const len = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
      const w = len(o.w);
      const h = len(o.h);
      return { op: "place", id, tag, x, y, ...(w !== undefined ? { w } : {}), ...(h !== undefined ? { h } : {}), ...(o.cross === true ? { cross: true } : {}) };
    }
    case "anim":
      return hasEl && (o.value === null || isAnimPreset(o.value)) ? { op: "anim", id, tag, value: o.value } : null;
    case "scroll":
      return hasEl && (o.value === null || isScrollPreset(o.value)) ? { op: "scroll", id, tag, value: o.value } : null;
    case "cross":
      return hasEl && typeof o.on === "boolean" ? { op: "cross", id, tag, on: o.on } : null;
    case "flow": {
      if (o.mode !== "off" && o.mode !== "solid" && o.mode !== "gradient") return null;
      if (o.mode === "off") return { op: "flow", mode: "off" };
      const hex = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(v.trim()) ? toHex(parseColor(v)!) : undefined);
      const a = hex(o.a);
      const b = hex(o.b);
      if (!a || (o.mode === "gradient" && !b)) return null;
      return { op: "flow", mode: o.mode, a, ...(o.mode === "gradient" ? { b } : {}) };
    }
    case "recolor": {
      const hex = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(v.trim()) ? toHex(parseColor(v)!) : undefined);
      const from = hex(o.from);
      const to = hex(o.to);
      return from && to && from !== to ? { op: "recolor", from, to } : null;
    }
    case "space": {
      const px = Number(o.px);
      if (!Number.isFinite(px) || px < 1) return null;
      const after = num(o.after);
      return { op: "space", px, name: typeof o.name === "string" ? o.name : "", ...(after !== undefined ? { after } : {}) };
    }
  }
  return null;
}

export interface UndoFile {
  file: string;
  prev: string;
  next: string;
}

/**
 * Earlier versions of edited boards, for "Batalkan" (newest last, per file, in memory). Each step remembers the file
 * before and after the hand edit: when the file was changed in between (by the AI, the user's editor, …) the history
 * no longer fits and is dropped, so undo never throws away changes made elsewhere.
 */
export class BoardUndo {
  private stacks = new Map<string, { prev: string; next: string; also?: UndoFile[] }[]>();
  constructor(private readonly max = 30) {}
  /** `also`: other files the same edit changed (a recolour of the board's own stylesheets), undone together */
  push(file: string, prev: string, next: string, also?: UndoFile[]) {
    let s = this.stacks.get(file) ?? [];
    if (s.length && s[s.length - 1].next !== prev) s = [];
    s.push({ prev, next, ...(also?.length ? { also } : {}) });
    if (s.length > this.max) s.shift();
    this.stacks.set(file, s);
  }
  /** The version before the last hand edit, "changed" when the file was changed since, or undefined when empty */
  pop(file: string, current: string): string | "changed" | undefined {
    const r = this.popStep(file, current);
    return typeof r === "object" ? r.prev : r;
  }
  /** Like pop, with the other files of that edit (restore each only when it still is as the edit left it) */
  popStep(file: string, current: string): { prev: string; also: UndoFile[] } | "changed" | undefined {
    const s = this.stacks.get(file);
    if (!s?.length) return undefined;
    if (s[s.length - 1].next !== current) {
      this.stacks.delete(file);
      return "changed";
    }
    const v = s.pop()!;
    if (!s.length) this.stacks.delete(file);
    return { prev: v.prev, also: v.also ?? [] };
  }
  size(file: string, current?: string): number {
    const s = this.stacks.get(file);
    if (!s?.length) return 0;
    return current !== undefined && s[s.length - 1].next !== current ? 0 : s.length;
  }
}
