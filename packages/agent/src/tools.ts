import type { AccessMode, ConfirmRemember, FileDiff, ToolResult, UiLang } from "@raffia/shared";
import { SUBAGENT_TOOL } from "@raffia/shared";
import { getSettings } from "./settings.js";
import type { CheckpointRecorder } from "./checkpoints.js";
import { contextMode } from "./access.js";
import { config } from "./config.js";

export { contextMode };
import type { ToolSchema } from "./llm.js";
import { runShell } from "./shell.js";
import { errMsg, pick } from "./i18n.js";
import { readFileTool, searchFilesTool } from "./fs_tools.js";
import { deleteFileTool, editFileTool, moveFileTool, writeFileTool } from "./edit_tools.js";
import { webFetchTool } from "./web_fetch.js";
import { webSearchTool } from "./web_search.js";
import { externalTools } from "./external_tools.js";
import { approveManage, runSkillTool, SKILL_TOOLS_CONCURRENCY_SAFE, skillToolSchemas } from "./skills.js";
import { runScheduleTool, SCHEDULE_TOOLS_CONCURRENCY_SAFE, scheduleToolSchemas, getScheduler } from "./scheduler.js";
import { askToolSchemas, askUserTool, type AskFn } from "./ask.js";
import { memoryToolSchemas, memoryToolsEnabled, runMemoryTool } from "./memory.js";
import { chatPluginManager, PLUGIN_TOOLS_CONCURRENCY_SAFE, pluginToolSchemas, runPluginTool } from "./plugin_tools.js";
import { getMcp } from "./mcp.js";
import { MCP_TOOLS_CONCURRENCY_SAFE, mcpToolSchemas, runMcpTool } from "./mcp_tools.js";
import { SEARCH_CHATS_TOOL, chatSearchEnabled, searchChatsSchema, searchChatsTool } from "./chat_search.js";
import { CONFIG_TOOL_NAMES, configToolConcurrencySafe, configToolSchemas, configToolsEnabled, runConfigTool } from "./config_tools.js";
import { TERMINAL_TOOL, terminalTool, terminalToolSchemas } from "./terminal_tool.js";
import { getTerminals } from "./terminals.js";
import { PC_TOOL, PC_TOOLS_CONCURRENCY_SAFE_ACTIONS, pcTool, pcToolEnabled, pcToolSchemas, pcToolSchemasNow } from "./pc_control.js";
import { runSshTool, sshToolEnabled, sshToolSchemas } from "./ssh_remote.js";

export interface ToolContext {
  /** Workspace access mode of the chat (default workspace-write) */
  mode?: AccessMode;
  /** @deprecated legacy trust toggle: true → workspace-write, false → read-only */
  trusted?: boolean;
  workspaceDir?: string;
  signal?: AbortSignal;
  /** Ask the user to approve a risky step; `reason` is an optional human-readable prompt, `extra.diffs` a file-change preview. */
  confirm?: (
    tool: string,
    action: string,
    args: Record<string, unknown>,
    reason?: string,
    /** onExpire: the card was not answered in time (the promise then resolves false) */
    extra?: {
      diffs?: FileDiff[];
      remember?: ConfirmRemember;
      yesNo?: boolean;
      onExpire?: () => void;
      /** Ask even when "Approve all" is on for this reply (Kendali PC's risky steps: send, delete, pay, Enter…) */
      always?: boolean;
    }
  ) => Promise<boolean>;
  /** The chat this tool call belongs to */
  chat?: { model: string; providerId?: string; folderId?: string | null; conversationId?: string; scheduled?: boolean };
  /** UI language of the user (approval prompts the user reads follow it) */
  lang?: UiLang;
  /** Saves the old state of files the edit tools change, so the turn can be undone ("Restore") */
  checkpoint?: CheckpointRecorder;
  /** Ask the user multiple-choice questions (ask_user); absent when nobody is watching */
  ask?: AskFn;
  /** Id of the agent reply (plugins clean up when it ends) */
  turnId?: string;
  /** #9: SSH target profile id attached to this conversation */
  sshTargetId?: string | null;
}

export const toolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Jalankan perintah shell (shell milik pengguna) di direktori workspace. Mengikuti mode akses chat: Read-only = hanya perintah baca (ls, cat, grep, git status/log/diff, …); Workspace = boleh mengubah file hanya di dalam workspace; Full access = tanpa batas folder. Perintah di luar mode meminta izin pengguna. Perintah destruktif selalu diblokir. Untuk membuat/mengubah file teks, pakai edit_file/write_file (bukan echo/sed/Set-Content).",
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
        "Baca isi file teks di dalam workspace (semua mode akses; Full access: path mana pun). File panjang dipotong per baris — " +
        "lanjutkan dengan start_line/end_line sesuai catatan di akhir hasil. Baca file dulu sebelum mengeditnya.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path relatif terhadap workspace" },
          start_line: { type: "integer", minimum: 1, description: "Baris awal (opsional, mulai dari 1)" },
          end_line: { type: "integer", minimum: 1, description: "Baris akhir (opsional, ikut dibaca)" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Ubah bagian file dengan cari → ganti persis (cara utama mengedit file; lebih aman daripada shell). " +
        "Tiap edit: old_text = teks yang ada di file sekarang, disalin persis termasuk indentasi, cukup panjang agar unik (beberapa baris di sekitarnya); " +
        "new_text = penggantinya. Boleh banyak edit sekaligus untuk satu file (diterapkan berurutan; satu gagal = tidak ada yang ditulis). " +
        "Untuk menghapus teks, isi new_text kosong. replace_all: true mengganti semua kemunculan (mis. ganti nama variabel). " +
        "Perubahan tampil sebagai diff ke pengguna. Mengikuti mode akses (Read-only/di luar workspace = minta izin).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path file (relatif terhadap workspace)" },
          edits: {
            type: "array",
            description: "Daftar edit, diterapkan berurutan",
            items: {
              type: "object",
              properties: {
                old_text: { type: "string", description: "Teks lama yang persis ada di file (unik)" },
                new_text: { type: "string", description: "Teks pengganti" },
                replace_all: { type: "boolean", description: "Ganti semua kemunculan old_text (default false)" },
              },
              required: ["old_text", "new_text"],
            },
          },
        },
        required: ["path", "edits"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description:
        "Buat file baru atau tulis ulang seluruh isi file (folder induk dibuat otomatis). Untuk mengubah sebagian file yang sudah ada, pakai edit_file. " +
        "Isi content dengan isi file LENGKAP (tanpa ``` pembungkus, tanpa singkatan seperti \"... sisa kode ...\"). Mengikuti mode akses.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path file (relatif terhadap workspace)" },
          content: { type: "string", description: "Isi file lengkap" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_file",
      description: "Pindahkan atau ganti nama file/folder (folder tujuan dibuat otomatis). Tidak menimpa tujuan yang sudah ada kecuali overwrite: true. Mengikuti mode akses.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Path asal" },
          to: { type: "string", description: "Path tujuan" },
          overwrite: { type: "boolean", description: "Timpa file tujuan bila sudah ada (default false)" },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Hapus satu file (atau folder kosong). Untuk folder berisi, pakai shell. Mengikuti mode akses.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path file yang dihapus" },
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
const CONCURRENCY_SAFE = new Set(["read_file", "search_files", "web_fetch", "web_search", SEARCH_CHATS_TOOL, ...SKILL_TOOLS_CONCURRENCY_SAFE, ...PLUGIN_TOOLS_CONCURRENCY_SAFE, ...SCHEDULE_TOOLS_CONCURRENCY_SAFE, ...MCP_TOOLS_CONCURRENCY_SAFE]);

export function isConcurrencySafe(name: string, args: Record<string, unknown>): boolean {
  if (CONCURRENCY_SAFE.has(name)) return true;
  if ((CONFIG_TOOL_NAMES as readonly string[]).includes(name)) return configToolConcurrencySafe(name, args);
  // Read-only subagents run together like the other looking tools
  if (name === SUBAGENT_TOOL) return !getSettings().agent.subagentEdits;
  if (name === PC_TOOL) return PC_TOOLS_CONCURRENCY_SAFE_ACTIONS.has(String(args.action ?? ""));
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

export const BUILTIN_TOOL_NAMES = [...toolSchemas, ...askToolSchemas, ...skillToolSchemas, ...pluginToolSchemas, ...memoryToolSchemas, ...scheduleToolSchemas, ...mcpToolSchemas, ...pcToolSchemas, ...terminalToolSchemas, ...sshToolSchemas, ...configToolSchemas, searchChatsSchema].map((t) => t.function.name);

/** Built-in tools, Agent Skills tools, plugin/MCP management tools (when on), plus tools from active plugins and MCP servers. */
export function getToolSchemas(): ToolSchema[] {
  const mcp = getMcp();
  return [
    ...toolSchemas,
    ...askToolSchemas,
    ...skillToolSchemas,
    ...(chatPluginManager() ? pluginToolSchemas : []),
    ...(memoryToolsEnabled() ? memoryToolSchemas : []),
    ...(getScheduler() ? scheduleToolSchemas : []),
    ...(mcp ? mcpToolSchemas : []),
    ...(pcToolEnabled() ? pcToolSchemasNow() : []),
    ...(getTerminals() ? terminalToolSchemas : []),
    ...(sshToolEnabled() ? sshToolSchemas : []),
    ...(configToolsEnabled() ? configToolSchemas : []),
    ...(chatSearchEnabled() ? [searchChatsSchema] : []),
    ...externalTools.schemas(),
    ...(mcp ? mcp.schemas() : []),
  ];
}

/** Names of every tool the model can call right now (for skills' `requires`). */
export function availableToolNames(): string[] {
  return getToolSchemas().map((t) => t.function.name);
}

/** Line number argument (models sometimes send "12") */
function lineArg(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? n : undefined;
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
      return readFileTool(String(args.path ?? ""), ctx, { startLine: lineArg(args.start_line), endLine: lineArg(args.end_line) });
    case "write_file":
      return writeFileTool(args, ctx);
    case "edit_file":
      return editFileTool(args, ctx);
    case "move_file":
      return moveFileTool(args, ctx);
    case "delete_file":
      return deleteFileTool(args, ctx);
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
    case "save_skill":
    case "improve_skill":
      return runSkillTool(name, args, ctx, availableToolNames());
    case "ssh_exec":
      return runSshTool(null, args, ctx, ctx.sshTargetId);
    case "memory":
      return runMemoryTool(args, ctx.lang);
    case "ask_user":
      return askUserTool(args, ctx);
    case "schedule_task":
    case "list_tasks":
    case "cancel_task":
      return runScheduleTool(name, args, ctx, approveManage);
    case "find_plugins":
    case "install_plugin":
    case "set_plugin":
      return runPluginTool(name, args, ctx);
    case PC_TOOL:
      return pcTool(args, ctx);
    case TERMINAL_TOOL:
      return terminalTool(args, ctx);
    case "find_mcp_servers":
    case "add_mcp_server":
    case "set_mcp_server":
      return runMcpTool(name, args, ctx);
    case SEARCH_CHATS_TOOL:
      return searchChatsTool(args, ctx);
    case "manage_provider":
    case "change_setting":
      return runConfigTool(name, args, ctx);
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
          return await ext.run(args, {
            signal: ctx.signal,
            mode,
            trusted: mode !== "read-only",
            confirm: ctx.confirm,
            lang: ctx.lang,
            workspaceDir: ctx.workspaceDir ?? config.workspaceDir,
            ask: ctx.ask,
            turnId: ctx.turnId,
          });
        } catch (e) {
          return { output: pick(ctx.lang, `Plugin tool "${name}" (${ext.owner}) gagal: ${errMsg(e, ctx.lang)}`, `Plugin tool "${name}" (${ext.owner}) failed: ${errMsg(e, ctx.lang)}`) };
        }
      }
      return { output: `Unknown tool: ${name}` };
    }
  }
}
