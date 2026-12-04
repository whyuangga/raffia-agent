import { open, readdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import type { ChangedFile, WorkspaceEntry, WorkspaceFileContent } from "@raffia/shared";
import { safeResolve } from "./fs_tools.js";

// Read-only workspace browser used by the right-hand "Files" panel in the web UI.

const HIDDEN_NAMES = new Set([".git", "node_modules", ".DS_Store"]);
const MAX_PREVIEW_BYTES = 200 * 1024;
const MAX_ENTRIES = 500;

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

// Secrets are never exposed through the UI file browser.
export function isSecretPath(relPath: string): boolean {
  const base = path.basename(relPath);
  if (base === ".env.example" || base === ".env.sample") return false;
  return base === ".env" || base.startsWith(".env.") || /\.(pem|key)$/i.test(base);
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
  if (isSecretPath(relPath)) {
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
  return {
    path: toPosix(path.relative(path.resolve(root), abs)),
    content: binary ? "" : slice.toString("utf8"),
    truncated: st.size > MAX_PREVIEW_BYTES,
    binary,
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

export function getChangedFiles(root: string): Promise<ChangedFile[]> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["status", "--porcelain", "--untracked-files=all"],
      { cwd: root, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve([]);
          return;
        }
        resolve(parsePorcelain(String(stdout)));
      }
    );
  });
}
