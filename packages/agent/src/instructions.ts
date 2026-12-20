/**
 * Project instructions: AGENTS.md (the shared format of Codex, OpenCode, Cursor, …), CLAUDE.md, GEMINI.md and
 * RAFFIA.md in the root of the chat's workspace folder are added to the system prompt, so a project's own rules
 * (how to build, test, commit, code style) are followed without saying them in every chat.
 *
 * Read fresh for every reply (cheap: stat + cached content), so an edit applies to the next message. Identical
 * files (CLAUDE.md that only points at AGENTS.md, or a copy) are included once. Each file and the total are capped
 * so a huge file can't fill the context window; a cut is said in the prompt.
 */
import fs from "node:fs";
import path from "node:path";

/** Looked up in this order in the workspace root (first = highest priority when the total cap cuts). */
export const INSTRUCTION_FILES = ["AGENTS.md", "RAFFIA.md", "CLAUDE.md", ".claude/CLAUDE.md", "GEMINI.md"] as const;
export const MAX_FILE_CHARS = 12_000;
export const MAX_TOTAL_CHARS = 20_000;

export interface ProjectInstructions {
  /** Files used, relative to the workspace (forward slashes) */
  files: string[];
  /** System prompt part ("" when there are none) */
  prompt: string;
}

const cache = new Map<string, { mtimeMs: number; size: number; text: string }>();

function readCached(file: string): string | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
  let text: string;
  try {
    // Never read more than needed from a giant file
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX_FILE_CHARS * 4 + 4));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (cache.size > 200) cache.clear();
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, text });
  return text;
}

/** A file whose whole content is a pointer to another one ("@AGENTS.md", "See AGENTS.md") adds nothing. */
function isPointer(text: string, used: string[]): boolean {
  const t = text.trim();
  return t.length <= 200 && used.some((u) => t.includes(path.posix.basename(u)));
}

export function loadProjectInstructions(root: string): ProjectInstructions {
  const files: string[] = [];
  const parts: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const rel of INSTRUCTION_FILES) {
    const raw = readCached(path.join(root, rel));
    if (raw === null) continue;
    const text = raw.replace(/^\uFEFF/, "").trim();
    if (!text) continue;
    const key = text.replace(/\s+/g, " ");
    if (seen.has(key) || isPointer(text, files)) continue;
    seen.add(key);
    const room = MAX_TOTAL_CHARS - total;
    if (room < 500) break;
    const cap = Math.min(MAX_FILE_CHARS, room);
    const body = text.length > cap ? `${text.slice(0, cap)}\n[… ${rel} cut here: ${text.length - cap} more characters — read_file it when the rest matters]` : text;
    total += body.length;
    files.push(rel);
    parts.push(`<file path="${rel}">\n${body}\n</file>`);
  }
  if (!files.length) return { files, prompt: "" };
  return {
    files,
    prompt:
      "Project instructions from the workspace (written by the user for this project). Follow them for work in this " +
      "folder — they override your general habits (but not the user's direct requests in chat, nor safety rules):\n" +
      parts.join("\n"),
  };
}
