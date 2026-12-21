import type { ChildProcess } from "node:child_process";
import { childEnv } from "./child_env.js";
import type { ToolResult, UiLang } from "@raffia/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";
import { checkShellCommand, contextMode, MODE_LABEL } from "./access.js";
import { getSettings } from "./settings.js";
import { localize, pick } from "./i18n.js";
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
export function headTail(text: string, max: number, lang?: UiLang): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  const note = pick(lang, `${text.length - max} karakter di tengah dipotong`, `${text.length - max} characters cut from the middle`);
  return `${text.slice(0, head)}\n\n…[${note}]…\n\n${text.slice(-tail)}`;
}

/** Collects a stream, keeping only head + tail once it grows large. */
class Capture {
  private head = "";
  private tail = "";
  private dropped = 0;
  constructor(
    private readonly limit: number,
    private readonly lang?: UiLang
  ) {}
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
    if (!this.dropped) return this.head + this.tail;
    return `${this.head}\n…[${pick(this.lang, `${this.dropped} karakter dibuang`, `${this.dropped} characters dropped`)}]…\n${this.tail}`;
  }
}

export type GateResult = { ok: true; sh: ReturnType<typeof resolveShell>; cwd: string } | { ok: false; output: string };

/**
 * The checks every command the AI runs goes through (the shell tool, and commands typed into the built-in
 * terminal): the destructive-command guard, the user's blocked patterns, the access mode (outside it = a
 * one-time approval), and "ask before each command" (Settings → Shell).
 */
export async function gateCommand(command: string, ctx: ToolContext, opts: { tool?: string; cwd?: string } = {}): Promise<GateResult> {
  const s = getSettings().shell;
  const mode = contextMode(ctx);
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  if (!command.trim()) {
    return { ok: false, output: L("Perintah shell kosong.", "Empty shell command.") };
  }
  if (DESTRUCTIVE.test(command)) {
    return { ok: false, output: L(`Perintah berisiko ditolak oleh guard keamanan: ${command}`, `Risky command refused by the safety guard: ${command}`) };
  }
  const extra = matchesExtraBlock(command, s.blockedPatterns);
  if (extra) {
    return { ok: false, output: L(`Perintah ditolak: cocok dengan pola terblokir "${extra}" (Settings → Plugins → Shell).`, `Command refused: it matches the blocked pattern "${extra}" (Settings → Plugins → Shell).`) };
  }
  const cwd = opts.cwd ?? ctx.workspaceDir ?? config.workspaceDir;

  // Access mode policy (Raffia's own rules, no OS sandbox): outside the mode → one-time approval.
  const sh = resolveShell(s);
  const policy = checkShellCommand(command, mode, cwd, { dialect: sh.dialect });
  let approved = false;
  if (!policy.ok) {
    const label = MODE_LABEL[mode];
    const reasonText = localize(policy.reason ?? "", ctx.lang ?? "id");
    if (!ctx.confirm) {
      return {
        ok: false,
        output:
          L(`Perintah ditolak oleh mode ${label}: ${policy.reason}. `, `Command refused by ${label} mode: ${reasonText}. `) +
          (mode === "read-only"
            ? L(
                "Minta pengguna mengganti mode akses ke Workspace (atau Full access) bila perubahan memang diperlukan.",
                "Ask the user to switch the access mode to Workspace (or Full access) if the change is really needed."
              )
            : L("Minta pengguna mengganti mode akses ke Full access bila memang perlu.", "Ask the user to switch the access mode to Full access if really needed.")),
      };
    }
    const ok = await ctx.confirm(
      opts.tool ?? "shell",
      "run",
      { command, mode },
      `Mode ${label}: ${policy.reason}. Izinkan sekali untuk perintah ini?\n${command.slice(0, 300)}`
    );
    if (!ok) return { ok: false, output: L(`Perintah ditolak pengguna (di luar mode ${label}: ${policy.reason}): ${command}`, `Command refused by the user (outside ${label} mode: ${reasonText}): ${command}`) };
    approved = true;
  }
  if (s.confirmEach && ctx.confirm && !approved) {
    const ok = await ctx.confirm(opts.tool ?? "shell", "run", { command }, `Izinkan agent menjalankan perintah: ${command.slice(0, 300)}`);
    if (!ok) return { ok: false, output: L(`Perintah shell ditolak oleh pengguna: ${command}`, `Shell command refused by the user: ${command}`) };
  }

  return { ok: true, sh, cwd };
}

export async function runShell(command: string, ctx: ToolContext): Promise<ToolResult> {
  const s = getSettings().shell;
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  const gate = await gateCommand(command, ctx);
  if (!gate.ok) return { output: gate.output };
  const { sh, cwd } = gate;

  const cap = Math.max(s.maxOutputChars * 2, 20_000);
  const out = new Capture(cap, ctx.lang);
  const err = new Capture(cap, ctx.lang);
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
        env: childEnv(process.env, config.port),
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
      text = headTail(text.trim(), s.maxOutputChars, ctx.lang);
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        const msg = missing
          ? L(`shell ${sh.label} tidak ditemukan (${sh.path}). Ganti di Settings → Plugins → Shell.`, `shell ${sh.label} not found (${sh.path}). Change it in Settings → Plugins → Shell.`)
          : error.message;
        text = `Error: ${msg}${text ? `\n${text}` : ""}`;
      }
      else if (timedOut)
        text = `${text}\n${L(`[dihentikan: melewati batas waktu ${Math.round(s.timeoutMs / 1000)} detik]`, `[stopped: exceeded the ${Math.round(s.timeoutMs / 1000)} s time limit]`)}`.trim();
      else if (ctx.signal?.aborted) text = `${text}\n${L("[dibatalkan]", "[cancelled]")}`.trim();
      else if (code !== 0) text = `${text}\n[exit ${code} · ${secs}s]`.trim();
      resolve({ output: text || L("(tidak ada output)", "(no output)") });
    };
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}
