import type { ToolResult } from "@rune/shared";
import type { ToolSchema } from "./llm.js";
import { runShell } from "./shell.js";
import { readFileTool, searchFilesTool } from "./fs_tools.js";
import { webFetchTool } from "./web_fetch.js";
import { externalTools } from "./external_tools.js";

export interface ToolContext {
  trusted: boolean;
  workspaceDir?: string;
  signal?: AbortSignal;
  /** Ask the user to approve a risky step; `reason` is an optional human-readable prompt. */
  confirm?: (tool: string, action: string, args: Record<string, unknown>, reason?: string) => Promise<boolean>;
}

export const toolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Jalankan perintah shell di direktori workspace. Membutuhkan toggle Workspace terpercaya (trust) aktif. Perintah destruktif diblokir.",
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
        "Baca isi file teks di dalam direktori workspace. Membutuhkan toggle Workspace terpercaya.",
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
        "Cari nama file dan pola teks (grep sederhana) di dalam workspace. Membutuhkan toggle Workspace terpercaya.",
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
      description: "Ambil isi teks bersih dari sebuah URL HTTP/HTTPS.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL lengkap (http:// atau https://)" },
        },
        required: ["url"],
      },
    },
  },
];

export const BUILTIN_TOOL_NAMES = toolSchemas.map((t) => t.function.name);

/** Built-in tools plus any tools registered by active plugins. */
export function getToolSchemas(): ToolSchema[] {
  return [...toolSchemas, ...externalTools.schemas()];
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
    default: {
      const ext = externalTools.get(name);
      if (ext) {
        try {
          return await ext.run(args, { signal: ctx.signal, trusted: ctx.trusted, confirm: ctx.confirm });
        } catch (e) {
          return { output: `Plugin tool "${name}" (${ext.owner}) gagal: ${(e as Error)?.message ?? String(e)}` };
        }
      }
      return { output: `Unknown tool: ${name}` };
    }
  }
}
