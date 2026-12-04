/**
 * Small line diff (Myers O(ND) with prefix/suffix trimming) shared by the agent and the web UI.
 * Used for the file-change view of the edit tools (write_file, edit_file, delete_file, move_file).
 */

/** One hunk of a unified diff. Each line starts with " " (context), "+" (added) or "-" (removed). */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export type FileChangeKind = "create" | "edit" | "delete" | "move";

/** A file change made by a Raffia tool (shown in chat, approval cards, and ACP editors). */
export interface FileDiff {
  /** Path as shown to the user (relative to the workspace when inside it) */
  path: string;
  /** Absolute path on the server machine */
  absPath: string;
  kind: FileChangeKind;
  /** move: new display path / absolute path */
  newPath?: string;
  newAbsPath?: string;
  added: number;
  removed: number;
  hunks: DiffHunk[];
  /** Some hunks/lines were left out to keep the view light */
  truncated?: boolean;
  /** Full texts for code editors (live events only, never stored); null = file did not exist */
  oldText?: string | null;
  newText?: string;
}

type Op = { t: " " | "+" | "-"; s: string };

/** Split text into lines without the line terminators ("" → no lines). */
export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Max edit distance Myers explores before falling back to "replace the changed block". */
const MAX_D = 1000;

function myers(a: string[], b: string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_D);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], a: string[], b: string[], dEnd: number): Op[] {
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = dEnd; d > 0; d--) {
    const snap = trace[d]; // v before step d, indices k = -d-1 … d+1 → snap[k + d + 1]
    const at = (k: number) => snap[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) ops.push({ t: " ", s: a[--x] }), y--;
    if (x === prevX) ops.push({ t: "+", s: b[--y] });
    else ops.push({ t: "-", s: a[--x] });
  }
  while (x > 0 && y > 0) ops.push({ t: " ", s: a[--x] }), y--;
  return ops.reverse();
}

/** Line operations turning `a` into `b`. */
export function diffLines(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const head: Op[] = a.slice(0, pre).map((s) => ({ t: " ", s }));
  const tail: Op[] = a.slice(a.length - suf).map((s) => ({ t: " ", s }));
  const mid =
    myers(midA, midB) ?? [...midA.map((s): Op => ({ t: "-", s })), ...midB.map((s): Op => ({ t: "+", s }))];
  return [...head, ...mid, ...tail];
}

export interface DiffOptions {
  context?: number;
  /** Max lines kept over all hunks (the rest is dropped and `truncated` set) */
  maxLines?: number;
  /** Max characters per line */
  maxLineChars?: number;
}

/** Unified-diff hunks plus added/removed counts between two texts. */
export function computeDiff(
  oldText: string,
  newText: string,
  opts: DiffOptions = {}
): { hunks: DiffHunk[]; added: number; removed: number; truncated: boolean } {
  const context = opts.context ?? 3;
  const maxLines = opts.maxLines ?? 400;
  const maxChars = opts.maxLineChars ?? 400;
  const ops = diffLines(splitLines(oldText), splitLines(newText));
  let added = 0;
  let removed = 0;
  for (const o of ops) {
    if (o.t === "+") added++;
    else if (o.t === "-") removed++;
  }

  // Ranges of ops to show: each change with `context` lines around it, merged when they touch.
  const ranges: [number, number][] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].t === " ") continue;
    const start = Math.max(0, i - context);
    let end = i;
    while (end + 1 < ops.length && ops[end + 1].t !== " ") end++;
    const stop = Math.min(ops.length - 1, end + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = stop;
    else ranges.push([start, stop]);
    i = end;
  }

  // Line numbers before each op
  const oldNo: number[] = [];
  const newNo: number[] = [];
  let on = 1;
  let nn = 1;
  for (const o of ops) {
    oldNo.push(on);
    newNo.push(nn);
    if (o.t !== "+") on++;
    if (o.t !== "-") nn++;
  }

  const hunks: DiffHunk[] = [];
  let budget = maxLines;
  let truncated = false;
  const clip = (s: string) => (s.length > maxChars ? `${s.slice(0, maxChars)}…` : s);
  for (const [s, e] of ranges) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const slice = ops.slice(s, e + 1);
    let shown = slice;
    if (slice.length > budget) {
      shown = slice.slice(0, budget);
      truncated = true;
    }
    budget -= shown.length;
    const oldLines = shown.filter((o) => o.t !== "+").length;
    const newLines = shown.filter((o) => o.t !== "-").length;
    hunks.push({
      oldStart: oldLines ? oldNo[s] : oldNo[s] - 1,
      oldLines,
      newStart: newLines ? newNo[s] : newNo[s] - 1,
      newLines,
      lines: shown.map((o) => o.t + clip(o.s)),
    });
  }
  return { hunks, added, removed, truncated };
}

/** Plain unified-diff text (for the model and for copying). */
export function formatHunks(hunks: DiffHunk[], maxChars = 4000): string {
  const out: string[] = [];
  let len = 0;
  for (const h of hunks) {
    const head = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
    for (const line of [head, ...h.lines]) {
      if (len + line.length + 1 > maxChars) {
        out.push("…");
        return out.join("\n");
      }
      out.push(line);
      len += line.length + 1;
    }
  }
  return out.join("\n");
}

/** Old/new excerpts rebuilt from hunks (for editors when the full texts are not available, e.g. history). */
export function hunksToTexts(hunks: DiffHunk[]): { oldText: string; newText: string } {
  const oldParts: string[] = [];
  const newParts: string[] = [];
  hunks.forEach((h, i) => {
    if (i > 0) {
      oldParts.push("⋯");
      newParts.push("⋯");
    }
    for (const l of h.lines) {
      const t = l[0];
      const s = l.slice(1);
      if (t !== "+") oldParts.push(s);
      if (t !== "-") newParts.push(s);
    }
  });
  return { oldText: oldParts.join("\n"), newText: newParts.join("\n") };
}
