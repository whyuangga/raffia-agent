import { describe, expect, it } from "vitest";
import { perfLogLine, SERVER_SERVICE, summarizePerf } from "../src/perf";

describe("start-up time and memory (Settings → General → Performance)", () => {
  it("adds up every process per part (KB → MB) and reports the start-up marks", () => {
    const p = summarizePerf({ server: 912.4, window: 2381.6 }, [
      { type: "Browser", memory: { workingSetSize: 80 * 1024 } },
      { type: "Tab", memory: { workingSetSize: 150 * 1024 } },
      { type: "Tab", memory: { workingSetSize: 10 * 1024 } },
      { type: "Utility", serviceName: SERVER_SERVICE, memory: { workingSetSize: 60 * 1024 } },
      { type: "Utility", serviceName: "Network Service", memory: { workingSetSize: 12 * 1024 } },
      { type: "GPU", memory: { workingSetSize: 10 * 1024 } },
    ]);
    expect(p).toEqual({ openMs: 2382, serverMs: 912, memoryMb: 322, parts: { app: 80, window: 160, server: 60, other: 22 } });
    expect(perfLogLine(p)).toBe("[perf] opened in 2.4 s (server 0.9 s) · memory 322 MB (app 80, window 160, server 60, other 22)");
  });

  it("is still starting: no times yet; odd metrics count as 0", () => {
    const p = summarizePerf({}, [
      { type: "Browser", memory: { workingSetSize: Number.NaN } },
      { type: "Utility", name: SERVER_SERVICE, memory: { workingSetSize: 2048 } },
    ]);
    expect(p).toEqual({ openMs: null, serverMs: null, memoryMb: 2, parts: { app: 0, window: 0, server: 2, other: 0 } });
    expect(perfLogLine(p)).toContain("opened in ? (server ?)");
  });
});
