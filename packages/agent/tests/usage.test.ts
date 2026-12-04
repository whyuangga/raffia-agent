import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { addUsage } from "@raffia/shared";
import { createRaffiaDb, parseConversationUsage } from "../src/db.js";
import { parseUsage, streamChat, tokensPerSecond, type StreamChatFn, type StreamYield } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
  resetSettings();
});

describe("token counts", () => {
  it("reads the usage of the common providers", () => {
    expect(parseUsage({ prompt_tokens: 100, completion_tokens: 20 })).toEqual({ input: 100, output: 20 });
    // OpenAI / Groq / OpenRouter
    expect(parseUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 64 } })).toEqual({ input: 100, output: 20, cached: 64 });
    // DeepSeek
    expect(parseUsage({ prompt_tokens: 100, completion_tokens: 5, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 })).toEqual({ input: 100, output: 5, cached: 80 });
    // Moonshot
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 1, cached_tokens: 0 })).toEqual({ input: 10, output: 1, cached: 0 });
    expect(parseUsage(null)).toBeNull();
    expect(parseUsage({ total_tokens: 5 })).toBeNull();
    expect(parseUsage({ prompt_tokens: -1, completion_tokens: "x" })).toBeNull();
  });

  it("measures speed only for answers long enough", () => {
    expect(tokensPerSecond(120, 1000)).toBe(120);
    expect(tokensPerSecond(10, 1000)).toBeUndefined();
    expect(tokensPerSecond(500, 100)).toBeUndefined();
  });

  it("adds calls up; the cache share only counts calls whose provider reports caching", () => {
    let t = addUsage(undefined, { input: 1000, output: 100, cached: 600, tps: 50 });
    t = addUsage(t, { input: 1000, output: 50 }); // no cache info
    t = addUsage(t, { input: 1000, output: 10, cached: 2000 }); // never more than the input
    expect(t).toEqual({ input: 3000, output: 160, cached: 1600, cacheBase: 2000, calls: 3, tps: 50 });
    t = addUsage(t, { input: 10, output: 5, estimated: true, tps: 80 });
    expect(t).toMatchObject({ estimated: true, tps: 80, calls: 4 });
  });

  it("stores totals on the session (and survives bad JSON)", () => {
    const store = createRaffiaDb(":memory:");
    const c = store.createConversation(null, "x");
    expect(store.getConversation(c.id)?.usage).toBeUndefined();
    store.addConversationUsage(c.id, { input: 100, output: 10, cached: 50 });
    const total = store.addConversationUsage(c.id, { input: 200, output: 20 });
    expect(total).toEqual({ input: 300, output: 30, cached: 50, cacheBase: 100, calls: 2 });
    expect(store.getConversation(c.id)?.usage).toEqual(total);
    expect(store.listConversations(null)[0].usage).toEqual(total);
    expect(store.addConversationUsage("missing", { input: 1, output: 1 })).toBeUndefined();
    expect(parseConversationUsage("{oops")).toBeUndefined();
    expect(parseConversationUsage(JSON.stringify({ input: "a", output: 3 }))).toEqual({ input: 0, output: 3, cached: 0, cacheBase: 0, calls: 0 });
  });
});

/** A tiny OpenAI-compatible server: streams "Halo dunia" and, when asked for it, a usage chunk. */
async function fakeProvider(opts: { rejectStreamOptions?: boolean; sendUsage?: boolean } = {}) {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      bodies.push(body);
      if (opts.rejectStreamOptions && body.stream_options) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Unrecognized request argument supplied: stream_options" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      chunk({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Halo " } }] });
      chunk({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "dunia" }, finish_reason: "stop" }] });
      if (body.stream_options && opts.sendUsage !== false) {
        chunk({ id: "1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 1200, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1024 } } });
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, bodies };
}

async function collect(gen: AsyncGenerator<StreamYield>) {
  const out: StreamYield[] = [];
  for await (const y of gen) out.push(y);
  return out;
}

describe("streamChat token report", () => {
  it("asks for the usage and reports it before done", async () => {
    const p = await fakeProvider();
    const out = await collect(streamChat([{ role: "user", content: "hai" }], [], "m", undefined, { baseUrl: p.baseUrl, apiKey: "k" }));
    expect(p.bodies[0].stream_options).toEqual({ include_usage: true });
    expect(out.map((y) => y.type)).toEqual(["text", "text", "usage", "done"]);
    expect(out[2].usage).toEqual({ input: 1200, output: 3, cached: 1024 });
    expect(out[3].text).toBe("Halo dunia");
  });

  it("estimates when the provider sends no counts", async () => {
    const p = await fakeProvider({ sendUsage: false });
    const out = await collect(streamChat([{ role: "user", content: "hai" }], [], "m", undefined, { baseUrl: p.baseUrl, apiKey: "k" }));
    const u = out.find((y) => y.type === "usage")!.usage!;
    expect(u.estimated).toBe(true);
    expect(u.output).toBe(Math.ceil("Halo dunia".length / 4));
    expect(u.input).toBeGreaterThan(0);
    expect(u.cached).toBeUndefined();
  });

  it("a server that rejects stream_options is asked again without it, and remembered", async () => {
    const p = await fakeProvider({ rejectStreamOptions: true });
    const ep = { baseUrl: p.baseUrl, apiKey: "k" };
    const first = await collect(streamChat([{ role: "user", content: "hai" }], [], "m", undefined, ep));
    expect(first.find((y) => y.type === "done")?.text).toBe("Halo dunia");
    expect(first.find((y) => y.type === "usage")?.usage?.estimated).toBe(true);
    expect(p.bodies.map((b) => Boolean(b.stream_options))).toEqual([true, false]);
    await collect(streamChat([{ role: "user", content: "lagi" }], [], "m", undefined, ep));
    expect(p.bodies.map((b) => Boolean(b.stream_options))).toEqual([true, false, false]);
  });
});

describe("server: token totals of a session", () => {
  it("saves each call's tokens, streams the totals and returns them with the session", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const stream: StreamChatFn = async function* () {
      yield { type: "text", text: "Halo" };
      yield { type: "usage", usage: { input: 500, output: 40, cached: 400, tps: 90 } };
      yield { type: "done", text: "Halo" };
    };
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    closers.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const chat = (body: Record<string, unknown>) =>
      fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", ...body }) }).then((r) => r.text());

    const sse = await chat({ message: "hai" });
    expect(sse).toContain('"type":"usage"');
    expect(sse).toContain('"total":{"input":500,"output":40,"cached":400,"cacheBase":500,"calls":1,"tps":90}');
    const conv = store.listConversations(null)[0];
    await chat({ message: "lagi", conversationId: conv.id });
    const list = (await (await fetch(`${base}/api/conversations`)).json()) as { id: string; usage?: unknown }[] | { conversations: { id: string; usage?: unknown }[] };
    const rows = Array.isArray(list) ? list : list.conversations;
    expect(rows.find((c) => c.id === conv.id)?.usage).toEqual({ input: 1000, output: 80, cached: 800, cacheBase: 1000, calls: 2, tps: 90 });
  });
});
