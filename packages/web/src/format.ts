import type { ChatMessage, ToolActivity } from "@raffia/shared";

// Compact relative time used in the session list: "now", "34m", "4h", "1d", "3w".
export function formatRelative(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

/** Compact token count: 950, 12.4K, 226K, 1.2M. */
export function formatTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  const short = (x: number, unit: string) => `${x < 10 ? Math.round(x * 10) / 10 : Math.round(x)}${unit}`;
  if (v < 1000) return String(v);
  if (v < 999_500) return short(v / 1000, "K");
  return short(v / 1_000_000, "M");
}

export function formatBytes(size?: number): string {
  if (size === undefined) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const TOOL_LABELS: Record<string, string> = {
  shell: "Shell",
  ask_user: "Ask",
  read_file: "Read",
  edit_file: "Edit",
  write_file: "Write",
  move_file: "Move",
  delete_file: "Delete",
  search_files: "Search",
  web_fetch: "Fetch",
  browser: "Browser",
  use_skill: "Skill",
  list_skills: "Skills",
  preview_skills: "PreviewSkills",
  install_skill: "InstallSkill",
  set_skill: "SetSkill",
  save_skill: "SaveSkill",
  find_plugins: "FindPlugins",
  install_plugin: "InstallPlugin",
  set_plugin: "SetPlugin",
  find_mcp_servers: "FindMCP",
  add_mcp_server: "AddMCP",
  set_mcp_server: "SetMCP",
  manage_provider: "Provider",
  change_setting: "Setting",
  search_chats: "SearchChats",
};

/** "mcp__framer__create_page" → { server: "framer", tool: "create_page" } */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1], tool: m[2] } : null;
}

function primaryArg(a: ToolActivity): string {
  const args = a.args ?? {};
  if (a.name === "set_mcp_server" && typeof args.name === "string") {
    return typeof args.action === "string" ? `${args.action} ${args.name}` : args.name;
  }
  if (a.name === "manage_provider" && typeof args.action === "string") {
    const who = [args.provider, args.preset, args.name].find((v) => typeof v === "string" && v.trim());
    return who ? `${args.action} ${who}` : args.action;
  }
  if (a.name === "change_setting" && typeof args.action === "string") {
    if (args.action !== "set" || typeof args.key !== "string") return typeof args.key === "string" ? `${args.action} ${args.key}` : args.action;
    // A secret value (API key) is never shown in the row
    return /apikey/i.test(args.key) ? args.key : `${args.key} = ${typeof args.value === "string" ? args.value : JSON.stringify(args.value)}`;
  }
  if (a.name === "ask_user" && Array.isArray(args.questions)) {
    const qs = args.questions as { question?: unknown }[];
    const first = typeof qs[0]?.question === "string" ? (qs[0].question as string) : "";
    return qs.length > 1 && first ? `${first} (+${qs.length - 1})` : first;
  }
  if (a.name === "move_file" && typeof args.from === "string" && typeof args.to === "string") {
    return `${args.from} → ${args.to}`;
  }
  if (a.name === "add_mcp_server") {
    for (const key of ["catalog_id", "registry_name", "name", "url", "command"]) {
      const v = args[key];
      if (typeof v === "string" && v.trim()) return v;
    }
  }
  const preferred = ["command", "path", "query", "pattern", "url", "action", "source", "spec", "name"];
  for (const key of preferred) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) {
      if (key === "action" && typeof args.url === "string") return `${v} ${args.url}`;
      return v;
    }
  }
  const first = Object.values(args).find((v) => typeof v === "string") as string | undefined;
  return first ?? "";
}

// "Shell(ls -la /home/user)" — mirrors the compact tool-step style of the UI.
export function toolLabel(a: ToolActivity): string {
  const mcp = parseMcpToolName(a.name);
  // MCP tools: "framer·create_page(…)"
  const name = TOOL_LABELS[a.name] ?? (mcp ? `${mcp.server}·${mcp.tool}` : a.name);
  const arg = primaryArg(a).replace(/\s+/g, " ").trim();
  return arg ? `${name}(${arg})` : name;
}

// Rough token estimate (~4 chars per token) for the context-usage ring.
export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += m.content.length;
    for (const a of m.activities ?? []) {
      chars += JSON.stringify(a.args ?? {}).length + (a.output?.length ?? 0);
    }
  }
  return Math.round(chars / 4);
}

/**
 * What the model gets of a chat: after an auto-summary only the summary plus the messages from the marked
 * user message on (`compactedBefore` = summary length). Used by the context ring.
 */
export function contextTokens(messages: ChatMessage[]): number {
  let from = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].compactedBefore !== undefined) {
      from = i;
      break;
    }
  }
  if (from < 0) return estimateTokens(messages);
  return estimateTokens(messages.slice(from)) + Math.round((messages[from].compactedBefore ?? 0) / 4);
}

export function shortModelName(model: string): string {
  if (!model) return "";
  const last = model.includes("/") ? model.split("/").pop()! : model;
  return last;
}

/** Images, PDFs, archives…: NUL bytes or many undecodable characters at the start. */
export function looksBinary(text: string): boolean {
  if (text.includes("\u0000")) return true;
  const sample = text.slice(0, 4000);
  if (!sample) return false;
  let bad = 0;
  for (const ch of sample) if (ch === "\uFFFD") bad++;
  return bad / sample.length > 0.1;
}
