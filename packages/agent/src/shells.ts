import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { ShellChoice, ShellDialect, ShellOptionInfo, ShellSettings, ShellsInfo, ShellTestResult } from "@raffia/shared";

/**
 * Shell templates (Settings → Shell) — detection on the machine Raffia's server runs on, "auto" resolution,
 * and how each shell is launched. Commands always run in the user's own shell; nothing is sandboxed.
 */

export interface ShellEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (p: string) => boolean;
}

const realExists = (p: string) => {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
};
/** The machine Raffia runs on (tests pass their own ShellEnv). */
const realEnv: ShellEnv = { platform: process.platform, env: process.env, exists: realExists };

interface Template {
  id: ShellChoice;
  label: string;
  hint: string;
  dialect: ShellDialect | null;
  /** Platforms where the option is offered (pwsh is cross-platform) */
  platforms: "win" | "unix" | "all";
  /** Executable names searched in PATH, then well-known absolute locations */
  names: (e: ShellEnv) => string[];
  known: (e: ShellEnv) => string[];
}

const winDir = (e: ShellEnv) => e.env.SystemRoot || e.env.windir || "C:\\Windows";
const progFiles = (e: ShellEnv) => [e.env.ProgramFiles, e.env.ProgramW6432, "C:\\Program Files"].filter(Boolean) as string[];

const TEMPLATES: Template[] = [
  {
    id: "auto",
    label: "Auto",
    hint: "Pilih shell terbaik yang ada di mesin ini",
    dialect: null,
    platforms: "all",
    names: () => [],
    known: () => [],
  },
  {
    id: "pwsh",
    label: "PowerShell 7",
    hint: "pwsh — PowerShell modern (lintas platform)",
    dialect: "powershell",
    platforms: "all",
    names: () => ["pwsh"],
    known: (e) =>
      e.platform === "win32"
        ? progFiles(e).flatMap((p) => [`${p}\\PowerShell\\7\\pwsh.exe`, `${p}\\PowerShell\\7-preview\\pwsh.exe`])
        : ["/usr/local/bin/pwsh", "/opt/homebrew/bin/pwsh", "/usr/bin/pwsh", "/opt/microsoft/powershell/7/pwsh"],
  },
  {
    id: "powershell",
    label: "Windows PowerShell",
    hint: "powershell.exe 5.1 — bawaan Windows",
    dialect: "powershell",
    platforms: "win",
    names: () => ["powershell"],
    known: (e) => [`${winDir(e)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`],
  },
  {
    id: "cmd",
    label: "Command Prompt",
    hint: "cmd.exe — klasik Windows",
    dialect: "cmd",
    platforms: "win",
    names: () => ["cmd"],
    known: (e) => [e.env.ComSpec || "", `${winDir(e)}\\System32\\cmd.exe`].filter(Boolean),
  },
  {
    id: "git-bash",
    label: "Git Bash",
    hint: "bash dari Git for Windows — sintaks Linux di Windows",
    dialect: "posix",
    platforms: "win",
    names: () => [],
    known: (e) =>
      [
        ...progFiles(e).map((p) => `${p}\\Git\\bin\\bash.exe`),
        e.env["ProgramFiles(x86)"] ? `${e.env["ProgramFiles(x86)"]}\\Git\\bin\\bash.exe` : "",
        e.env.LOCALAPPDATA ? `${e.env.LOCALAPPDATA}\\Programs\\Git\\bin\\bash.exe` : "",
      ].filter(Boolean),
  },
  {
    id: "bash",
    label: "Bash",
    hint: "bash",
    dialect: "posix",
    platforms: "unix",
    names: () => ["bash"],
    known: () => ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash", "/usr/local/bin/bash"],
  },
  {
    id: "zsh",
    label: "Zsh",
    hint: "zsh — bawaan macOS",
    dialect: "posix",
    platforms: "unix",
    names: () => ["zsh"],
    known: () => ["/bin/zsh", "/usr/bin/zsh", "/opt/homebrew/bin/zsh"],
  },
  {
    id: "sh",
    label: "sh",
    hint: "POSIX sh — paling minimal",
    dialect: "posix",
    platforms: "unix",
    names: () => ["sh"],
    known: () => ["/bin/sh", "/usr/bin/sh"],
  },
  {
    id: "system",
    label: "Bawaan sistem",
    hint: "Default Node.js: cmd.exe di Windows, /bin/sh di macOS/Linux",
    dialect: null,
    platforms: "all",
    names: () => [],
    known: () => [],
  },
  {
    id: "custom",
    label: "Custom",
    hint: "Path executable sendiri",
    dialect: null,
    platforms: "all",
    names: () => [],
    known: () => [],
  },
];

const isWin = (e: ShellEnv) => e.platform === "win32";

/** Look up an executable name in PATH (with PATHEXT on Windows). */
export function which(name: string, e: ShellEnv = realEnv): string | null {
  const p = isWin(e) ? path.win32 : path.posix;
  const dirs = (e.env.PATH || e.env.Path || "").split(isWin(e) ? ";" : ":").filter(Boolean);
  const exts = isWin(e) ? (e.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").map((x) => x.toLowerCase()) : [""];
  for (const d of dirs) {
    for (const ext of exts) {
      const full = p.join(d, name + ext);
      // On Windows, System32\bash.exe is the WSL launcher, not a usable shell — skip it.
      if (isWin(e) && name === "bash" && /\\system32\\/i.test(full)) continue;
      if (e.exists(full)) return full;
    }
  }
  return null;
}

function locate(t: Template, e: ShellEnv): string | null {
  for (const n of t.names(e)) {
    const hit = which(n, e);
    if (hit) return hit;
  }
  for (const k of t.known(e)) if (e.exists(k)) return k;
  return null;
}

export function dialectOf(executable: string): ShellDialect {
  const base = executable.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, "");
  if (base === "pwsh" || base === "powershell" || base.startsWith("pwsh-")) return "powershell";
  if (base === "cmd") return "cmd";
  return "posix";
}

const systemDefault = (e: ShellEnv) =>
  isWin(e) ? e.env.ComSpec || `${winDir(e)}\\System32\\cmd.exe` : "/bin/sh";

let cache: { at: number; key: string; options: ShellOptionInfo[] } | null = null;

/** Shell options for this machine, with resolved paths. Cached for 60s (detection touches the disk). */
export function detectShells(e: ShellEnv = realEnv, opts: { noCache?: boolean } = {}): ShellOptionInfo[] {
  const key = `${e.platform}|${e.env.PATH ?? e.env.Path ?? ""}`;
  const cacheable = e === realEnv && !opts.noCache;
  if (cacheable && cache && cache.key === key && Date.now() - cache.at < 60_000) {
    return cache.options;
  }
  const options = TEMPLATES.filter((t) => t.platforms === "all" || (t.platforms === "win") === isWin(e)).map((t) => {
    let p: string | null = null;
    if (t.id === "system") p = systemDefault(e);
    else if (t.id !== "auto" && t.id !== "custom") p = locate(t, e);
    return {
      id: t.id,
      label: t.label,
      hint: t.hint,
      dialect: t.id === "system" ? (isWin(e) ? "cmd" : "posix") : t.dialect,
      path: p,
      available: t.id === "auto" || t.id === "custom" || t.id === "system" || p !== null,
    } satisfies ShellOptionInfo;
  });
  if (cacheable) cache = { at: Date.now(), key, options };
  return options;
}

/** Forget detected shells (after the user installs one, or when Settings asks for a re-scan). */
export function clearShellCache() {
  cache = null;
}

export interface ResolvedShell {
  id: ShellChoice;
  label: string;
  path: string;
  dialect: ShellDialect;
  /** Set when the chosen shell was not found and another one is used */
  fallback?: string;
}

function resolveAuto(options: ShellOptionInfo[], e: ShellEnv): ResolvedShell {
  const by = (id: ShellChoice) => options.find((o) => o.id === id && o.available && o.path);
  const order: ShellChoice[] = isWin(e) ? ["pwsh", "powershell", "cmd"] : [];
  if (!isWin(e)) {
    // Respect the user's login shell when it is a POSIX one Raffia understands.
    const login = (e.env.SHELL || "").trim();
    const base = login.replace(/^.*\//, "");
    if (login && ["bash", "zsh", "sh"].includes(base) && e.exists(login)) {
      const t = options.find((o) => o.id === base)!;
      return { id: base as ShellChoice, label: t?.label ?? base, path: login, dialect: "posix" };
    }
    order.push("bash", "zsh", "sh");
  }
  for (const id of order) {
    const o = by(id);
    if (o) return { id: o.id, label: o.label, path: o.path!, dialect: o.dialect! };
  }
  const sys = systemDefault(e);
  return { id: "system", label: "Bawaan sistem", path: sys, dialect: dialectOf(sys) };
}

/** Which executable runs commands for these settings. */
export function resolveShell(s: Pick<ShellSettings, "shell" | "shellPath">, e: ShellEnv = realEnv): ResolvedShell {
  const options = detectShells(e);
  const choice = s.shell ?? (s.shellPath ? "custom" : "auto");
  if (choice === "custom") {
    const p = (s.shellPath || "").trim();
    if (p) return { id: "custom", label: p.replace(/^.*[\\/]/, ""), path: p, dialect: dialectOf(p) };
    const a = resolveAuto(options, e);
    return { ...a, fallback: "Custom tanpa path — memakai Auto" };
  }
  if (choice === "auto") return resolveAuto(options, e);
  const o = options.find((x) => x.id === choice);
  if (o?.available && o.path) return { id: o.id, label: o.label, path: o.path, dialect: o.dialect! };
  const a = resolveAuto(options, e);
  return { ...a, fallback: `${o?.label ?? choice} tidak ditemukan — memakai ${a.label}` };
}

export function shellsInfo(s: ShellSettings, e: ShellEnv = realEnv): ShellsInfo {
  const options = detectShells(e);
  const auto = resolveAuto(options, e);
  return {
    platform: e.platform,
    options,
    auto: { id: auto.id, label: auto.label, path: auto.path, dialect: auto.dialect },
    active: resolveShell(s, e),
  };
}

/** Prefix for PowerShell: no progress bars, UTF-8 output (so Node decodes it correctly). */
const PS_PRELUDE =
  "$ProgressPreference='SilentlyContinue';try{[Console]::OutputEncoding=[System.Text.Encoding]::UTF8}catch{};";

/** argv for a command in a given shell (exposed for tests). */
export function shellInvocation(sh: ResolvedShell, command: string): { file: string; args: string[]; options: SpawnOptions } {
  if (sh.dialect === "powershell") {
    // -EncodedCommand (UTF-16LE base64) sidesteps every quoting problem of the Windows command line.
    const encoded = Buffer.from(PS_PRELUDE + command, "utf16le").toString("base64");
    return { file: sh.path, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], options: {} };
  }
  if (sh.dialect === "cmd") {
    // Node builds `cmd /d /s /c "<command>"` with verbatim arguments for a cmd shell.
    return { file: command, args: [], options: { shell: sh.path } };
  }
  return { file: sh.path, args: ["-c", command], options: {} };
}

export function spawnInShell(sh: ResolvedShell, command: string, options: SpawnOptions): ChildProcess {
  const inv = shellInvocation(sh, command);
  return track(spawn(inv.file, inv.args, { ...options, ...inv.options }));
}

// Commands still running when the agent stops (closed, or the app crashed — see lifeline.ts) are stopped with
// everything they started, so nothing keeps running (or holding a port) without Raffia.
const running = new Set<ChildProcess>();
let hooked = false;

function track(child: ChildProcess): ChildProcess {
  running.add(child);
  const done = () => running.delete(child);
  child.once("exit", done);
  child.once("error", done);
  if (!hooked) {
    hooked = true;
    process.once("exit", stopAllShellsSync);
  }
  return child;
}

/** Shell commands still running (tests). */
export function runningShellCount(): number {
  return running.size;
}

/** Stop every running shell command and its process tree, synchronously (safe inside an "exit" hook). */
export function stopAllShellsSync(): void {
  for (const child of running) {
    if (!child.pid || child.exitCode !== null) continue;
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5_000 });
      else process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  running.clear();
}

/** Kill a shell and everything it started. */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  try {
    if (process.platform === "win32") {
      if (child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
      } else child.kill();
    } else if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* already gone */
  }
}

/** One line for the system prompt so the model writes the right syntax. */
export function shellPrompt(sh: ResolvedShell, platform: NodeJS.Platform = process.platform): string {
  const os = platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : "Linux";
  if (sh.dialect === "powershell") {
    return `Shell: ${sh.label} on ${os} — write PowerShell syntax (Get-ChildItem, Get-Content, Select-String, $env:VAR, ';' between commands).`;
  }
  if (sh.dialect === "cmd") {
    return `Shell: cmd.exe on ${os} — write cmd syntax (dir, type, findstr, %VAR%, '&&' between commands).`;
  }
  return `Shell: ${sh.label} (${sh.path}) on ${os} — POSIX shell syntax.`;
}

const VERSION_PROBE: Record<ShellDialect, string> = {
  powershell: '"PowerShell $($PSVersionTable.PSEdition) $($PSVersionTable.PSVersion)"',
  cmd: "ver",
  posix: `printf '%s %s\\n' "$0" "\${BASH_VERSION:-\${ZSH_VERSION:-}}"`,
};

/** Run a harmless version command in the chosen shell (Settings → Shell → "Tes shell"). */
export function testShell(s: Pick<ShellSettings, "shell" | "shellPath">, cwd: string, timeoutMs = 10_000): Promise<ShellTestResult> {
  const sh = resolveShell(s);
  const started = Date.now();
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (ok: boolean, text: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const prefix = sh.fallback ? `${sh.fallback}\n` : "";
      resolve({ ok, label: sh.label, path: sh.path, output: (prefix + text).trim().slice(0, 2000), ms: Date.now() - started });
    };
    let child: ChildProcess;
    try {
      child = spawnInShell(sh, VERSION_PROBE[sh.dialect], { cwd, windowsHide: true, env: process.env });
    } catch (e) {
      finish(false, (e as Error).message);
      return;
    }
    timer = setTimeout(() => {
      killTree(child, "SIGKILL");
      finish(false, `${out}\n[tidak merespons dalam ${timeoutMs / 1000} detik]`);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.on("error", (e) => {
      const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
      finish(false, missing ? `Tidak ditemukan: ${sh.path}` : e.message);
    });
    // A missing shell that fell back to another one is reported as a failure of the chosen shell.
    child.on("close", (code) => finish(code === 0 && !sh.fallback, out || `(exit ${code})`));
  });
}
