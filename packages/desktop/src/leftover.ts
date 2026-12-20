/**
 * A leftover agent of an earlier run (the app crashed or was killed before it could stop it) is found and stopped
 * when Raffia starts. The agent already stops itself when the app disappears (agent lifeline.ts); this cleans up
 * after older versions and anything that slipped through.
 *
 * The app writes `agent.json` (pid + port) once the agent runs and removes it after a normal stop. At start, an
 * agent.json whose process still exists is only trusted when the server on that port answers /api/health with the
 * same pid — so a process id reused by another program is never touched.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

export interface AgentRecord {
  pid: number;
  port: number;
}

export function readRecord(file: string): AgentRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<AgentRecord>;
    return Number.isInteger(raw.pid) && Number.isInteger(raw.port) && raw.pid! > 0 && raw.port! > 0 ? { pid: raw.pid!, port: raw.port! } : null;
  } catch {
    return null;
  }
}

export function writeRecord(file: string, rec: AgentRecord): void {
  try {
    fs.writeFileSync(file, JSON.stringify(rec));
  } catch {
    /* best effort */
  }
}

export function clearRecord(file: string, pid?: number): void {
  try {
    if (pid !== undefined && readRecord(file)?.pid !== pid) return;
    fs.rmSync(file, { force: true });
  } catch {
    /* already gone */
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface CleanupDeps {
  alive?: (pid: number) => boolean;
  /** pid reported by the server on that port (null = no answer) */
  healthPid?: (port: number) => Promise<number | null>;
  kill?: (pid: number) => Promise<void>;
  log?: (line: string) => void;
}

async function fetchHealthPid(port: number): Promise<number | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { pid?: unknown };
    return typeof body.pid === "number" ? body.pid : null;
  } catch {
    return null;
  }
}

/** Stop a process and its children; waits (max ~4 s) until it is gone. */
export async function killTree(pid: number, alive: (pid: number) => boolean = isAlive): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((r) => {
      const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      k.on("exit", () => r());
      k.on("error", () => r());
    });
  } else {
    try {
      process.kill(pid, "SIGTERM"); // the agent stops its own commands on SIGTERM
    } catch {
      return;
    }
  }
  for (let i = 0; i < 20 && alive(pid); i++) await new Promise((r) => setTimeout(r, 200));
  if (alive(pid) && process.platform !== "win32") {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
}

/** Stops the agent recorded in `file` if it is still running. Returns true when one was stopped. */
export async function stopLeftoverAgent(file: string, deps: CleanupDeps = {}): Promise<boolean> {
  const rec = readRecord(file);
  if (!rec) return false;
  const alive = deps.alive ?? isAlive;
  try {
    if (rec.pid === process.pid || !alive(rec.pid)) return false;
    const pid = await (deps.healthPid ?? fetchHealthPid)(rec.port);
    if (pid !== rec.pid) return false;
    deps.log?.(`Agent lama (pid ${rec.pid}, port ${rec.port}) masih berjalan dari sesi sebelumnya: dihentikan.`);
    await (deps.kill ?? ((p) => killTree(p, alive)))(rec.pid);
    return true;
  } finally {
    clearRecord(file, rec.pid);
  }
}
