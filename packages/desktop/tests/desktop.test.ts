import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig, findFreePort, loadConfig, migrateLegacyUserData, migrateLegacyWorkspace, newToken, normalizeConfig, saveConfig } from "../src/config";
import { RaffiaServer } from "../src/server";
import { getLang, L, langFromLocale, resolveLang, setLang } from "../src/i18n";
import { errorPage, splashPage } from "../src/pages";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-desktop-"));
const docs = path.join(tmp, "Documents");

function fakeAgent(name: string, body: string): string {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, body);
  return file;
}

describe("rename Rune → Raffia Agent: user data", () => {
  it("moves the whole old folder and renames rune.db", () => {
    const base = fs.mkdtempSync(path.join(tmp, "appdata-"));
    const oldDir = path.join(base, "Rune");
    const newDir = path.join(base, "Raffia Agent");
    fs.mkdirSync(path.join(oldDir, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(oldDir, "desktop.json"), "{}");
    fs.writeFileSync(path.join(oldDir, "rune.db"), "db");
    fs.writeFileSync(path.join(oldDir, "rune.db-wal"), "wal");
    const moved = migrateLegacyUserData(oldDir, newDir);
    expect(moved).toContain("Raffia Agent");
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.readFileSync(path.join(newDir, "raffia.db"), "utf8")).toBe("db");
    expect(fs.readFileSync(path.join(newDir, "raffia.db-wal"), "utf8")).toBe("wal");
    expect(fs.existsSync(path.join(newDir, "plugins"))).toBe(true);
    expect(migrateLegacyUserData(oldDir, newDir)).toEqual([]);
  });

  it("merges into a folder Electron already created, without overwriting", () => {
    const base = fs.mkdtempSync(path.join(tmp, "appdata-"));
    const oldDir = path.join(base, "Rune");
    const newDir = path.join(base, "Raffia Agent");
    fs.mkdirSync(oldDir);
    fs.mkdirSync(path.join(newDir, "Crashpad"), { recursive: true });
    fs.mkdirSync(path.join(oldDir, "Crashpad"));
    fs.writeFileSync(path.join(oldDir, "desktop.json"), '{"port":9000}');
    fs.writeFileSync(path.join(oldDir, "rune.db"), "db");
    migrateLegacyUserData(oldDir, newDir);
    expect(fs.readFileSync(path.join(newDir, "desktop.json"), "utf8")).toBe('{"port":9000}');
    expect(fs.existsSync(path.join(newDir, "raffia.db"))).toBe(true);
    expect(fs.existsSync(path.join(oldDir, "Crashpad"))).toBe(true); // kept, the new one already had it
  });

  it("does nothing once the new folder has its own desktop.json", () => {
    const base = fs.mkdtempSync(path.join(tmp, "appdata-"));
    const oldDir = path.join(base, "Rune");
    const newDir = path.join(base, "Raffia Agent");
    fs.mkdirSync(oldDir);
    fs.mkdirSync(newDir);
    fs.writeFileSync(path.join(oldDir, "desktop.json"), "old");
    fs.writeFileSync(path.join(newDir, "desktop.json"), "new");
    expect(migrateLegacyUserData(oldDir, newDir)).toEqual([]);
    expect(fs.readFileSync(path.join(newDir, "desktop.json"), "utf8")).toBe("new");
  });
});

describe("desktop config", () => {
  it("defaults: this PC only, workspace in Documents/Raffia, close to tray", () => {
    const c = defaultConfig(docs);
    expect(c).toMatchObject({ port: 8787, lan: false, token: "", closeToTray: true });
    expect(c.workspace).toBe(path.join(docs, "Raffia"));
  });

  it("drops invalid values and keeps valid ones", () => {
    const c = normalizeConfig({ port: 80, lan: "yes", token: " abc ", workspace: "", window: { width: 900, height: 700, x: 10 } }, docs);
    expect(c.port).toBe(8787);
    expect(c.lan).toBe(false);
    expect(c.token).toBe("abc");
    expect(c.workspace).toBe(path.join(docs, "Raffia"));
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

describe("desktop language", () => {
  afterEach(() => setLang("id"));

  it("Auto follows the Windows language: Indonesian → id, anything else → en", () => {
    expect(langFromLocale("id")).toBe("id");
    expect(langFromLocale("id-ID")).toBe("id");
    expect(langFromLocale("in")).toBe("id");
    expect(langFromLocale("en-US")).toBe("en");
    expect(langFromLocale("ja")).toBe("en");
    expect(langFromLocale("")).toBe("en");
    expect(langFromLocale("ind")).toBe("en");
  });

  it("the language picked in the app wins over the system", () => {
    expect(resolveLang("en", "id-ID")).toBe("en");
    expect(resolveLang("id", "en-US")).toBe("id");
    expect(resolveLang(undefined, "id-ID")).toBe("id");
    expect(resolveLang("fr", "en-GB")).toBe("en");
  });

  it("switches tray/page text", () => {
    expect(setLang("en")).toBe(true);
    expect(getLang()).toBe("en");
    expect(L("Keluar", "Quit")).toBe("Quit");
    expect(decodeURIComponent(splashPage(false))).toContain("Starting Raffia…");
    expect(decodeURIComponent(errorPage(true, "x", ""))).toContain("Restart server");
    expect(decodeURIComponent(errorPage(true, "x", ""))).toContain('lang="en"');
    expect(setLang("en")).toBe(false);
    setLang("id");
    expect(decodeURIComponent(splashPage(false))).toContain("Menyalakan Raffia…");
  });

  it("keeps a valid uiLang in desktop.json and drops anything else", () => {
    expect(normalizeConfig({ uiLang: "en" }, docs).uiLang).toBe("en");
    expect(normalizeConfig({ uiLang: "de" }, docs).uiLang).toBeUndefined();
    expect(defaultConfig(docs).uiLang).toBeUndefined();
  });
});

describe("RaffiaServer (node mode)", () => {
  const server = new RaffiaServer();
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
      `console.log("booting"); setTimeout(() => console.log("Raffia agent listening on http://localhost:" + process.env.PORT), 50); setInterval(() => {}, 1000);`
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
    const entry = fakeAgent("crash.mjs", `console.log("Raffia agent listening on x"); setTimeout(() => process.exit(3), 100);`);
    const crashed = new Promise<number | null>((r) => (server.onUnexpectedExit = (code) => r(code)));
    await server.start({ ...base, agentEntry: entry, env: process.env });
    expect(await crashed).toBe(3);
  });

  it("times out when the agent never becomes ready", async () => {
    const entry = fakeAgent("hang.mjs", `setInterval(() => {}, 1000);`);
    await expect(server.start({ ...base, agentEntry: entry, env: process.env, readyTimeoutMs: 300 })).rejects.toThrow(/tidak siap/);
  });
});

describe("rename Rune → Raffia Agent: work folder", () => {
  const mk = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-ws-"));
    return { d, old: path.join(d, "Rune"), neu: path.join(d, "Raffia") };
  };
  it("renames the old default Documents\\Rune and points the setting at Documents\\Raffia", () => {
    const { d, old, neu } = mk();
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, "notes.md"), "hi");
    const cfg = { ...defaultConfig(d), workspace: old };
    expect(migrateLegacyWorkspace(cfg, d)).toBe(true);
    expect(cfg.workspace).toBe(neu);
    expect(fs.readFileSync(path.join(neu, "notes.md"), "utf8")).toBe("hi");
    expect(fs.existsSync(old)).toBe(false);
  });
  it("leaves a custom folder alone", () => {
    const { d } = mk();
    const custom = path.join(d, "Projects");
    fs.mkdirSync(custom);
    const cfg = { ...defaultConfig(d), workspace: custom };
    expect(migrateLegacyWorkspace(cfg, d)).toBe(false);
    expect(cfg.workspace).toBe(custom);
  });
  it("does not merge when Documents\\Raffia already exists", () => {
    const { d, old, neu } = mk();
    fs.mkdirSync(old);
    fs.mkdirSync(neu);
    const cfg = { ...defaultConfig(d), workspace: old };
    expect(migrateLegacyWorkspace(cfg, d)).toBe(false);
    expect(cfg.workspace).toBe(old);
    expect(fs.existsSync(old)).toBe(true);
  });
  it("switches to the new default when the old folder is already gone", () => {
    const { d, old, neu } = mk();
    const cfg = { ...defaultConfig(d), workspace: old };
    expect(migrateLegacyWorkspace(cfg, d)).toBe(true);
    expect(cfg.workspace).toBe(neu);
  });
});
