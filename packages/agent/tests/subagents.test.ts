/** Subagents (subagent tool), "Setujui dan lanjutkan" until the plan is done, the usage page and the same-file warning. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileDiff } from "@raffia/shared";
import { createRaffiaDb, localDay, metaSub, sharedFilesField } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { getSettings, normalizeAgent, resetSettings, updateSettings } from "../src/settings.js";
import { SUBAGENT_READ_TOOLS, runSubagent, runningSubagents, stepHint } from "../src/subagent.js";
import { buildUsageReport, rangeDays } from "../src/usage_report.js";
import { SharedEdits, SHARED_EDIT_WINDOW_MS } from "../src/shared_edits.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-sub-"));
  process.env.RAFFIA_WORKSPACE = ws;
  delete process.env.RAFFIA_AUTH_TOKEN;
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  rmSync(ws, { recursive: true, force: true });
  if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
  else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
  if (savedEnv.token === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
});

async function startServer(stream: StreamChatFn) {
  const store = createRaffiaDb(":memory:");
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return { store, base };
}

async function chat(base: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "m", accessMode: "danger-full-access", ...body }),
  });
  return res.text();
}

type Call = { name: string; args: Record<string, unknown> };
type Msg = { role: string; content: unknown };

/**
 * Main agent: makes `main` calls one per step, then answers. A subagent (its system prompt says SUBAGENT) makes
 * `sub` calls, then reports. Every call reports token use.
 */
function twoLevel(main: Call[], sub: Call[], opts: { report?: string; answer?: string } = {}) {
  const seen = { mainOffered: [] as string[][], subOffered: [] as string[][], subOutputs: [] as string[], subModels: [] as string[], mainOutputs: [] as string[] };
  let mi = 0;
  let si = 0;
  const stream: StreamChatFn = async function* (messages, tools, model) {
    const sys = String((messages[0] as Msg).content ?? "");
    const isSub = sys.includes("You are a SUBAGENT");
    const last = messages[messages.length - 1] as Msg;
    yield { type: "usage", usage: { input: 100, output: 10 } };
    if (isSub) {
      seen.subOffered.push(tools.map((t) => t.function.name));
      seen.subModels.push(model);
      if (last.role === "tool") seen.subOutputs.push(String(last.content));
      if (si < sub.length) {
        const c = sub[si++];
        yield { type: "tool_call", name: c.name, args: c.args };
        yield { type: "done", text: "" };
      } else {
        const r = opts.report ?? "TODO ada di baris 1";
        yield { type: "text", text: r };
        yield { type: "done", text: r };
      }
      return;
    }
    seen.mainOffered.push(tools.map((t) => t.function.name));
    if (last.role === "tool") seen.mainOutputs.push(String(last.content));
    if (mi < main.length) {
      const c = main[mi++];
      yield { type: "tool_call", name: c.name, args: c.args };
      yield { type: "done", text: "" };
    } else {
      const a = opts.answer ?? "Beres";
      yield { type: "text", text: a };
      yield { type: "done", text: a };
    }
  };
  return { stream, seen };
}

describe("subagents", () => {
  it("runs a read-only subagent, shows its progress and stores its report", async () => {
    writeFileSync(path.join(ws, "a.txt"), "TODO: rapikan");
    const m = twoLevel(
      [{ name: "subagent", args: { title: "Cari TODO", task: "Cari TODO di a.txt dan laporkan barisnya." } }],
      [
        { name: "read_file", args: { path: "a.txt" } },
        { name: "write_file", args: { path: "b.txt", content: "jangan" } },
      ]
    );
    const { store, base } = await startServer(m.stream);
    const sse = await chat(base, { message: "cari TODO" });
    expect(sse).toContain("Beres");

    // the main agent was offered the subagent tool; the subagent only looking tools
    expect(m.seen.mainOffered[0]).toContain("subagent");
    for (const offered of m.seen.subOffered) {
      expect(offered).not.toContain("subagent");
      expect(offered).not.toContain("write_file");
      for (const n of offered) expect(SUBAGENT_READ_TOOLS.has(n)).toBe(true);
    }
    // it read the file, and the write it tried anyway was refused before running
    expect(m.seen.subOutputs[0]).toContain("TODO: rapikan");
    expect(m.seen.subOutputs[1]).toMatch(/tidak tersedia untuk subagen/);
    expect(existsSync(path.join(ws, "b.txt"))).toBe(false);
    // only the report went back to the main agent
    expect(m.seen.mainOutputs[0]).toMatch(/^\[Laporan subagen · Cari TODO · 2 langkah · m\]/);
    expect(m.seen.mainOutputs[0]).toContain("TODO ada di baris 1");
    expect(m.seen.mainOutputs[0]).not.toContain("rapikan");

    // live progress on its row
    expect(sse).toContain('"type":"subagent_progress"');
    expect(sse).toContain('"current":"read_file a.txt"');
    expect(sse).toMatch(/"type":"tool_result","name":"subagent"[^\n]*"sub":\{"steps":2,"model":"m"\}/);

    // stored: one row with its step count and report
    const conv = store.listConversations(null)[0];
    const row = store.getDisplayMessages(conv.id).flatMap((x) => x.activities ?? []).find((a) => a.name === "subagent");
    expect(row?.sub).toEqual({ steps: 2, model: "m" });
    expect(row?.output).toContain("TODO ada di baris 1");

    // its token use counts for the chat and the usage page (2 main + 3 subagent calls)
    expect(store.getConversation(conv.id)?.usage?.calls).toBe(5);
    const rows = store.usageRows("2000-01-01");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: "m", calls: 5, input: 500, output: 50 });
  });

  it("uses the subagents' own model when set, and counts it under that model", async () => {
    const m = twoLevel([{ name: "subagent", args: { title: "x", task: "lihat" } }], []);
    const { store, base } = await startServer(m.stream);
    updateSettings(null, { agent: { subagentModel: "murah" } });
    await chat(base, { message: "halo" });
    expect(m.seen.subModels).toEqual(["murah"]);
    const byModel = Object.fromEntries(store.usageRows("2000-01-01").map((r) => [r.model, r.calls]));
    expect(byModel).toEqual({ m: 2, murah: 1 });
  });

  it("with edits allowed the subagent may change files (following the access mode)", async () => {
    const m = twoLevel([{ name: "subagent", args: { title: "Tulis", task: "Tulis b.txt" } }], [{ name: "write_file", args: { path: "b.txt", content: "ok" } }]);
    const { base } = await startServer(m.stream);
    updateSettings(null, { agent: { subagentEdits: true } });
    await chat(base, { message: "tulis" });
    expect(m.seen.subOffered[0]).toContain("write_file");
    expect(m.seen.subOffered[0]).not.toContain("subagent");
    expect(m.seen.subOffered[0]).not.toContain("terminal");
    expect(existsSync(path.join(ws, "b.txt"))).toBe(true);
  });

  it('"Izinkan subagen" off: no subagent tool, and a call anyway is refused', async () => {
    const m = twoLevel([{ name: "subagent", args: { title: "x", task: "y" } }], []);
    const { base } = await startServer(m.stream);
    updateSettings(null, { agent: { subagents: false } });
    await chat(base, { message: "halo" });
    expect(m.seen.mainOffered[0]).not.toContain("subagent");
    expect(m.seen.mainOutputs[0]).toMatch(/Subagen dimatikan/);
    expect(m.seen.subOffered).toHaveLength(0);
  });

  it("turning it off stops subagents that are still working", async () => {
    const events: string[] = [];
    const done = runSubagent({
      args: { title: "lama", task: "kerja lama" },
      callId: "c1",
      settings: getSettings().agent,
      model: "m",
      mode: "workspace-write",
      onEvent: (e) => events.push(e.type),
      run: (o) =>
        new Promise((_resolve, reject) => {
          o.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    expect(runningSubagents()).toBe(1);
    updateSettings(null, { agent: { subagents: false } });
    const r = await done;
    expect(r.outcome).toBe("stopped");
    expect(r.output).toMatch(/dihentikan/);
    expect(runningSubagents()).toBe(0);
    expect(events).toContain("subagent_progress");
  });

  it("helpers: settings are cleaned, step hints are short, stored meta is read safely", () => {
    const a = normalizeAgent({ subagents: "x" as unknown as boolean, subagentMaxSteps: 999, subagentModel: "  m2 " });
    expect(a.subagents).toBe(true);
    expect(a.subagentEdits).toBe(false);
    expect(a.subagentMaxSteps).toBe(100);
    expect(a.subagentModel).toBe("m2");
    expect(stepHint("read_file", { path: "src/app.ts" })).toBe("read_file src/app.ts");
    expect(stepHint("web_search", { query: "x".repeat(100) }).length).toBeLessThan(75);
    expect(metaSub(JSON.stringify({ sub: { steps: 3.4, model: "m" } }))).toEqual({ steps: 3, model: "m" });
    expect(metaSub("{bad")).toBeUndefined();
    expect(sharedFilesField(JSON.stringify({ sharedFiles: [{ path: "a", conversationId: "c", title: "T", at: 1 }, { nope: 1 }] }))).toEqual({
      sharedFiles: [{ path: "a", conversationId: "c", title: "T", at: 1 }],
    });
  });
});

describe("Setujui dan lanjutkan: a plan run goes on until its tasks are done", () => {
  it("asks once to finish open tasks and keeps the whole reply", async () => {
    const prompts: string[] = [];
    let n = 0;
    const stream: StreamChatFn = async function* (messages) {
      const last = messages[messages.length - 1] as Msg;
      prompts.push(String(last.content));
      n++;
      if (n === 1) {
        yield { type: "text", text: "Tugas 1 beres." };
        yield { type: "done", text: "Tugas 1 beres." };
      } else if (n === 2) {
        yield { type: "tool_call", name: "update_plan", args: { done: [1, 2] } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Semua selesai." };
        yield { type: "done", text: "Semua selesai." };
      }
    };
    const { store, base } = await startServer(stream);
    await chat(base, { message: "Jalankan", planTasks: ["Satu", "Dua"] });
    expect(prompts[1]).toMatch(/^\[Raffia\] Tasks 1, 2 of the approved plan are not ticked yet/);
    expect(n).toBe(3);
    const conv = store.listConversations(null)[0];
    const msgs = store.getDisplayMessages(conv.id);
    const last = msgs[msgs.length - 1];
    expect(last.content).toBe("Tugas 1 beres.\n\nSemua selesai.");
    expect(last.planProgress?.done).toEqual([true, true]);
    // the nudge itself is not stored as the user's message
    expect(msgs.filter((x) => x.role === "user")).toHaveLength(1);
  });

  it("doesn't nag when every task is ticked", async () => {
    let n = 0;
    const stream: StreamChatFn = async function* () {
      n++;
      if (n === 1) {
        yield { type: "tool_call", name: "update_plan", args: { done: [1] } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      }
    };
    const { base } = await startServer(stream);
    await chat(base, { message: "Jalankan", planTasks: ["Satu"] });
    expect(n).toBe(2);
  });
});

describe("usage page", () => {
  it("adds up days and models over the range", () => {
    const now = new Date(2026, 11, 2, 15);
    const days = rangeDays(7, now);
    expect(days).toHaveLength(7);
    expect(days[6]).toBe("2026-12-02");
    expect(days[0]).toBe("2026-11-26");
    const r = buildUsageReport(
      [
        { day: "2026-11-20", providerId: "p", model: "old", input: 9, output: 9, cached: 0, cacheBase: 0, calls: 1 },
        { day: "2026-12-01", providerId: "p", model: "a", input: 100, output: 10, cached: 50, cacheBase: 100, calls: 2 },
        { day: "2026-12-02", providerId: "p", model: "a", input: 100, output: 10, cached: 0, cacheBase: 0, calls: 1 },
        { day: "2026-12-02", providerId: "", model: "b", input: 1000, output: 1, cached: 0, cacheBase: 0, calls: 1, estimated: true },
      ],
      7,
      (id) => (id === "p" ? "Prov" : ""),
      now
    );
    expect(r.days.map((d) => d.calls)).toEqual([0, 0, 0, 0, 0, 2, 2]);
    expect(r.models.map((m) => m.model)).toEqual(["b", "a"]);
    expect(r.models[1]).toMatchObject({ providerName: "Prov", input: 200, output: 20, cached: 50, cacheBase: 100, calls: 3 });
    expect(r.models[0].estimated).toBe(true);
    expect(r.total).toEqual({ input: 1200, output: 21, cached: 50, cacheBase: 100, calls: 4 });
  });

  it("is recorded per day/provider/model and served at /api/usage", async () => {
    const stream: StreamChatFn = async function* () {
      yield { type: "usage", usage: { input: 40, output: 4, cached: 30 } };
      yield { type: "text", text: "hai" };
      yield { type: "done", text: "hai" };
    };
    const { store, base } = await startServer(stream);
    store.recordUsage({ model: "lama", providerId: "x" }, { input: 1, output: 1 }, new Date(2000, 0, 1));
    await chat(base, { message: "halo" });
    await chat(base, { message: "lagi" });
    const rows = store.usageRows(localDay());
    expect(rows).toEqual([{ day: localDay(), providerId: "", model: "m", input: 80, output: 8, cached: 60, cacheBase: 80, calls: 2 }]);
    const res = await fetch(`${base}/api/usage?days=7`);
    const body = (await res.json()) as { days: unknown[]; models: { model: string; providerName: string }[]; total: { calls: number } };
    expect(body.days).toHaveLength(7);
    expect(body.models.map((m) => m.model)).toEqual(["m"]);
    expect(body.total.calls).toBe(2);
    // unknown ranges fall back to 30 days
    const r30 = (await (await fetch(`${base}/api/usage?days=5`)).json()) as { days: unknown[] };
    expect(r30.days).toHaveLength(30);
  });
});

describe("same file changed in two chats", () => {
  const diff = (abs: string): FileDiff => ({ path: path.basename(abs), absPath: abs, kind: "modify", added: 1, removed: 0, hunks: [] });

  it("warns once when another chat changed the file within the window", () => {
    let now = 1_000_000;
    const se = new SharedEdits((id) => (id === "A" ? "Chat A" : "Chat B"), () => now);
    const f = path.join(ws, "src", "x.ts");
    expect(se.note("A", ws, [diff(f)])).toEqual([]);
    now += 1000;
    expect(se.note("A", ws, [diff(f)])).toEqual([]);
    now += 1000;
    expect(se.note("B", ws, [diff(f)])).toEqual([{ path: "src/x.ts", conversationId: "A", title: "Chat A", at: now - 1000 }]);
    // B is now the latest: B again is fine, A again warns about B
    expect(se.note("B", ws, [diff(f)])).toEqual([]);
    expect(se.note("A", ws, [diff(f)])[0]?.conversationId).toBe("B");
    // older than the window: no warning
    now += SHARED_EDIT_WINDOW_MS + 1;
    expect(se.note("B", ws, [diff(f)])).toEqual([]);
  });

  it("shows the warning under the reply (streamed + stored)", async () => {
    const stream: StreamChatFn = async function* (messages) {
      const last = messages[messages.length - 1] as Msg;
      if (last.role === "tool") {
        yield { type: "text", text: "ok" };
        yield { type: "done", text: "ok" };
        return;
      }
      yield { type: "tool_call", name: "write_file", args: { path: "same.txt", content: String(last.content) } };
      yield { type: "done", text: "" };
    };
    const { store, base } = await startServer(stream);
    await chat(base, { message: "satu" });
    const first = store.listConversations(null)[0];
    store.updateConversation(first.id, { title: "Chat pertama" });
    const sse = await chat(base, { message: "dua" });
    expect(sse).toContain('"type":"shared_files"');
    expect(sse).toContain('"title":"Chat pertama"');
    const second = store.listConversations(null).find((c) => c.id !== first.id)!;
    const msgs = store.getDisplayMessages(second.id);
    expect(msgs[msgs.length - 1].sharedFiles?.[0]).toMatchObject({ path: "same.txt", conversationId: first.id, title: "Chat pertama" });
    // the first chat's reply has no warning
    const firstMsgs = store.getDisplayMessages(first.id);
    expect(firstMsgs[firstMsgs.length - 1].sharedFiles).toBeUndefined();
  });
});
