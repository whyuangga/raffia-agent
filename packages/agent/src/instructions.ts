/**
 * Project instructions: AGENTS.md (the shared format of Codex, OpenCode, Cursor, …), CLAUDE.md, GEMINI.md and
 * RAFFIA.md in the root of the chat's workspace folder are added to the system prompt, so a project's own rules
 * (how to build, test, commit, code style) are followed without saying them in every chat.
 *
 * Project skills in the same folders Claude Code and Codex use (`.claude/skills/<name>/SKILL.md`,
 * `.agents/skills/<name>/SKILL.md`) are listed by name + description (progressive loading, like Raffia's own
 * skills): the agent reads a SKILL.md with read_file when the task matches.
 *
 * Read fresh for every reply (cheap: stat + cached content), so an edit applies to the next message. Identical
 * files (CLAUDE.md that only points at AGENTS.md, or a copy) are included once. Each file and the total are capped
 * so a huge file can't fill the context window; a cut is said in the prompt.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SKILL_FILE, parseSkillMd } from "./skills.js";

/** Looked up in this order in the workspace root (first = highest priority when the total cap cuts). */
export const INSTRUCTION_FILES = ["AGENTS.md", "RAFFIA.md", "CLAUDE.md", ".claude/CLAUDE.md", "GEMINI.md"] as const;
export const MAX_FILE_CHARS = 12_000;
export const MAX_TOTAL_CHARS = 20_000;
/** Project skill folders (relative to the workspace) — #17 includes Cursor skills alongside Claude Code & Codex */
export const PROJECT_SKILL_DIRS = [".claude/skills", ".cursor/skills", ".agents/skills"] as const;
/** Global user skill folders installed for Claude Code / Cursor / Codex (#17) */
export const GLOBAL_SKILL_DIRS = [".claude/skills", ".cursor/skills", ".agents/skills"] as const;
export const MAX_PROJECT_SKILLS = 40;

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

interface ProjectSkill {
  name: string;
  description: string;
  /** SKILL.md path relative to the workspace */
  file: string;
}

/** Skills in the project's .claude/skills, .cursor/skills, .agents/skills + user's ~/.claude/skills & ~/.cursor/skills (#17). */
export function projectSkills(root: string): ProjectSkill[] {
  const out: ProjectSkill[] = [];
  const seen = new Set<string>();
  for (const dir of PROJECT_SKILL_DIRS) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(root, dir)).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      if (out.length >= MAX_PROJECT_SKILLS) return out;
      const file = `${dir}/${n}/${SKILL_FILE}`;
      const text = readCached(path.join(root, file));
      if (text === null) continue;
      const { meta } = parseSkillMd(text);
      const name = (meta.name || n).trim();
      if (!meta.description || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, description: meta.description.replace(/\s+/g, " ").slice(0, 300), file });
    }
  }
  // Scan .cursor/rules/*.mdc in the workspace (#17)
  try {
    const ruleFiles = fs.readdirSync(path.join(root, ".cursor", "rules")).sort();
    for (const fname of ruleFiles) {
      if (out.length >= MAX_PROJECT_SKILLS) return out;
      if (!fname.endsWith(".mdc") && !fname.endsWith(".md")) continue;
      const file = `.cursor/rules/${fname}`;
      const text = readCached(path.join(root, file));
      if (text === null) continue;
      const { meta } = parseSkillMd(text);
      const slug = fname.replace(/\.(mdc|md)$/i, "");
      const name = (meta.name || slug).trim();
      if (!meta.description || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, description: meta.description.replace(/\s+/g, " ").slice(0, 300), file });
    }
  } catch {
    /* no .cursor/rules */
  }
  const home = process.env.RAFFIA_DISCOVERY_HOME;
  // Scan global Claude Code / Cursor skills when present (skip during unit tests unless RAFFIA_DISCOVERY_HOME is explicitly set, or in production when VITEST is absent)
  const globalHome = home ?? (process.env.VITEST ? "" : os.homedir());
  if (globalHome && path.resolve(globalHome) !== path.resolve(root)) {
    for (const dir of GLOBAL_SKILL_DIRS) {
      let names: string[];
      try {
        names = fs.readdirSync(path.join(globalHome, dir)).sort();
      } catch {
        continue;
      }
      for (const n of names) {
        if (out.length >= MAX_PROJECT_SKILLS) return out;
        const abs = path.join(globalHome, dir, n, SKILL_FILE);
        const text = readCached(abs);
        if (text === null) continue;
        const { meta } = parseSkillMd(text);
        const name = (meta.name || n).trim();
        if (!meta.description || seen.has(name)) continue;
        seen.add(name);
        out.push({
          name,
          description: meta.description.replace(/\s+/g, " ").slice(0, 300),
          file: abs.split(path.sep).join("/"),
        });
      }
    }
  }
  return out;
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
  const skills = projectSkills(root);
  const sections: string[] = [];
  if (parts.length) {
    sections.push(
      "Project instructions from the workspace (written by the user for this project). Follow them for work in this " +
        "folder — they override your general habits (but not the user's direct requests in chat, nor safety rules):\n" +
        parts.join("\n")
    );
  }
  if (skills.length) {
    sections.push(
      "Project skills (in this workspace; same format as Raffia's skills). When a task matches one, read its SKILL.md " +
        "with read_file first and follow it (helper files sit next to it):\n" +
        skills.map((k) => `- ${k.name}: ${k.description} (${k.file})`).join("\n")
    );
    for (const dir of PROJECT_SKILL_DIRS) {
      const n = skills.filter((k) => k.file.startsWith(`${dir}/`)).length;
      if (n) files.push(`${dir} (${n})`);
    }
    const cursorRulesCount = skills.filter((k) => k.file.startsWith(".cursor/rules/")).length;
    if (cursorRulesCount) files.push(`.cursor/rules (${cursorRulesCount})`);
  }
  return { files, prompt: sections.join("\n") };
}
