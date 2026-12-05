/**
 * Start-up time and memory of the desktop app, shown in Settings → General → Performance (so "is Raffia light?"
 * has a number on the user's own PC) and written to the console once the window is up.
 */
import type { DesktopPerf } from "@raffia/shared" with { "resolution-mode": "import" };

/** Milliseconds since the process started (performance.now() of the main process) */
export interface StartupMarks {
  /** The agent server answered for the first time */
  server?: number;
  /** The window finished loading the app for the first time */
  window?: number;
}

/** The part of Electron's ProcessMetric this needs (memory in KB) */
export interface ProcessMetricLike {
  type: string;
  serviceName?: string;
  name?: string;
  memory: { workingSetSize: number };
}

/** Service name of the agent server's utility process (app.ts forks it under this name) */
export const SERVER_SERVICE = "Raffia server";

const mb = (kb: number) => Math.round(kb / 1024);

export function summarizePerf(marks: StartupMarks, metrics: ProcessMetricLike[]): DesktopPerf {
  const kb = { app: 0, window: 0, server: 0, other: 0 };
  for (const m of metrics) {
    const size = Number.isFinite(m.memory?.workingSetSize) ? m.memory.workingSetSize : 0;
    if (m.type === "Browser") kb.app += size;
    else if (m.type === "Tab") kb.window += size;
    else if (m.type === "Utility" && (m.serviceName === SERVER_SERVICE || m.name === SERVER_SERVICE)) kb.server += size;
    else kb.other += size;
  }
  const parts = { app: mb(kb.app), window: mb(kb.window), server: mb(kb.server), other: mb(kb.other) };
  return {
    openMs: marks.window === undefined ? null : Math.round(marks.window),
    serverMs: marks.server === undefined ? null : Math.round(marks.server),
    memoryMb: mb(kb.app + kb.window + kb.server + kb.other),
    parts,
  };
}

/** One console line for the log: "[perf] opened in 2.4 s (server 0.9 s) · memory 312 MB" */
export function perfLogLine(p: DesktopPerf): string {
  const s = (ms: number | null) => (ms === null ? "?" : `${(ms / 1000).toFixed(1)} s`);
  return `[perf] opened in ${s(p.openMs)} (server ${s(p.serverMs)}) · memory ${p.memoryMb} MB (app ${p.parts.app}, window ${p.parts.window}, server ${p.parts.server}, other ${p.parts.other})`;
}
