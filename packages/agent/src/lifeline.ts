/**
 * The agent never outlives the Raffia app that started it.
 *
 * The desktop app passes its own process id in RAFFIA_PARENT_PID. Every few seconds the agent checks that this
 * process still exists (and, where the OS re-parents orphans, that it is still the parent). When the app is gone —
 * it crashed or was killed from the task manager — the agent stops itself, and the exit hooks stop what it
 * started (shell commands, Kanvas dev servers, MCP servers). Without this the old agent kept running, held its
 * port and its child processes, and got in the way when Raffia was opened again.
 *
 * A stop signal (SIGTERM / SIGHUP / SIGINT) also ends the process through `process.exit`, so the same exit hooks
 * run instead of Node's default hard stop.
 */

/** Whether a process exists (EPERM = exists but belongs to someone else). */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface ParentCheck {
  /** Process id of the app (RAFFIA_PARENT_PID) */
  parentPid: number;
  /** process.ppid when the agent started */
  initialPpid: number;
  /** process.ppid now */
  ppid: number;
  alive?: (pid: number) => boolean;
}

/** The app is gone: its process no longer exists, or the agent was handed to another parent (POSIX re-parenting). */
export function parentGone(c: ParentCheck): boolean {
  if (!(c.alive ?? isAlive)(c.parentPid)) return true;
  // Only meaningful when the app is the direct parent (node mode); a utility process may sit under a helper
  return c.initialPpid === c.parentPid && c.ppid !== c.initialPpid;
}

export interface WatchOptions {
  parentPid: number;
  intervalMs?: number;
  onGone: () => void;
  alive?: (pid: number) => boolean;
  ppid?: () => number;
}

/** Checks the parent every `intervalMs`; calls `onGone` once. Returns a function that stops watching. */
export function watchParent(o: WatchOptions): () => void {
  const ppid = o.ppid ?? (() => process.ppid);
  const initialPpid = ppid();
  const timer = setInterval(() => {
    if (parentGone({ parentPid: o.parentPid, initialPpid, ppid: ppid(), alive: o.alive })) {
      clearInterval(timer);
      o.onGone();
    }
  }, o.intervalMs ?? 2_000);
  timer.unref();
  return () => clearInterval(timer);
}

let installed = false;

/** Called once at start-up (index.ts). */
export function installLifeline(env: NodeJS.ProcessEnv = process.env): void {
  if (installed) return;
  installed = true;
  for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"] as const) {
    process.on(sig, () => process.exit(0));
  }
  const parentPid = Number(env.RAFFIA_PARENT_PID);
  // Not handed down to shell commands (a Raffia started from a Raffia chat must not watch this app)
  delete env.RAFFIA_PARENT_PID;
  if (!Number.isInteger(parentPid) || parentPid <= 0) return;
  watchParent({
    parentPid,
    onGone: () => {
      console.log(`Aplikasi Raffia (pid ${parentPid}) sudah tidak ada: agent ikut berhenti.`);
      process.exit(0);
    },
  });
}
