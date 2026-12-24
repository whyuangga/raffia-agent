import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolResult } from "@raffia/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";
import { errMsg, pick } from "./i18n.js";
import { contextMode } from "./access.js";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".next", ".vite"]);
const MAX_FILE_BYTES = 512 * 1024;

export function safeResolve(root: string, targetPath: string): string {
  const absRoot = path.resolve(root);
  const abs = path.resolve(absRoot, targetPath || ".");
  const rel = path.relative(absRoot, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path di luar workspace ditolak: ${targetPath}`);
  }
  // A symlink inside the workspace may not lead out of it unnoticed (same rule as the edit tools)
  const realRel = path.relative(realNearest(absRoot), realNearest(abs));
  if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new Error(`Path di luar workspace ditolak: ${targetPath}`);
  }
  return abs;
}

/** Real path of `abs` or of its nearest existing parent (symlinks resolved), plus the missing tail. */
function realNearest(abs: string): string {
  let cur = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync.native(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

const READ_MAX_CHARS = 12_000;
const GLOBAL_SKILL_SUBDIRS = [".claude/skills", ".cursor/skills", ".agents/skills"] as const;

/** Allow read_file to read global skill folders (~/.claude/skills, ~/.cursor/skills, ~/.agents/skills) advertised in system prompt (#17). */
function resolveAllowedGlobalSkillFile(targetPath: string): string | null {
  let t = targetPath.trim();
  if (!t) return null;
  const home = process.env.RAFFIA_DISCOVERY_HOME ?? os.homedir();
  if (!home) return null;
  if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) t = path.join(home, t.slice(1));
  if (!path.isAbsolute(t)) return null;
  const abs = path.resolve(t);
  for (const sub of GLOBAL_SKILL_SUBDIRS) {
    const base = path.resolve(home, sub);
    const rel = path.relative(base, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const realRel = path.relative(realNearest(base), realNearest(abs));
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) continue;
    return abs;
  }
  return null;
}

/** Path for read_file: inside the workspace, a global skill directory (#17), or anywhere in Full access mode. */
function readTarget(root: string, targetPath: string, ctx: ToolContext): string {
  if (contextMode(ctx) === "danger-full-access") {
    let t = targetPath.trim();
    if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) t = path.join(os.homedir(), t.slice(1));
    return path.resolve(root, t || ".");
  }
  const globalSkill = resolveAllowedGlobalSkillFile(targetPath);
  if (globalSkill) return globalSkill;
  return safeResolve(root, targetPath);
}

export async function readFileTool(
  targetPath: string,
  ctx: ToolContext,
  range: { startLine?: number; endLine?: number } = {}
): Promise<ToolResult> {
  const root = ctx.workspaceDir ?? config.workspaceDir;
  try {
    const abs = readTarget(root, targetPath, ctx);
    if (!existsSync(abs)) {
      return { output: pick(ctx.lang, `File tidak ditemukan: ${targetPath}`, `File not found: ${targetPath}`) };
    }
    const st = await stat(abs);
    if (st.isDirectory()) {
      return { output: pick(ctx.lang, `Path adalah direktori, bukan file: ${targetPath}`, `The path is a directory, not a file: ${targetPath}`) };
    }
    if (st.size > 20 * 1024 * 1024) {
      return { output: pick(ctx.lang, `File terlalu besar untuk read_file (> 20 MB): ${targetPath}. Pakai shell (mis. head/tail/Select-String).`, `File too large for read_file (> 20 MB): ${targetPath}. Use the shell (e.g. head/tail/Select-String).`) };
    }
    const buf = await readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) {
      return { output: pick(ctx.lang, `File biner (${st.size} byte), tidak bisa dibaca sebagai teks: ${targetPath}`, `Binary file (${st.size} bytes), cannot be read as text: ${targetPath}`) };
    }
    const content = buf.toString("utf8").replace(/^\uFEFF/, "");
    const ranged = range.startLine !== undefined || range.endLine !== undefined;
    if (!ranged && content.length <= READ_MAX_CHARS) return { output: content };

    // A window of whole lines: the requested range, cut to READ_MAX_CHARS, with a note on how to read on.
    const lines = content.split(/\r?\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    const total = lines.length;
    const from = Math.min(Math.max(1, Math.floor(range.startLine ?? 1)), Math.max(1, total));
    const to = Math.min(total, Math.max(from, Math.floor(range.endLine ?? total)));
    const out: string[] = [];
    let len = 0;
    let last = from - 1;
    for (let i = from - 1; i < to; i++) {
      if (len + lines[i].length + 1 > READ_MAX_CHARS && out.length) break;
      out.push(lines[i]);
      len += lines[i].length + 1;
      last = i + 1;
    }
    const more = last < total;
    const note = pick(
      ctx.lang,
      `[Baris ${from}–${last} dari ${total}${more ? `. Lanjutkan dengan start_line=${last + 1}` : ""}]`,
      `[Lines ${from}–${last} of ${total}${more ? `. Continue with start_line=${last + 1}` : ""}]`
    );
    return { output: `${out.join("\n")}\n${note}` };
  } catch (e: unknown) {
    return { output: `Error: ${errMsg(e, ctx.lang)}` };
  }
}

export async function searchFilesTool(
  pattern: string,
  subPath: string,
  ctx: ToolContext
): Promise<ToolResult> {
  const q = pattern.trim();
  if (!q) {
    return { output: pick(ctx.lang, "Pattern pencarian kosong.", "The search pattern is empty.") };
  }

  const root = ctx.workspaceDir ?? config.workspaceDir;
  try {
    const base = subPath ? safeResolve(root, subPath) : root;
    const matches: string[] = [];
    const lowerQ = q.toLowerCase();

    async function walk(dir: string, depth: number): Promise<void> {
      if (depth > 6 || matches.length >= 50) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (matches.length >= 50) return;
        if (IGNORED_DIRS.has(entry.name)) continue;

        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full);

        if (entry.isDirectory()) {
          await walk(full, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;

        if (rel.toLowerCase().includes(lowerQ)) {
          matches.push(`[file] ${rel}`);
        }

        try {
          const st = await stat(full);
          if (st.size > MAX_FILE_BYTES) continue;
          const buf = await readFile(full);
          // Skip binary files containing null bytes
          if (buf.includes(0)) continue;
          const text = buf.toString("utf8");
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length && matches.length < 50; i++) {
            if (lines[i].toLowerCase().includes(lowerQ)) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
            }
          }
        } catch {
          // ignore unreadable files
        }
      }
    }

    await walk(base, 0);
    return {
      output: matches.length
        ? matches.join("\n").slice(0, 8000)
        : pick(ctx.lang, `Tidak ada hasil yang cocok untuk: ${q}`, `No matches for: ${q}`),
    };
  } catch (e: unknown) {
    return { output: `Error: ${errMsg(e, ctx.lang)}` };
  }
}
