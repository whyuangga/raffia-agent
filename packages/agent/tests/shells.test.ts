import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectShells, dialectOf, resolveShell, shellInvocation, shellPrompt, shellsInfo, testShell, type ShellEnv } from "../src/shells.js";
import { normalizeShell, resetSettings, updateSettings } from "../src/settings.js";
import { checkShellCommand } from "../src/access.js";
import { runShell } from "../src/shell.js";

const winEnv = (files: string[], extra: Record<string, string> = {}): ShellEnv => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    platform: "win32",
    env: {
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      ProgramFiles: "C:\\Program Files",
      PATH: "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Program Files\\PowerShell\\7",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      ...extra,
    },
    exists: (p) => set.has(p.toLowerCase()),
  };
};
const CMD = "C:\\Windows\\System32\\cmd.exe";
const PS5 = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const GITBASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const WSL_BASH = "C:\\Windows\\System32\\bash.exe";

const unixEnv = (files: string[], shell = "", platform: NodeJS.Platform = "darwin"): ShellEnv => ({
  platform,
  env: { PATH: "/usr/local/bin:/usr/bin:/bin", SHELL: shell },
  exists: (p) => files.includes(p),
});

describe("shell templates", () => {
  it("detects Windows shells and orders auto as pwsh → Windows PowerShell → cmd", () => {
    const all = winEnv([CMD, PS5, PWSH, GITBASH, WSL_BASH]);
    const opts = detectShells(all);
    expect(opts.map((o) => o.id)).toEqual(["auto", "pwsh", "powershell", "cmd", "git-bash", "system", "custom"]);
    expect(opts.find((o) => o.id === "git-bash")?.path).toBe(GITBASH);
    expect(resolveShell({ shell: "auto", shellPath: "" }, all)).toMatchObject({ id: "pwsh", path: PWSH, dialect: "powershell" });

    const noPwsh = winEnv([CMD, PS5]);
    expect(resolveShell({ shell: "auto", shellPath: "" }, noPwsh)).toMatchObject({ id: "powershell", path: PS5 });
    expect(detectShells(noPwsh).find((o) => o.id === "pwsh")?.available).toBe(false);

    const bare = winEnv([CMD]);
    expect(resolveShell({ shell: "auto", shellPath: "" }, bare)).toMatchObject({ id: "cmd", dialect: "cmd" });
  });

  it("falls back to auto when the chosen shell is missing, and honours custom paths", () => {
    const e = winEnv([CMD, PS5]);
    const r = resolveShell({ shell: "git-bash", shellPath: "" }, e);
    expect(r).toMatchObject({ id: "powershell", fallback: expect.stringContaining("Git Bash tidak ditemukan") });
    expect(resolveShell({ shell: "custom", shellPath: "D:\\tools\\pwsh.exe" }, e)).toMatchObject({ dialect: "powershell", path: "D:\\tools\\pwsh.exe" });
    expect(resolveShell({ shell: "custom", shellPath: "" }, e).fallback).toMatch(/Auto/);
    expect(dialectOf("/usr/bin/zsh")).toBe("posix");
    expect(dialectOf("C:\\Windows\\System32\\CMD.EXE")).toBe("cmd");
  });

  it("uses the login shell on macOS/Linux when it is bash/zsh/sh", () => {
    const mac = unixEnv(["/bin/zsh", "/bin/bash", "/bin/sh"], "/bin/zsh");
    expect(resolveShell({ shell: "auto", shellPath: "" }, mac)).toMatchObject({ id: "zsh", path: "/bin/zsh" });
    const fish = unixEnv(["/bin/bash", "/bin/sh", "/usr/local/bin/fish"], "/usr/local/bin/fish", "linux");
    expect(resolveShell({ shell: "auto", shellPath: "" }, fish)).toMatchObject({ id: "bash", path: "/bin/bash" });
    const info = shellsInfo({ timeoutMs: 1, maxOutputChars: 1, blockedPatterns: [], confirmEach: false, confirmEdits: false, shell: "sh", shellPath: "" }, mac);
    expect(info.options.map((o) => o.id)).toEqual(["auto", "pwsh", "bash", "zsh", "sh", "system", "custom"]);
    expect(info.active).toMatchObject({ id: "sh", path: "/bin/sh" });
    expect(info.auto.id).toBe("zsh");
  });

  it("launches PowerShell with -EncodedCommand (no quoting problems)", () => {
    const inv = shellInvocation({ id: "pwsh", label: "PowerShell 7", path: PWSH, dialect: "powershell" }, `Write-Output "a 'b' $env:X"`);
    expect(inv.file).toBe(PWSH);
    expect(inv.args.slice(0, 4)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const decoded = Buffer.from(inv.args[4], "base64").toString("utf16le");
    expect(decoded.endsWith(`Write-Output "a 'b' $env:X"`)).toBe(true);
    expect(shellInvocation({ id: "cmd", label: "cmd", path: CMD, dialect: "cmd" }, "dir").options.shell).toBe(CMD);
    expect(shellInvocation({ id: "bash", label: "Bash", path: "/bin/bash", dialect: "posix" }, "ls").args).toEqual(["-c", "ls"]);
    expect(shellPrompt({ id: "pwsh", label: "PowerShell 7", path: PWSH, dialect: "powershell" }, "win32")).toMatch(/PowerShell syntax/);
  });

  it("migrates the old free-text shellPath to the custom template", () => {
    expect(normalizeShell({ shellPath: "/bin/bash" }).shell).toBe("custom");
    expect(normalizeShell({}).shell).toBe("auto");
    expect(normalizeShell({ shell: "pwsh", shellPath: "/x" }).shell).toBe("pwsh");
    expect(normalizeShell({ shell: "nonsense" as never }).shell).toBe("auto");
  });
});

describe("access policy per shell dialect (Windows paths)", () => {
  const W = "C:\\Users\\wahyu\\proj";
  const o = (dialect: "powershell" | "cmd") => ({ home: "C:\\Users\\wahyu", tmp: "C:\\Users\\wahyu\\AppData\\Local\\Temp", dialect, platform: "win32" as const });
  const ok = (mode: "read-only" | "workspace-write", cmd: string, d: "powershell" | "cmd" = "powershell") =>
    expect(checkShellCommand(cmd, mode, W, o(d)).ok, `${d} ${mode}: ${cmd}`).toBe(true);
  const ask = (mode: "read-only" | "workspace-write", cmd: string, d: "powershell" | "cmd" = "powershell") =>
    expect(checkShellCommand(cmd, mode, W, o(d)).ok, `${d} ${mode}: ${cmd}`).toBe(false);

  it("PowerShell read-only allows cmdlet pipelines and asks for writes", () => {
    ok("read-only", "Get-ChildItem -Recurse -Filter *.ts | Select-Object -First 5");
    ok("read-only", "gci; cat .\\README.md | sls 'raffia'");
    ok("read-only", "Get-ChildItem | Where-Object { $_.Length -gt 1kb } | ForEach-Object { $_.Name }");
    ok("read-only", "$x = Get-Content a.txt; $x.Length");
    ok("read-only", "if (Test-Path .\\x) { Get-Content .\\x }");
    ask("read-only", "Set-Content a.txt 'hi'");
    ask("read-only", "echo hi > a.txt");
    ask("read-only", "Remove-Item .\\dist -Recurse");
    ask("read-only", "[IO.File]::WriteAllText('a.txt','x')");
    ask("read-only", "iwr https://example.org -OutFile x.html");
  });

  it("PowerShell workspace-write keeps writes inside the workspace", () => {
    ok("workspace-write", "New-Item -ItemType Directory -Path build; Copy-Item a.txt build\\");
    ok("workspace-write", "Set-Location src; New-Item x.txt");
    ok("workspace-write", "'x' | Out-File $env:TEMP\\log.txt");
    ok("workspace-write", "npm install; npm run build 2>&1 | Tee-Object build.log");
    ask("workspace-write", "Remove-Item ..\\sibling -Recurse -Force");
    ask("workspace-write", "Copy-Item a.txt -Destination $env:USERPROFILE\\Desktop");
    ask("workspace-write", "Set-ItemProperty HKCU:\\Software\\X -Name a -Value 1");
    ask("workspace-write", "Set-Location C:\\Windows; New-Item x.txt");
    ask("workspace-write", "Start-Process pwsh -Verb RunAs");
    ask("workspace-write", "iex (Get-Content x.ps1 -Raw)");
    ask("workspace-write", "cmd /c del C:\\x.txt");
  });

  it("cmd.exe", () => {
    ok("read-only", "dir /s /b *.ts", "cmd");
    ok("read-only", "type README.md | findstr raffia", "cmd");
    ask("read-only", "del a.txt", "cmd");
    ok("workspace-write", "mkdir build && copy a.txt build\\a.txt", "cmd");
    ok("workspace-write", "npm install & npm test >nul 2>&1", "cmd");
    ask("workspace-write", "copy a.txt C:\\Users\\wahyu\\Desktop\\", "cmd");
    ask("workspace-write", "echo x > %USERPROFILE%\\a.txt", "cmd");
    ask("workspace-write", "reg add HKCU\\Software\\X /v a /d 1", "cmd");
  });
});

describe("shell setting drives the real spawn", () => {
  let dir = "";
  afterEach(async () => {
    resetSettings();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });

  it.skipIf(process.platform === "win32")("runs commands with the chosen POSIX shell and reports it in the test", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "raffia-shell-"));
    updateSettings(null, { shell: { shell: "bash" } });
    const r = await runShell('echo "bash=${BASH_VERSION:+yes}"', { mode: "workspace-write", workspaceDir: dir });
    expect(r.output).toContain("bash=yes");

    updateSettings(null, { shell: { shell: "sh" } });
    const t = await testShell({ shell: "sh", shellPath: "" }, dir);
    expect(t.ok).toBe(true);
    expect(t.output).toMatch(/sh/);

    const missing = await testShell({ shell: "custom", shellPath: "/nope/not-a-shell" }, dir);
    expect(missing.ok).toBe(false);
    expect(missing.output).toMatch(/Tidak ditemukan/);
  });
});
