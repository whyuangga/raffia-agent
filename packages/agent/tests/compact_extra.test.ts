/**
 * Percakapan panjang (plan item 33 parts 1 + 2): "Ringkas" / "Buang yang lama" / "Ringkas lalu buang",
 * a number of recent turns kept intact, asking first, pins and "Ingat lagi semua".
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { ChatMessage } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { resetSettings, setSettingsForTests, getSettings } from "../src/settings.js";
import { compactConversation, dropNote, pinnedPrompt, shouldCompact, summaryPrompt, type CompactOptions } from "../src/compact.js";

function fillChat(store: RaffiaStore, convId: string, turns: number, size = 400, label = "pesan"): number[] {
  const ids: number[] = [];
  for (let i = 0; i < turns; i++) {
    ids.push(store.addMessage(convId, "user", `${label} ${i} ` + "x".repeat(size)));
    store.addMessage(convId, "assistant", `jawaban ${label} ${i}`);
  }
  return ids;
}

const summarizer = (text = "RINGKASAN-UJI") => {
  const calls: number[] = [];
  const fn: StreamChatFn = async function* () {
    calls.push(1);
    yield { type: "text", text };
    yield { type: "done", text };
  };
  return { fn, calls };
};

describe("buang yang lama (drop, free)", () => {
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

  it("no summary request: the older messages are simply left out with a note, and stay searchable", async () => {
    setSettingsForTests({ agent: { contextWindow: 4000, compactMode: "drop" } });
    const ids = fillChat(store, convId, 10, 1000);
    const s = summarizer();
    const r = await compactConversation({ store, convId, model: "m", settings: getSettings().agent, streamFn: s.fn });
    expect(s.calls).toHaveLength(0); // free: nothing is asked of a provider
    expect(r).toMatchObject({ droppedAll: true, parts: 0, fromTurnId: ids[6] });
    expect(r!.dropped).toBeGreaterThan(0);
    const note = store.getSummary(convId)!.content;
    expect(note).toContain("left out to fit the context window");
    expect(note).toContain("still stored");
    expect(note).toContain("search_chats");
    expect(dropNote(3, true)).toContain("3 message(s) are no longer sent");
    expect(dropNote(3, false)).toContain("3 message(s) could not be summarized");
    // The model only sees the newest turns …
    expect(store.getAgentMessages(convId)[0].content).toMatch(/^pesan 6/);
    // … the app still shows everything with a marker …
    const shown = store.getDisplayMessages(convId);
    expect(shown.filter((m) => m.compactedBefore !== undefined)).toHaveLength(1);
    expect(shown.filter((m) => m.role === "user")).toHaveLength(10);
    // … and nothing is lost: the old words can still be found
    expect(store.searchMessages(["pesan 0"])).toHaveLength(2); // the question and its answer
    // "Ingat lagi semua" brings it all back
    store.clearSummary(convId);
    expect(store.getAgentMessages(convId)).toHaveLength(20);
    expect(store.getDisplayMessages(convId).some((m) => m.compactedBefore !== undefined)).toBe(false);
  });

  it("ringkas lalu buang (summarize_drop): a failing summarizer still lets go of the rest with the marker", async () => {
    setSettingsForTests({ agent: { contextWindow: 4000, compactMode: "summarize_drop" } });
    fillChat(store, convId, 10, 1000);
    const fail: StreamChatFn = async function* () {
      throw new Error("401 invalid api key");
    };
    const r = await compactConversation({ store, convId, model: "m", settings: getSettings().agent, streamFn: fail, retryDelayMs: 0 });
    expect(r).toMatchObject({ dropped: expect.any(Number), error: "401 invalid api key", parts: 0 });
    expect(store.getSummary(convId)!.content).toContain("could not be summarized");
  });

  it("a number of recent turns kept intact (compactKeepTurns)", async () => {
    setSettingsForTests({ agent: { contextWindow: 4000, compactKeepTurns: 2 } });
    const ids = fillChat(store, convId, 10, 1000);
    const s = summarizer();
    const r = await compactConversation({ store, convId, model: "m", settings: getSettings().agent, streamFn: s.fn });
    // Exactly the newest 2 turns stay word for word, whatever their size
    expect(r!.fromTurnId).toBe(ids[8]);
    expect(store.getAgentMessages(convId)[0].content).toMatch(/^pesan 8/);
    // The kept part still fits ~half of the window
    setSettingsForTests({ agent: { contextWindow: 4000, compactKeepTurns: 30 } });
    store.clearSummary(convId);
    const r2 = await compactConversation({ store, convId, model: "m", settings: getSettings().agent, streamFn: summarizer().fn });
    expect(r2!.fromTurnId).toBe(ids[3]); // half the window stops it first: 7 of the 10 turns stay
  });

  it("pinned messages are kept word for word, even from before the summary", () => {
    const ids = fillChat(store, convId, 4, 100);
    store.setSummary(convId, ids[3], "ringkasan lama");
    const pinnedId = store.getMessageRows(convId).find((r) => r.id === ids[0])!.id;
    expect(store.setMessagePinned(convId, pinnedId, true)).toBe(true);
    const pins = store.pinnedBeforeSummary(convId);
    expect(pins).toHaveLength(1);
    const prompt = pinnedPrompt(pins);
    expect(prompt).toContain("Pinned messages");
    expect(prompt).toContain("pesan 0");
    expect(pinnedPrompt([])).toBe("");
    // A pinned message from after the summary is not in that list (it is already sent word for word)
    expect(store.setMessagePinned(convId, store.getMessageRows(convId).at(-1)!.id, true)).toBe(true);
    expect(store.pinnedBeforeSummary(convId)).toHaveLength(1);
  });
});

describe("compact over HTTP: tanya dulu, ringkas sekarang, ingat lagi semua", () => {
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

  it("Tanya dulu: nothing is summarized yet, the app is asked instead", async () => {
    const stream: StreamChatFn = async function* () {
      yield { type: "text", text: "Oke" };
      yield { type: "done", text: "Oke" };
    };
    await withServer(stream, async (base, store) => {
      setSettingsForTests({ agent: { contextWindow: 4000, compactAsk: true } });
      const convId = store.createConversation(null, "panjang").id;
      fillChat(store, convId, 14, 2000);
      const ev = events(
        await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "lanjut", model: "m", conversationId: convId }),
        }).then((r) => r.text())
      );
      expect(ev.some((e) => e.type === "compact" && e.status === "ask")).toBe(true);
      expect(ev.some((e) => e.type === "compact" && e.status === "start")).toBe(false);
      expect(store.getSummary(convId)).toBeUndefined(); // nothing done yet
      expect(ev.some((e) => e.type === "token" && e.text === "Oke")).toBe(true);
      // "Ringkas sekarang" (POST /compact) does it right away
      const r = await fetch(`${base}/api/conversations/${convId}/compact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "m" }),
      }).then((x) => x.json());
      expect(r).toMatchObject({ compacted: true, count: expect.any(Number) });
      expect(store.getSummary(convId)).toBeTruthy();
      // "Ingat lagi semua" (POST /uncompact) brings everything back
      expect(await fetch(`${base}/api/conversations/${convId}/uncompact`, { method: "POST" }).then((x) => x.json())).toEqual({ ok: true });
      expect(store.getSummary(convId)).toBeUndefined();
      expect((await fetch(`${base}/api/conversations/nope/uncompact`, { method: "POST" })).status).toBe(404);
    });
  });

  it("pinned messages from before the summary reach the model with them", async () => {
    const systems: string[] = [];
    const stream: StreamChatFn = async function* (messages) {
      const m = messages as { content: string }[];
      if (m[0]?.content.includes("Summary of the earlier conversation")) systems.push(m[0].content);
      yield { type: "text", text: "Oke" };
      yield { type: "done", text: "Oke" };
    };
    await withServer(stream, async (base, store) => {
      setSettingsForTests({ agent: { contextWindow: 4000 } });
      const convId = store.createConversation(null, "panjang").id;
      const ids = fillChat(store, convId, 14, 2000);
      store.setMessagePinned(convId, ids[0], true);
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "lanjut", model: "m", conversationId: convId }),
      }).then((r) => r.text());
      expect(systems).toHaveLength(1);
      expect(systems[0]).toContain("## Pinned messages");
      expect(systems[0]).toContain("pesan 0");
      expect(systems[0]).toContain("The older messages of this session were summarized automatically");
    });
  });
});

describe("the settings section", () => {
  afterEach(() => resetSettings());
  it("Ringkas / Buang yang lama / Ringkas lalu buang stay in step with the old switch", () => {
    setSettingsForTests({ agent: { compactMode: "drop" } });
    expect(getSettings().agent).toMatchObject({ compactMode: "drop", compactDropOnFail: false });
    setSettingsForTests({ agent: { compactMode: "summarize_drop" } });
    expect(getSettings().agent).toMatchObject({ compactMode: "summarize_drop", compactDropOnFail: true });
    setSettingsForTests({ agent: { compactDropOnFail: false } });
    expect(getSettings().agent.compactMode).toBe("summarize"); // the old switch alone still means "ringkas"
  });

  it("the summary the model gets says where the old messages went", () => {
    expect(summaryPrompt("isi")).toContain("Summary of the earlier conversation");
    expect(summaryPrompt("isi")).toContain("search_chats with scope this");
  });

  it("shouldCompact follows the mode and the switch", () => {
    setSettingsForTests({ agent: { contextWindow: 4000 } });
    const base: CompactOptions = { store: createRaffiaDb(":memory:"), convId: "c", model: "m", settings: getSettings().agent };
    expect(shouldCompact(base)).toBe(false);
    expect(shouldCompact({ ...base, overheadTokens: 4000 })).toBe(true);
    (base.store as RaffiaStore).close();
  });
});
