/** "Bekerja selama …" under a reply: the server measures the turn, minus the time spent waiting for the user. */
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createRaffiaDb, workedField } from "../src/db.js";
import { externalTools } from "../src/external_tools.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";

const disposers: (() => void)[] = [];
const savedToken = process.env.RAFFIA_AUTH_TOKEN;
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedToken;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer(stream: StreamChatFn) {
  delete process.env.RAFFIA_AUTH_TOKEN;
  const store = createRaffiaDb(":memory:");
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return { store, base };
}

/** Sends one chat message; `onSse` may answer requests while the turn runs. */
async function chat(base: string, onSse?: (sse: string) => Promise<void>) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "kerjakan", model: "m" }),
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let sse = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sse += dec.decode(value, { stream: true });
    await onSse?.(sse);
  }
  return sse;
}

const workedOf = (sse: string) => Number(/"type":"worked","ms":(\d+)/.exec(sse)?.[1] ?? NaN);

describe("worked time of a reply", () => {
  it("reads the stored value and ignores bad data", () => {
    expect(workedField(JSON.stringify({ workedMs: 1234.6, files: ["a"] }))).toEqual({ workedMs: 1235 });
    expect(workedField(JSON.stringify({ workedMs: -5 }))).toEqual({});
    expect(workedField(JSON.stringify({ workedMs: 9000, thoughtMs: 4200.4 }))).toEqual({ workedMs: 9000, thoughtMs: 4200 });
    expect(workedField(JSON.stringify({ thoughtMs: "5" }))).toEqual({});
    expect(workedField(JSON.stringify({ workedMs: "9" }))).toEqual({});
    expect(workedField("{oops")).toEqual({});
    expect(workedField(null)).toEqual({});
  });

  it("is streamed after the reply and kept on it (survives a reload)", async () => {
    disposers.push(
      externalTools.register({
        name: "t_slow",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: async () => {
          await sleep(120);
          return { output: "ok" };
        },
      })
    );
    let call = 0;
    const stream: StreamChatFn = async function* (_m, tools) {
      call++;
      if (tools.length && call === 1) {
        yield { type: "tool_call", name: "t_slow", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Beres" };
        yield { type: "done", text: "Beres" };
      }
    };
    const { store, base } = await startServer(stream);
    const sse = await chat(base);
    const ms = workedOf(sse);
    expect(ms).toBeGreaterThanOrEqual(100);
    expect(ms).toBeLessThan(5_000);
    const conv = store.listConversations(null)[0];
    const msgs = store.getDisplayMessages(conv.id);
    expect(msgs[msgs.length - 1]).toMatchObject({ role: "assistant", content: "Beres", workedMs: ms });
  });

  it("doesn't count the time spent waiting for the user's answer", async () => {
    let call = 0;
    const stream: StreamChatFn = async function* () {
      call++;
      if (call === 1) {
        yield { type: "tool_call", name: "ask_user", args: { questions: [{ question: "Excel atau PDF?", options: ["Excel", "PDF"] }] } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Siap" };
        yield { type: "done", text: "Siap" };
      }
    };
    const { base } = await startServer(stream);
    let answered = false;
    const sse = await chat(base, async (text) => {
      const m = /"type":"ask_request","id":"([^"]+)"/.exec(text);
      if (!m || answered) return;
      answered = true;
      await sleep(600); // the user thinks for a while
      await fetch(`${base}/api/ask/${m[1]}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: [{ id: "q1", selected: ["PDF"] }] }),
      });
    });
    expect(answered).toBe(true);
    expect(sse).toContain("Siap");
    expect(workedOf(sse)).toBeLessThan(400);
  });
});
