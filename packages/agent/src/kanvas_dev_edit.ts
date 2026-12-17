/**
 * Kanvas stage 6b: direct edits on an existing React project, written to its source. The element is found from its
 * marker (file:line:col) and its tag; then:
 *  - text: the plain text right inside the element (only when it is static text that matches what the page shows);
 *  - colour / background / font size: Tailwind classes when the project uses Tailwind and the element has a plain
 *    className="…", else the element's style={{ … }} (added when missing).
 * Anything else (text from variables, className from code) is refused with a reason, so the user asks the AI.
 */

export type DevEditOp = "text" | "color" | "background" | "fontSize";

export class DevEditError extends Error {
  constructor(public code: "notfound" | "dynamic" | "value" | "selfclosing") {
    super(code);
  }
}

/** Where the element's opening tag starts: the <tag on that line closest to the column */
export function findTag(src: string, line: number, col: number, tag: string): number {
  const lines = src.split("\n");
  if (!(line >= 1 && line <= lines.length)) throw new DevEditError("notfound");
  let base = 0;
  for (let i = 0; i < line - 1; i++) base += lines[i]!.length + 1;
  const text = lines[line - 1]!;
  const re = new RegExp(`<${tag.replace(/[^a-z0-9-]/gi, "")}(?=[\\s>/])`, "g");
  let best = -1;
  let dist = Infinity;
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    const d = Math.abs(m.index + 1 - col);
    if (d < dist) {
      dist = d;
      best = m.index;
    }
  }
  if (best < 0) throw new DevEditError("notfound");
  return base + best;
}

/** End of the opening tag (index of its ">"), skipping strings and {…} expressions; self-closing → "/>" index */
export function openingEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]!;
    if (depth === 0 && (c === '"' || c === "'")) {
      const close = src.indexOf(c, i + 1);
      if (close < 0) break;
      i = close;
      continue;
    }
    if (c === "`") {
      const close = src.indexOf("`", i + 1);
      if (close < 0) break;
      i = close;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && c === ">") return { end: i, selfClosing: src[i - 1] === "/" };
  }
  throw new DevEditError("notfound");
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function editText(src: string, start: number, value: string, old: string): string {
  const { end, selfClosing } = openingEnd(src, start);
  if (selfClosing) throw new DevEditError("selfclosing");
  let stop = end + 1;
  while (stop < src.length && src[stop] !== "<" && src[stop] !== "{") stop++;
  const inner = src.slice(end + 1, stop);
  // Only static text that is all the page shows for this element
  if (src[stop] === "{" || !inner.trim() || norm(inner) !== norm(old)) throw new DevEditError("dynamic");
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 2000) throw new DevEditError("value");
  const safe = clean.replace(/[{}<>]/g, (c) => `{"${c}"}`);
  const lead = inner.match(/^\s*/)![0];
  const trail = inner.match(/\s*$/)![0];
  return src.slice(0, end + 1) + lead + safe + trail + src.slice(stop);
}

const HEX = /^#[0-9a-f]{6}$/i;
const TW_COLORS = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const TW_SIZE = /^text-(xs|sm|base|lg|[2-9]?xl|\[[\d.]+(px|rem|em)\])$/;
const twColor = (prefix: string) => new RegExp(`^${prefix}-((${TW_COLORS})-\\d{2,3}(\\/\\d+)?|black|white|transparent|current|inherit|\\[#[0-9a-fA-F]{3,8}\\](\\/\\d+)?)$`);

/** Tailwind: swap the plain (no md:/hover:) class of that kind for an exact one */
export function twClasses(classes: string, op: Exclude<DevEditOp, "text">, value: string): string {
  const drop = op === "color" ? twColor("text") : op === "background" ? twColor("bg") : TW_SIZE;
  const add = op === "color" ? `text-[${value}]` : op === "background" ? `bg-[${value}]` : `text-[${value}]`;
  const kept = classes.split(/\s+/).filter((c) => c && !drop.test(c));
  return [...kept, add].join(" ");
}

const STYLE_KEY: Record<Exclude<DevEditOp, "text">, string> = { color: "color", background: "backgroundColor", fontSize: "fontSize" };

function editLook(src: string, start: number, op: Exclude<DevEditOp, "text">, value: string, tailwind: boolean): string {
  const { end } = openingEnd(src, start);
  const open = src.slice(start, end);
  if (tailwind) {
    const cls = /\sclassName=(["'])([^"'{}]*)\1/.exec(open);
    if (cls) {
      const at = start + cls.index;
      const whole = cls[0];
      const next = whole.replace(cls[2]!, twClasses(cls[2]!, op, value));
      return src.slice(0, at) + next + src.slice(at + whole.length);
    }
  }
  const key = STYLE_KEY[op];
  const style = /\sstyle=\{\{([^{}]*)\}\}/.exec(open);
  if (style) {
    const body = style[1]!.trim().replace(/,\s*$/, "");
    const prop = new RegExp(`(^|,)\\s*${key}\\s*:\\s*(?:"[^"]*"|'[^']*'|[^,]+)`);
    const entry = `${key}: "${value}"`;
    const next = !body ? entry : prop.test(body) ? body.replace(prop, (_m, p1: string) => `${p1}${p1 ? " " : ""}${entry}`) : `${body}, ${entry}`;
    const at = start + style.index;
    return src.slice(0, at) + ` style={{ ${next} }}` + src.slice(at + style[0].length);
  }
  if (/\sstyle=\{/.test(open)) throw new DevEditError("dynamic");
  // No style yet: added right after the tag name
  const name = /^<[a-z][a-z0-9-]*/i.exec(open)![0];
  return src.slice(0, start + name.length) + ` style={{ ${key}: "${value}" }}` + src.slice(start + name.length);
}

export function applyDevEdit(src: string, req: { line: number; col: number; tag: string; op: DevEditOp; value: string; old?: string; tailwind: boolean }): string {
  const start = findTag(src, req.line, req.col, req.tag);
  if (req.op === "text") return editText(src, start, req.value, req.old ?? "");
  let value = req.value.trim();
  if (req.op === "fontSize") {
    const px = Number(value.replace(/px$/, ""));
    if (!(px >= 6 && px <= 400)) throw new DevEditError("value");
    value = `${Math.round(px * 10) / 10}px`;
  } else if (!HEX.test(value)) throw new DevEditError("value");
  else value = value.toLowerCase();
  return editLook(src, start, req.op, value, req.tailwind);
}
