import type { ChildProcess } from "node:child_process";
import type { ToolResult } from "@rune/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";
import { checkShellCommand, contextMode, MODE_LABEL } from "./access.js";
import { getSettings } from "./settings.js";
import { killTree, resolveShell, spawnInShell } from "./shells.js";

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
    // Windows / PowerShell / cmd
    "\\b(Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|Stop-Computer|Restart-Computer)\\b",
    "\\b(diskpart|bcdedit)\\b",
    "\\bcipher\\s+\\/w\\b",
    "\\breg(\\.exe)?\\s+delete\\s+HK(LM|EY_LOCAL_MACHINE|CR|EY_CLASSES_ROOT)\\b",
    // download | iex, iex (iwr …), iex (New-Object Net.WebClient).DownloadString(…)
    "\\b(iwr|irm|curl|wget|Invoke-WebRequest|Invoke-RestMethod)\\b[^|]*\\|\\s*(iex|Invoke-Expression)\\b",
    "\\b(iex|Invoke-Expression)\\b\\s*\\(?\\s*\\(?\\s*(iwr|irm|Invoke-WebRequest|Invoke-RestMethod|New-Object\\s+(System\\.)?Net\\.WebClient)\\b",
    // deleting a drive root, Windows dir or the user profile recursively
    "\\b(Remove-Item|ri|rm|del|erase|rd|rmdir)\\b[^|;&]*\\s['\"]?[a-zA-Z]:\\\\?\\*?['\"]?(\\s|$)",
    "\\b(Remove-Item|ri|rm|del|erase|rd|rmdir)\\b[^|;&]*\\s['\"]?(\\$env:(USERPROFILE|SystemRoot|windir|ProgramFiles|HOMEDRIVE)|%(USERPROFILE|SystemRoot|windir|ProgramFiles|HOMEDRIVE)%|\\$HOME|~|[a-zA-Z]:\\\\(Windows|Users|Program Files))\\\\?\\*?['\"]?(\\s|$)",
  ].join("|"),
  "i"
);

/** User-added patterns: regex when valid, else case-insensitive plain text. */
export function matchesExtraBlock(command: string, patterns: string[]): string | null {
  for (const p of patterns) {
    try {
      if (new RegExp(p, "i").test(command)) return p;
    } catch {
      if (command.toLowerCase().includes(p.toLowerCase())) return p;
    }
  }
  return null;
}

/** Keep the beginning and the end (errors usually sit at the end of a log). */
export function headTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n…[${text.length - max} karakter di tengah dipotong]…\n\n${text.slice(-tail)}`;
}

/** Collects a stream, keeping only head + tail once it grows large. */
class Capture {
  private head = "";
  private tail = "";
  private dropped = 0;
  constructor(private readonly limit: number) {}
  push(chunk: string) {
    if (this.head.length < this.limit) {
      const room = this.limit - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (!chunk) return;
    this.tail += chunk;
    if (this.tail.length > this.limit) {
      this.dropped += this.tail.length - this.limit;
      this.tail = this.tail.slice(-this.limit);
    }
  }
  toString() {
    return this.dropped ? `${this.head}\n…[${this.dropped} karakter dibuang]…\n${this.tail}` : this.head + this.tail;
  }
}

export async function runShell(command: string, ctx: ToolContext): Promise<ToolResult> {
  const s = getSettings().shell;
  const mode = contextMode(ctx);
  if (!command.trim()) {
    return { output: "Perintah shell kosong." };
  }
  if (DESTRUCTIVE.test(command)) {
    return { output: `Perintah berisiko ditolak oleh guard keamanan: ${command}` };
  }
  const extra = matchesExtraBlock(command, s.blockedPatterns);
  if (extra) {
    return { output: `Perintah ditolak: cocok dengan pola terblokir "${extra}" (Settings → Plugins → Shell).` };
  }
  const cwd = ctx.workspaceDir ?? config.workspaceDir;

  // Access mode policy (Rune's own rules, no OS sandbox): outside the mode → one-time approval.
  const sh = resolveShell(s);
  const policy = checkShellCommand(command, mode, cwd, { dialect: sh.dialect });
  let approved = false;
  if (!policy.ok) {
    const label = MODE_LABEL[mode];
    if (!ctx.confirm) {
      return {
        output:
          `Perintah ditolak oleh mode ${label}: ${policy.reason}. ` +
          (mode === "read-only"
            ? "Minta pengguna mengganti mode akses ke Workspace (atau Full access) bila perubahan memang diperlukan."
            : "Minta pengguna mengganti mode akses ke Full access bila memang perlu."),
      };
    }
    const ok = await ctx.confirm(
      "shell",
      "run",
      { command, mode },
      `Mode ${label}: ${policy.reason}. Izinkan sekali untuk perintah ini?\n${command.slice(0, 300)}`
    );
    if (!ok) return { output: `Perintah ditolak pengguna (di luar mode ${label}: ${policy.reason}): ${command}` };
    approved = true;
  }
  if (s.confirmEach && ctx.confirm && !approved) {
    const ok = await ctx.confirm("shell", "run", { command }, `Izinkan agent menjalankan perintah: ${command.slice(0, 300)}`);
    if (!ok) return { output: `Perintah shell ditolak oleh pengguna: ${command}` };
  }

  const cap = Math.max(s.maxOutputChars * 2, 20_000);
  const out = new Capture(cap);
  const err = new Capture(cap);
  const started = Date.now();

  return new Promise<ToolResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    const isWin = process.platform === "win32";
    let child: ChildProcess;
    try {
      child = spawnInShell(sh, command, {
        cwd,
        detached: !isWin, // own process group so the whole tree can be killed
        windowsHide: true,
        env: process.env,
      });
    } catch (e) {
      resolve({ output: `Error: ${(e as Error).message}` });
      return;
    }
    const kill = () => {
      killTree(child, "SIGTERM");
      if (!isWin) setTimeout(() => killTree(child, "SIGKILL"), 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, s.timeoutMs);
    const onAbort = () => kill();
    ctx.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.setEncoding("utf8").on("data", (d: string) => out.push(d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => err.push(d));

    const finish = (code: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onAbort);
      const stdout = out.toString().trimEnd();
      const stderr = err.toString().trimEnd();
      let text = stdout + (stderr ? `${stdout ? "\n" : ""}[stderr]\n${stderr}` : "");
      text = headTail(text.trim(), s.maxOutputChars);
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        const msg = missing ? `shell ${sh.label} tidak ditemukan (${sh.path}). Ganti di Settings → Plugins → Shell.` : error.message;
        text = `Error: ${msg}${text ? `\n${text}` : ""}`;
      }
      else if (timedOut) text = `${text}\n[dihentikan: melewati batas waktu ${Math.round(s.timeoutMs / 1000)} detik]`.trim();
      else if (ctx.signal?.aborted) text = `${text}\n[dibatalkan]`.trim();
      else if (code !== 0) text = `${text}\n[exit ${code} · ${secs}s]`.trim();
      resolve({ output: text || "(tidak ada output)" });
    };
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}
