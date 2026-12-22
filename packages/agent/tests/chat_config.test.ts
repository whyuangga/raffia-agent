/**
 * Settings and providers from the chat (plan items 24 + 27) and searching old chats (item 15 / 33 part 3).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { ToolContext } from "../src/tools.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { maskDeep, maskText } from "../src/agent.js";
import { resetConfigUndo, runConfigTool, setConfigToolStore } from "../src/config_tools.js";
import { queryWords, searchAllChats, searchChatsTool, setChatSearchStore, snippetOf } from "../src/chat_search.js";
import { getSettings, resetSettings } from "../src/settings.js";
import { listProviders, resolveProvider } from "../src/providers.js";

const KEY = "sk-or-v1-abcdef1234567890";

/** A provider /models answer */
const fakeFetch = (async (url: string | URL) => {
  const u = String(url);
  if (u.includes("bad.test")) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 401 });
  return new Response(JSON.stringify({ data: [{ id: "deepseek/deepseek-chat", context_length: 131072 }, { id: "qwen/qwen3-coder" }] }), { status: 200 });
}) as typeof fetch;

const FULL: ToolContext = { mode: "danger-full-access", lang: "id", chat: { model: "old-model", providerId: "", conversationId: "c1" } };

describe("manage_provider / change_setting", () => {
  let store: RaffiaStore;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    setConfigToolStore(store, fakeFetch);
    resetSettings();
    resetConfigUndo();
  });
  afterEach(() => {
    setConfigToolStore(null);
    store.close();
    resetSettings();
  });

  it("add: saved, tested, models listed, the key returned as a secret to mask", async () => {
    const r = await runConfigTool("manage_provider", { action: "add", preset: "openrouter", api_key: KEY }, FULL);
    expect(r.output).toContain("OpenRouter");
    expect(r.output).toContain("Tes sambungan OK");
    expect(r.output).toContain("deepseek/deepseek-chat");
    expect(r.output).not.toContain(KEY);
    expect(r.secrets).toEqual([KEY]);
    expect(r.config?.refresh).toContain("providers");
    const p = listProviders(store).find((x) => x.name === "OpenRouter")!;
    expect(resolveProvider(store, p.id).apiKey).toBe(KEY);
  });

  it("update models, add a spare key, change the chat model, then undo it", async () => {
    await runConfigTool("manage_provider", { action: "add", name: "Kantor", base_url: "https://api.kantor.test/v1", api_key: KEY }, FULL);
    const up = await runConfigTool("manage_provider", { action: "update", provider: "kantor", add_models: ["qwen/qwen3-coder"] }, FULL);
    expect(up.output).toContain("qwen/qwen3-coder");
    const k = await runConfigTool("manage_provider", { action: "add_key", provider: "Kantor", api_key: "sk-second-key-0000000", key_label: "Cadangan" }, FULL);
    expect(k.output).toContain('"Cadangan"');
    expect(k.secrets).toEqual(["sk-second-key-0000000"]);
    const set = await runConfigTool("change_setting", { action: "set", key: "model", value: "qwen/qwen3-coder", provider: "Kantor" }, FULL);
    expect(set.output).toContain("old-model → qwen/qwen3-coder");
    expect(set.config?.client?.[0]).toMatchObject({ key: "model", model: "qwen/qwen3-coder" });
    const undo = await runConfigTool("change_setting", { action: "undo" }, FULL);
    expect(undo.config?.client?.[0]).toMatchObject({ key: "model", model: "old-model", providerId: "" });
  });

  it("a server setting: changed, said old → new, and undone", async () => {
    const before = getSettings().agent.maxSteps;
    const r = await runConfigTool("change_setting", { action: "set", key: "agent.maxSteps", value: 12 }, FULL);
    expect(getSettings().agent.maxSteps).toBe(12);
    expect(r.output).toContain(`${before} → 12`);
    await runConfigTool("change_setting", { action: "undo" }, FULL);
    expect(getSettings().agent.maxSteps).toBe(before);
    const bad = await runConfigTool("change_setting", { action: "set", key: "agent.nope", value: 1 }, FULL);
    expect(bad.output).toMatch(/tidak dikenal|tidak valid/);
  });

  it("outside Full access it asks the user; no approval UI → nothing is changed", async () => {
    let asked = "";
    const ctx: ToolContext = { ...FULL, mode: "workspace-write", confirm: async (_t, _a, _args, reason) => ((asked = reason ?? ""), false) };
    const r = await runConfigTool("change_setting", { action: "set", key: "agent.maxSteps", value: 9 }, ctx);
    expect(asked).toContain("agent.maxSteps");
    expect(r.output).toContain("menolak");
    expect(getSettings().agent.maxSteps).not.toBe(9);
    // Looking needs no approval
    const get = await runConfigTool("change_setting", { action: "get", key: "agent.maxSteps" }, { ...ctx, confirm: undefined });
    expect(get.output).toMatch(/agent\.maxSteps = \d+/);
  });

  it("masking helpers replace every copy, also deep inside tool arguments", () => {
    const m = [{ find: KEY, hint: "sk-o…7890" }];
    expect(maskText(`key ${KEY} dan ${KEY}`, m)).toBe("key sk-o…7890 dan sk-o…7890");
    expect(maskDeep({ a: [KEY], b: { c: `x${KEY}` }, n: 1 }, m)).toEqual({ a: ["sk-o…7890"], b: { c: "xsk-o…7890" }, n: 1 });
  });
});

describe("searching old chats", () => {
  let store: RaffiaStore;
  let a: string;
  let b: string;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    setChatSearchStore(store);
    a = store.createConversation(null, "Laporan").id;
    b = store.createConversation(null, "Liburan").id;
    store.addMessage(a, "user", "Tolong buat laporan penjualan bulan Maret");
    store.addMessage(a, "assistant", "Laporan penjualan Maret sudah jadi di laporan.xlsx");
    store.addMessage(b, "user", "Rencana liburan ke Bali bulan Maret");
  });
  afterEach(() => {
    setChatSearchStore(null);
    store.close();
  });

  it("words and quoted phrases; snippets around the hit", () => {
    expect(queryWords('laporan "bulan Maret"')).toEqual(["laporan", "bulan Maret"]);
    expect(snippetOf("a ".repeat(200) + "KATA penting", ["kata"], 40)).toMatch(/^….*KATA penting$/);
  });

  it("the sidebar search finds every session, newest first", () => {
    const hits = searchAllChats(store, "maret");
    expect(hits.map((h) => h.conversationId)).toEqual([b, a, a]);
    expect(searchAllChats(store, "maret bali")).toHaveLength(1);
    expect(searchAllChats(store, "tidakada")).toEqual([]);
  });

  it("search_chats: this session by default, all on request, and reading one message in full", () => {
    const ctx: ToolContext = { lang: "en", chat: { model: "m", conversationId: a } };
    const here = searchChatsTool({ query: "Maret" }, ctx);
    expect(here.output).toContain("2 message(s) found");
    expect(here.output).not.toContain("Bali");
    const all = searchChatsTool({ query: "Maret", scope: "all" }, ctx);
    expect(all.output).toContain('"Liburan"');
    const id = Number(/#(\d+)/.exec(here.output)![1]);
    expect(searchChatsTool({ message_id: id }, ctx).output).toContain("laporan.xlsx");
    expect(searchChatsTool({ query: "zzz" }, ctx).output).toContain("No message");
  });

  it("pinned messages and masking work on the stored rows", () => {
    const id = store.getMessageRows(a)[0].id;
    expect(store.setMessagePinned(a, id, true)).toBe(true);
    expect(store.setMessagePinned(b, id, true)).toBe(false); // another session's message
    store.maskInConversation(a, "penjualan", "p…n");
    expect(store.getMessageRows(a).map((r) => r.content).join(" ")).not.toContain("penjualan");
    expect(store.getMessageRows(b)[0].content).toContain("Bali");
  });
});

describe("an API key typed in chat, over HTTP", () => {
  beforeEach(() => resetSettings());
  afterEach(() => resetSettings());

  it("the AI saves it with manage_provider; the stored chat only has the masked key", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let call = 0;
    const stream: StreamChatFn = async function* () {
      call += 1;
      if (call === 1) {
        yield { type: "tool_call", name: "manage_provider", args: { action: "add", preset: "openrouter", api_key: KEY } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Sudah ditambahkan." };
        yield { type: "done", text: "Sudah ditambahkan." };
      }
    };
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null, fetchImpl: fakeFetch }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: `tambahkan openrouter, key ${KEY}`, model: "m", accessMode: "danger-full-access" }),
      });
      const sse = await res.text();
      expect(sse).toContain("Sudah ditambahkan.");
      const convId = /"conversation":\{"id":"([^"]+)"/.exec(sse)![1];
      const rows = store.getMessageRows(convId);
      expect(JSON.stringify(rows)).not.toContain(KEY);
      expect(rows[0].content).toContain("tambahkan openrouter, key sk-");
      expect(listProviders(store).some((p) => p.name === "OpenRouter")).toBe(true);
    } finally {
      server.close();
      store.close();
    }
  });
});
