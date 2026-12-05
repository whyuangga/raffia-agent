// Ctrl+F in a chat: finds words in the messages (yours and the agent's) and marks them without touching React's DOM
// (CSS Custom Highlight API). Folded step details are left out on purpose.

/** Where the message texts are: your bubbles, the agent's answers, and its plan text. */
export const SEARCH_SCOPE = ".user-bubble, .msg-assistant > .md, .plan-summary, .plan-text";
/** Text inside these is UI, not the message (copy buttons, labels). */
const SKIP = "button, .code-head, .code-lang, [data-search-skip]";

export const HIGHLIGHT_ALL = "raffia-search";
export const HIGHLIGHT_CURRENT = "raffia-search-current";

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** [start, end) of each match: case-insensitive, parts of words count ("tomb" finds "tombol"). */
export function findMatches(text: string, query: string): [number, number][] {
  const q = query.trim();
  if (!q || !text) return [];
  const re = new RegExp(escapeRegExp(q), "giu");
  const out: [number, number][] = [];
  for (const m of text.matchAll(re)) {
    if (m[0].length) out.push([m.index!, m.index! + m[0].length]);
  }
  return out;
}

/** Index after moving by `dir` (wraps around both ends); -1 when there are no results. */
export function stepIndex(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0) return dir === 1 ? 0 : total - 1;
  return (current + dir + total) % total;
}

/** "3/12", "0/0" style counter text, with the index shown 1-based. */
export const counterText = (current: number, total: number) => `${total ? current + 1 : 0}/${total}`;

/**
 * Ranges of every match inside the message texts under `root`, in reading order. Each message's text nodes are
 * joined first, so a word split by formatting ("**tom**bol") is still found; it never crosses two paragraphs.
 */
export function searchRanges(root: HTMLElement, query: string): Range[] {
  const q = query.trim();
  if (!q) return [];
  const ranges: Range[] = [];
  for (const box of Array.from(root.querySelectorAll<HTMLElement>(SEARCH_SCOPE))) {
    const nodes: { node: Text; start: number }[] = [];
    let joined = "";
    let lastBlock: Element | null = null;
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const block = blockOf(n, box);
      // A separator between paragraphs / list items / cells: a match can't run across it
      if (lastBlock && block !== lastBlock) joined += "\n";
      lastBlock = block;
      nodes.push({ node: n, start: joined.length });
      joined += n.data;
    }
    for (const [s, e] of findMatches(joined, q)) {
      if (joined.slice(s, e).includes("\n")) continue;
      const a = locate(nodes, s, false);
      const b = locate(nodes, e, true);
      if (!a || !b) continue;
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      ranges.push(r);
    }
  }
  return ranges;
}

const BLOCKS = new Set(["P", "LI", "PRE", "TD", "TH", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "DIV"]);
function blockOf(n: Node, box: Element): Element {
  let el = n.parentElement;
  while (el && el !== box) {
    if (BLOCKS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return box;
}

/** Text node + offset of a position in the joined text (`end`: a position right at a node's end stays in it). */
function locate(nodes: { node: Text; start: number }[], pos: number, end: boolean) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { node, start } = nodes[i];
    if (end ? pos > start && pos <= start + node.data.length : pos >= start && pos < start + node.data.length) {
      return { node, offset: pos - start };
    }
  }
  return null;
}

interface HighlightRegistry {
  set(name: string, h: unknown): void;
  delete(name: string): void;
}
type HighlightCtor = new (...ranges: Range[]) => { priority: number };

function registry(): { reg: HighlightRegistry; Ctor: HighlightCtor } | null {
  const g = globalThis as unknown as { CSS?: { highlights?: HighlightRegistry }; Highlight?: HighlightCtor };
  return g.CSS?.highlights && g.Highlight ? { reg: g.CSS.highlights, Ctor: g.Highlight } : null;
}

/** Marks all matches, the current one stronger. Browsers without the Highlight API just get no colours. */
export function paintHighlights(ranges: Range[], current: number): void {
  const h = registry();
  if (!h) return;
  if (!ranges.length) return clearHighlights();
  h.reg.set(HIGHLIGHT_ALL, new h.Ctor(...ranges));
  const cur = ranges[current];
  if (cur) {
    const strong = new h.Ctor(cur);
    strong.priority = 1;
    h.reg.set(HIGHLIGHT_CURRENT, strong);
  } else h.reg.delete(HIGHLIGHT_CURRENT);
}

export function clearHighlights(): void {
  const h = registry();
  if (!h) return;
  h.reg.delete(HIGHLIGHT_ALL);
  h.reg.delete(HIGHLIGHT_CURRENT);
}

/** First match at or below the top of what's on screen (else the last one): where searching starts. */
export function firstVisible(ranges: Range[], scroller: HTMLElement): number {
  if (!ranges.length) return -1;
  const top = scroller.getBoundingClientRect().top;
  const i = ranges.findIndex((r) => r.getBoundingClientRect().bottom >= top);
  return i >= 0 ? i : ranges.length - 1;
}

/** Scrolls the chat so the match sits in the middle, unless it's already well in view. */
export function revealRange(range: Range, scroller: HTMLElement): void {
  const box = scroller.getBoundingClientRect();
  const r = range.getBoundingClientRect();
  if (!r.height && !r.width) return;
  const margin = Math.min(80, box.height / 4);
  if (r.top >= box.top + margin && r.bottom <= box.bottom - margin) return;
  scroller.scrollTo({ top: scroller.scrollTop + (r.top - box.top) - box.height / 2 + r.height / 2, behavior: "auto" });
}
