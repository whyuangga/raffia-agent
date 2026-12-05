/** Thinking level: which models get it, what is sent, and the fallback when a provider rejects it. */
import { afterEach, describe, expect, it } from "vitest";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { thinkingLevels, type ChatEvent } from "@raffia/shared";
import { streamChat, thinkingParams, type StreamChatFn, type StreamOptions, type StreamYield } from "../src/llm.js";
import { runAgent } from "../src/agent.js";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";

const closers: (() => void)[] = [];
const savedToken = process.env.RAFFIA_AUTH_TOKEN;
afterEach(() => {
  while (closers.length) closers.pop()!();
  resetSettings();
  if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedToken;
});

const OPENROUTER = "https://openrouter.ai/api/v1";

describe("models with a thinking level", () => {
  it("offers it only to reasoning models", () => {
    expect(thinkingLevels("o3-mini")).toEqual(["auto", "low", "medium", "high"]);
    expect(thinkingLevels("gpt-5")).toEqual(["auto", "low", "medium", "high"]);
    expect(thinkingLevels("gpt-5.1")).toEqual(["auto", "off", "low", "medium", "high"]);
    expect(thinkingLevels("gpt-5-chat-latest")).toBeNull();
    expect(thinkingLevels("openai/gpt-oss-120b")).toEqual(["auto", "low", "medium", "high"]);
    expect(thinkingLevels("gemini-2.5-flash")).toContain("off");
    expect(thinkingLevels("gemini-2.5-pro")).not.toContain("off");
    expect(thinkingLevels("gpt-4o-mini")).toBeNull();
    expect(thinkingLevels("llama-3.3-70b-versatile")).toBeNull();
    expect(thinkingLevels("deepseek-chat")).toBeNull();
    expect(thinkingLevels("")).toBeNull();
  });

  it("OpenRouter adds the models it maps the effort for", () => {
    expect(thinkingLevels("anthropic/claude-sonnet-4.5")).toBeNull();
    expect(thinkingLevels("anthropic/claude-sonnet-4.5", OPENROUTER)).toContain("off");
    expect(thinkingLevels("deepseek/deepseek-r1:free", OPENROUTER)).toEqual(["auto", "low", "medium", "high"]);
    expect(thinkingLevels("qwen/qwen3-235b-a22b", OPENROUTER)).toContain("off");
    expect(thinkingLevels("meta-llama/llama-3.3-70b-instruct", OPENROUTER)).toBeNull();
  });
});

describe("what is sent", () => {
  it("reasoning_effort, or OpenRouter's reasoning object; nothing for auto or a model without it", () => {
    expect(thinkingParams("high", "gpt-5", "https://api.openai.com/v1")).toEqual({ reasoning_effort: "high" });
    expect(thinkingParams("off", "gpt-5.1", "https://api.openai.com/v1")).toEqual({ reasoning_effort: "none" });
    expect(thinkingParams("low", "openai/gpt-5", OPENROUTER)).toEqual({ reasoning: { effort: "low" } });
    expect(thinkingParams("off", "anthropic/claude-opus-4", OPENROUTER)).toEqual({ reasoning: { enabled: false } });
    expect(thinkingParams("auto", "gpt-5", "x")).toBeNull();
    expect(thinkingParams(undefined, "gpt-5", "x")).toBeNull();
    expect(thinkingParams("high", "gpt-4o", "x")).toBeNull();
    // "off" on a model that cannot stop thinking is not sent either
    expect(thinkingParams("off", "o3", "x")).toBeNull();
  });
});

/** A tiny OpenAI-compatible server; `reject` decides which request bodies get a 400 (and with what message). */
async function fakeProvider(reject: (body: Record<string, unknown>) => string | null = () => null) {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      bodies.push(body);
      const err = reject(body);
      if (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: err } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Siap" }, finish_reason: "stop" }] })}\n\n`);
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

const ask = (baseUrl: string, model: string, options: StreamOptions) =>
  collect(streamChat([{ role: "user", content: "hai" }], [], model, undefined, { baseUrl, apiKey: "k" }, options));

describe("streamChat with a thinking level", () => {
  it("sends it and says nothing when the provider takes it", async () => {
    const p = await fakeProvider();
    const out = await ask(p.baseUrl, "gpt-5", { thinking: "high" });
    expect(p.bodies[0].reasoning_effort).toBe("high");
    expect(out.some((y) => y.type === "notice")).toBe(false);
    expect(out.find((y) => y.type === "done")?.text).toBe("Siap");
  });

  it("sends nothing for auto", async () => {
    const p = await fakeProvider();
    await ask(p.baseUrl, "gpt-5", { thinking: "auto" });
    await ask(p.baseUrl, "gpt-5", {});
    expect(p.bodies.every((b) => !("reasoning_effort" in b) && !("reasoning" in b))).toBe(true);
  });

  it("a provider that rejects it is asked again without it: the chat goes on, the user is told, and it is remembered", async () => {
    const p = await fakeProvider((b) => (b.reasoning_effort ? "Unrecognized request argument supplied: reasoning_effort" : null));
    const first = await ask(p.baseUrl, "gpt-oss-20b", { thinking: "low" });
    expect(first.find((y) => y.type === "done")?.text).toBe("Siap");
    expect(first.filter((y) => y.type === "notice").map((y) => y.notice)).toEqual(["thinking_unsupported"]);
    expect(p.bodies.map((b) => b.reasoning_effort ?? null)).toEqual(["low", null]);
    // Remembered for this provider + model + level: not tried again, but the user is still told
    const second = await ask(p.baseUrl, "gpt-oss-20b", { thinking: "low" });
    expect(p.bodies.map((b) => b.reasoning_effort ?? null)).toEqual(["low", null, null]);
    expect(second.some((y) => y.type === "notice")).toBe(true);
    // stream_options stayed on: only the thinking level was the problem
    expect(p.bodies.every((b) => Boolean(b.stream_options))).toBe(true);
  });

  it("a value the model refuses (e.g. 'none') falls back the same way", async () => {
    const p = await fakeProvider((b) => (b.reasoning_effort === "none" ? "Invalid value for 'reasoning_effort': 'none' is not supported with this model." : null));
    const out = await ask(p.baseUrl, "gpt-5.2-mini", { thinking: "off" });
    expect(out.find((y) => y.type === "done")?.text).toBe("Siap");
    expect(p.bodies.map((b) => b.reasoning_effort ?? null)).toEqual(["none", null]);
    // Only "off" was refused: "high" on the same model is still sent
    const high = await ask(p.baseUrl, "gpt-5.2-mini", { thinking: "high" });
    expect(p.bodies.map((b) => b.reasoning_effort ?? null)).toEqual(["none", null, "high"]);
    expect(high.some((y) => y.type === "notice")).toBe(false);
  });

  it("a server that rejects both stream_options and the thinking level still answers", async () => {
    const q = await fakeProvider((b) =>
      b.stream_options ? "Unrecognized request argument supplied: stream_options" : b.reasoning_effort ? "Unknown parameter: reasoning_effort" : null
    );
    const out2 = await ask(q.baseUrl, "o4-mini", { thinking: "medium" });
    expect(out2.find((y) => y.type === "done")?.text).toBe("Siap");
    expect(q.bodies.map((b) => [Boolean(b.stream_options), b.reasoning_effort ?? null])).toEqual([
      [true, "medium"],
      [false, "medium"],
      [false, null],
    ]);
  });

  it("an error about something else is not blamed on the thinking level", async () => {
    const p = await fakeProvider(() => "Unsupported parameter: 'temperature' is not supported with this model.");
    await expect(ask(p.baseUrl, "o3", { thinking: "high", temperature: 0.5 })).rejects.toThrow(/temperature/);
    expect(p.bodies.every((b) => b.reasoning_effort === "high")).toBe(true);
  });
});

describe("agent loop and server", () => {
  it("tells the user once per reply, not on every tool step", async () => {
    let calls = 0;
    const seen: StreamOptions[] = [];
    const streamFn: StreamChatFn = async function* (_m, _t, _model, _s, _e, options) {
      seen.push(options ?? {});
      calls++;
      yield { type: "notice", notice: "thinking_unsupported" };
      if (calls === 1) yield { type: "tool_call", name: "nope_tool", args: {} };
      else yield { type: "text", text: "beres" };
      yield { type: "done" };
    };
    const events: ChatEvent[] = [];
    await runAgent({ messages: [{ role: "user", content: "x" }], model: "gpt-5", streamFn, onEvent: (e) => events.push(e), thinking: "high" });
    expect(calls).toBe(2);
    expect(seen.every((o) => o.thinking === "high")).toBe(true);
    expect(events.filter((e) => e.type === "notice")).toEqual([{ type: "notice", code: "thinking_unsupported" }]);
  });

  it("the chat request's level reaches the model call; auto and junk send nothing", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const seen: (StreamOptions | undefined)[] = [];
    const streamFn: StreamChatFn = async function* (_m, _t, _model, _s, _e, options) {
      seen.push(options);
      yield { type: "text", text: "ok" };
      yield { type: "done" };
    };
    const server: Server = createServer({ store: createRaffiaDb(":memory:"), streamFn, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    closers.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const chat = async (thinking: unknown) => {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hai", model: "gpt-5", thinking }),
      });
      await res.text();
    };
    await chat("medium");
    await chat("auto");
    await chat("maksimal");
    expect(seen.map((o) => o?.thinking ?? null)).toEqual(["medium", null, null]);
  });
});
