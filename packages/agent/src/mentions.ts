/**
 * @file mentions in the chat box: finding workspace files for the picker (`findWorkspaceFiles`), and attaching
 * the current contents of the files/folders a message mentions (`resolveMentions`), so the model doesn't have to
 * look them up first. Secret files (.env, keys) are never listed nor attached.
 */
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { UiLang, WorkspaceMatch } from "@raffia/shared";
import { safeResolve } from "./fs_tools.js";
import { pick } from "./i18n.js";
import { isSecretPath, listWorkspaceDir } from "./workspace.js";

/** Folders never listed (dependencies, caches, VCS); other dot-folders are skipped too. */
const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", "env", "site-packages", "dist-packages", "target", "vendor"]);
const MAX_INDEX = 20_000;
const MAX_DEPTH = 10;
const INDEX_TTL_MS = 10_000;

/** At most this many mentions are attached per message. */
export const MAX_MENTIONS = 10;
/** Characters attached per file / for all mentions together. */
export const MENTION_FILE_CHARS = 20_000;
export const MENTION_TOTAL_CHARS = 60_000;
const DIR_LIST_MAX = 100;

const toPosix = (p: string) => p.split(path.sep).join("/");

interface IndexEntry {
  path: string;
  type: "file" | "dir";
  mtimeMs: number;
}

const indexCache = new Map<string, { at: number; entries: IndexEntry[] }>();

/** Every file and folder in the workspace (relative POSIX paths), cached for a few seconds. */
async function workspaceIndex(root: string): Promise<IndexEntry[]> {
  const absRoot = path.resolve(root);
  const hit = indexCache.get(absRoot);
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.entries;
  const entries: IndexEntry[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (entries.length >= MAX_INDEX) return;
      const full = path.join(dir, d.name);
      const rel = toPosix(path.relative(absRoot, full));
      if (d.isDirectory()) {
        if (d.name.startsWith(".") || SKIP_DIRS.has(d.name)) continue;
        entries.push({ path: rel, type: "dir", mtimeMs: 0 });
        if (depth < MAX_DEPTH) await walk(full, depth + 1);
      } else if (d.isFile()) {
        if (isSecretPath(rel) || d.name === ".DS_Store") continue;
        let mtimeMs = 0;
        try {
          mtimeMs = (await stat(full)).mtimeMs;
        } catch {
          continue;
        }
        entries.push({ path: rel, type: "file", mtimeMs });
      }
    }
  };
  await walk(absRoot, 0);
  indexCache.set(absRoot, { at: Date.now(), entries });
  return entries;
}

/** Forget the cached file lists (tests). */
export function clearMentionIndex(): void {
  indexCache.clear();
}

/** How well `query` matches `p` (higher is better), or -1 when it doesn't. Case-insensitive. */
export function matchScore(p: string, query: string): number {
  const q = query.toLowerCase();
  if (!q) return 0;
  const lower = p.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (base === q) return 1000;
  if (base.startsWith(q)) return 800 - base.length;
  if (base.includes(q)) return 600 - base.length;
  if (lower.startsWith(q)) return 500 - lower.length;
  if (lower.includes(q)) return 400 - lower.length;
  // Letters in order within the name, e.g. "rdm" → README.md; with a "/" across the path ("src/app" → src/components/App.tsx)
  const hay = q.includes("/") ? lower : base;
  let i = 0;
  for (const ch of hay) if (ch === q[i]) i++;
  return i === q.length ? 100 - lower.length / 10 : -1;
}

/**
 * Files and folders for the @ picker: best matches for `query`, or the most recently changed files when it is
 * empty. Folders come back with a trailing "/".
 */
export async function findWorkspaceFiles(root: string, query: string, limit = 20): Promise<WorkspaceMatch[]> {
  const entries = await workspaceIndex(root);
  const q = query.trim().replace(/^@/, "");
  const n = Math.max(1, Math.min(50, limit));
  if (!q) {
    return entries
      .filter((e) => e.type === "file")
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
      .slice(0, n)
      .map((e) => ({ path: e.path, type: e.type }));
  }
  const scored: { e: IndexEntry; s: number }[] = [];
  for (const e of entries) {
    const s = matchScore(e.path, q);
    if (s >= 0) scored.push({ e, s: e.type === "dir" ? s - 1 : s });
  }
  scored.sort((a, b) => b.s - a.s || a.e.path.length - b.e.path.length || a.e.path.localeCompare(b.e.path));
  return scored.slice(0, n).map(({ e }) => ({ path: e.type === "dir" ? `${e.path}/` : e.path, type: e.type }));
}

/** The @mentions in a message, in order, without duplicates: `@src/app.ts`, `@"my notes.md"`. */
export function parseMentions(text: string): string[] {
  const out: string[] = [];
  const re = /(^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g;
  for (const m of text.matchAll(re)) {
    let p = (m[2] ?? m[3] ?? "").trim();
    // A mention at the end of a sentence: "lihat @a.txt." / "(@a.txt)"
    if (!m[2]) p = p.replace(/[.,;:!?)\]}'"]+$/, "");
    p = p.replace(/\\/g, "/");
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export interface ResolvedMentions {
  /** Block for the model (empty when nothing was attached) */
  note: string;
  /** Workspace-relative paths that were attached (folders end with "/") */
  attached: string[];
}

/** Reads the start of a file (at most `max` characters of text); null when it is binary. */
async function readText(abs: string, max: number): Promise<{ text: string; truncated: boolean } | null> {
  const st = await stat(abs);
  const fh = await open(abs, "r");
  try {
    // UTF-8 is at most 4 bytes per character
    const buf = Buffer.alloc(Math.min(st.size, max * 4));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead);
    if (slice.includes(0)) return null;
    const text = slice.toString("utf8");
    return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: st.size > bytesRead };
  } finally {
    await fh.close();
  }
}

/**
 * Current contents of the files (and listings of the folders) a message mentions with @, as a note for the model.
 * Mentions that aren't a workspace path (e.g. "@budi") are ignored; secret files are skipped.
 */
export async function resolveMentions(root: string, message: string, lang?: UiLang): Promise<ResolvedMentions> {
  const mentions = parseMentions(message).slice(0, MAX_MENTIONS);
  if (!mentions.length) return { note: "", attached: [] };
  const absRoot = path.resolve(root);
  const blocks: string[] = [];
  const attached: string[] = [];
  let budget = MENTION_TOTAL_CHARS;
  for (const m of mentions) {
    let abs: string;
    try {
      abs = safeResolve(absRoot, m);
    } catch {
      continue;
    }
    const rel = toPosix(path.relative(absRoot, abs));
    if (!rel) continue;
    let st;
    try {
      st = await stat(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      let list;
      try {
        list = await listWorkspaceDir(absRoot, rel);
      } catch {
        continue;
      }
      const shown = list.slice(0, DIR_LIST_MAX).map((e) => (e.type === "dir" ? `${e.name}/` : e.name));
      const more = list.length > shown.length ? `\n… ${pick(lang, `+${list.length - shown.length} lainnya`, `+${list.length - shown.length} more`)}` : "";
      const body = (shown.join("\n") || pick(lang, "(folder kosong)", "(empty folder)")) + more;
      blocks.push(`--- @${rel}/ (${pick(lang, "isi folder", "folder contents")}) ---\n${body}`);
      attached.push(`${rel}/`);
      budget -= body.length;
      continue;
    }
    if (!st.isFile()) continue;
    if (isSecretPath(rel)) {
      blocks.push(`--- @${rel} ---\n${pick(lang, "(file rahasia, isinya tidak dilampirkan)", "(secret file, contents not attached)")}`);
      continue;
    }
    if (budget <= 0) {
      blocks.push(`--- @${rel} ---\n${pick(lang, "(tidak dilampirkan: batas lampiran tercapai; baca dengan read_file bila perlu)", "(not attached: attachment limit reached; read it with read_file if needed)")}`);
      continue;
    }
    let read;
    try {
      read = await readText(abs, Math.min(MENTION_FILE_CHARS, budget));
    } catch {
      continue;
    }
    if (!read) {
      blocks.push(`--- @${rel} ---\n${pick(lang, "(file biner, isinya tidak dilampirkan)", "(binary file, contents not attached)")}`);
      attached.push(rel);
      continue;
    }
    const cut = read.truncated ? `\n… ${pick(lang, "(terpotong; baca sisanya dengan read_file)", "(truncated; read the rest with read_file)")}` : "";
    blocks.push(`--- @${rel} ---\n${read.text}${cut}`);
    attached.push(rel);
    budget -= read.text.length;
  }
  if (!blocks.length) return { note: "", attached };
  const head = pick(
    lang,
    "Pengguna menyebut file/folder ini dengan @ di pesannya. Isinya saat ini sudah dilampirkan di bawah, jadi tidak perlu dibaca ulang (kecuali terpotong):",
    "The user mentioned these files/folders with @ in their message. Their current contents are attached below, so there's no need to read them again (unless truncated):"
  );
  return { note: `${head}\n\n${blocks.join("\n\n")}`, attached };
}
