import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { ChatMessage } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { resetSettings, setSettingsForTests, getSettings } from "../src/settings.js";
import { buildTranscript, compactBudget, compactConversation, shouldCompact, SUMMARY_PROMPT, trimBudget, trimToolOutput } from "../src/compact.js";

/** A chat of `turns` user/assistant pairs (each user message ~`size` chars) */
function fillChat(store: RaffiaStore, convId: string, turns: number, size = 400, label = "pesan"): number[] {
  const ids: number[] = [];
  for (let i = 0; i < turns; i++) {
    ids.push(store.addMessage(convId, "user", `${label} ${i} ` + "x".repeat(size)));
    store.addMessage(convId, "assistant", `jawaban ${label} ${i}`);
  }
  return ids;
}

const summarizer = (text = "RINGKASAN: user membuat laporan.xlsx"): { fn: StreamChatFn; calls: { system: string; input: string; tools: number }[] } => {
  const calls: { system: string; input: string; tools: number }[] = [];
  const fn: StreamChatFn = async function* (messages, tools) {
    const m = messages as { role: string; content: string }[];
    calls.push({ system: m[0].content, input: m[1]?.content ?? "", tools: tools.length });
    yield { type: "text", text };
    yield { type: "done", text };
  };
  return { fn, calls };
};

describe("conversation summary in the database", () => {
  let store: RaffiaStore;
  let convId: string;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    convId = store.createConversation(null, "t").id;
  });
  afterEach(() => store.close());

  it("the model gets the summary + newer messages; the app still shows everything with a marker", () => {
    const ids = fillChat(store, convId, 4, 10);
    store.setSummary(convId, ids[2] - 1, "ringkasan lama");
    expect(store.getSummary(convId)).toEqual({ content: "ringkasan lama", uptoId: ids[2] - 1 });
    const agent = store.getAgentMessages(convId);
    expect(agent.map((m) => m.content)).toEqual([expect.stringMatching(/^pesan 2/), "jawaban pesan 2", expect.stringMatching(/^pesan 3/), "jawaban pesan 3"]);
    const shown = store.getDisplayMessages(convId);
    expect(shown.filter((m) => m.role === "user")).toHaveLength(4);
    const marked = shown.filter((m) => m.compactedBefore !== undefined);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ turnId: ids[2], compactedBefore: "ringkasan lama".length });
    store.clearSummary(convId);
    expect(store.getSummary(convId)).toBeUndefined();
    expect(store.getAgentMessages(convId)).toHaveLength(8);
  });

  it("truncating into the summarized part drops the summary; after it keeps it", () => {
    const ids = fillChat(store, convId, 4, 10);
    store.setSummary(convId, ids[2] - 1, "s");
    store.truncateConversation(convId, ids[3]);
    expect(store.getSummary(convId)?.content).toBe("s");
    store.truncateConversation(convId, ids[1]);
    expect(store.getSummary(convId)).toBeUndefined();
  });

  it("a fork keeps the summary only when it goes past the summarized part", () => {
    const ids = fillChat(store, convId, 4, 10);
    store.setSummary(convId, ids[2] - 1, "s");
    const full = store.forkConversation(convId)!;
    const fs = store.getSummary(full.id)!;
    expect(fs.content).toBe("s");
    expect(store.getAgentMessages(full.id)).toHaveLength(4);
    expect(store.getMessageRows(full.id).filter((r) => r.id <= fs.uptoId)).toHaveLength(4);
    const early = store.forkConversation(convId, 1)!; // turns 0–1: all inside the summary → full messages instead
    expect(store.getSummary(early.id)).toBeUndefined();
    expect(store.getAgentMessages(early.id)).toHaveLength(4);
  });
});

describe("compacting", () => {
  let store: RaffiaStore;
  let convId: string;
  beforeEach(() => {
    resetSettings();
    store = createRaffiaDb(":memory:");
    convId = store.createConversation(null, "t").id;
  });
  afterEach(() => {
    store.close();
    resetSettings();
  });

  it("settings: on by default at 80 %, values are clamped", () => {
    const a = getSettings().agent;
    expect(a).toMatchObject({ autoCompact: true, compactAt: 80, contextWindow: null });
    setSettingsForTests({ agent: { compactAt: 10, contextWindow: 50 } });
    expect(getSettings().agent).toMatchObject({ compactAt: 50, contextWindow: 4000 });
    expect(compactBudget({ contextWindow: 10_000, compactAt: 80 })).toBe(8000);
    expect(trimBudget({ contextWindow: 10_000, compactAt: 80, autoCompact: true })).toBe(8000);
    expect(trimBudget({ contextWindow: 10_000, compactAt: 80, autoCompact: false })).toBe(9500);
  });

  it("triggers past the threshold only; summarizes older turns and keeps the newest word for word", async () => {
    // window 4000 tokens, 80 % → 3200; 10 turns × ~1000 chars ≈ 2500 tokens: below
    setSettingsForTests({ agent: { contextWindow: 4000 } });
    const ids = fillChat(store, convId, 10, 1000);
    const base = { store, convId, model: "m", settings: getSettings().agent };
    expect(shouldCompact(base)).toBe(false);
    expect(shouldCompact({ ...base, overheadTokens: 1000 })).toBe(true);
    setSettingsForTests({ agent: { autoCompact: false } });
    expect(shouldCompact({ ...base, settings: getSettings().agent, overheadTokens: 1000 })).toBe(false);
    expect(shouldCompact({ ...base, settings: getSettings().agent, force: true })).toBe(true);

    const s = summarizer();
    const r = await compactConversation({ ...base, streamFn: s.fn });
    expect(r).not.toBeNull();
    // keep budget = 30 % of 4000 = 1200 tokens ≈ 4 turns of ~1000 chars
    expect(r!.fromTurnId).toBe(ids[6]);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ system: SUMMARY_PROMPT, tools: 0 });
    expect(s.calls[0].input).toContain("User: pesan 0");
    expect(s.calls[0].input).not.toContain("pesan 6");
    expect(store.getSummary(convId)?.content).toBe("RINGKASAN: user membuat laporan.xlsx");
    expect(store.getAgentMessages(convId)[0].content).toMatch(/^pesan 6/);

    // the next summary merges the previous one
    fillChat(store, convId, 6, 1000, "baru");
    const s2 = summarizer("RINGKASAN 2");
    const r2 = await compactConversation({ ...base, streamFn: s2.fn });
    expect(s2.calls[0].input).toMatch(/^Previous summary:\nRINGKASAN: user membuat/);
    expect(s2.calls[0].input).not.toContain("pesan 0");
    expect(r2!.fromTurnId).toBeGreaterThan(ids[9]);
    expect(store.getSummary(convId)?.content).toBe("RINGKASAN 2");
  });

  it("nothing older to summarize, an empty answer or an error leave the chat as it was", async () => {
    store.addMessage(convId, "user", "satu-satunya pesan");
    const settings = getSettings().agent;
    expect(await compactConversation({ store, convId, model: "m", settings, streamFn: summarizer().fn, force: true })).toBeNull();
    fillChat(store, convId, 3);
    expect(await compactConversation({ store, convId, model: "m", settings, streamFn: summarizer("  ").fn, force: true })).toBeNull();
    expect(await compactConversation({ store, convId, model: "m", settings, streamFn: summarizer("<think>hmm</think>").fn, force: true })).toBeNull();
    const broken: StreamChatFn = async function* () {
      throw new Error("model down");
    };
    await expect(compactConversation({ store, convId, model: "m", settings, streamFn: broken, force: true })).rejects.toThrow("model down");
    expect(store.getSummary(convId)).toBeUndefined();
    // a reasoning model's thinking is not part of the summary
    await compactConversation({ store, convId, model: "m", settings, streamFn: summarizer("<think>\nhitung dulu\n</think>\n- poin penting").fn, force: true });
    expect(store.getSummary(convId)?.content).toBe("- poin penting");
  });

  it("long tool output is clipped for the summarizer and trimmed inside a long turn", () => {
    const rows = [
      { id: 1, role: "user", content: "cek log", tool_name: null, tool_args: null, tool_result: null },
      { id: 2, role: "assistant", content: "", tool_name: "shell", tool_args: '{"command":"cat big.log"}', tool_result: null },
      { id: 3, role: "tool", content: "", tool_name: "shell", tool_args: null, tool_result: "L".repeat(50_000) },
    ] as Parameters<typeof buildTranscript>[0];
    const text = buildTranscript(rows, 5000);
    expect(text.length).toBeLessThanOrEqual(5000);
    expect(text).toContain("Raffia used tool shell(");

    const big = "B".repeat(20_000);
    const msgs: ChatMessage[] = [{ role: "user", content: "go" }];
    for (let i = 0; i < 6; i++) {
      msgs.push({ role: "assistant", content: "", toolCall: { id: `c${i}`, name: "shell", args: {} } });
      msgs.push({ role: "tool", content: "", toolCallId: `c${i}`, toolResult: big });
    }
    expect(trimToolOutput(msgs, 1_000_000)).toBe(msgs);
    const trimmed = trimToolOutput(msgs, 20_000, "en");
    const results = trimmed.filter((m) => m.role === "tool").map((m) => m.toolResult!);
    expect(results.slice(-3).every((r) => r === big)).toBe(true); // newest stay whole
    expect(results[0]).toMatch(/old tool output trimmed/);
    expect(msgs[2].toolResult).toBe(big); // the input is not changed
  });
});

describe("compacting over HTTP", () => {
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

  it("a long chat is summarized before the next answer; the model gets the summary and the newer messages", async () => {
    const seen: { tools: number; system: string; count: number }[] = [];
    const stream: StreamChatFn = async function* (messages, tools) {
      const m = messages as { role: string; content: string }[];
      seen.push({ tools: tools.length, system: m[0].content, count: m.length });
      const text = tools.length ? "Oke" : "RINGKASAN-UJI";
      yield { type: "text", text };
      yield { type: "done", text };
    };
    await withServer(stream, async (base, store) => {
      setSettingsForTests({ agent: { contextWindow: 8000 } }); // after createServer (it loads the stored settings)
      const convId = store.createConversation(null, "panjang").id;
      fillChat(store, convId, 14, 2000); // ≈ 7000 tokens + overhead → past 80 % of 8000
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "lanjut", model: "m", conversationId: convId }),
      });
      const sse = await res.text();
      expect(sse).toContain('"type":"compact","status":"start"');
      expect(sse).toMatch(/"type":"compact","status":"done","fromTurnId":\d+/);
      expect(sse).toContain("Oke");
      expect(seen[0].tools).toBe(0); // the summary call has no tools
      expect(seen[1].system).toContain("Summary of the earlier conversation");
      expect(seen[1].system).toContain("RINGKASAN-UJI");
      expect(seen[1].count).toBeLessThan(1 + 29);
      const shown = store.getDisplayMessages(convId);
      expect(shown.filter((m) => m.role === "user")).toHaveLength(15);
      expect(shown.filter((m) => m.compactedBefore !== undefined)).toHaveLength(1);
    });
  });

  it("POST /compact summarizes on request; errors are clear", async () => {
    const s = summarizer("RINGKASAN-MANUAL");
    await withServer(s.fn, async (base, store) => {
      const post = (id: string, body: unknown, lang = "id") =>
        fetch(`${base}/api/conversations/${id}/compact`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept-Language": lang },
          body: JSON.stringify(body),
        });
      expect((await post("nope", { model: "m" })).status).toBe(404);
      const convId = store.createConversation(null, "x").id;
      store.addMessage(convId, "user", "halo");
      const none = await post(convId, { model: "m" });
      expect(await none.json()).toEqual({ compacted: false });
      fillChat(store, convId, 3);
      const ok = await post(convId, { model: "m" });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ compacted: true, summaryChars: "RINGKASAN-MANUAL".length });
      expect(store.getSummary(convId)?.content).toBe("RINGKASAN-MANUAL");
    });
  });
});
