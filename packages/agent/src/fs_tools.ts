import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ToolResult } from "@rune/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".next", ".vite"]);
const MAX_FILE_BYTES = 512 * 1024;

export function safeResolve(root: string, targetPath: string): string {
  const absRoot = path.resolve(root);
  const abs = path.resolve(absRoot, targetPath || ".");
  const rel = path.relative(absRoot, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path di luar workspace ditolak: ${targetPath}`);
  }
  return abs;
}

export async function readFileTool(targetPath: string, ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.trusted) {
    return {
      output:
        "Akses file ditolak: workspace belum di-trust. Aktifkan tombol Workspace (shield) di composer.",
    };
  }
  const root = ctx.workspaceDir ?? config.workspaceDir;
  try {
    const abs = safeResolve(root, targetPath);
    if (!existsSync(abs)) {
      return { output: `File tidak ditemukan: ${targetPath}` };
    }
    const st = await stat(abs);
    if (st.isDirectory()) {
      return { output: `Path adalah direktori, bukan file: ${targetPath}` };
    }
    const content = await readFile(abs, "utf8");
    return { output: content.slice(0, 12_000) };
  } catch (e: unknown) {
    return { output: `Error: ${(e as Error)?.message ?? String(e)}` };
  }
}

export async function searchFilesTool(
  pattern: string,
  subPath: string,
  ctx: ToolContext
): Promise<ToolResult> {
  if (!ctx.trusted) {
    return {
      output:
        "Pencarian file ditolak: workspace belum di-trust. Aktifkan tombol Workspace (shield) di composer.",
    };
  }
  const q = pattern.trim();
  if (!q) {
    return { output: "Pattern pencarian kosong." };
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
        : `Tidak ada hasil yang cocok untuk: ${q}`,
    };
  } catch (e: unknown) {
    return { output: `Error: ${(e as Error)?.message ?? String(e)}` };
  }
}
