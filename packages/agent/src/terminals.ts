/**
 * Built-in terminal (right panel → Terminal): shells the user types in, which the AI can read and type into
 * (`terminal` tool) — build errors, a running dev server, an interactive login like `gh auth login`.
 *
 * A real terminal (pty, via the optional node-pty module) when it is available, otherwise a "simple mode"
 * with pipes (line input; full-screen programs and hidden password prompts don't work there).
 *
 * The terminals and their last output are saved next to the database, so after the app restarts they come
 * back with the old output above; the shell itself starts again on first use. Shells are stopped together
 * with the agent (see lifeline.ts).
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { TermScreen, type TerminalEvent, type TerminalInfo } from "@raffia/shared";
import type { ResolvedShell } from "./shells.js";

/** Raw output kept per terminal (replayed when the panel opens) */
export const MAX_BUFFER = 256 * 1024;
/** Raw output saved per terminal for the next start */
const MAX_SAVED = 64 * 1024;
export const MAX_TERMINALS = 8;

interface Proc {
  pid: number | undefined;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  /** Ctrl+C for simple mode (pty: the \x03 byte does it) */
  interrupt(): void;
}

interface Term {
  id: string;
  n: number;
  title: string;
  cwd: string;
  shell: string;
  createdAt: number;
  buf: string;
  screen: TermScreen;
  proc: Proc | null;
  pty: boolean;
  restored: boolean;
  exitCode?: number | null;
  cols: number;
  rows: number;
  listeners: Set<(e: TerminalEvent) => void>;
  /** Output since the last `mark()` (the AI's "what did my command print") */
  marks: Map<string, number>;
  /** Total characters ever written (buffer offsets) */
  written: number;
}

type PtyModule = {
  spawn(
    file: string,
    args: string[],
    opts: { name?: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv }
  ): {
    pid: number;
    onData(cb: (d: string) => void): void;
    onExit(cb: (e: { exitCode: number }) => void): void;
    write(d: string): void;
    resize(c: number, r: number): void;
    kill(sig?: string): void;
  };
};

let ptyCache: PtyModule | null | undefined;

/** node-pty when it is installed and loads (native module), else null → simple mode */
export function loadPty(): PtyModule | null {
  if (ptyCache !== undefined) return ptyCache;
  if (process.env.RAFFIA_NO_PTY === "1") return (ptyCache = null);
  try {
    const req = createRequire(import.meta.url);
    ptyCache = req("node-pty") as PtyModule;
  } catch {
    ptyCache = null;
  }
  return ptyCache;
}

/** Arguments that start an interactive shell */
export function shellArgs(sh: ResolvedShell, pty: boolean): string[] {
  if (sh.dialect === "powershell") return pty ? ["-NoLogo"] : ["-NoLogo", "-NoExit", "-Command", "-"];
  if (sh.dialect === "cmd") return pty ? [] : ["/Q"];
  if (/git[\\/]bin[\\/]bash/i.test(sh.path)) return ["--login", "-i"];
  return ["-i"];
}

/**
 * Environment of a terminal shell: the user's own, without Raffia's internals. PORT is Raffia's port (a
 * `npm run dev` would try to take it), RAFFIA_* hold its access token and data paths, and ELECTRON_RUN_AS_NODE
 * would break Electron apps started from the terminal.
 */
export function terminalEnv(base: NodeJS.ProcessEnv, raffiaPort?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^RAFFIA_/i.test(k) || k === "ELECTRON_RUN_AS_NODE") continue;
    if (k === "PORT" && raffiaPort !== undefined && String(v) === String(raffiaPort)) continue;
    env[k] = v;
  }
  env.RAFFIA_TERMINAL = "1";
  return env;
}

/** Cut raw output at a line start so a replay does not begin in the middle of an escape sequence */
export function tailAtLine(buf: string, max: number): string {
  if (buf.length <= max) return buf;
  const cut = buf.slice(-max);
  const nl = cut.indexOf("\n");
  return nl >= 0 && nl < cut.length - 1 ? cut.slice(nl + 1) : cut;
}

interface Saved {
  version: 1;
  terminals: { id: string; n: number; title: string; cwd: string; shell: string; createdAt: number; output: string }[];
}

export interface TerminalManagerOptions {
  /** JSON file the terminals are saved to (null = not saved, e.g. tests) */
  stateFile: string | null;
  /** Default folder of a new terminal */
  workspaceDir: () => string;
  shell: () => ResolvedShell;
  /** Force simple mode (tests) */
  noPty?: boolean;
  /** Raffia's own port (not handed to the shells as PORT) */
  port?: number;
}

export class TerminalManager {
  private terms = new Map<string, Term>();
  private counter = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  /** The terminal the AI used last (default of `read`) */
  lastUsed: string | null = null;

  constructor(private readonly o: TerminalManagerOptions) {
    this.load();
    process.once("exit", () => {
      this.saveSync();
      this.stopAllSync();
    });
  }

  list(): TerminalInfo[] {
    return [...this.terms.values()].map((t) => this.info(t));
  }

  get(id: string): TerminalInfo | null {
    const t = this.terms.get(id);
    return t ? this.info(t) : null;
  }

  has(id: string): boolean {
    return this.terms.has(id);
  }

  /** A new terminal (its shell starts right away) */
  create(opts: { cwd?: string; cols?: number; rows?: number } = {}): TerminalInfo {
    if (this.terms.size >= MAX_TERMINALS) throw new Error("limit");
    const n = ++this.counter;
    const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : this.o.workspaceDir();
    const t: Term = {
      id: `t${Date.now().toString(36)}${n}`,
      n,
      title: `Terminal ${n}`,
      cwd,
      shell: "",
      createdAt: Date.now(),
      buf: "",
      screen: new TermScreen(3000, opts.rows ?? 24),
      proc: null,
      pty: false,
      restored: false,
      cols: clamp(opts.cols ?? 100, 20, 400),
      rows: clamp(opts.rows ?? 24, 5, 200),
      listeners: new Set(),
      marks: new Map(),
      written: 0,
    };
    this.terms.set(t.id, t);
    this.start(t);
    this.scheduleSave();
    return this.info(t);
  }

  /** Starts the shell of a restored or exited terminal */
  ensureRunning(id: string): TerminalInfo | null {
    const t = this.terms.get(id);
    if (!t) return null;
    if (!t.proc) this.start(t);
    return this.info(t);
  }

  /** Stop the shell and start a fresh one (output stays) */
  restart(id: string): TerminalInfo | null {
    const t = this.terms.get(id);
    if (!t) return null;
    const old = t.proc;
    t.proc = null;
    old?.kill();
    this.append(t, "\r\n");
    this.start(t);
    return this.info(t);
  }

  /** Close the terminal (stops its shell) */
  close(id: string): boolean {
    const t = this.terms.get(id);
    if (!t) return false;
    const p = t.proc;
    t.proc = null;
    p?.kill();
    this.terms.delete(id);
    for (const l of t.listeners) l({ type: "closed" });
    t.listeners.clear();
    if (this.lastUsed === id) this.lastUsed = null;
    this.scheduleSave();
    return true;
  }

  /** Type into the terminal (keys / text as the terminal expects them: "\r" = Enter, "\x03" = Ctrl+C) */
  write(id: string, data: string): boolean {
    const t = this.terms.get(id);
    if (!t) return false;
    if (!t.proc) this.start(t);
    const p = t.proc;
    if (!p) return false;
    if (t.pty) {
      p.write(data);
      return true;
    }
    // Simple mode: no terminal driver, so Enter = newline, Ctrl+C = signal, and the typed line is echoed here
    if (data.includes("\x03")) p.interrupt();
    const text = data.replace(/\x03/g, "").replace(/\r\n?/g, "\n");
    if (text) {
      this.append(t, text.replace(/\n/g, "\r\n"));
      p.write(text);
    }
    return true;
  }

  resize(id: string, cols: number, rows: number): void {
    const t = this.terms.get(id);
    if (!t) return;
    t.cols = clamp(Math.floor(cols), 20, 400);
    t.rows = clamp(Math.floor(rows), 5, 200);
    t.screen.rows = t.rows;
    t.proc?.resize(t.cols, t.rows);
  }

  /** Output so far (raw, for the panel) and live events after it */
  subscribe(id: string, fn: (e: TerminalEvent) => void): (() => void) | null {
    const t = this.terms.get(id);
    if (!t) return null;
    fn({ type: "snapshot", info: this.info(t), data: t.buf });
    t.listeners.add(fn);
    return () => t.listeners.delete(fn);
  }

  /** Plain text of the last `lines` lines */
  read(id: string, lines = 80): string {
    const t = this.terms.get(id);
    return t ? t.screen.text(clamp(lines, 1, 2000)) : "";
  }

  /** Remembers where the output is now; `since(id, key)` returns what came after */
  mark(id: string, key: string): void {
    const t = this.terms.get(id);
    if (t) t.marks.set(key, t.written);
  }

  /** Raw output written after `mark(id, key)` (null when the buffer no longer reaches back that far) */
  since(id: string, key: string): string | null {
    const t = this.terms.get(id);
    const at = t?.marks.get(key);
    if (!t || at === undefined) return null;
    const back = t.written - at;
    if (back > t.buf.length) return null;
    return back <= 0 ? "" : t.buf.slice(-back);
  }

  unmark(id: string, key: string): void {
    this.terms.get(id)?.marks.delete(key);
  }

  /** Characters written so far (lets a caller wait until the output stops) */
  written(id: string): number {
    return this.terms.get(id)?.written ?? 0;
  }

  /** Stops every shell (synchronous, for the "exit" hook) */
  stopAllSync(): void {
    for (const t of this.terms.values()) {
      const p = t.proc;
      t.proc = null;
      if (!p?.pid) continue;
      try {
        if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5_000 });
        else process.kill(-p.pid, "SIGKILL");
      } catch {
        try {
          p.kill();
        } catch {
          /* gone */
        }
      }
    }
  }

  /** Tests: stop everything without saving */
  dispose(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    for (const t of this.terms.values()) {
      const p = t.proc;
      t.proc = null;
      p?.kill();
    }
    this.terms.clear();
  }

  // ------------------------------------------------------------------------------------------------

  private info(t: Term): TerminalInfo {
    return {
      id: t.id,
      title: t.screen.title || t.title,
      cwd: t.cwd,
      shell: t.shell,
      running: Boolean(t.proc),
      pty: t.proc ? t.pty : !this.o.noPty && Boolean(loadPty()),
      ...(t.restored ? { restored: true } : {}),
      ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
      createdAt: t.createdAt,
    };
  }

  private emit(t: Term, e: TerminalEvent) {
    for (const l of t.listeners) {
      try {
        l(e);
      } catch {
        /* a closed stream */
      }
    }
  }

  private append(t: Term, data: string) {
    t.buf += data;
    if (t.buf.length > MAX_BUFFER * 1.25) t.buf = tailAtLine(t.buf, MAX_BUFFER);
    t.written += data.length;
    const before = t.screen.title;
    t.screen.write(data);
    this.emit(t, { type: "output", data });
    if (t.screen.title !== before) this.emit(t, { type: "info", info: this.info(t) });
    this.scheduleSave();
  }

  private start(t: Term) {
    let sh: ResolvedShell;
    try {
      sh = this.o.shell();
    } catch (e) {
      this.append(t, `\r\n[${(e as Error).message}]\r\n`);
      return;
    }
    t.shell = sh.label;
    delete t.exitCode;
    const cwd = existsSync(t.cwd) ? t.cwd : this.o.workspaceDir();
    const env = terminalEnv(process.env, this.o.port);
    const pty = this.o.noPty ? null : loadPty();
    let proc: Proc | null = null;
    if (pty) {
      try {
        const p = pty.spawn(sh.path, shellArgs(sh, true), { name: "xterm-256color", cols: t.cols, rows: t.rows, cwd, env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" } });
        proc = {
          pid: p.pid,
          write: (d) => p.write(d),
          resize: (c, r) => {
            try {
              p.resize(c, r);
            } catch {
              /* exited */
            }
          },
          kill: () => {
            try {
              p.kill();
            } catch {
              /* gone */
            }
          },
          interrupt: () => p.write("\x03"),
        };
        p.onData((d) => {
          if (t.proc === proc) this.append(t, d);
        });
        p.onExit(({ exitCode }) => this.exited(t, proc, exitCode));
        t.pty = true;
      } catch (e) {
        this.append(t, `[pty: ${(e as Error).message}]\r\n`);
        proc = null;
      }
    }
    if (!proc) {
      let child: ChildProcess;
      try {
        child = spawn(sh.path, shellArgs(sh, false), {
          cwd,
          env: { ...env, TERM: "dumb" },
          detached: process.platform !== "win32",
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        this.append(t, `\r\n[${(e as Error).message}]\r\n`);
        return;
      }
      const p: Proc = {
        pid: child.pid,
        write: (d) => {
          if (child.stdin?.writable) child.stdin.write(d);
        },
        resize: () => undefined,
        kill: () => {
          try {
            if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
            else child.kill();
          } catch {
            child.kill();
          }
        },
        interrupt: () => {
          // The interactive shell ignores SIGINT; the command it runs (same process group) stops
          try {
            if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGINT");
          } catch {
            /* gone */
          }
        },
      };
      proc = p;
      const onData = (d: Buffer | string) => {
        if (t.proc === p) this.append(t, String(d).replace(/\r?\n/g, "\r\n"));
      };
      child.stdout?.setEncoding("utf8").on("data", onData);
      child.stderr?.setEncoding("utf8").on("data", onData);
      child.on("error", (e) => {
        if (t.proc === p) this.append(t, `\r\n[${e.message}]\r\n`);
        this.exited(t, p, null);
      });
      child.on("exit", (code) => this.exited(t, p, code));
      t.pty = false;
    }
    t.proc = proc;
    t.restored = false;
    this.emit(t, { type: "info", info: this.info(t) });
  }

  private exited(t: Term, proc: Proc | null, code: number | null) {
    if (t.proc !== proc) return;
    t.proc = null;
    t.exitCode = code;
    this.append(t, `\r\n\x1b[2m[${code === null ? "shell stopped" : `exit ${code}`}]\x1b[0m\r\n`);
    this.emit(t, { type: "info", info: this.info(t) });
  }

  private load() {
    const file = this.o.stateFile;
    if (!file || !existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
      if (saved?.version !== 1 || !Array.isArray(saved.terminals)) return;
      for (const s of saved.terminals.slice(0, MAX_TERMINALS)) {
        if (typeof s?.id !== "string") continue;
        const n = Number(s.n) || this.counter + 1;
        this.counter = Math.max(this.counter, n);
        const screen = new TermScreen(3000, 24);
        const output = typeof s.output === "string" ? s.output : "";
        const restoredNote = "\r\n\x1b[2m── Raffia dibuka lagi · reopened ──\x1b[0m\r\n";
        const buf = output ? output + restoredNote : "";
        screen.write(buf);
        this.terms.set(s.id, {
          id: s.id,
          n,
          title: typeof s.title === "string" && s.title ? s.title : `Terminal ${n}`,
          cwd: typeof s.cwd === "string" ? s.cwd : this.o.workspaceDir(),
          shell: typeof s.shell === "string" ? s.shell : "",
          createdAt: Number(s.createdAt) || Date.now(),
          buf,
          screen,
          proc: null,
          pty: false,
          restored: true,
          cols: 100,
          rows: 24,
          listeners: new Set(),
          marks: new Map(),
          written: buf.length,
        });
      }
    } catch {
      /* a broken file: start empty */
    }
  }

  private snapshot(): Saved {
    return {
      version: 1,
      terminals: [...this.terms.values()].map((t) => ({
        id: t.id,
        n: t.n,
        title: t.title,
        cwd: t.cwd,
        shell: t.shell,
        createdAt: t.createdAt,
        output: tailAtLine(t.buf, MAX_SAVED),
      })),
    };
  }

  private scheduleSave() {
    if (!this.o.stateFile || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveSync();
    }, 2000);
    this.saveTimer.unref();
  }

  saveSync(): void {
    const file = this.o.stateFile;
    if (!file) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.snapshot()));
      renameSync(tmp, file);
    } catch {
      /* read-only disk: not saved */
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));
}

let manager: TerminalManager | null = null;

export function setTerminals(m: TerminalManager | null): void {
  manager = m;
}

export function getTerminals(): TerminalManager | null {
  return manager;
}
