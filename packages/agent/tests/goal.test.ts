/** /goal (plan item 28): keep working until a separate checker agrees, within round/token limits. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AgentLoopSettings, GoalState } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { DEFAULT_SETTINGS, resetSettings, setSettingsForTests, updateSettings } from "../src/settings.js";
import { afterCheck, checkGoal, GOAL_CHECK_PROMPT, goalPrompt, nextRoundPrompt, parseVerdict, pauseReason, resumeGoal, resumePrompt, startGoal } from "../src/goal.js";

const S: AgentLoopSettings = { ...DEFAULT_SETTINGS.agent, goalMaxRounds: 3, goalMaxTokens: 1000 };

describe("goal state", () => {
  it("start, prompt for the agent, and the checker's verdict", () => {
    const g = startGoal("  semua tes hijau  ", true, 7, 500, S, 1);
    expect(g).toMatchObject({ text: "semua tes hijau", check: true, status: "running", rounds: 0, maxRounds: 3, tokensAtStart: 500, startId: 7 });
    expect(goalPrompt(g)).toContain("semua tes hijau");
    expect(goalPrompt(g)).toContain("runs the project's tests");
    expect(goalPrompt({ ...g, missing: "tes login" })).toContain("tes login");
  });

  it("reads JSON answers, also fenced or with text around; else a best guess; else nothing", () => {
    expect(parseVerdict('{"done": true, "reason": "ok", "missing": ""}')).toEqual({ done: true, reason: "ok", missing: "" });
    expect(parseVerdict('Hasil:\n```json\n{"done": false, "reason": "belum", "missing": "tes"}\n```')).toEqual({ done: false, reason: "belum", missing: "tes" });
    expect(parseVerdict('<think>{"done": true}</think>{"done": "false", "reason": "x"}')?.done).toBe(false);
    expect(parseVerdict("done: true")?.done).toBe(true);
    expect(parseVerdict("entahlah")).toBeNull();
  });

  it("after a check: done, another round, or paused at the round or token limit", () => {
    const g = startGoal("x", false, 1, 0, S);
    expect(afterCheck(g, { done: true, reason: "beres", missing: "" }, 10, null).status).toBe("done");
    const r1 = afterCheck(g, { done: false, reason: "r", missing: "kurang A" }, 10, null);
    expect(r1).toMatchObject({ status: "running", rounds: 1, missing: "kurang A" });
    expect(nextRoundPrompt(r1, "id")).toContain("putaran 1/3");
    expect(nextRoundPrompt(r1, "id")).toContain("kurang A");
    const r3 = afterCheck({ ...r1, rounds: 2 }, { done: false, reason: "r", missing: "m" }, 10, null);
    expect(r3.status).toBe("paused");
    expect(pauseReason(r3, 10, "en")).toContain("3 rounds");
    const tok = afterCheck(g, { done: false, reason: "r", missing: "m" }, 1500, null);
    expect(tok.status).toBe("paused");
    expect(pauseReason(tok, 1500, "id")).toContain("token");
    const test = afterCheck(g, { done: false, reason: "", missing: "" }, 0, { command: "npm test", ok: false, exitCode: 1, output: "" });
    expect(test).toMatchObject({ checkCommand: "npm test", checkOk: false });
  });

  it("Lanjutkan: new rounds and a new token budget, the goal and what is missing kept", () => {
    const paused: GoalState = { ...startGoal("x", false, 1, 0, S), status: "paused", rounds: 3, missing: "m" };
    const g = resumeGoal(paused, 2000, { ...S, goalMaxRounds: 5 });
    expect(g).toMatchObject({ status: "running", rounds: 0, maxRounds: 5, tokensAtStart: 2000, missing: "m", text: "x" });
    expect(resumePrompt(g, "en")).toContain("Continue the goal: x");
  });
});

describe("the checker", () => {
  let store: RaffiaStore;
  beforeEach(() => (store = createRaffiaDb(":memory:")));
  afterEach(() => store.close());

  it("reads the work since the goal started, without tools; failing tests are never done", async () => {
    const convId = store.createConversation(null, "t").id;
    store.addMessage(convId, "user", "pesan lama sebelum target");
    const startId = store.addMessage(convId, "user", "🎯 perbaiki login");
    store.addMessage(convId, "assistant", "Login sudah diperbaiki");
    const seen: { system: string; input: string; tools: number }[] = [];
    const say = (text: string): StreamChatFn =>
      async function* (messages, tools) {
        const m = messages as { content: string }[];
        seen.push({ system: m[0].content, input: m[1].content, tools: tools.length });
        yield { type: "text", text };
        yield { type: "usage", usage: { input: 10, output: 5 } };
        yield { type: "done", text };
      };
    const goal = startGoal("perbaiki login", true, startId, 0, S);
    const v = await checkGoal({ store, convId, goal, model: "m", settings: S, streamFn: say('{"done": true, "reason": "ok", "missing": ""}') });
    expect(v.done).toBe(true);
    expect(seen[0]).toMatchObject({ system: GOAL_CHECK_PROMPT, tools: 0 });
    expect(seen[0].input).toContain("Login sudah diperbaiki");
    expect(seen[0].input).not.toContain("pesan lama");
    const failing = await checkGoal({
      store,
      convId,
      goal,
      model: "m",
      settings: S,
      lang: "id",
      test: { command: "npm test", ok: false, exitCode: 1, output: "1 failed" },
      streamFn: say('{"done": true, "reason": "ok"}'),
    });
    expect(failing.done).toBe(false);
    expect(failing.missing).toContain("npm test");
    expect(seen[1].input).toContain("FAILED (exit 1)");
    await expect(checkGoal({ store, convId, goal, model: "m", settings: S, streamFn: say("hmm") })).rejects.toThrow();
  });
});

describe("goal over HTTP", () => {
  beforeEach(() => resetSettings());
  afterEach(() => resetSettings());

  async function withServer<T>(stream: StreamChatFn, run: (base: string, store: RaffiaStore) => Promise<T>): Promise<T> {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      return await run(base, store);
    } finally {
      server.close();
      store.close();
    }
  }

  const events = (sse: string) =>
    sse
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);

  it("start → the agent works with the goal in its prompt → checker says not done → next round prompt; then done", async () => {
    const verdicts = ['{"done": false, "reason": "belum", "missing": "tes login"}', '{"done": true, "reason": "beres", "missing": ""}'];
    const systems: string[] = [];
    const stream: StreamChatFn = async function* (messages, tools) {
      if (!tools.length) {
        const text = verdicts.shift()!;
        yield { type: "text", text };
        yield { type: "done", text };
        return;
      }
      systems.push((messages[0] as { content: string }).content);
      yield { type: "text", text: "Dikerjakan" };
      yield { type: "done", text: "Dikerjakan" };
    };
    await withServer(stream, async (base, store) => {
      setSettingsForTests({ agent: { goalMaxRounds: 4 } });
      const post = (body: object) => fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.text());
      const first = events(await post({ message: "🎯 perbaiki login", model: "m", goal: { text: "perbaiki login" } }));
      const goals = first.filter((e) => e.type === "goal");
      expect(goals[0].goal).toMatchObject({ status: "running", rounds: 0, maxRounds: 4 });
      expect(goals.some((e) => e.checking)).toBe(true);
      const last = goals.at(-1)!;
      expect(last.goal).toMatchObject({ status: "running", rounds: 1, missing: "tes login" });
      expect(String(last.prompt)).toContain("tes login");
      expect(systems[0]).toContain("Goal mode (/goal)");
      const convId = (first.find((e) => e.type === "conversation")!.conversation as { id: string }).id;
      const second = events(await post({ message: String(last.prompt), model: "m", conversationId: convId }));
      const done = second.filter((e) => e.type === "goal").at(-1)!;
      expect(done.goal).toMatchObject({ status: "done", rounds: 2 });
      expect(done.prompt).toBeUndefined();
      expect(store.getConversation(convId)?.goal?.status).toBe("done");
      // A finished goal can't be continued; it can be removed
      expect((await fetch(`${base}/api/conversations/${convId}/goal/continue`, { method: "POST" })).status).toBe(404);
      expect((await fetch(`${base}/api/conversations/${convId}/goal`, { method: "DELETE" })).status).toBe(200);
      expect(store.getConversation(convId)?.goal).toBeUndefined();
    });
  });

  it("a checker failure pauses the goal with the reason; Lanjutkan resumes it with a prompt", async () => {
    const stream: StreamChatFn = async function* (_messages, tools) {
      if (!tools.length) throw new Error("401 invalid api key");
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    await withServer(stream, async (base, store) => {
      const sse = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "🎯 x", model: "m", goal: { text: "x" } }),
      }).then((r) => r.text());
      const ev = events(sse);
      const last = ev.filter((e) => e.type === "goal").at(-1)!;
      expect(last.goal).toMatchObject({ status: "paused" });
      expect(String(last.note)).toContain("401 invalid api key");
      const convId = (ev.find((e) => e.type === "conversation")!.conversation as { id: string }).id;
      const r = await fetch(`${base}/api/conversations/${convId}/goal/continue`, { method: "POST" });
      const body = (await r.json()) as { goal: GoalState; prompt: string };
      expect(body.goal.status).toBe("running");
      expect(body.prompt).toContain("x");
      expect(store.getConversation(convId)?.goal?.status).toBe("running");
    });
  });

  it("the checker uses the chat model, not the separate summarizer model", async () => {
    const models: string[] = [];
    const stream: StreamChatFn = async function* (_messages, tools, model) {
      models.push(`${tools.length ? "turn" : "check"}:${model}`);
      const text = tools.length ? "selesai" : '{"done": true, "reason": "ok", "missing": ""}';
      yield { type: "text", text };
      yield { type: "done", text };
    };
    await withServer(stream, async (base, store) => {
      updateSettings(store, { agent: { compactModel: "cheap-summarizer" } });
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "🎯 x", model: "main-model", goal: { text: "x" } }),
      }).then((r) => r.text());
      expect(models).toEqual(["turn:main-model", "check:main-model"]);
    });
  });
});
