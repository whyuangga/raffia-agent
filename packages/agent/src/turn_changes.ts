/**
 * The net change of every file a chat turn touched, for the "Ringkasan" card under the reply.
 *
 * Adding up the edit tools' diffs overstates it (lines added and removed again count twice, a file made and deleted
 * again still shows up). Instead each file is compared as it was before the turn with how it is now:
 * - edit tools: the checkpoint rows of the turn hold the file as it was before its first change in the turn;
 * - shell commands: the before/after scan of the work folder (mtime + size) tells which files are new. Their old
 *   contents are not kept, so a changed file gets no line counts (an honest "changed" instead of a wrong number).
 */
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { computeDiff, type FileChange } from "@raffia/shared";
import type { CheckpointRow } from "./db.js";
import type { FileStamp } from "./workspace.js";

/** Files bigger than this are not read for line counts */
const MAX_COUNT_BYTES = 2 * 1024 * 1024;
/** At most this many files are reported per turn */
export const MAX_FILE_CHANGES = 200;

interface Origin {
  /** State before the turn: absent | file | symlink | dir | big, or "moved" (renamed before any copy of it was kept) */
  kind: string;
  data: Buffer | null;
  /** First path of a file that was moved during the turn */
  from?: string;
}

type Text = { text: string } | { binary: true } | null;

function decode(buf: Buffer): Text {
  // Same rule as the edit tools: a NUL byte near the start means binary
  if (buf.subarray(0, 8000).includes(0)) return { binary: true };
  return { text: buf.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") };
}

/** The file now: its text, "binary/too big", or null when nothing (or not a plain file) is there */
async function current(abs: string): Promise<Text | "other"> {
  try {
    const st = await lstat(abs);
    if (!st.isFile()) return "other";
    if (st.size > MAX_COUNT_BYTES) return { binary: true };
    return decode(await readFile(abs));
  } catch {
    return null;
  }
}

const lines = (text: string) => computeDiff("", text).added;

/** Workspace-relative POSIX path when inside the work folder, else the absolute path */
function display(workDir: string, abs: string): string {
  const rel = path.relative(workDir, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : abs;
}

/**
 * @param rows   this turn's checkpoint rows, oldest first (with their `before` bytes)
 * @param before / after  scans of the work folder around the turn (null = not scanned, e.g. too big)
 * @param files  the turn's result files (workspace-relative, newest first) — order of the list
 */
export async function turnFileChanges(
  rows: CheckpointRow[],
  workDir: string,
  before: Map<string, FileStamp> | null,
  after: Map<string, FileStamp> | null,
  files: string[]
): Promise<FileChange[]> {
  const root = path.resolve(workDir);
  const origins = new Map<string, Origin>();
  for (const r of rows) {
    if (r.op === "move" && r.to_path) {
      const o = origins.get(r.path) ?? { kind: "moved", data: null };
      origins.delete(r.path);
      // A file made in this turn and then moved is still just a new file
      origins.set(r.to_path, o.kind === "absent" ? o : { ...o, from: o.from ?? r.path });
      continue;
    }
    const o = origins.get(r.path);
    if (!o) origins.set(r.path, { kind: r.before_kind, data: r.before });
    // Moved untouched, changed afterwards: the copy kept now is the file as it was before the turn
    else if (o.kind === "moved") origins.set(r.path, { ...o, kind: r.before_kind, data: r.before });
  }

  const out = new Map<string, FileChange>();
  for (const [abs, o] of origins) {
    if (out.size >= MAX_FILE_CHANGES) break;
    if (o.kind === "dir") continue;
    const now = await current(abs);
    const p = display(root, abs);
    const from = o.from ? display(root, o.from) : undefined;
    const base = { path: p, ...(from && from !== p ? { from } : {}) };
    if (o.kind === "absent") {
      if (now === null) continue; // made and removed again
      const c: FileChange = { ...base, kind: "create" };
      if (now !== "other" && "text" in now) c.added = lines(now.text);
      out.set(p, c);
      continue;
    }
    const old: Text = o.kind === "file" && o.data ? decode(o.data) : o.kind === "file" ? { text: "" } : null;
    if (now === null) {
      const c: FileChange = { ...base, kind: "delete" };
      if (old && "text" in old) c.removed = lines(old.text);
      out.set(p, c);
      continue;
    }
    const c: FileChange = { ...base, kind: "edit" };
    if (old && "text" in old && now !== "other" && "text" in now) {
      const d = computeDiff(old.text, now.text);
      // Put back exactly as it was (and not moved): nothing changed
      if (!d.added && !d.removed && !base.from) continue;
      c.added = d.added;
      c.removed = d.removed;
    } else if (old && "binary" in old && now !== "other" && "binary" in now && o.data) {
      // Binary before and after: unchanged when the bytes are the same
      try {
        if (!base.from && (await readFile(abs)).equals(o.data)) continue;
      } catch {
        // gone in the meantime: report it as changed
      }
    }
    out.set(p, c);
  }

  // Files the edit tools did not touch (shell commands, scripts): new ones get their line count
  const tracked = new Set([...origins.keys()].map((abs) => display(root, abs)));
  for (const f of files) {
    if (out.size >= MAX_FILE_CHANGES) break;
    const p = f.replace(/\\/g, "/");
    if (out.has(p) || tracked.has(p)) continue;
    const isNew = before !== null && after !== null && !before.has(p) && after.has(p);
    const c: FileChange = { path: p, kind: isNew ? "create" : "edit" };
    if (isNew) {
      const now = await current(path.resolve(root, p));
      if (now && now !== "other" && "text" in now) c.added = lines(now.text);
    }
    out.set(p, c);
  }

  // Newest result files first (same order as the chips), then the rest in the order they were first changed
  const order = new Map(files.map((f, i) => [f.replace(/\\/g, "/"), i]));
  const rank = (c: FileChange) => order.get(c.path) ?? files.length;
  return [...out.values()].sort((a, b) => rank(a) - rank(b));
}

/** fileChanges stored on a reply's `tool_meta`, checked field by field (old or malformed rows give nothing). */
export function parseFileChanges(v: unknown): FileChange[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const n = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : undefined);
  const out: FileChange[] = [];
  for (const it of v) {
    if (!it || typeof it !== "object") continue;
    const c = it as Record<string, unknown>;
    if (typeof c.path !== "string" || !c.path || (c.kind !== "create" && c.kind !== "edit" && c.kind !== "delete")) continue;
    const added = n(c.added);
    const removed = n(c.removed);
    out.push({
      path: c.path,
      kind: c.kind,
      ...(typeof c.from === "string" && c.from ? { from: c.from } : {}),
      ...(added !== undefined ? { added } : {}),
      ...(removed !== undefined ? { removed } : {}),
    });
  }
  return out;
}
