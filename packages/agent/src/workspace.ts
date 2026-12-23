import { createHash } from "node:crypto";
import { open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import type { ChangedFile, UiLang, WorkspaceChanges, WorkspaceEntry, WorkspaceFileContent, WorkspaceWriteResult } from "@raffia/shared";
import { safeResolve } from "./fs_tools.js";
import { pick } from "./i18n.js";

// Workspace browser & safe editor (#23) used by the right-hand "Files" panel in the web UI.

const HIDDEN_NAMES = new Set([".git", "node_modules", ".DS_Store"]);
const MAX_PREVIEW_BYTES = 200 * 1024;
export const MAX_EDIT_BYTES = 512 * 1024;
const MAX_ENTRIES = 500;

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

// Secrets are never exposed through the UI file browser.
export function isSecretPath(relPath: string): boolean {
  const base = path.basename(relPath);
  if (base === ".env.example" || base === ".env.sample") return false;
  return base === ".env" || base.startsWith(".env.") || /\.(pem|key)$/i.test(base);
}

/** Git internals (.git/config, .git/hooks/*, …) must not be read or modified via the UI file editor. */
export function isGitInternalPath(relPath: string): boolean {
  return relPath.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git");
}

export async function listWorkspaceDir(root: string, relPath = ""): Promise<WorkspaceEntry[]> {
  const abs = safeResolve(root, relPath);
  const absRoot = path.resolve(root);
  const dirents = await readdir(abs, { withFileTypes: true });
  const entries: WorkspaceEntry[] = [];

  for (const d of dirents) {
    if (HIDDEN_NAMES.has(d.name)) continue;
    const full = path.join(abs, d.name);
    const rel = toPosix(path.relative(absRoot, full));
    if (d.isDirectory()) {
      entries.push({ name: d.name, path: rel, type: "dir" });
    } else if (d.isFile()) {
      let size: number | undefined;
      try {
        size = (await stat(full)).size;
      } catch {
        size = undefined;
      }
      entries.push({ name: d.name, path: rel, type: "file", size });
    }
    if (entries.length >= MAX_ENTRIES) break;
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  return entries;
}

export async function readWorkspaceFile(root: string, relPath: string): Promise<WorkspaceFileContent> {
  if (isSecretPath(relPath) || isGitInternalPath(relPath)) {
    throw new Error("File rahasia (.env / key) tidak ditampilkan di UI.");
  }
  const abs = safeResolve(root, relPath);
  const st = await stat(abs);
  if (st.isDirectory()) {
    throw new Error("Path adalah direktori");
  }
  // A pipe or device would block the read forever
  if (!st.isFile()) throw new Error("Bukan file biasa");
  // Only the preview part is read: a huge log or video must not be loaded into memory whole
  const fh = await open(abs, "r");
  let slice: Buffer;
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_PREVIEW_BYTES));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    slice = buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
  const binary = slice.includes(0);
  const truncated = st.size > MAX_PREVIEW_BYTES;
  return {
    path: toPosix(path.relative(path.resolve(root), abs)),
    content: binary ? "" : slice.toString("utf8"),
    truncated,
    binary,
    ...(!binary && !truncated ? { hash: sha256(slice), mtimeMs: st.mtimeMs } : {}),
  };
}

export async function writeWorkspaceFile(
  root: string,
  relPath: string,
  content: string,
  opts: { expectedHash?: string; force?: boolean; lang?: UiLang } = {}
): Promise<WorkspaceWriteResult> {
  if (!relPath || !relPath.trim()) {
    return { ok: false, error: pick(opts.lang, "Path file wajib diisi.", "File path is required.") };
  }
  if (isSecretPath(relPath) || isGitInternalPath(relPath)) {
    return { ok: false, error: pick(opts.lang, "File rahasia (.env / key / .git) tidak bisa diedit di UI.", "Secret or .git files cannot be edited in the UI.") };
  }
  if (Buffer.byteLength(content, "utf8") > MAX_EDIT_BYTES) {
    return { ok: false, error: pick(opts.lang, "Ukuran file melebihi batas editor bawaan (512 KB).", "File size exceeds the built-in editor limit (512 KB).") };
  }
  let abs: string;
  try {
    abs = safeResolve(root, relPath);
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
  let existing: Buffer | null = null;
  try {
    const st = await stat(abs);
    if (st.isDirectory()) return { ok: false, error: pick(opts.lang, "Path adalah direktori.", "Path is a directory.") };
    if (!st.isFile()) return { ok: false, error: pick(opts.lang, "Bukan file biasa.", "Not a regular file.") };
    if (opts.expectedHash && !opts.force) {
      existing = await readFile(abs);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
      return { ok: false, error: (e as Error)?.message ?? String(e) };
    }
  }
  if (opts.expectedHash && !opts.force) {
    const currentHash = existing ? sha256(existing) : "";
    if (currentHash !== opts.expectedHash) {
      return {
        ok: false,
        code: "changed",
        hash: currentHash || undefined,
        error: pick(
          opts.lang,
          "File ini sudah berubah di disk sejak dibuka. Muat ulang versi terbaru atau pilih Simpan tetap untuk menimpa.",
          "This file changed on disk since it was opened. Reload the latest version or choose Save anyway to overwrite."
        ),
      };
    }
  }
  await writeFile(abs, content, "utf8");
  const st = await stat(abs);
  return {
    ok: true,
    path: toPosix(path.relative(path.resolve(root), abs)),
    hash: sha256(Buffer.from(content, "utf8")),
    mtimeMs: st.mtimeMs,
  };
}

export function parsePorcelain(stdout: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim() || "M";
    let file = line.slice(3);
    const arrow = file.indexOf(" -> ");
    if (arrow !== -1) file = file.slice(arrow + 4);
    file = file.replace(/^"|"$/g, "");
    files.push({ path: file, status });
  }
  return files;
}

export async function getChangedFiles(root: string): Promise<ChangedFile[]> {
  return (await getWorkspaceChanges(root)).files;
}

/** git status of the work folder; `repo: false` when it is not a git repo or git is missing (no "changed" list then). */
export function getWorkspaceChanges(root: string): Promise<WorkspaceChanges> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["status", "--porcelain", "--untracked-files=all"],
      { cwd: root, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          // Not a repo (exit 128) or no git (ENOENT): the list cannot be made. A timeout or a huge output: a repo
          // whose list is just not available right now.
          const code = (err as { code?: unknown }).code;
          const noRepo = code === "ENOENT" || code === 128;
          resolve({ repo: !noRepo, files: [] });
          return;
        }
        resolve({ repo: true, files: parsePorcelain(String(stdout)) });
      }
    );
  });
}

// ---------- Result files of a chat turn (right panel opens them, chips under the reply) ----------

/** Folders never scanned for result files (dependencies, caches, VCS). Other dot-folders are skipped too. */
const SCAN_SKIP = new Set(["node_modules", "__pycache__", "venv", "env", "site-packages", "dist-packages", "target", "vendor"]);
const SCAN_MAX_FILES = 5000;
const SCAN_MAX_DEPTH = 8;
/** At most this many result files are reported per turn. */
export const MAX_RESULT_FILES = 20;

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

/**
 * mtime/size of the files in the workspace (relative POSIX paths), to see afterwards what a turn created or changed.
 * Returns null when the workspace is too big to scan quickly (then only the edit tools' changes count).
 */
export async function snapshotFiles(root: string): Promise<Map<string, FileStamp> | null> {
  const absRoot = path.resolve(root);
  const out = new Map<string, FileStamp>();
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (d.name.startsWith(".") || SCAN_SKIP.has(d.name) || depth >= SCAN_MAX_DEPTH) continue;
        if (!(await walk(full, depth + 1))) return false;
      } else if (d.isFile()) {
        if (out.size >= SCAN_MAX_FILES) return false;
        try {
          const st = await stat(full);
          out.set(toPosix(path.relative(absRoot, full)), { mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // vanished meanwhile
        }
      }
    }
    return true;
  };
  return (await walk(absRoot, 0)) ? out : null;
}

/**
 * Files created or changed during a turn: what differs between the two snapshots plus the files the edit tools
 * reported (`extra`, relative paths). Only existing, non-secret files inside the workspace; newest first.
 */
export async function resultFiles(
  root: string,
  before: Map<string, FileStamp> | null,
  after: Map<string, FileStamp> | null,
  extra: Iterable<string> = []
): Promise<string[]> {
  const candidates = new Set<string>();
  if (before && after) {
    for (const [rel, s] of after) {
      const b = before.get(rel);
      if (!b || b.mtimeMs !== s.mtimeMs || b.size !== s.size) candidates.add(rel);
    }
  }
  for (const rel of extra) candidates.add(toPosix(rel));
  const found: { rel: string; mtimeMs: number }[] = [];
  for (const rel of candidates) {
    if (!rel || isSecretPath(rel)) continue;
    try {
      const abs = safeResolve(root, rel);
      const st = await stat(abs);
      if (st.isFile()) found.push({ rel: toPosix(path.relative(path.resolve(root), abs)), mtimeMs: st.mtimeMs });
    } catch {
      // outside the workspace, deleted or moved away
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  return found.slice(0, MAX_RESULT_FILES).map((f) => f.rel);
}

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  wasm: "application/wasm",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  jsx: "text/javascript; charset=utf-8",
};

/** Content type for serving a workspace file (unknown types download as bytes). */
export function mimeOf(file: string): string {
  return MIME[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
}

/**
 * Absolute path of a workspace file that may be served raw (preview / image / download).
 * Folders resolve to their index.html. Throws for secrets, paths outside the workspace and missing files.
 */
export async function servableFile(root: string, relPath: string): Promise<string> {
  if (isSecretPath(relPath)) throw new Error("File rahasia (.env / key) tidak ditampilkan di UI.");
  // Dot-folders and dotfiles (.git, .ssh, .npmrc, …) are never served raw
  if (relPath.split(/[\\/]/).some((seg) => seg.startsWith(".") && seg !== "." && seg !== "..")) throw new Error("Bukan file biasa");
  let abs = safeResolve(root, relPath);
  let st = await stat(abs);
  if (st.isDirectory()) {
    abs = path.join(abs, "index.html");
    st = await stat(abs);
  }
  if (!st.isFile()) throw new Error("Bukan file biasa");
  return abs;
}
