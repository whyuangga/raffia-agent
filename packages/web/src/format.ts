import type { ChatMessage, ToolActivity } from "@rune/shared";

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

export function formatBytes(size?: number): string {
  if (size === undefined) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const TOOL_LABELS: Record<string, string> = {
  shell: "Shell",
  read_file: "Read",
  search_files: "Search",
  web_fetch: "Fetch",
  browser: "Browser",
  use_skill: "Skill",
  list_skills: "Skills",
  preview_skills: "PreviewSkills",
  install_skill: "InstallSkill",
  set_skill: "SetSkill",
  find_plugins: "FindPlugins",
  install_plugin: "InstallPlugin",
  set_plugin: "SetPlugin",
};

function primaryArg(a: ToolActivity): string {
  const args = a.args ?? {};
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
  const name = TOOL_LABELS[a.name] ?? a.name;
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

export function shortModelName(model: string): string {
  if (!model) return "";
  const last = model.includes("/") ? model.split("/").pop()! : model;
  return last;
}
