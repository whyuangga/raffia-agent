/**
 * Kanvas stage 6b: direct edits on an existing React / Next.js project, written to its source. The element is found
 * from its marker (file:line:col) and its tag; then:
 *  - text: the plain text right inside the element (only when it is static text that matches what the page shows);
 *  - colour / background / font size / spacing / display: Tailwind classes when the project uses Tailwind and the
 *    element has a plain className="…", else the element's style={{ … }} (added when missing);
 *  - move ("up" / "down"): swaps the JSX element with its previous or next static JSX sibling.
 * Anything else (text from variables, className from code, dynamic siblings) is refused with a reason, so the user asks the AI.
 */

export type DevEditOp = "text" | "color" | "background" | "fontSize" | "padding" | "margin" | "gap" | "display" | "move";

export class DevEditError extends Error {
  constructor(public code: "notfound" | "dynamic" | "value" | "selfclosing") {
    super(code);
  }
}

function tagPattern(tag: string): string {
  const clean = tag.replace(/[^a-z0-9-]/gi, "").toLowerCase();
  if (clean === "a") return "(?:a|Link)";
  if (clean === "img") return "(?:img|Image)";
  return clean;
}

/** Where the element's opening tag starts: the <tag on that line closest to the column */
export function findTag(src: string, line: number, col: number, tag: string): number {
  const lines = src.split("\n");
  if (!(line >= 1 && line <= lines.length)) throw new DevEditError("notfound");
  let base = 0;
  for (let i = 0; i < line - 1; i++) base += lines[i]!.length + 1;
  const text = lines[line - 1]!;
  const pat = tagPattern(tag);
  if (!pat) throw new DevEditError("notfound");
  const re = new RegExp(`<${pat}(?=[\\s>/])`, "g");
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

function skipString(src: string, start: number): number {
  const quote = src[start]!;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if (quote === "`" && c === "$" && src[i + 1] === "{") {
      i = skipJsExpr(src, i + 1) - 1;
      continue;
    }
    if (c === quote) return i + 1;
  }
  return src.length;
}

function skipJsExpr(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      i = skipString(src, i) - 1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth <= 0) return i + 1;
    }
  }
  return src.length;
}

/** End of the opening tag (index of its ">"), skipping strings, {…} expressions, and TS <…> generics; self-closing → "/>" index */
export function openingEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  if (src[start] === "<" && src[start + 1] === ">") return { end: start + 1, selfClosing: false };
  let depth = 0;
  let angleDepth = 0;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      i = skipString(src, i) - 1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && c === "<") angleDepth++;
    else if (depth === 0 && c === ">") {
      if (angleDepth > 0) {
        angleDepth--;
        continue;
      }
      return { end: i, selfClosing: src[i - 1] === "/" };
    }
  }
  throw new DevEditError("notfound");
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Checks whether the picked JSX element contains plain static text that can be edited without AI */
export function inspectDevElement(src: string, req: { line: number; col: number; tag: string; old: string }): { staticText: boolean } {
  try {
    const start = findTag(src, req.line, req.col, req.tag);
    const { end, selfClosing } = openingEnd(src, start);
    if (selfClosing) return { staticText: false };
    let stop = end + 1;
    while (stop < src.length && src[stop] !== "<" && src[stop] !== "{") stop++;
    const inner = src.slice(end + 1, stop);
    if (src[stop] !== "<" || src[stop + 1] !== "/" || !inner.trim()) return { staticText: false };
    if (req.old && norm(inner) !== norm(req.old)) return { staticText: false };
    return { staticText: true };
  } catch {
    return { staticText: false };
  }
}

function editText(src: string, start: number, value: string, old: string): string {
  const { end, selfClosing } = openingEnd(src, start);
  if (selfClosing) throw new DevEditError("selfclosing");
  let stop = end + 1;
  while (stop < src.length && src[stop] !== "<" && src[stop] !== "{") stop++;
  const inner = src.slice(end + 1, stop);
  // Only static text right before </tag> that is all the page shows for this element
  if (src[stop] !== "<" || src[stop + 1] !== "/" || !inner.trim() || norm(inner) !== norm(old)) throw new DevEditError("dynamic");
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
const TW_PAD = /^p[xytrbl]?-(?:\d+(?:\.\d+)?|px|\[[^\]]+\])$/;
const TW_MAR = /^-?m[xytrbl]?-(?:\d+(?:\.\d+)?|px|auto|\[[^\]]+\])$/;
const TW_GAP = /^gap(?:-[xy])?-(?:\d+(?:\.\d+)?|px|\[[^\]]+\])$/;
const twColor = (prefix: string) => new RegExp(`^${prefix}-((${TW_COLORS})-\\d{2,3}(\\/\\d+)?|black|white|transparent|current|inherit|\\[#[0-9a-fA-F]{3,8}\\](\\/\\d+)?)$`);

type LookOp = Exclude<DevEditOp, "text" | "move">;

/** Tailwind: swap the plain (no md:/hover:) class of that kind for an exact one */
export function twClasses(classes: string, op: LookOp, value: string): string {
  const list = classes.split(/\s+/).filter(Boolean);
  if (op === "display") {
    const kept = list.filter((c) => c !== "hidden");
    return value === "none" ? [...kept, "hidden"].join(" ") : kept.join(" ");
  }
  const drop =
    op === "color"
      ? twColor("text")
      : op === "background"
        ? twColor("bg")
        : op === "fontSize"
          ? TW_SIZE
          : op === "padding"
            ? TW_PAD
            : op === "margin"
              ? TW_MAR
              : TW_GAP;
  const add =
    op === "color"
      ? `text-[${value}]`
      : op === "background"
        ? `bg-[${value}]`
        : op === "fontSize"
          ? `text-[${value}]`
          : op === "padding"
            ? `p-[${value}]`
            : op === "margin"
              ? `m-[${value}]`
              : `gap-[${value}]`;
  const kept = list.filter((c) => !drop.test(c));
  return [...kept, add].join(" ");
}

const STYLE_KEY: Record<LookOp, string> = {
  color: "color",
  background: "backgroundColor",
  fontSize: "fontSize",
  padding: "padding",
  margin: "margin",
  gap: "gap",
  display: "display",
};

function editLook(src: string, start: number, op: LookOp, value: string, tailwind: boolean): string {
  const { end } = openingEnd(src, start);
  const open = src.slice(start, end);
  if (tailwind) {
    const cls = /\sclassName=(["'])([^"'{}]*)\1/.exec(open);
    if (cls) {
      const at = start + cls.index;
      const whole = cls[0];
      const nextCls = twClasses(cls[2]!, op, value);
      const next = `${whole.slice(0, whole.indexOf(cls[1]!) + 1)}${nextCls}${cls[1]!}`;
      return src.slice(0, at) + next + src.slice(at + whole.length);
    }
    if (op === "display" && value === "none" && !/\sclassName=/.test(open)) {
      const name = /^<[A-Za-z][A-Za-z0-9-]*/.exec(open)![0];
      return src.slice(0, start + name.length) + ` className="hidden"` + src.slice(start + name.length);
    }
  }
  const key = STYLE_KEY[op];
  const style = /\sstyle=\{\{([^{}]*)\}\}/.exec(open);
  if (style) {
    const body = style[1]!.trim().replace(/,\s*$/, "");
    const prop = new RegExp(`(^|,)\\s*${key}\\s*:\\s*(?:"[^"]*"|'[^']*'|[^,]+)`);
    if (op === "display" && !value) {
      const cleaned = body
        .replace(prop, "")
        .replace(/^\s*,\s*/, "")
        .replace(/,\s*,/g, ",")
        .trim();
      const at = start + style.index;
      return src.slice(0, at) + (cleaned ? ` style={{ ${cleaned} }}` : "") + src.slice(at + style[0].length);
    }
    const entry = `${key}: "${value}"`;
    const next = !body ? entry : prop.test(body) ? body.replace(prop, (_m, p1: string) => `${p1}${p1 ? " " : ""}${entry}`) : `${body}, ${entry}`;
    const at = start + style.index;
    return src.slice(0, at) + ` style={{ ${next} }}` + src.slice(at + style[0].length);
  }
  if (/\sstyle=\{/.test(open)) throw new DevEditError("dynamic");
  if (op === "display" && !value) return src;
  // No style yet: added right after the tag name
  const name = /^<[A-Za-z][A-Za-z0-9-]*/.exec(open)![0];
  return src.slice(0, start + name.length) + ` style={{ ${key}: "${value}" }}` + src.slice(start + name.length);
}

interface JsxNode {
  start: number;
  end: number;
  children: JsxNode[];
}

function scanJsxNode(masked: string, start: number): JsxNode {
  const { end, selfClosing } = openingEnd(masked, start);
  if (selfClosing) return { start, end: end + 1, children: [] };
  const children: JsxNode[] = [];
  let i = end + 1;
  while (i < masked.length) {
    const c = masked[i]!;
    if (c === "{") {
      i = skipJsExpr(masked, i);
      continue;
    }
    if (c === "<") {
      if (masked[i + 1] === "/") {
        const close = masked.indexOf(">", i + 2);
        if (close < 0) throw new DevEditError("notfound");
        return { start, end: close + 1, children };
      }
      if (/^<(?:[A-Za-z_$][\w$.-]*|>)/.test(masked.slice(i))) {
        const child = scanJsxNode(masked, i);
        children.push(child);
        i = child.end;
        continue;
      }
    }
    i++;
  }
  throw new DevEditError("notfound");
}

function findParentChildren(masked: string, targetStart: number): JsxNode[] | null {
  const OPENERS = "(,=?:&|>{}[;";
  const visit = (node: JsxNode): JsxNode[] | null => {
    if (node.children.some((c) => c.start === targetStart)) return node.children;
    for (const c of node.children) {
      if (targetStart >= c.start && targetStart < c.end) return visit(c);
    }
    return null;
  };
  const re = /<(?:[A-Za-z_$][\w$.-]*(?=[\s>/])|>)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(masked)); ) {
    const at = m.index;
    if (at > targetStart) break;
    let j = at - 1;
    while (j >= 0 && /\s/.test(masked[j]!)) j--;
    const prev = j >= 0 ? masked[j]! : "(";
    const ok = OPENERS.includes(prev) || (/[a-z]/.test(prev) && /(^|[^\w$])return$/.test(masked.slice(Math.max(0, j - 7), j + 1)));
    if (!ok) continue;
    try {
      const root = scanJsxNode(masked, at);
      if (targetStart >= root.start && targetStart < root.end) {
        const found = visit(root);
        if (found) return found;
      }
      re.lastIndex = root.end;
    } catch {
      // keep scanning
    }
  }
  return null;
}

function moveJsxElement(src: string, start: number, dir: "up" | "down"): { code: string; newPos: { line: number; col: number } } {
  const masked = src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
  const siblings = findParentChildren(masked, start);
  if (!siblings) throw new DevEditError("dynamic");
  const idx = siblings.findIndex((s) => s.start === start);
  if (idx < 0) throw new DevEditError("notfound");
  const otherIdx = dir === "up" ? idx - 1 : idx + 1;
  if (otherIdx < 0 || otherIdx >= siblings.length) throw new DevEditError("value");
  const first = siblings[Math.min(idx, otherIdx)]!;
  const second = siblings[Math.max(idx, otherIdx)]!;
  const between = masked.slice(first.end, second.start);
  if (!/^\s*$/.test(between)) throw new DevEditError("dynamic");
  const code = src.slice(0, first.start) + src.slice(second.start, second.end) + src.slice(first.end, second.start) + src.slice(first.start, first.end) + src.slice(second.end);
  const movedOffset = dir === "up" ? first.start : first.start + (second.end - second.start) + (second.start - first.end);
  const head = code.slice(0, movedOffset).split("\n");
  return { code, newPos: { line: head.length, col: head[head.length - 1]!.length + 1 } };
}

export function applyDevEditDetailed(
  src: string,
  req: { line: number; col: number; tag: string; op: DevEditOp; value: string; old?: string; tailwind: boolean }
): { code: string; newPos?: { line: number; col: number } } {
  const start = findTag(src, req.line, req.col, req.tag);
  if (req.op === "text") return { code: editText(src, start, req.value, req.old ?? "") };
  if (req.op === "move") {
    if (req.value !== "up" && req.value !== "down") throw new DevEditError("value");
    return moveJsxElement(src, start, req.value);
  }
  let value = req.value.trim();
  if (req.op === "display") {
    if (value !== "none" && value !== "") throw new DevEditError("value");
    return { code: editLook(src, start, "display", value, req.tailwind) };
  }
  if (req.op === "fontSize") {
    const px = Number(value.replace(/px$/, ""));
    if (!(px >= 6 && px <= 400)) throw new DevEditError("value");
    value = `${Math.round(px * 10) / 10}px`;
  } else if (req.op === "padding" || req.op === "margin" || req.op === "gap") {
    const px = Number(value.replace(/px$/, ""));
    if (!Number.isFinite(px) || px < 0 || px > 400) throw new DevEditError("value");
    value = `${Math.round(px)}px`;
  } else if (!HEX.test(value)) throw new DevEditError("value");
  else value = value.toLowerCase();
  return { code: editLook(src, start, req.op, value, req.tailwind) };
}

export function applyDevEdit(src: string, req: { line: number; col: number; tag: string; op: DevEditOp; value: string; old?: string; tailwind: boolean }): string {
  return applyDevEditDetailed(src, req).code;
}
