import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive, parentGone, watchParent } from "../src/lifeline.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const src = path.resolve(here, "../src");
const tsx = path.resolve(here, "../../../node_modules/.bin/tsx");

const waitFor = async (ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return ok();
};

describe("lifeline: the agent stops when the app is gone", () => {
  const procs: ChildProcess[] = [];
  afterEach(() => {
    for (const p of procs.splice(0)) {
      try {
        p.kill("SIGKILL");
      } catch {
        /* gone */
      }
    }
  });

  it("parentGone: the app process disappeared, or the agent was re-parented", () => {
    const alive = (pid: number) => pid === 10;
    expect(parentGone({ parentPid: 10, initialPpid: 10, ppid: 10, alive })).toBe(false);
    expect(parentGone({ parentPid: 11, initialPpid: 11, ppid: 11, alive })).toBe(true);
    expect(parentGone({ parentPid: 10, initialPpid: 10, ppid: 1, alive })).toBe(true); // orphan handed to init
    expect(parentGone({ parentPid: 10, initialPpid: 7, ppid: 1, alive })).toBe(false); // utility process under a helper
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(0)).toBe(false);
  });

  it("watchParent calls back once when the parent goes away", async () => {
    let up = true;
    let calls = 0;
    const stop = watchParent({ parentPid: 42, intervalMs: 10, alive: () => up, ppid: () => 1, onGone: () => calls++ });
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(0);
    up = false;
    await waitFor(() => calls > 0, 1000);
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(1);
    stop();
  });

  it.skipIf(process.platform === "win32" || !fs.existsSync(tsx))(
    "a real agent process exits when its app is killed, and stops the shell commands it started",
    async () => {
      const app = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      procs.push(app);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-lifeline-"));
      const entry = path.join(dir, "agent.ts");
      fs.writeFileSync(
        entry,
        `import { installLifeline } from ${JSON.stringify(path.join(src, "lifeline.ts"))};
import { resolveShell, spawnInShell } from ${JSON.stringify(path.join(src, "shells.ts"))};
installLifeline();
const child = spawnInShell(resolveShell({ shell: "auto", shellPath: "" }), "sleep 60", { detached: true, stdio: "ignore" });
console.log("SHELL " + child.pid);
setInterval(() => {}, 1000);
`
      );
      const agent = spawn(tsx, [entry], { env: { ...process.env, RAFFIA_PARENT_PID: String(app.pid) }, stdio: ["ignore", "pipe", "inherit"] });
      procs.push(agent);
      let out = "";
      agent.stdout!.on("data", (d) => (out += d));
      expect(await waitFor(() => /SHELL \d+/.test(out), 15_000)).toBe(true);
      const shellPid = Number(/SHELL (\d+)/.exec(out)![1]);
      expect(isAlive(shellPid)).toBe(true);
      const exited = new Promise<number | null>((r) => agent.once("exit", (code) => r(code)));
      app.kill("SIGKILL"); // the app "crashes"
      expect(await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 8_000))])).toBe(0);
      expect(await waitFor(() => !isAlive(shellPid), 3_000)).toBe(true);
    },
    30_000
  );
});
