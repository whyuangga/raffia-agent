/**
 * "Berpikir 5 dtk": how long a reasoning model thought before it answered — measured from the stream, added up
 * per reply on the server, and stored with the reply so it shows again after a reload.
 */
import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createRaffiaDb } from "../src/db.js";
import { hasReasoning, reasoningTokens, streamChat, type StreamChatFn, type StreamYield } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
  resetSettings();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** OpenAI-compatible stream: optional visible thinking first (with a pause), then the answer. */
async function provider(opts: { reasoning?: "content" | "openrouter" | "hidden" | "cut"; pauseMs?: number }) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta: unknown, extra: Record<string, unknown> = {}) =>
        res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta }], ...extra })}\n\n`);
      const pause = opts.pauseMs ?? 120;
      if (opts.reasoning === "content" || opts.reasoning === "cut") {
        chunk({ role: "assistant", reasoning_content: "Hmm, " });
        await sleep(pause);
        chunk({ reasoning_content: "jadi jawabannya 4." });
        if (opts.reasoning === "cut") return res.end("data: [DONE]\n\n");
      } else if (opts.reasoning === "openrouter") {
        chunk({ role: "assistant", reasoning: null, reasoning_details: [{ type: "reasoning.text", text: "Pikir" }] });
        await sleep(pause);
      } else if (opts.reasoning === "hidden") {
        await sleep(pause);
      }
      chunk({ content: "Empat", reasoning: null });
      if (opts.reasoning === "hidden") {
        res.write(
          `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 5, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 32 } } })}\n\n`
        );
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

async function run(baseUrl: string) {
  const out: StreamYield[] = [];
  for await (const y of streamChat([{ role: "user", content: "2+2?" }], [], "m", undefined, { baseUrl, apiKey: "k" })) out.push(y);
  return out;
}

describe("thinking time from the stream", () => {
  it("recognises the thinking pieces of the common providers", () => {
    expect(hasReasoning({ reasoning_content: "x" })).toBe(true);
    expect(hasReasoning({ reasoning: "x" })).toBe(true);
    expect(hasReasoning({ reasoning_details: [{ text: "x" }] })).toBe(true);
    expect(hasReasoning({ reasoning: null, content: "a" })).toBe(false);
    expect(hasReasoning({ reasoning_content: "" })).toBe(false);
    expect(hasReasoning(null)).toBe(false);
    expect(reasoningTokens({ completion_tokens_details: { reasoning_tokens: 12 } })).toBe(12);
    expect(reasoningTokens({ output_tokens_details: { reasoning_tokens: 3 } })).toBe(3);
    expect(reasoningTokens({ completion_tokens: 3 })).toBe(0);
  });

  it("reports the time from the first thought to the start of the answer, before the answer", async () => {
    const out = await run(await provider({ reasoning: "content", pauseMs: 150 }));
    const types = out.map((y) => y.type);
    expect(types.indexOf("thought")).toBeLessThan(types.indexOf("text"));
    const ms = out.find((y) => y.type === "thought")!.ms!;
    expect(ms).toBeGreaterThanOrEqual(120);
    expect(ms).toBeLessThan(2000);
    // The thinking text itself is not part of the answer
    expect(out.find((y) => y.type === "done")?.text).toBe("Empat");
  });

  it("works with OpenRouter's reasoning_details and with thinking the provider only counts", async () => {
    const or = await run(await provider({ reasoning: "openrouter", pauseMs: 120 }));
    expect(or.filter((y) => y.type === "thought")).toHaveLength(1);
    const hidden = await run(await provider({ reasoning: "hidden", pauseMs: 120 }));
    expect(hidden.find((y) => y.type === "thought")!.ms!).toBeGreaterThanOrEqual(100);
  });

  it("still reports thinking that was cut off, and nothing for a model that doesn't think", async () => {
    const cut = await run(await provider({ reasoning: "cut", pauseMs: 80 }));
    expect(cut.filter((y) => y.type === "thought")).toHaveLength(1);
    const plain = await run(await provider({}));
    expect(plain.some((y) => y.type === "thought")).toBe(false);
  });
});

describe("server: thinking time of a reply", () => {
  it("streams each step's time, adds them up and stores the total with the reply", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let call = 0;
    const stream: StreamChatFn = async function* () {
      call++;
      if (call === 1) {
        yield { type: "thought", ms: 1500 };
        yield { type: "tool_call", name: "list_skills", args: {} };
        yield { type: "done", text: "" };
        return;
      }
      yield { type: "thought", ms: 2200 };
      yield { type: "text", text: "Selesai" };
      yield { type: "done", text: "Selesai" };
    };
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    closers.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const sse = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", message: "hai" }),
    }).then((r) => r.text());
    expect(sse).toContain('"type":"thought","ms":1500');
    expect(sse).toContain('"type":"thought","ms":2200');
    const conv = store.listConversations(null)[0];
    const msgs = (await (await fetch(`${base}/api/conversations/${conv.id}/messages`)).json()) as { role: string; content: string; thoughtMs?: number }[];
    const reply = msgs.filter((m) => m.role === "assistant").pop()!;
    expect(reply.content).toBe("Selesai");
    expect(reply.thoughtMs).toBe(3700);
  });
});
