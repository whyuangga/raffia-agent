import { exec } from "node:child_process";
import { promisify } from "node:util";
import type { ToolResult } from "@rune/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";

const execAsync = promisify(exec);

// Block destructive or system-wide dangerous shell commands.
const DESTRUCTIVE = new RegExp(
  [
    "\\brm\\s+-[a-zA-Z]*r[a-zA-Z]*f?\\s+(\\/|~|\\$HOME)\\b",
    "\\brm\\s+-rf\\b",
    "\\bmkfs\\b",
    "\\bformat\\s+[a-zA-Z]:",
    "\\bdd\\s+if=",
    ":\\(\\)\\s*\\{",
    "\\b(shutdown|reboot|poweroff|halt)\\b",
    "\\bchmod\\s+-R\\s+777\\s+\\/",
    ">\\s*\\/dev\\/sd[a-z]",
    "\\b(curl|wget)\\b[^|]*\\|\\s*(ba)?sh\\b",
  ].join("|"),
  "i"
);

export async function runShell(command: string, ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.trusted) {
    return {
      output:
        "Shell ditolak: workspace belum di-trust. Aktifkan tombol Workspace (shield) di composer.",
    };
  }
  if (!command.trim()) {
    return { output: "Perintah shell kosong." };
  }
  if (DESTRUCTIVE.test(command)) {
    return { output: `Perintah berisiko ditolak oleh guard keamanan: ${command}` };
  }

  const cwd = ctx.workspaceDir ?? config.workspaceDir;
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd,
      timeout: 30_000,
      maxBuffer: 1_048_576,
      signal: ctx.signal,
    });
    const out = (stdout + (stderr ? "\n[stderr]\n" + stderr : "")).trim();
    return { output: out.slice(0, 8000) || "(tidak ada output)" };
  } catch (e: unknown) {
    const err = e as { message?: string; stdout?: string; stderr?: string };
    const extra = [err.stdout, err.stderr].filter(Boolean).join("\n").trim();
    return {
      output: `Error: ${err?.message ?? String(e)}${extra ? "\n" + extra : ""}`.slice(0, 8000),
    };
  }
}
