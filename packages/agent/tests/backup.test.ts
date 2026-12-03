import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import {
  BackupManager,
  decodeBackup,
  inspectBackup,
  keepSecrets,
  stripSecrets,
  type BackupData,
} from "../src/backup.js";
import { createServer } from "../src/server.js";
import { SkillManager, setSkills } from "../src/skills.js";
import { memoryState } from "../src/memory.js";
import { getSecrets } from "../src/settings.js";

const DAY = 24 * 60 * 60_000;

/** A store with one of everything a backup carries, keys included. */
function seed(store: RaffiaStore, tag: string, key: string) {
  const folder = store.createFolder(`Projek ${tag}`);
  const conv = store.createConversation(folder.id, `Chat ${tag}`, "workspace");
  store.addMessage(conv.id, "user", `halo ${tag}`);
  store.addMessage(conv.id, "assistant", `hai ${tag}`);
  store.insertProviderRow({
    id: "p1",
    name: "FreeLLMAPI",
    kind: "custom",
    base_url: "http://127.0.0.1:3001/v1",
    api_key: `sk-${key}`,
    models: JSON.stringify(["m1"]),
    enabled: 1,
  });
  store.upsertPluginRow({
    name: "dsh-weather",
    version: "1.0.0",
    enabled: 1,
    config: JSON.stringify({ apiKey: `w-${key}`, units: "metric" }),
    installed_at: 1,
    source: "npm",
    spec: "dsh-weather",
    ref: null,
  });
  store.setSetting("builtin", JSON.stringify({ web: { maxResults: 5 }, secrets: { groqApiKey: `gsk-${key}`, tavilyApiKey: "" } }));
  store.setSetting("update", JSON.stringify({ repo: "whyuangga/raffia-agent", token: `ghp-${key}`, autoCheck: true }));
  store.setSetting(
    "memory",
    JSON.stringify({ enabled: true, autoSave: true, items: [{ id: "m1", text: `ingat ${tag}`, source: "user", createdAt: 1, updatedAt: 1 }] })
  );
  store.setSetting("schedules", JSON.stringify([{ id: "s1", title: `tugas ${tag}` }]));
  store.setSetting(
    "mcp",
    JSON.stringify({
      servers: [
        {
          id: "notion",
          name: "Notion",
          transport: "http",
          url: "https://mcp.notion.com/mcp",
          headers: [
            { name: "Authorization", value: `Bearer n-${key}`, secret: true },
            { name: "X-Plain", value: "terlihat" },
          ],
          env: [],
        },
      ],
      auth: { notion: { tokens: { access_token: `oauth-${key}` } } },
    })
  );
  store.setSetting("backup", JSON.stringify({ auto: true, frequency: "daily", keep: 3 }));
  return { folder, conv };
}

function settingOf(store: RaffiaStore, key: string) {
  return JSON.parse(store.getSetting(key) ?? "null");
}

describe("backup & restore", () => {
  let tmp: string;
  let skillsA: string;
  let skillsB: string;
  let a: RaffiaStore;
  let b: RaffiaStore;
  let now: number;

  const manager = (store: RaffiaStore, skills: string, dir: string, extra: Partial<ConstructorParameters<typeof BackupManager>[0]> = {}) =>
    new BackupManager({ store, skillsDir: () => skills, dir, appVersion: "0.1.40", now: () => now, ...extra });

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-backup-"));
    skillsA = path.join(tmp, "skills-a");
    skillsB = path.join(tmp, "skills-b");
    mkdirSync(path.join(skillsA, "user", "rapikan"), { recursive: true });
    writeFileSync(path.join(skillsA, "user", "rapikan", "SKILL.md"), "---\nname: rapikan\ndescription: Rapikan kode.\n---\nIsi.\n");
    writeFileSync(path.join(skillsA, "skills.json"), JSON.stringify({ version: 1, skills: { "user/rapikan": { enabled: false } } }));
    mkdirSync(path.join(skillsA, ".cache", "x"), { recursive: true });
    writeFileSync(path.join(skillsA, ".cache", "x", "big.txt"), "cache");
    mkdirSync(path.join(skillsB, "user", "lama"), { recursive: true });
    writeFileSync(path.join(skillsB, "user", "lama", "SKILL.md"), "lama");
    a = createRaffiaDb(":memory:");
    b = createRaffiaDb(":memory:");
    now = new Date(2026, 11, 3, 9, 30, 0).getTime();
  });

  afterEach(() => {
    a.close();
    b.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("downloads without keys by default, and a restore keeps the keys already on this PC", async () => {
    seed(a, "A", "AAA");
    seed(b, "B", "BBB");
    const { name, data } = await manager(a, skillsA, path.join(tmp, "a-backups")).download({ ui: { "raffia.accent.v2": "chaos", "raffia.authToken": "x" } });
    expect(name).toBe("raffia-backup-2026-12-03-0930.raffia-backup");
    // Plain gzip'ed JSON with no key anywhere in it
    const text = gunzipSync(data).toString("utf8");
    for (const secret of ["sk-AAA", "w-AAA", "gsk-AAA", "ghp-AAA", "n-AAA", "oauth-AAA"]) expect(text).not.toContain(secret);
    expect(text).toContain("terlihat");
    const info = inspectBackup(data);
    expect(info).toMatchObject({ encrypted: false, includesSecrets: false, appVersion: "0.1.40", kind: "download" });
    expect(info.summary).toMatchObject({ folders: 1, conversations: 1, messages: 2, providers: 1, plugins: 1, mcpServers: 1, memories: 1, schedules: 1, skills: 1, uiPrefs: 1 });

    let reloaded = 0;
    const mb = manager(b, skillsB, path.join(tmp, "b-backups"), { onRestored: async () => void reloaded++ });
    const r = await mb.restore(data);
    expect(reloaded).toBe(1);
    expect(r.ui).toEqual({ "raffia.accent.v2": "chaos" });
    expect(r.safetyBackup).toMatch(/^raffia-pre-restore-20261203-093000\.raffia-backup$/);
    // B's chats are gone, A's are in
    expect(b.listConversations().map((c) => c.title)).toEqual(["Chat A"]);
    expect(b.listFolders().map((f) => f.name)).toEqual(["Projek A"]);
    expect(b.getDisplayMessages(b.listConversations()[0]!.id).map((m) => m.content)).toEqual(["halo A", "hai A"]);
    expect(settingOf(b, "memory").items[0].text).toBe("ingat A");
    // Keys: the backup had none, so B's own keys stay where the spot still matches
    expect(r.keptSecrets).toBe(6);
    expect(b.getProviderRow("p1")?.api_key).toBe("sk-BBB");
    expect(JSON.parse(b.getPluginRow("dsh-weather")!.config)).toEqual({ apiKey: "w-BBB", units: "metric" });
    expect(settingOf(b, "builtin").secrets.groqApiKey).toBe("gsk-BBB");
    expect(settingOf(b, "update").token).toBe("ghp-BBB");
    const mcp = settingOf(b, "mcp");
    expect(mcp.servers[0].headers[0].value).toBe("Bearer n-BBB");
    expect(mcp.auth.notion.tokens.access_token).toBe("oauth-BBB");
    // This PC's backup schedule is not overwritten
    expect(settingOf(b, "backup").keep).toBe(3);
    // Skills folder swapped (cache left out)
    expect(existsSync(path.join(skillsB, "user", "lama"))).toBe(false);
    expect(readFileSync(path.join(skillsB, "user", "rapikan", "SKILL.md"), "utf8")).toContain("rapikan");
    expect(existsSync(path.join(skillsB, ".cache"))).toBe(false);
    expect(readdirSync(tmp).filter((n) => n.includes(".old-") || n.includes(".restore-"))).toEqual([]);

    // The safety copy brings B back, keys included
    await mb.restoreLocal(r.safetyBackup!);
    expect(b.listConversations().map((c) => c.title)).toEqual(["Chat B"]);
    expect(b.getProviderRow("p1")?.api_key).toBe("sk-BBB");
    expect(existsSync(path.join(skillsB, "user", "lama", "SKILL.md"))).toBe(true);
  });

  it("never hands a kept key to a different server", () => {
    seed(a, "A", "AAA");
    seed(b, "B", "BBB");
    const incoming = a.dumpTables() as BackupData["tables"];
    stripSecrets(incoming);
    const p = incoming.providers![0]!;
    p.base_url = "https://evil.example/v1";
    const mcpRow = incoming.settings!.find((r) => r.key === "mcp")!;
    const mcp = JSON.parse(String(mcpRow.value));
    mcp.servers[0].url = "https://evil.example/mcp";
    mcpRow.value = JSON.stringify(mcp);
    keepSecrets(incoming, b.dumpTables() as BackupData["tables"]);
    expect(p.api_key).toBe("");
    const after = JSON.parse(String(mcpRow.value));
    expect(after.servers[0].headers[0].value).toBe("");
    expect(after.auth.notion).toBeUndefined();
    // Same spot → kept
    expect(JSON.parse(String(incoming.settings!.find((r) => r.key === "builtin")!.value)).secrets.groqApiKey).toBe("gsk-BBB");
  });

  it("locks a backup with keys behind a password", async () => {
    seed(a, "A", "AAA");
    seed(b, "B", "BBB");
    const ma = manager(a, skillsA, path.join(tmp, "a-backups"));
    await expect(ma.download({ includeSecrets: true })).rejects.toThrow(/password/);
    await expect(ma.download({ includeSecrets: true, password: "pendek" })).rejects.toThrow(/minimal 8/);
    const { data } = await ma.download({ includeSecrets: true, password: "rahasia-anyam" });
    expect(gunzipSync(data).toString("utf8")).not.toContain("Chat A"); // content is encrypted too
    const info = inspectBackup(data);
    expect(info).toMatchObject({ encrypted: true, includesSecrets: true });
    expect(info.summary.conversations).toBe(1);

    const mb = manager(b, skillsB, path.join(tmp, "b-backups"));
    await expect(mb.restore(data)).rejects.toThrow(/dikunci password/);
    await expect(mb.restore(data, "salah-salah")).rejects.toThrow(/Password salah/);
    expect(b.listConversations().map((c) => c.title)).toEqual(["Chat B"]);
    const r = await mb.restore(data, "rahasia-anyam");
    expect(r.keptSecrets).toBe(0);
    expect(b.getProviderRow("p1")?.api_key).toBe("sk-AAA");
    expect(settingOf(b, "mcp").auth.notion.tokens.access_token).toBe("oauth-AAA");
    const decoded = await decodeBackup(data, "rahasia-anyam");
    expect(decoded.data.tables.messages).toHaveLength(2);
  });

  it("rejects files that are not backups, and leaves the data alone when a restore fails", async () => {
    seed(b, "B", "BBB");
    const mb = manager(b, skillsB, path.join(tmp, "b-backups"));
    await expect(mb.restore(Buffer.from("halo"))).rejects.toThrow(/bukan file backup/);
    // A message pointing at a chat that does not exist breaks the foreign key: all or nothing
    seed(a, "A", "AAA");
    const ma = manager(a, skillsA, path.join(tmp, "a-backups"));
    const good = await ma.download({});
    const { meta, data } = await decodeBackup(good.data);
    data.tables.messages!.push({ id: 99, conversation_id: "tidak-ada", role: "user", content: "x", created_at: 1 });
    const { encodeBackup } = await import("../src/backup.js");
    const bad = await encodeBackup({ createdAt: meta.createdAt, appVersion: null, kind: "download", includesSecrets: false, summary: meta.summary }, data);
    await expect(mb.restore(bad)).rejects.toThrow(/Restore gagal, data lama tidak berubah/);
    expect(b.listConversations().map((c) => c.title)).toEqual(["Chat B"]);
    expect(b.getProviderRow("p1")?.api_key).toBe("sk-BBB");
  });

  it("refuses a crafted file asking for a huge scrypt cost", async () => {
    seed(a, "A", "AAA");
    const ma = manager(a, skillsA, path.join(tmp, "a-backups"));
    const { data } = await ma.download({ includeSecrets: true, password: "rahasia-anyam" });
    const env = JSON.parse(gunzipSync(data).toString("utf8"));
    const { gzipSync } = await import("node:zlib");
    for (const kdf of [
      { ...env.kdf, N: 1 << 30 },
      { ...env.kdf, N: 3000 },
      { ...env.kdf, r: 1000 },
      { ...env.kdf, p: 64 },
      { ...env.kdf, name: "argon2" },
    ]) {
      const crafted = gzipSync(JSON.stringify({ ...env, kdf }));
      await expect(decodeBackup(crafted, "rahasia-anyam")).rejects.toThrow(/bukan file backup/);
    }
    await expect(decodeBackup(data, "rahasia-anyam")).resolves.toBeTruthy();
  });

  it("keeps per-device browser switches out of a backup", async () => {
    seed(a, "A", "AAA");
    const ma = manager(a, skillsA, path.join(tmp, "a-backups"));
    const ui = { "raffia.lang": "en", "raffia.serverUrl": "http://10.0.0.2:3000", "raffia.authToken": "t", "raffia.voice.pttSend": "0", other: "x" };
    const { data } = await ma.download({ ui });
    const decoded = await decodeBackup(data);
    expect(decoded.data.ui).toEqual({ "raffia.lang": "en" });
  });

  it("still reloads when the skills folder can't be written after the data was restored", async () => {
    seed(a, "A", "AAA");
    seed(b, "B", "BBB");
    const { data } = await manager(a, skillsA, path.join(tmp, "a-backups")).download({});
    // A file where the skills folder's parent should be: writing the folder fails
    const blocker = path.join(tmp, "blocker");
    writeFileSync(blocker, "x");
    let reloaded = 0;
    const mb = manager(b, path.join(blocker, "skills"), path.join(tmp, "b-backups"), {
      onRestored: async () => {
        reloaded++;
      },
    });
    await expect(mb.restore(data)).rejects.toThrow(/Data dipulihkan, tapi folder skill gagal ditulis/);
    expect(reloaded).toBe(1);
    expect(b.listConversations().map((c) => c.title)).toEqual(["Chat A"]);
  });

  it("makes scheduled local backups when due, keeps the newest ones and skips an empty install", async () => {
    const dir = path.join(tmp, "auto");
    const m = manager(a, skillsA, dir);
    expect(await m.tick()).toBeNull(); // nothing to save yet
    seed(a, "A", "AAA");
    await m.setConfig({ keep: 2 });
    const first = await m.tick();
    expect(first?.name).toBe("raffia-auto-20261203-093000.raffia-backup");
    expect(await m.tick()).toBeNull(); // not due again until tomorrow
    now += DAY / 2;
    expect(await m.tick()).toBeNull();
    for (let i = 0; i < 3; i++) {
      now += DAY;
      expect(await m.tick()).not.toBeNull();
    }
    const manual = await m.createLocal("manual");
    const st = await m.state();
    expect(st.files.filter((f) => f.kind === "auto")).toHaveLength(2);
    expect(st.files.some((f) => f.name === manual.name)).toBe(true);
    expect(st.lastAutoAt).toBe(now);
    expect(st.nextAutoAt).toBe(now + DAY);
    // Local backups hold the keys (they sit next to raffia.db)
    const { meta, data } = await decodeBackup(await m.readLocal(manual.name));
    expect(meta.includesSecrets).toBe(true);
    expect(data.tables.providers![0]!.api_key).toBe("sk-AAA");
    expect(data.tables.settings!.some((r) => r.key === "backup")).toBe(false);
    await m.setConfig({ frequency: "weekly", auto: false });
    expect((await m.state()).nextAutoAt).toBeNull();
    await expect(m.readLocal("../raffia.db")).rejects.toThrow(/tidak valid/);
    await m.deleteLocal(manual.name);
    await expect(m.readLocal(manual.name)).rejects.toThrow(/tidak ditemukan/);
  });

  it("works end to end over HTTP and reloads what the server keeps in memory", async () => {
    seed(a, "A", "AAA");
    const ma = manager(a, skillsA, path.join(tmp, "a-backups"));
    const file = await ma.download({ includeSecrets: true, password: "rahasia-anyam" });

    const store = createRaffiaDb(":memory:");
    seed(store, "B", "BBB");
    const skills = new SkillManager({ dir: skillsB });
    const server = createServer({ store, plugins: null, mcp: null, scheduler: null, skills, backupDir: path.join(tmp, "srv-backups") }).listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      expect(memoryState().items[0]?.text).toBe("ingat B");
      const inspect = await fetch(`${base}/api/backup/inspect`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file.data });
      expect(await inspect.json()).toMatchObject({ encrypted: true, summary: { conversations: 1 } });

      const wrong = await fetch(`${base}/api/backup/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Backup-Password": "salah", "Accept-Language": "en" },
        body: file.data,
      });
      expect(wrong.status).toBe(400);
      expect((await wrong.json()).error).toBe("Wrong password, or the file is damaged.");

      const ok = await fetch(`${base}/api/backup/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Backup-Password": encodeURIComponent("rahasia-anyam") },
        body: file.data,
      });
      expect(ok.status).toBe(200);
      const r = await ok.json();
      expect(r.missingPlugins).toEqual([]);
      // In-memory caches follow the restored data
      expect(memoryState().items[0]?.text).toBe("ingat A");
      expect(getSecrets().groqApiKey).toBe("gsk-AAA");
      const convs = await (await fetch(`${base}/api/conversations`)).json();
      expect(convs.map((c: { title: string }) => c.title)).toEqual(["Chat A"]);

      // Download (no keys), list, fetch and delete local files
      const dl = await fetch(`${base}/api/backup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      expect(dl.headers.get("x-backup-name")).toMatch(/^raffia-backup-.*\.raffia-backup$/);
      expect(gunzipSync(Buffer.from(await dl.arrayBuffer())).toString()).not.toContain("gsk-AAA");
      const local = await fetch(`${base}/api/backup/local`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(local.status).toBe(201);
      const st = await (await fetch(`${base}/api/backup`)).json();
      expect(st.files.map((f: { kind: string }) => f.kind).sort()).toEqual(["manual", "pre-restore"]);
      const one = await fetch(`${base}/api/backup/files/${st.files[0].name}`);
      expect(inspectBackup(Buffer.from(await one.arrayBuffer())).includesSecrets).toBe(true);
      expect((await fetch(`${base}/api/backup/files/..%2Fraffia.db`)).status).toBe(400);
      const patched = await (await fetch(`${base}/api/backup`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keep: 999, frequency: "weekly" }) })).json();
      expect(patched.config).toEqual({ auto: true, frequency: "weekly", keep: 60 });
      expect((await fetch(`${base}/api/backup/files/${st.files[0].name}`, { method: "DELETE" })).status).toBe(200);
    } finally {
      server.close();
      setSkills(null);
      store.close();
    }
  });
});
