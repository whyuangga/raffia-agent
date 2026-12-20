/** Starts/stops the Raffia agent server as a child of the desktop app. */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { UtilityProcess } from "electron";
import { L } from "./i18n.js";
import { clearRecord, writeRecord } from "./leftover.js";

export interface StartOptions {
  /** "utility" = Electron utility process (packaged; native modules built for Electron). "node" = system Node (dev). */
  mode: "utility" | "node";
  agentEntry: string;
  serverEntry: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  logFile: string;
  /** Lazily provided so this file does not import electron at module load (keeps it usable in plain Node). */
  forkUtility?: (modulePath: string, env: NodeJS.ProcessEnv, cwd: string) => UtilityProcess;
  readyTimeoutMs?: number;
  /** agent.json: pid + port of the running agent (a leftover is stopped at the next start, see leftover.ts) */
  recordFile?: string;
  port?: number;
}

const READY = /Raffia agent listening/;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

export class RaffiaServer {
  private proc: UtilityProcess | ChildProcess | null = null;
  private lines: string[] = [];
  private stopping = false;
  private exited: Promise<void> = Promise.resolve();
  /** Called when the server dies on its own after it was ready. */
  onUnexpectedExit?: (code: number | null, tail: string) => void;

  get running(): boolean {
    return this.proc !== null;
  }

  tail(n = 40): string {
    return this.lines.slice(-n).join("\n");
  }

  start(opts: StartOptions): Promise<void> {
    this.stopping = false;
    this.lines = [];
    fs.mkdirSync(path.dirname(opts.logFile), { recursive: true });
    try {
      if (fs.statSync(opts.logFile).size > MAX_LOG_BYTES) fs.renameSync(opts.logFile, `${opts.logFile}.old`);
    } catch {
      /* no log yet */
    }
    const log = fs.createWriteStream(opts.logFile, { flags: "a" });
    log.write(`\n===== ${new Date().toISOString()} · mulai (${opts.mode}) =====\n`);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let seen = "";
      let partial = "";
      const settle = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const onData = (chunk: Buffer | string) => {
        const text = chunk.toString();
        log.write(text);
        const parts = (partial + text).split(/\r?\n/);
        partial = parts.pop() ?? "";
        this.lines.push(...parts.filter((l) => l.trim()));
        if (this.lines.length > 200) this.lines = this.lines.slice(-200);
        seen = (seen + text).slice(-4000);
        if (READY.test(seen)) {
          if (!settled && opts.recordFile && opts.port && this.proc?.pid) writeRecord(opts.recordFile, { pid: this.proc.pid, port: opts.port });
          settle();
        }
      };
      let markExited: () => void = () => {};
      this.exited = new Promise<void>((r) => (markExited = r));
      let exitedOnce = false;
      const onExit = (code: number | null) => {
        if (exitedOnce) return;
        exitedOnce = true;
        if (partial.trim()) this.lines.push(partial);
        if (opts.recordFile && this.proc?.pid) clearRecord(opts.recordFile, this.proc.pid);
        log.end(`\n===== berhenti (kode ${code ?? "?"}) =====\n`);
        this.proc = null;
        markExited();
        if (!settled) {
          settle(new Error(`Server berhenti (kode ${code ?? "?"}) sebelum siap.`));
          return;
        }
        if (!this.stopping) this.onUnexpectedExit?.(code, this.tail());
      };
      const timer = setTimeout(() => {
        settle(new Error(L("Server tidak siap dalam 60 detik.", "The server was not ready within 60 seconds.")));
        void this.stop();
      }, opts.readyTimeoutMs ?? 60_000);

      if (opts.mode === "utility") {
        if (!opts.forkUtility) throw new Error("forkUtility wajib untuk mode utility");
        const child = opts.forkUtility(opts.serverEntry, { ...opts.env, RAFFIA_AGENT_ENTRY: opts.agentEntry }, opts.cwd);
        this.proc = child;
        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        child.on("exit", (code) => onExit(code));
      } else {
        const child = spawn(process.env.RAFFIA_NODE || "node", [opts.agentEntry], {
          env: opts.env,
          cwd: opts.cwd,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        this.proc = child;
        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        child.on("error", (e) => {
          onData(`${e.message}\n`);
          onExit(null);
        });
        child.on("exit", (code) => onExit(code));
      }
    });
  }

  /** Stop the server and everything it started (shell commands still running). */
  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    this.stopping = true;
    const pid = proc.pid;
    if (process.platform === "win32" && pid) {
      await new Promise<void>((r) => {
        const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        k.on("exit", () => r());
        k.on("error", () => r());
      });
    }
    if (this.proc) proc.kill();
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, 5000))]);
    this.proc = null;
  }
}
