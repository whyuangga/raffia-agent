import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DiscoveredExternalMcp,
  DiscoveredExternalSkill,
  ExternalDiscoveryResult,
  ExternalOrigin,
  McpKeyValue,
  McpServerInput,
  McpTransport,
  UiLang,
} from "@raffia/shared";
import { pick } from "./i18n.js";
import type { McpManager } from "./mcp.js";
import { parseSkillMd, SKILL_FILE, skillMarkdown, skillSlug, type SkillManager } from "./skills.js";

/**
 * #17 Auto-discover skills & MCP servers already installed for Claude Code, Cursor, Claude Desktop, or Codex/Agents.
 *
 * - Read-only scanning; never modifies external tool files and never sends secret env/header values to the browser.
 * - One-click import copies a skill into Raffia's skill manager or adds an MCP server (keeping its env/headers on the server).
 */

interface SkillScanSource {
  origin: ExternalOrigin;
  scope: "global" | "workspace";
  dir: string;
  cursorRules?: boolean;
}

interface McpScanSource {
  origin: ExternalOrigin;
  scope: "global" | "workspace";
  file: string;
}

function stableId(prefix: string, raw: string): string {
  return `${prefix}-${createHash("sha1").update(raw).digest("hex").slice(0, 10)}`;
}

function resolveHome(customHome?: string): string {
  return customHome || process.env.RAFFIA_DISCOVERY_HOME || os.homedir();
}

function skillSources(workspaceDir: string, homeDir: string): SkillScanSource[] {
  return [
    { origin: "claude-code", scope: "workspace", dir: path.join(workspaceDir, ".claude", "skills") },
    { origin: "cursor", scope: "workspace", dir: path.join(workspaceDir, ".cursor", "skills") },
    { origin: "cursor", scope: "workspace", dir: path.join(workspaceDir, ".cursor", "rules"), cursorRules: true },
    { origin: "agents", scope: "workspace", dir: path.join(workspaceDir, ".agents", "skills") },
    { origin: "claude-code", scope: "global", dir: path.join(homeDir, ".claude", "skills") },
    { origin: "cursor", scope: "global", dir: path.join(homeDir, ".cursor", "skills") },
    { origin: "agents", scope: "global", dir: path.join(homeDir, ".agents", "skills") },
    { origin: "agents", scope: "global", dir: path.join(homeDir, ".codex", "skills") },
  ];
}

function mcpSources(workspaceDir: string, homeDir: string): McpScanSource[] {
  const list: McpScanSource[] = [
    { origin: "claude-code", scope: "workspace", file: path.join(workspaceDir, ".mcp.json") },
    { origin: "cursor", scope: "workspace", file: path.join(workspaceDir, ".cursor", "mcp.json") },
    { origin: "claude-code", scope: "global", file: path.join(homeDir, ".claude.json") },
    { origin: "claude-code", scope: "global", file: path.join(homeDir, ".claude", "mcp.json") },
    { origin: "cursor", scope: "global", file: path.join(homeDir, ".cursor", "mcp.json") },
    { origin: "claude-desktop", scope: "global", file: path.join(homeDir, ".config", "Claude", "claude_desktop_config.json") },
    { origin: "claude-desktop", scope: "global", file: path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json") },
  ];
  if (process.env.APPDATA) {
    list.push({ origin: "claude-desktop", scope: "global", file: path.join(process.env.APPDATA, "Claude", "claude_desktop_config.json") });
  }
  return list;
}

interface ParsedMcpCandidate {
  info: DiscoveredExternalMcp;
  serverInput: McpServerInput;
}

function toKeyValues(rec: unknown): McpKeyValue[] {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return [];
  const out: McpKeyValue[] = [];
  for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const secret = /(key|token|secret|password|auth)/i.test(k);
      out.push({ name: k, value: String(v), ...(secret ? { secret: true } : {}) });
    }
  }
  return out;
}

function parseMcpServersFromFile(src: McpScanSource, existingNames: Set<string>): ParsedMcpCandidate[] {
  let rawText: string;
  try {
    rawText = fs.readFileSync(src.file, "utf8");
  } catch {
    return [];
  }
  let json: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    json = parsed as Record<string, unknown>;
  } catch {
    return [];
  }

  const map =
    json.mcpServers && typeof json.mcpServers === "object" && !Array.isArray(json.mcpServers)
      ? (json.mcpServers as Record<string, unknown>)
      : {};

  const out: ParsedMcpCandidate[] = [];
  for (const [rawName, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    if (e.disabled === true) continue;
    const name = rawName.trim();
    if (!name) continue;

    const url = typeof e.url === "string" ? e.url.trim() : typeof e.serverUrl === "string" ? e.serverUrl.trim() : "";
    const cmd = typeof e.command === "string" ? e.command.trim() : "";
    if (!url && !cmd) continue;

    let transport: McpTransport = "stdio";
    if (url) {
      transport = e.type === "sse" || e.transport === "sse" || /\/sse(\/|$|\?)/i.test(url) ? "sse" : "http";
    }
    const args = Array.isArray(e.args) ? e.args.map((a) => String(a)) : [];
    const summary = url ? url.replace(/[?#].*$/, "") : [cmd, ...args.slice(0, 3)].join(" ");
    const id = stableId("mcp", `${src.file}:${name}`);
    const alreadyAdded = existingNames.has(name.toLowerCase());

    const serverInput: McpServerInput = url
      ? {
          name,
          transport,
          url,
          headers: toKeyValues(e.headers),
          enabled: true,
        }
      : {
          name,
          transport: "stdio",
          command: cmd,
          args,
          env: toKeyValues(e.env),
          ...(typeof e.cwd === "string" && e.cwd.trim() ? { cwd: e.cwd.trim() } : {}),
          enabled: true,
        };

    out.push({
      info: {
        id,
        name,
        origin: src.origin,
        scope: src.scope,
        transport,
        summary: summary.slice(0, 140),
        configPath: src.file,
        alreadyAdded,
      },
      serverInput,
    });
  }
  return out;
}

interface ParsedSkillCandidate {
  info: DiscoveredExternalSkill;
  mdcRule?: { name: string; description: string; body: string };
}

function scanSkillsInSource(src: SkillScanSource, installedSlugs: Set<string>): ParsedSkillCandidate[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(src.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ParsedSkillCandidate[] = [];
  for (const d of entries) {
    if (src.cursorRules) {
      if (!d.isFile() || !/\.(mdc|md)$/i.test(d.name)) continue;
      const full = path.join(src.dir, d.name);
      let text = "";
      try {
        text = fs.readFileSync(full, "utf8").slice(0, 64_000);
      } catch {
        continue;
      }
      const parsed = parseSkillMd(text);
      const rawName = skillSlug(parsed.meta.name || d.name.replace(/\.(mdc|md)$/i, ""));
      if (!rawName) continue;
      const desc =
        parsed.meta.description ||
        parsed.body
          .split(/\r?\n/)
          .map((l) => l.replace(/^#+\s*/, "").trim())
          .find(Boolean)
          ?.slice(0, 200) ||
        `Cursor rule (${d.name})`;
      const id = stableId("skill", full);
      out.push({
        info: {
          id,
          name: rawName,
          description: desc.slice(0, 240),
          origin: src.origin,
          scope: src.scope,
          dir: full,
          alreadyInstalled: installedSlugs.has(rawName),
        },
        mdcRule: { name: rawName, description: desc.slice(0, 240), body: parsed.body.trim() || text.trim() },
      });
      continue;
    }

    if (!d.isDirectory()) continue;
    const skillDir = path.join(src.dir, d.name);
    const mdFile = path.join(skillDir, SKILL_FILE);
    let text = "";
    try {
      text = fs.readFileSync(mdFile, "utf8").slice(0, 64_000);
    } catch {
      continue;
    }
    const { meta } = parseSkillMd(text);
    const name = skillSlug(meta.name || d.name);
    if (!name || !meta.description) continue;
    const id = stableId("skill", skillDir);
    out.push({
      info: {
        id,
        name,
        description: meta.description.replace(/\s+/g, " ").slice(0, 240),
        origin: src.origin,
        scope: src.scope,
        dir: skillDir,
        alreadyInstalled: installedSlugs.has(name),
      },
    });
  }
  return out;
}

function collectAll(opts: {
  workspaceDir: string;
  homeDir?: string;
  installedSkillIds?: string[];
  existingMcpNames?: string[];
}): { skills: ParsedSkillCandidate[]; mcp: ParsedMcpCandidate[] } {
  const home = resolveHome(opts.homeDir);
  const installedSlugs = new Set(
    (opts.installedSkillIds ?? []).map((id) => (id.includes("/") ? id.split("/").pop()! : id).toLowerCase())
  );
  const existingMcp = new Set((opts.existingMcpNames ?? []).map((n) => n.toLowerCase()));

  const seenSkillDirs = new Set<string>();
  const skills: ParsedSkillCandidate[] = [];
  for (const src of skillSources(opts.workspaceDir, home)) {
    let real = src.dir;
    try {
      real = fs.realpathSync(src.dir);
    } catch {
      continue;
    }
    if (seenSkillDirs.has(real)) continue;
    seenSkillDirs.add(real);
    skills.push(...scanSkillsInSource(src, installedSlugs));
  }

  const seenMcpFiles = new Set<string>();
  const mcp: ParsedMcpCandidate[] = [];
  for (const src of mcpSources(opts.workspaceDir, home)) {
    let real = src.file;
    try {
      real = fs.realpathSync(src.file);
    } catch {
      continue;
    }
    if (seenMcpFiles.has(real)) continue;
    seenMcpFiles.add(real);
    mcp.push(...parseMcpServersFromFile(src, existingMcp));
  }

  return { skills, mcp };
}

export function discoverExternalConfigs(opts: {
  workspaceDir: string;
  homeDir?: string;
  installedSkillIds?: string[];
  existingMcpNames?: string[];
}): ExternalDiscoveryResult {
  const { skills, mcp } = collectAll(opts);
  return {
    skills: skills.map((s) => s.info),
    mcpServers: mcp.map((m) => m.info),
  };
}

export async function importDiscoveredSkill(
  id: string,
  opts: { workspaceDir: string; homeDir?: string; skills: SkillManager; lang?: UiLang }
): Promise<{ importedId: string }> {
  const installed = (await opts.skills.list()).map((s) => s.id);
  const { skills } = collectAll({ workspaceDir: opts.workspaceDir, homeDir: opts.homeDir, installedSkillIds: installed });
  const hit = skills.find((s) => s.info.id === id);
  if (!hit) {
    throw new Error(pick(opts.lang, "Skill eksternal tidak ditemukan.", "External skill not found."));
  }
  if (hit.mdcRule) {
    const id = `user/${hit.mdcRule.name}`;
    const exists = installed.includes(id);
    if (exists) {
      await opts.skills.update(id, {
        content: skillMarkdown(hit.mdcRule.name, hit.mdcRule.description, hit.mdcRule.body),
      });
      return { importedId: id };
    }
    const created = await opts.skills.create({
      name: hit.mdcRule.name,
      description: hit.mdcRule.description,
      body: hit.mdcRule.body,
    });
    return { importedId: created.id };
  }
  const res = await opts.skills.install(hit.info.dir);
  const first = res.installed[0]?.id;
  if (!first) {
    throw new Error(pick(opts.lang, "Gagal mengimpor skill.", "Failed to import skill."));
  }
  return { importedId: first };
}

export async function importDiscoveredMcp(
  id: string,
  opts: { workspaceDir: string; homeDir?: string; mcp: McpManager; lang?: UiLang }
): Promise<{ serverId: string; name: string }> {
  const st = opts.mcp.state();
  const { mcp } = collectAll({
    workspaceDir: opts.workspaceDir,
    homeDir: opts.homeDir,
    existingMcpNames: st.servers.map((s) => s.name),
  });
  const hit = mcp.find((m) => m.info.id === id);
  if (!hit) {
    throw new Error(pick(opts.lang, "Konfigurasi MCP eksternal tidak ditemukan.", "External MCP config not found."));
  }
  const rec = opts.mcp.addSync(hit.serverInput);
  void opts.mcp.connect(rec.id).catch(() => undefined);
  return { serverId: rec.id, name: rec.name };
}
