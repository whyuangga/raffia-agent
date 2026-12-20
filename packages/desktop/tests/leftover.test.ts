import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive, readRecord, stopLeftoverAgent, writeRecord } from "../src/leftover";
import { RaffiaServer } from "../src/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-leftover-"));

const waitFor = async (ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return ok();
};

/** A stand-in for an agent left over from a crashed run: answers /api/health with its pid on a free port. */
function fakeLeftover(): Promise<{ proc: ChildProcess; port: number }> {
  const proc = spawn(
    process.execPath,
    [
      "-e",
      `const s = require("node:http").createServer((q, r) => r.end(JSON.stringify({ ok: true, pid: process.pid })));
       s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] }
  );
  return new Promise((resolve) => {
    let out = "";
    proc.stdout!.on("data", (d) => {
      out += d;
      const m = /PORT (\d+)/.exec(out);
      if (m) resolve({ proc, port: Number(m[1]) });
    });
  });
}

describe("leftover agent of a crashed run", () => {
  const procs: ChildProcess[] = [];
  afterEach(() => {
    for (const p of procs.splice(0)) p.kill("SIGKILL");
  });

  it("is stopped at start when its pid answers on its port; the record is removed", async () => {
    const { proc, port } = await fakeLeftover();
    procs.push(proc);
    const file = path.join(tmp, "a.json");
    writeRecord(file, { pid: proc.pid!, port });
    const lines: string[] = [];
    expect(await stopLeftoverAgent(file, { log: (l) => lines.push(l) })).toBe(true);
    expect(await waitFor(() => !isAlive(proc.pid!), 5000)).toBe(true);
    expect(lines[0]).toMatch(/Agent lama/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("never touches a process that does not prove it is the agent (pid reused by another program)", async () => {
    const { proc, port } = await fakeLeftover();
    procs.push(proc);
    const file = path.join(tmp, "b.json");
    // another program now has that pid: the server on the port reports a different one
    writeRecord(file, { pid: proc.pid!, port });
    let killed = false;
    expect(await stopLeftoverAgent(file, { healthPid: async () => 999_999, kill: async () => void (killed = true) })).toBe(false);
    expect(killed).toBe(false);
    expect(isAlive(proc.pid!)).toBe(true);
    // a dead pid or a missing / broken record: nothing to do
    writeRecord(file, { pid: 999_999_9, port });
    expect(await stopLeftoverAgent(file, { alive: () => false })).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, "{oops");
    expect(readRecord(file)).toBeNull();
    expect(await stopLeftoverAgent(file)).toBe(false);
  });

  it("RaffiaServer writes the record once the agent is ready and removes it when it stops", async () => {
    const entry = path.join(tmp, "agent.mjs");
    fs.writeFileSync(entry, `console.log("Raffia agent listening on x"); setInterval(() => {}, 1000);`);
    const server = new RaffiaServer();
    const file = path.join(tmp, "agent.json");
    await server.start({ mode: "node", agentEntry: entry, serverEntry: "", env: process.env, cwd: tmp, logFile: path.join(tmp, "s.log"), recordFile: file, port: 5555 });
    expect(readRecord(file)).toEqual({ pid: expect.any(Number), port: 5555 });
    await server.stop();
    expect(fs.existsSync(file)).toBe(false);
  });
});
