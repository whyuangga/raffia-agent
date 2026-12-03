import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { ScheduledTask } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { addMemory, looksSecret, memoryPrompt, memoryState, runMemoryTool, setMemoryConfig, setMemoryStore } from "../src/memory.js";
import { describeWhen, localDateTime, nextRun, normalizeWhen, Scheduler, setScheduler } from "../src/scheduler.js";
import { compareVersions, checkForUpdate, setUpdateConfig, setUpdateStore } from "../src/update.js";
import { runTool } from "../src/tools.js";

async function listen(app: ReturnType<typeof createServer>) {
  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

describe("memory", () => {
  let store: RaffiaStore;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    setMemoryStore(store);
  });
  afterEach(() => {
    setMemoryStore(null);
    store.close();
  });

  it("saves through the tool, dedupes, refuses secrets and persists", () => {
    expect(runMemoryTool({ action: "add", text: "Pengguna memakai Windows 11 dan PowerShell." }).output).toMatch(/^Disimpan \[/);
    expect(runMemoryTool({ action: "add", text: "pengguna memakai windows 11 dan powershell" }).output).toContain("Sudah tersimpan");
    expect(runMemoryTool({ action: "add", text: "API key OpenAI: sk-abcdefghijklmnopqrstuvwx" }).output).toContain("Tidak disimpan");
    expect(looksSecret("password saya adalah hunter22")).toBe(true);
    expect(looksSecret("Pengguna suka jawaban singkat")).toBe(false);

    const id = memoryState().items[0].id;
    expect(runMemoryTool({ action: "update", id, text: "Pengguna memakai Windows 11." }).output).toContain("Diperbarui");
    setMemoryStore(store); // reload from SQLite
    expect(memoryState().items.map((m) => m.text)).toEqual(["Pengguna memakai Windows 11."]);
    expect(memoryState().items[0].source).toBe("chat");
    expect(runMemoryTool({ action: "delete", id }).output).toContain("Dihapus");
    expect(memoryState().items).toHaveLength(0);
  });

  it("injects memories into the system prompt and hides everything when turned off", () => {
    addMemory("Nama pengguna Angga", "user");
    expect(memoryPrompt()).toContain("Nama pengguna Angga");
    expect(memoryPrompt()).toContain('memory action="add"');
    setMemoryConfig({ autoSave: false });
    expect(memoryPrompt()).toContain("Only save a memory when the user explicitly asks");
    setMemoryConfig({ enabled: false });
    expect(memoryPrompt()).toBe("");
    expect(runMemoryTool({ action: "list" }).output).toContain("dimatikan");
  });

  it("serves Settings → Memori over HTTP", async () => {
    const app = createServer({ store, plugins: null, scheduler: null });
    const { base, close } = await listen(app);
    try {
      const created = await fetch(`${base}/api/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Suka tema gelap" }),
      });
      expect(created.status).toBe(201);
      const item = (await created.json()) as { id: string; source: string };
      expect(item.source).toBe("user");
      const edited = await fetch(`${base}/api/memory/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Suka tema gelap dan aksen pink" }),
      });
      expect(((await edited.json()) as { text: string }).text).toBe("Suka tema gelap dan aksen pink");
      const bad = await fetch(`${base}/api/memory`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "token: ghp_aaaaaaaaaaaaaaaaaaaaaaaa" }),
      });
      expect(bad.status).toBe(400);
      expect((await fetch(`${base}/api/memory/${item.id}`, { method: "DELETE" })).status).toBe(204);
      const state = (await (await fetch(`${base}/api/memory`)).json()) as { items: unknown[]; enabled: boolean };
      expect(state.items).toHaveLength(0);
      expect(state.enabled).toBe(true);
    } finally {
      close();
    }
  });
});

describe("schedule math", () => {
  const at = (s: string) => new Date(s).getTime(); // local time

  it("computes the next daily / weekly / interval / once run", () => {
    const now = at("2026-12-02T08:30:00"); // Wednesday
    expect(localDateTime(nextRun({ kind: "daily", time: "07:00", days: [] }, now)!)).toBe("2026-12-03T07:00");
    expect(localDateTime(nextRun({ kind: "daily", time: "09:00", days: [] }, now)!)).toBe("2026-12-02T09:00");
    expect(localDateTime(nextRun({ kind: "daily", time: "17:00", days: [5] }, now)!)).toBe("2026-12-04T17:00");
    expect(localDateTime(nextRun({ kind: "daily", time: "07:00", days: [1, 2, 3, 4, 5] }, at("2026-12-04T08:00:00"))!)).toBe(
      "2026-12-07T07:00"
    );
    expect(nextRun({ kind: "interval", minutes: 30 }, now)).toBe(now + 30 * 60_000);
    expect(localDateTime(nextRun({ kind: "once", at: "2026-12-02T10:15" }, now)!)).toBe("2026-12-02T10:15");
    expect(nextRun({ kind: "once", at: "2026-12-01T10:15" }, now)).toBeNull();
  });

  it("validates and describes schedules", () => {
    expect(() => normalizeWhen({ kind: "interval", minutes: 5 })).toThrow(/minimal 15/);
    expect(() => normalizeWhen({ kind: "daily", time: "25:00" })).toThrow();
    expect(normalizeWhen({ kind: "daily", time: "7.05", days: [0, 1, 2, 3, 4, 5, 6] })).toEqual({ kind: "daily", time: "07:05", days: [] });
    expect(describeWhen({ kind: "daily", time: "07:00", days: [] })).toBe("tiap hari jam 07:00");
    expect(describeWhen({ kind: "daily", time: "16:00", days: [5] })).toBe("tiap Jumat jam 16:00");
    expect(describeWhen({ kind: "daily", time: "07:00", days: [1, 2, 3, 4, 5] })).toBe("tiap Senin–Jumat jam 07:00");
    expect(describeWhen({ kind: "interval", minutes: 120 })).toBe("tiap 2 jam");
    // English UI
    expect(describeWhen({ kind: "daily", time: "07:00", days: [] }, "en")).toBe("every day at 07:00");
    expect(describeWhen({ kind: "daily", time: "16:00", days: [5] }, "en")).toBe("every Friday at 16:00");
    expect(describeWhen({ kind: "daily", time: "07:00", days: [1, 2, 3, 4, 5] }, "en")).toBe("every Monday–Friday at 07:00");
    expect(describeWhen({ kind: "interval", minutes: 120 }, "en")).toBe("every 2 hours");
    expect(describeWhen({ kind: "interval", minutes: 60 }, "en")).toBe("every hour");
    expect(describeWhen({ kind: "interval", minutes: 45 }, "en")).toBe("every 45 minutes");
    expect(describeWhen({ kind: "once", at: "2026-12-03T09:00" }, "en")).toBe("once, 2026-12-03 09:00");
  });
});

describe("scheduler", () => {
  let store: RaffiaStore;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
  });
  afterEach(() => {
    setScheduler(null);
    store.close();
  });

  it("runs due tasks one at a time, reschedules, catches up recent misses and skips old ones", async () => {
    let now = new Date("2026-12-02T06:59:00").getTime();
    const ran: string[] = [];
    const s = new Scheduler({
      store,
      now: () => now,
      run: async (t) => {
        ran.push(t.name);
        return { conversationId: `c-${t.name}` };
      },
    });
    const daily = s.create({ name: "pagi", prompt: "ringkas berita", when: { kind: "daily", time: "07:00", days: [] }, model: "m" });
    const once = s.create({ name: "sekali", prompt: "x", when: { kind: "once", at: "2026-12-02T07:00" }, model: "m" });
    expect(localDateTime(daily.nextRunAt!)).toBe("2026-12-02T07:00");

    await s.tick();
    expect(ran).toEqual([]);

    now = new Date("2026-12-02T07:00:20").getTime();
    await s.tick();
    expect(ran).toEqual(["pagi", "sekali"]);
    const d = s.get(daily.id)!;
    expect(d.lastStatus).toBe("ok");
    expect(d.lastConversationId).toBe("c-pagi");
    expect(d.runCount).toBe(1);
    expect(localDateTime(d.nextRunAt!)).toBe("2026-12-03T07:00");
    const o = s.get(once.id)!;
    expect(o.enabled).toBe(false);
    expect(o.nextRunAt).toBeNull();

    // Raffia was off for two days: the missed run is too old, so it is skipped (not run twice)
    now = new Date("2026-12-05T08:00:00").getTime();
    await s.tick();
    expect(ran).toEqual(["pagi", "sekali"]);
    expect(s.get(daily.id)!.lastError).toContain("Terlewat");
    expect(localDateTime(s.get(daily.id)!.nextRunAt!)).toBe("2026-12-06T07:00");

    // PC turned on at 09:30, 2.5 h after 07:00: caught up once
    now = new Date("2026-12-06T09:30:00").getTime();
    await s.tick();
    expect(ran).toEqual(["pagi", "sekali", "pagi"]);

    // Persisted
    const again = new Scheduler({ store, now: () => now, run: async () => ({ conversationId: "x" }) });
    expect(again.list().map((t) => t.name)).toEqual(["pagi", "sekali"]);
  });

  it("records errors and interrupted runs", async () => {
    const s = new Scheduler({
      store,
      run: async () => {
        throw new Error("model 429");
      },
    });
    const t = s.create({ name: "x", prompt: "y", when: { kind: "interval", minutes: 60 }, model: "m" });
    await s.runNow(t.id);
    expect(s.get(t.id)!.lastStatus).toBe("error");
    expect(s.get(t.id)!.lastError).toBe("model 429");

    store.setSetting("schedules", JSON.stringify([{ ...s.get(t.id)!, lastStatus: "running" }]));
    const reloaded = new Scheduler({ store, run: async () => ({ conversationId: "c" }) });
    expect(reloaded.get(t.id)!.lastStatus).toBe("error");
    expect(reloaded.get(t.id)!.lastError).toContain("Terputus");
  });

  it("creates tasks from chat with the chat's model and mode; approval outside Full access; none inside scheduled runs", async () => {
    const s = new Scheduler({ store, run: async () => ({ conversationId: "c" }) });
    setScheduler(s);
    const chat = { model: "gemini-2.5-flash", providerId: "p1", folderId: null };
    const asked: string[] = [];

    const denied = await runTool(
      "schedule_task",
      { name: "Berita", prompt: "Ringkas berita teknologi", time: "07:00" },
      { mode: "workspace-write", chat, confirm: async (tool) => (asked.push(tool), false) }
    );
    expect(asked).toEqual(["schedule_task"]);
    expect(denied.output).toContain("menolak");
    expect(s.list()).toHaveLength(0);

    const full = await runTool(
      "schedule_task",
      { name: "Repo", prompt: "Cek repo X", time: "16:00", days: [5] },
      { mode: "danger-full-access", chat }
    );
    expect(full.output).toContain("Tugas dibuat");
    expect(full.output).toContain("tiap Jumat jam 16:00");
    const [task] = s.list() as ScheduledTask[];
    expect(task.model).toBe("gemini-2.5-flash");
    expect(task.providerId).toBe("p1");
    expect(task.accessMode).toBe("danger-full-access");

    const list = await runTool("list_tasks", {}, { mode: "read-only" });
    expect(list.output).toContain(`[${task.id}] Repo`);

    const nested = await runTool("schedule_task", { prompt: "x", time: "07:00" }, { mode: "danger-full-access", chat: { ...chat, scheduled: true } });
    expect(nested.output).toContain("tidak bisa");

    const paused = await runTool("cancel_task", { id: task.id, action: "pause" }, { mode: "danger-full-access" });
    expect(paused.output).toContain("(dijeda)");
  });

  it("a scheduled run becomes a new chat with the prompt and the reply", async () => {
    const seen: string[] = [];
    const mockStream: StreamChatFn = async function* (msgs) {
      const sys = String((msgs as { role: string; content: unknown }[])[0].content);
      seen.push(sys);
      yield { type: "text", text: "Ringkasan: semua aman." };
      yield { type: "done", text: "Ringkasan: semua aman." };
    };
    const app = createServer({ store, streamFn: mockStream, plugins: null });
    const { base, close } = await listen(app);
    try {
      const res = await fetch(`${base}/api/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Berita", prompt: "Ringkas berita", when: { kind: "daily", time: "07:00", days: [] }, model: "m" }),
      });
      expect(res.status).toBe(201);
      const t = (await res.json()) as ScheduledTask;
      expect((await fetch(`${base}/api/schedules/${t.id}/run`, { method: "POST" })).status).toBe(202);
      for (let i = 0; i < 50; i++) {
        const [cur] = (await (await fetch(`${base}/api/schedules`)).json()) as ScheduledTask[];
        if (cur.lastStatus === "ok" || cur.lastStatus === "error") break;
        await new Promise((r) => setTimeout(r, 20));
      }
      const [done] = (await (await fetch(`${base}/api/schedules`)).json()) as ScheduledTask[];
      expect(done.lastStatus).toBe("ok");
      const conv = store.getConversation(done.lastConversationId!)!;
      expect(conv.title).toMatch(/^⏰ Berita · /);
      const msgs = store.getDisplayMessages(conv.id);
      expect(msgs[0]).toMatchObject({ role: "user", content: "Ringkas berita" });
      expect(msgs.at(-1)).toMatchObject({ role: "assistant", content: "Ringkasan: semua aman." });
      expect(seen[0]).toContain("unattended scheduled task");
      expect(seen[0]).toContain("Current local time");
    } finally {
      close();
    }
  });
});

describe("update check", () => {
  let store: RaffiaStore;
  const prev = process.env.RAFFIA_APP_VERSION;
  const prevTokens = { a: process.env.GITHUB_TOKEN, b: process.env.GH_TOKEN, c: process.env.RAFFIA_GITHUB_TOKEN };
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    process.env.RAFFIA_APP_VERSION = "0.1.9";
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    delete process.env.RAFFIA_GITHUB_TOKEN;
    setUpdateStore(store);
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.RAFFIA_APP_VERSION;
    else process.env.RAFFIA_APP_VERSION = prev;
    if (prevTokens.a !== undefined) process.env.GITHUB_TOKEN = prevTokens.a;
    if (prevTokens.b !== undefined) process.env.GH_TOKEN = prevTokens.b;
    if (prevTokens.c !== undefined) process.env.RAFFIA_GITHUB_TOKEN = prevTokens.c;
    store.close();
  });

  it("moves a repo saved as whyuangga/rune-agent (before the rename) to the new name", async () => {
    store.setSetting(
      "update",
      JSON.stringify({ repo: "whyuangga/rune-agent", token: "t", autoCheck: false, cache: { latest: "0.1.35", url: "https://github.com/whyuangga/rune-agent/releases/tag/v0.1.35", checkedAt: 1 } })
    );
    setUpdateStore(store);
    let asked = "";
    const info = await checkForUpdate({
      force: true,
      fetchImpl: (async (u: string) => {
        asked = String(u);
        return new Response(JSON.stringify({ tag_name: "v0.1.40", html_url: "https://github.com/whyuangga/raffia-agent/releases/tag/v0.1.40", assets: [] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(asked).toContain("/repos/whyuangga/raffia-agent/");
    expect(info.latest).toBe("0.1.40");
    const saved = JSON.parse(store.getSetting("update") ?? "{}");
    expect(saved.repo).toBe("whyuangga/raffia-agent");
    expect(saved.token).toBe("t");
    expect(saved.autoCheck).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("rune-agent");
  });

  it("keeps a custom repo", () => {
    store.setSetting("update", JSON.stringify({ repo: "someone/fork" }));
    setUpdateStore(store);
    setUpdateConfig({ autoCheck: true });
    expect(JSON.parse(store.getSetting("update") ?? "{}").repo).toBe("someone/fork");
  });

  it("compares versions", () => {
    expect(compareVersions("0.1.12", "0.1.9")).toBe(1);
    expect(compareVersions("v0.2.0", "0.1.99")).toBe(1);
    expect(compareVersions("0.1.9", "0.1.9")).toBe(0);
    expect(compareVersions("0.1.10-beta", "0.1.10")).toBe(-1);
  });

  it("finds a newer release with the saved token and reports 404 for a private repo without one", async () => {
    const auth: (string | null)[] = [];
    const f = (async (_url: string | URL, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      auth.push(h.Authorization ?? null);
      if (!h.Authorization) return new Response("{}", { status: 404 });
      return Response.json({
        tag_name: "v0.1.12",
        html_url: "https://github.com/whyuangga/raffia-agent/releases/tag/v0.1.12",
        body: "Perubahan",
        assets: [{ name: "latest.yml" }, { name: "Raffia-Setup-0.1.12.exe", browser_download_url: "https://github.com/x/Raffia-Setup-0.1.12.exe" }],
      });
    }) as typeof fetch;

    setUpdateConfig({ token: "" });
    const noToken = await checkForUpdate({ force: true, fetchImpl: f });
    // Without a token (and no gh CLI login in CI) the private repo looks missing
    if (auth[0] === null) {
      expect(noToken.available).toBe(false);
      expect(noToken.error).toContain("privat");
    }

    setUpdateConfig({ token: "github_pat_test" });
    const ok = await checkForUpdate({ force: true, fetchImpl: f });
    expect(auth.at(-1)).toBe("Bearer github_pat_test");
    expect(ok).toMatchObject({ current: "0.1.9", latest: "0.1.12", available: true, hasToken: true, error: null });
    expect(ok.downloadUrl).toBe("https://github.com/x/Raffia-Setup-0.1.12.exe");
  });
});
