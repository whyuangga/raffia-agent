import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TermScreen, terminalText } from "@raffia/shared";
import { loadPty, setTerminals, shellArgs, tailAtLine, terminalEnv, TerminalManager } from "../src/terminals.js";
import { terminalTool, terminalsPrompt } from "../src/terminal_tool.js";
import type { ResolvedShell } from "../src/shells.js";

const posix = process.platform !== "win32";
const bash: ResolvedShell = { id: "bash", label: "Bash", path: "/bin/bash", dialect: "posix" };
const sh: ResolvedShell = { id: "sh", label: "sh", path: "/bin/sh", dialect: "posix" };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(40);
  }
  return fn();
}

const managers: TerminalManager[] = [];
function manager(opts: Partial<ConstructorParameters<typeof TerminalManager>[0]> = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-term-"));
  const m = new TerminalManager({ stateFile: null, workspaceDir: () => ws, shell: () => sh, noPty: true, ...opts });
  managers.push(m);
  return { m, ws };
}
afterEach(() => {
  for (const m of managers.splice(0)) m.dispose();
  setTerminals(null);
});

describe("TermScreen", () => {
  it("colours, carriage return overwrite, erase line, backspace", () => {
    const s = new TermScreen();
    s.write("\x1b[31mred\x1b[0m plain\r\n");
    s.write("50%\r100%\n");
    s.write("abcdef\b\b\x1b[KXY\n");
    s.write("a\tb");
    expect(s.text()).toBe("red plain\n100%\nabcdXY\na       b");
    const spans = s.spans();
    expect(spans[0][0]).toEqual({ text: "red", style: { fg: 1 } });
    expect(spans[0][1]).toEqual({ text: " plain", style: null });
  });

  it("clear screen, title, 256/true colour, escape cut across chunks", () => {
    const s = new TermScreen();
    s.write("old\n\x1b[2J\x1b[H");
    s.write("\x1b]0;my title\x07new ");
    s.write("\x1b[38;5;2");
    s.write("08mx\x1b[48;2;1;2;3my\x1b[1");
    s.write("mz");
    expect(s.title).toBe("my title");
    expect(s.text()).toBe("new xyz");
    const spans = s.spans()[0];
    expect(spans[1]).toEqual({ text: "x", style: { fg: 208 } });
    expect(spans[2]).toEqual({ text: "y", style: { fg: 208, bg: "#010203" } });
    expect(spans[3].style).toMatchObject({ bold: true });
  });

  it("ignores private modes and keeps a line limit", () => {
    const s = new TermScreen(5);
    s.write("\x1b[?2004h\x1b[?25l");
    for (let i = 1; i <= 9; i++) s.write(`l${i}\n`);
    expect(s.text()).toBe("l6\nl7\nl8\nl9");
    expect(terminalText("\x1b[1mbold\x1b[0m\r\nnext\n\n\n")).toBe("bold\nnext");
  });

  it("cursor up redraws (progress output)", () => {
    const s = new TermScreen(100, 10);
    s.write("a: 1%\nb: 1%\n\x1b[2A\x1b[2Ka: 50%\n\x1b[2Kb: 70%\n");
    expect(s.text()).toBe("a: 50%\nb: 70%");
  });
});

describe("terminal helpers", () => {
  it("shell arguments per shell", () => {
    expect(shellArgs(bash, true)).toEqual(["-i"]);
    expect(shellArgs({ ...bash, dialect: "powershell", path: "pwsh" }, true)).toEqual(["-NoLogo"]);
    expect(shellArgs({ ...bash, dialect: "powershell", path: "pwsh" }, false)).toEqual(["-NoLogo", "-NoExit", "-Command", "-"]);
    expect(shellArgs({ ...bash, path: "C:\\Program Files\\Git\\bin\\bash.exe" }, true)).toEqual(["--login", "-i"]);
  });

  it("shells don't get Raffia's port, token or data paths", () => {
    const env = terminalEnv({ PATH: "/bin", HOME: "/h", PORT: "8787", RAFFIA_AUTH_TOKEN: "x", RAFFIA_DB_PATH: "/d", ELECTRON_RUN_AS_NODE: "1" }, 8787);
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", RAFFIA_TERMINAL: "1" });
    // A PORT the user set themselves (not Raffia's) stays
    expect(terminalEnv({ PORT: "3000" }, 8787).PORT).toBe("3000");
  });

  it("tailAtLine starts at a line", () => {
    expect(tailAtLine("short", 10)).toBe("short");
    expect(tailAtLine("aaaa\nbbbb\ncccc", 8)).toBe("cccc");
  });
});

describe.skipIf(!posix)("TerminalManager (simple mode)", () => {
  it("runs commands, echoes input, reads plain text", async () => {
    const { m, ws } = manager();
    const t = m.create();
    expect(t).toMatchObject({ title: "Terminal 1", running: true, pty: false, cwd: ws });
    const events: string[] = [];
    m.subscribe(t.id, (e) => e.type === "output" && events.push(e.data));
    m.write(t.id, "echo hello-$((40+2))\r");
    expect(await until(() => m.read(t.id).includes("hello-42"))).toBe(true);
    // The typed line shows up too (simple mode echoes it)
    expect(m.read(t.id)).toContain("echo hello-$((40+2))");
    expect(events.join("")).toContain("hello-42");
    m.write(t.id, "pwd\r");
    expect(await until(() => m.read(t.id).includes(ws))).toBe(true);
  });

  it("Ctrl+C stops the running command, the shell stays", async () => {
    const { m } = manager();
    const t = m.create();
    m.write(t.id, "sleep 30; echo after-sleep\r");
    await wait(300);
    m.write(t.id, "\x03");
    m.write(t.id, "echo still-here\r");
    expect(await until(() => m.read(t.id).includes("still-here"))).toBe(true);
    expect(m.get(t.id)?.running).toBe(true);
  });

  it("exit, restart and close", async () => {
    const { m } = manager();
    const t = m.create();
    m.write(t.id, "exit 3\r");
    expect(await until(() => m.get(t.id)?.running === false)).toBe(true);
    expect(m.get(t.id)?.exitCode).toBe(3);
    expect(m.read(t.id)).toContain("[exit 3]");
    m.restart(t.id);
    expect(m.get(t.id)?.running).toBe(true);
    const events: string[] = [];
    m.subscribe(t.id, (e) => events.push(e.type));
    expect(m.close(t.id)).toBe(true);
    expect(events).toContain("closed");
    expect(m.list()).toEqual([]);
  });

  it("comes back after a restart of the app with its old output", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-term-"));
    const stateFile = path.join(ws, "state", "terminals.json");
    const a = new TerminalManager({ stateFile, workspaceDir: () => ws, shell: () => sh, noPty: true });
    managers.push(a);
    const t = a.create();
    a.write(t.id, "echo remembered-line\r");
    expect(await until(() => a.read(t.id).includes("remembered-line"))).toBe(true);
    a.saveSync();
    a.dispose();
    const b = new TerminalManager({ stateFile, workspaceDir: () => ws, shell: () => sh, noPty: true });
    managers.push(b);
    const [r] = b.list();
    expect(r).toMatchObject({ id: t.id, title: "Terminal 1", running: false, restored: true });
    expect(b.read(t.id)).toContain("remembered-line");
    // The shell starts again on first use; the next terminal is number 2
    b.write(t.id, "echo again\r");
    expect(await until(() => b.read(t.id).includes("again"))).toBe(true);
    expect(b.get(t.id)?.restored).toBeUndefined();
    expect(b.create().title).toBe("Terminal 2");
  });

  it("a broken state file is ignored", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-term-"));
    const stateFile = path.join(ws, "terminals.json");
    fs.writeFileSync(stateFile, "{nope");
    const m = new TerminalManager({ stateFile, workspaceDir: () => ws, shell: () => sh, noPty: true });
    managers.push(m);
    expect(m.list()).toEqual([]);
  });
});

describe.skipIf(!posix)("terminal tool", () => {
  it("run opens a terminal and returns what the command printed; read and list", async () => {
    const { m, ws } = manager();
    setTerminals(m);
    const ctx = { mode: "workspace-write" as const, workspaceDir: ws, lang: "en" as const };
    const r = await terminalTool({ action: "run", command: "echo tool-output-1", wait_ms: 2000 }, ctx);
    expect(r.output).toContain("tool-output-1");
    expect(m.list()).toHaveLength(1);
    expect(terminalsPrompt()).toContain(m.list()[0].id);
    const read = await terminalTool({ action: "read", lines: 20 }, ctx);
    expect(read.output).toContain("tool-output-1");
    const list = await terminalTool({ action: "list" }, ctx);
    expect(list.output).toContain("Terminal 1");
    // Answers to a prompt
    await terminalTool({ action: "run", command: "read -r ans; echo got-$ans", wait_ms: 300 }, ctx);
    const w = await terminalTool({ action: "write", text: "yes\r", wait_ms: 1500 }, ctx);
    expect(w.output).toContain("got-yes");
  });

  it("follows the access mode and the safety guard", async () => {
    const { m, ws } = manager();
    setTerminals(m);
    const guard = await terminalTool({ action: "run", command: "rm -rf /" }, { mode: "danger-full-access", workspaceDir: ws, lang: "en" });
    expect(guard.output).toMatch(/safety guard/);
    expect(m.list()).toHaveLength(0);
    // Read-only + a writing command, nobody to ask → refused
    const ro = await terminalTool({ action: "run", command: "touch x.txt" }, { mode: "read-only", workspaceDir: ws, lang: "en" });
    expect(ro.output).toMatch(/Read-only/i);
    // …and with an approval card answered yes it runs
    const ok = await terminalTool(
      { action: "run", command: "touch x.txt && echo made", wait_ms: 1500 },
      { mode: "read-only", workspaceDir: ws, lang: "en", confirm: async () => true }
    );
    expect(ok.output).toContain("made");
  });

  it("not available without a manager", async () => {
    setTerminals(null);
    expect((await terminalTool({ action: "list" }, { lang: "en" })).output).toMatch(/not available/);
    expect(terminalsPrompt()).toBe("");
  });
});

describe.skipIf(!posix || !loadPty())("TerminalManager (real terminal, node-pty)", () => {
  it("interactive shell with a prompt, colours and resize", async () => {
    const { m } = manager({ noPty: false, shell: () => bash });
    const t = m.create({ cols: 90, rows: 20 });
    expect(t.pty).toBe(true);
    m.write(t.id, "stty size; tput cols\r");
    expect(await until(() => /20 90/.test(m.read(t.id)))).toBe(true);
    m.resize(t.id, 120, 30);
    m.write(t.id, "stty size\r");
    expect(await until(() => /30 120/.test(m.read(t.id)))).toBe(true);
    // A hidden prompt (like a password) works in a real terminal
    m.write(t.id, "read -s -p 'Password: ' pw; echo; echo len-${#pw}\r");
    await until(() => m.read(t.id).includes("Password:"));
    m.write(t.id, "secret\r");
    expect(await until(() => m.read(t.id).includes("len-6"))).toBe(true);
    expect(m.read(t.id)).not.toMatch(/Password: secret/);
  });
});
