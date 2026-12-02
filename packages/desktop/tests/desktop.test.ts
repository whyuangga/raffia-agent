import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, findFreePort, loadConfig, newToken, normalizeConfig, saveConfig } from "../src/config";
import { RuneServer } from "../src/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rune-desktop-"));
const docs = path.join(tmp, "Documents");

function fakeAgent(name: string, body: string): string {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, body);
  return file;
}

describe("desktop config", () => {
  it("defaults: this PC only, workspace in Documents/Rune, close to tray", () => {
    const c = defaultConfig(docs);
    expect(c).toMatchObject({ port: 8787, lan: false, token: "", closeToTray: true });
    expect(c.workspace).toBe(path.join(docs, "Rune"));
  });

  it("drops invalid values and keeps valid ones", () => {
    const c = normalizeConfig({ port: 80, lan: "yes", token: " abc ", workspace: "", window: { width: 900, height: 700, x: 10 } }, docs);
    expect(c.port).toBe(8787);
    expect(c.lan).toBe(false);
    expect(c.token).toBe("abc");
    expect(c.workspace).toBe(path.join(docs, "Rune"));
    expect(c.window).toEqual({ width: 900, height: 700, x: 10, y: undefined, maximized: false });
  });

  it("round-trips through disk and survives a corrupt file", () => {
    const file = path.join(tmp, "cfg", "desktop.json");
    const c = { ...defaultConfig(docs), lan: true, token: newToken(), port: 9100 };
    saveConfig(file, c);
    expect(loadConfig(file, docs)).toEqual(c);
    fs.writeFileSync(file, "{nope");
    expect(loadConfig(file, docs)).toEqual(defaultConfig(docs));
  });

  it("tokens are long and unique", () => {
    const a = newToken();
    expect(a.length).toBeGreaterThanOrEqual(24);
    expect(newToken()).not.toBe(a);
  });

  it("findFreePort skips a busy port", async () => {
    const busy = net.createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    const port = (busy.address() as net.AddressInfo).port;
    const got = await findFreePort(port, "127.0.0.1");
    expect(got).toBeGreaterThan(port);
    busy.close();
  });
});

describe("RuneServer (node mode)", () => {
  const server = new RuneServer();
  afterEach(async () => {
    await server.stop();
  });
  const base = {
    mode: "node" as const,
    serverEntry: "",
    cwd: tmp,
    logFile: path.join(tmp, "logs", "server.log"),
  };

  it("resolves once the agent reports it is listening, passes env, and stops cleanly", async () => {
    const entry = fakeAgent(
      "ok.mjs",
      `console.log("booting"); setTimeout(() => console.log("Rune agent listening on http://localhost:" + process.env.PORT), 50); setInterval(() => {}, 1000);`
    );
    let unexpected = false;
    server.onUnexpectedExit = () => (unexpected = true);
    await server.start({ ...base, agentEntry: entry, env: { ...process.env, PORT: "4321" } });
    expect(server.running).toBe(true);
    expect(server.tail()).toContain("listening on http://localhost:4321");
    await server.stop();
    expect(server.running).toBe(false);
    expect(unexpected).toBe(false);
    expect(fs.readFileSync(base.logFile, "utf8")).toContain("booting");
  });

  it("rejects with the reason when the agent dies before it is ready", async () => {
    const entry = fakeAgent("bad.mjs", `console.error("Port 8787 sudah dipakai"); process.exit(1);`);
    await expect(server.start({ ...base, agentEntry: entry, env: process.env })).rejects.toThrow(/sebelum siap/);
    expect(server.tail()).toContain("sudah dipakai");
  });

  it("reports a crash after start", async () => {
    const entry = fakeAgent("crash.mjs", `console.log("Rune agent listening on x"); setTimeout(() => process.exit(3), 100);`);
    const crashed = new Promise<number | null>((r) => (server.onUnexpectedExit = (code) => r(code)));
    await server.start({ ...base, agentEntry: entry, env: process.env });
    expect(await crashed).toBe(3);
  });

  it("times out when the agent never becomes ready", async () => {
    const entry = fakeAgent("hang.mjs", `setInterval(() => {}, 1000);`);
    await expect(server.start({ ...base, agentEntry: entry, env: process.env, readyTimeoutMs: 300 })).rejects.toThrow(/tidak siap/);
  });
});
