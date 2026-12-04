import type { AccessMode, ToolResult, UiLang } from "@raffia/shared";
import { contextMode } from "./access.js";

export { contextMode };
import type { ToolSchema } from "./llm.js";
import { runShell } from "./shell.js";
import { errMsg, pick } from "./i18n.js";
import { readFileTool, searchFilesTool } from "./fs_tools.js";
import { webFetchTool } from "./web_fetch.js";
import { webSearchTool } from "./web_search.js";
import { externalTools } from "./external_tools.js";
import { approveManage, runSkillTool, SKILL_TOOLS_CONCURRENCY_SAFE, skillToolSchemas } from "./skills.js";
import { runScheduleTool, SCHEDULE_TOOLS_CONCURRENCY_SAFE, scheduleToolSchemas, getScheduler } from "./scheduler.js";
import { memoryToolSchemas, memoryToolsEnabled, runMemoryTool } from "./memory.js";
import { chatPluginManager, PLUGIN_TOOLS_CONCURRENCY_SAFE, pluginToolSchemas, runPluginTool } from "./plugin_tools.js";
import { getMcp } from "./mcp.js";
import { MCP_TOOLS_CONCURRENCY_SAFE, mcpToolSchemas, runMcpTool } from "./mcp_tools.js";

export interface ToolContext {
  /** Workspace access mode of the chat (default workspace-write) */
  mode?: AccessMode;
  /** @deprecated legacy trust toggle: true → workspace-write, false → read-only */
  trusted?: boolean;
  workspaceDir?: string;
  signal?: AbortSignal;
  /** Ask the user to approve a risky step; `reason` is an optional human-readable prompt. */
  confirm?: (tool: string, action: string, args: Record<string, unknown>, reason?: string) => Promise<boolean>;
  /** The chat this tool call belongs to */
  chat?: { model: string; providerId?: string; folderId?: string | null; conversationId?: string; scheduled?: boolean };
  /** UI language of the user (approval prompts the user reads follow it) */
  lang?: UiLang;
}

export const toolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Jalankan perintah shell (shell milik pengguna) di direktori workspace. Mengikuti mode akses chat: Read-only = hanya perintah baca (ls, cat, grep, git status/log/diff, …); Workspace = boleh mengubah file hanya di dalam workspace; Full access = tanpa batas folder. Perintah di luar mode meminta izin pengguna. Perintah destruktif selalu diblokir.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Perintah shell yang akan dijalankan" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Baca isi file teks di dalam direktori workspace (semua mode akses).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path relatif terhadap workspace" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description:
        "Cari nama file dan pola teks (grep sederhana) di dalam workspace (semua mode akses).",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Teks atau substring nama file yang dicari" },
          path: { type: "string", description: "Subdirektori opsional di dalam workspace" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_fetch",
      description:
        "Ambil isi teks bersih dari sebuah URL HTTP/HTTPS (judul + teks utama halaman, JSON/teks apa adanya). Cocok setelah web_search. " +
        "Halaman yang menolak bot, butuh JavaScript, atau berupa PDF otomatis dibaca lewat cadangan Parallel (gratis) bila aktif.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL lengkap (http:// atau https://)" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Cari di web (DuckDuckGo/Parallel/Keenable/Tavily/Exa/Brave/SearXNG sesuai pengaturan) → daftar judul, URL, dan cuplikan. " +
        "Pakai untuk info terbaru, berita, harga, dokumentasi, atau saat kamu tidak tahu URL-nya; lalu baca halamannya dengan web_fetch.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Kata kunci pencarian" },
          max_results: { type: "integer", minimum: 1, maximum: 20, description: "Jumlah hasil (default dari pengaturan)" },
          time_range: { type: "string", enum: ["day", "week", "month", "year"], description: "Batasi ke hasil terbaru" },
          region: { type: "string", description: 'Wilayah-bahasa, mis. "id-id", "us-en", "wt-wt" (global)' },
        },
        required: ["query"],
      },
    },
  },
];

/** Built-in tools that only read, so several calls may run at the same time. */
const CONCURRENCY_SAFE = new Set(["read_file", "search_files", "web_fetch", "web_search", ...SKILL_TOOLS_CONCURRENCY_SAFE, ...PLUGIN_TOOLS_CONCURRENCY_SAFE, ...SCHEDULE_TOOLS_CONCURRENCY_SAFE, ...MCP_TOOLS_CONCURRENCY_SAFE]);

export function isConcurrencySafe(name: string, args: Record<string, unknown>): boolean {
  if (CONCURRENCY_SAFE.has(name)) return true;
  const mcp = getMcp();
  if (mcp?.has(name)) return mcp.isConcurrencySafe(name);
  const ext = externalTools.get(name);
  if (!ext?.isConcurrencySafe) return false;
  try {
    return ext.isConcurrencySafe(args) === true;
  } catch {
    return false;
  }
}

export const BUILTIN_TOOL_NAMES = [...toolSchemas, ...skillToolSchemas, ...pluginToolSchemas, ...memoryToolSchemas, ...scheduleToolSchemas, ...mcpToolSchemas].map((t) => t.function.name);

/** Built-in tools, Agent Skills tools, plugin/MCP management tools (when on), plus tools from active plugins and MCP servers. */
export function getToolSchemas(): ToolSchema[] {
  const mcp = getMcp();
  return [
    ...toolSchemas,
    ...skillToolSchemas,
    ...(chatPluginManager() ? pluginToolSchemas : []),
    ...(memoryToolsEnabled() ? memoryToolSchemas : []),
    ...(getScheduler() ? scheduleToolSchemas : []),
    ...(mcp ? mcpToolSchemas : []),
    ...externalTools.schemas(),
    ...(mcp ? mcp.schemas() : []),
  ];
}

/** Names of every tool the model can call right now (for skills' `requires`). */
export function availableToolNames(): string[] {
  return getToolSchemas().map((t) => t.function.name);
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  switch (name) {
    case "shell":
      return runShell(String(args.command ?? ""), ctx);
    case "read_file":
      return readFileTool(String(args.path ?? ""), ctx);
    case "search_files":
      return searchFilesTool(String(args.pattern ?? ""), String(args.path ?? ""), ctx);
    case "web_fetch":
      return webFetchTool(String(args.url ?? ""), ctx);
    case "web_search":
      return webSearchTool(args, ctx);
    case "use_skill":
    case "list_skills":
    case "preview_skills":
    case "install_skill":
    case "set_skill":
      return runSkillTool(name, args, ctx, availableToolNames());
    case "memory":
      return runMemoryTool(args, ctx.lang);
    case "schedule_task":
    case "list_tasks":
    case "cancel_task":
      return runScheduleTool(name, args, ctx, approveManage);
    case "find_plugins":
    case "install_plugin":
    case "set_plugin":
      return runPluginTool(name, args, ctx);
    case "find_mcp_servers":
    case "add_mcp_server":
    case "set_mcp_server":
      return runMcpTool(name, args, ctx);
    default: {
      const mcp = getMcp();
      if (mcp?.has(name)) {
        const mode = contextMode(ctx);
        return mcp.call(name, args, { mode, signal: ctx.signal, lang: ctx.lang, confirm: ctx.confirm });
      }
      const ext = externalTools.get(name);
      if (ext) {
        try {
          const mode = contextMode(ctx);
          return await ext.run(args, { signal: ctx.signal, mode, trusted: mode !== "read-only", confirm: ctx.confirm, lang: ctx.lang });
        } catch (e) {
          return { output: pick(ctx.lang, `Plugin tool "${name}" (${ext.owner}) gagal: ${errMsg(e, ctx.lang)}`, `Plugin tool "${name}" (${ext.owner}) failed: ${errMsg(e, ctx.lang)}`) };
        }
      }
      return { output: `Unknown tool: ${name}` };
    }
  }
}
