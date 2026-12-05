/** Plan mode: research only + propose a plan (changes blocked by the app), then carry it out with ticked tasks. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb, planProgressField } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { PLAN_ALLOWED, parsePlan, sanitizeTasks, tickTasks } from "../src/plan.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-plan-"));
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

/** A model that makes the given tool calls one per turn, then answers; records the tools it was offered. */
function scripted(calls: Call[], answer = "Selesai") {
  const offered: string[][] = [];
  const outputs: string[] = [];
  let i = 0;
  const stream: StreamChatFn = async function* (messages, tools) {
    offered.push(tools.map((t) => t.function.name));
    const last = messages[messages.length - 1] as { role: string; content: unknown };
    if (last.role === "tool") outputs.push(String(last.content));
    if (i < calls.length) {
      const c = calls[i++];
      yield { type: "tool_call", name: c.name, args: c.args };
      yield { type: "done", text: "" };
    } else {
      yield { type: "text", text: answer };
      yield { type: "done", text: answer };
    }
  };
  return { stream, offered, outputs };
}

describe("Plan mode over HTTP", () => {
  it("offers only looking tools, blocks changes, and keeps the proposed plan", async () => {
    writeFileSync(path.join(ws, "a.txt"), "halo");
    const m = scripted([
      { name: "read_file", args: { path: "a.txt" } },
      { name: "write_file", args: { path: "b.txt", content: "jangan" } },
      { name: "shell", args: { command: "echo x > c.txt" } },
      { name: "edit_file", args: { path: "a.txt", old_text: "halo", new_text: "rusak" } },
      { name: "propose_plan", args: { summary: "  Ubah a.txt  ", tasks: ["Edit a.txt", "", "  Cek hasil "], files: ["a.txt"], notes: [] } },
    ]);
    const { store, base } = await startServer(m.stream);
    const sse = await chat(base, { message: "rencanakan", plan: true });
    expect(sse).toContain("Selesai");

    // only the looking tools + propose_plan were offered
    const offered = m.offered[0];
    expect(offered).toContain("propose_plan");
    expect(offered).toContain("read_file");
    expect(offered).not.toContain("write_file");
    expect(offered).not.toContain("shell");
    expect(offered).not.toContain("update_plan");
    for (const n of offered) expect(PLAN_ALLOWED.has(n) || n === "propose_plan").toBe(true);

    // tools that change things were refused before running: nothing changed on disk
    expect(m.outputs[0]).toContain("halo");
    expect(m.outputs[1]).toMatch(/Diblokir: mode Rencana/);
    expect(m.outputs[2]).toMatch(/Diblokir: mode Rencana/);
    expect(m.outputs[3]).toMatch(/Diblokir: mode Rencana/);
    expect(existsSync(path.join(ws, "b.txt"))).toBe(false);
    expect(existsSync(path.join(ws, "c.txt"))).toBe(false);
    expect(readFileSync(path.join(ws, "a.txt"), "utf8")).toBe("halo");
    expect(m.outputs[4]).toMatch(/Rencana \(2 tugas\) ditampilkan/);

    // the cleaned-up plan is stored with the reply (the plan card after a reload)
    const conv = store.listConversations(null)[0];
    const steps = store.getDisplayMessages(conv.id).flatMap((x) => x.activities ?? []);
    const plan = steps.find((a) => a.name === "propose_plan");
    expect(plan?.args).toEqual({ summary: "Ubah a.txt", tasks: ["Edit a.txt", "Cek hasil"], files: ["a.txt"] });
  });

  it("without Plan mode the plan tools aren't offered", async () => {
    const m = scripted([]);
    const { base } = await startServer(m.stream);
    await chat(base, { message: "halo" });
    expect(m.offered[0]).toContain("write_file");
    expect(m.offered[0]).not.toContain("propose_plan");
    expect(m.offered[0]).not.toContain("update_plan");
  });

  it("carries out an approved plan and ticks the tasks off (streamed + stored)", async () => {
    const m = scripted([
      { name: "write_file", args: { path: "b.txt", content: "ok" } },
      { name: "update_plan", args: { done: [1] } },
      { name: "update_plan", args: { done: [1, 9, "x"] } },
    ]);
    const { store, base } = await startServer(m.stream);
    const sse = await chat(base, { message: "Jalankan rencana", planTasks: ["Tulis b.txt", " ", "Laporkan"], plan: false });
    expect(m.offered[0]).toContain("update_plan");
    expect(m.offered[0]).not.toContain("propose_plan");
    expect(readFileSync(path.join(ws, "b.txt"), "utf8")).toBe("ok");
    expect(sse).toContain('"type":"plan_progress","tasks":["Tulis b.txt","Laporkan"],"done":[false,false]');
    expect(sse).toContain('"type":"plan_progress","tasks":["Tulis b.txt","Laporkan"],"done":[true,false]');
    expect(m.outputs[1]).toBe("1/2 tugas selesai. Berikutnya: 2. Laporkan");
    const conv = store.listConversations(null)[0];
    const msgs = store.getDisplayMessages(conv.id);
    expect(msgs[msgs.length - 1].planProgress).toEqual({ tasks: ["Tulis b.txt", "Laporkan"], done: [true, false] });
  });
});

describe("plan helpers", () => {
  it("cleans plans and task lists", () => {
    expect(sanitizeTasks(["  a ", "", 3, "b"])).toEqual(["a", "b"]);
    expect(sanitizeTasks([])).toBeNull();
    expect(sanitizeTasks("a")).toBeNull();
    expect(sanitizeTasks(Array.from({ length: 50 }, (_, i) => `t${i}`))?.length).toBe(30);
    expect(parsePlan({ summary: "x", tasks: [] })).toHaveProperty("error");
    expect(parsePlan({ summary: "", tasks: ["a"] }, "en")).toEqual({ error: expect.stringMatching(/incomplete/) });
    expect(parsePlan({ summary: "x", tasks: ["a"], files: "nope" })).toEqual({ summary: "x", tasks: ["a"] });
  });

  it("ticks tasks and keeps earlier ticks", () => {
    const r = tickTasks([true, false, false], ["a", "b", "c"], { done: [3] }, "en");
    expect(r.done).toEqual([true, false, true]);
    expect(r.output).toBe("2/3 tasks done. Next: 2. b");
    expect(tickTasks(r.done, ["a", "b", "c"], { task: 2 }, "en").output).toBe("All 3 tasks done.");
    expect(tickTasks([false], ["a"], { done: [0, -1, 2] }).done).toEqual([false]);
  });

  it("reads stored progress and ignores bad data", () => {
    expect(planProgressField(JSON.stringify({ planProgress: { tasks: ["a", "b"], done: [true] } }))).toEqual({
      planProgress: { tasks: ["a", "b"], done: [true, false] },
    });
    expect(planProgressField(JSON.stringify({ planProgress: { tasks: [], done: [] } }))).toEqual({});
    expect(planProgressField("{bad")).toEqual({});
    expect(planProgressField(null)).toEqual({});
  });
});
