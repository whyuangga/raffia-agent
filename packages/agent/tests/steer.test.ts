/** "Arahkan sekarang": a message for the working agent, read before its next step and kept as the user's message. */
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { ChatEvent, ChatMessage } from "@raffia/shared";
import { MAX_PENDING_MESSAGES } from "@raffia/shared";
import { runAgent, type StepRecord } from "../src/agent.js";
import { createRaffiaDb, isSteeredRow, isTurnStart } from "../src/db.js";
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

const lastUser = (msgs: ChatMessage[]) => [...msgs].reverse().find((m) => m.role === "user")?.content;

describe("steering in the agent loop", () => {
  it("adds the message to the history before the next model call", async () => {
    const seen: string[] = [];
    let call = 0;
    const stream: StreamChatFn = async function* (msgs) {
      call++;
      seen.push(lastUser(msgs) ?? "");
      if (call === 1) {
        yield { type: "tool_call", name: "ask_nothing_tool_that_is_missing", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Oke, pakai biru" };
        yield { type: "done", text: "Oke, pakai biru" };
      }
    };
    const inbox = ["pakai warna biru"];
    const events: ChatEvent[] = [];
    const steps: StepRecord[] = [];
    const final = await runAgent({
      messages: [{ role: "user", content: "buat tombol" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      takeSteering: () => inbox.splice(0),
      onEvent: (e) => events.push(e),
      onStep: (s) => steps.push(s),
    });
    expect(final).toBe("Oke, pakai biru");
    expect(seen).toEqual(["buat tombol", "pakai warna biru"]);
    expect(events.filter((e) => e.type === "steered")).toEqual([{ type: "steered", text: "pakai warna biru" }]);
    expect(steps.map((s) => s.role)).toEqual(["assistant", "tool", "user", "assistant"]);
  });

  it("goes on when a message arrives while the final answer is written", async () => {
    let call = 0;
    const inbox: string[] = [];
    const stream: StreamChatFn = async function* (msgs) {
      call++;
      if (call === 1) {
        inbox.push("  tambahkan juga tes  ", "   ");
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      } else {
        yield { type: "text", text: `Tes ditambah (${lastUser(msgs)})` };
        yield { type: "done", text: "" };
      }
    };
    const events: ChatEvent[] = [];
    const final = await runAgent({
      messages: [{ role: "user", content: "kerjakan" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      takeSteering: () => inbox.splice(0),
      onEvent: (e) => events.push(e),
    });
    expect(call).toBe(2);
    expect(final).toBe("Tes ditambah (tambahkan juga tes)");
    // Blank messages are dropped; only one message_end, at the very end
    expect(events.filter((e) => e.type === "steered")).toHaveLength(1);
    expect(events.filter((e) => e.type === "message_end")).toHaveLength(1);
  });

  it("isn't taken after Stop (the app re-queues it, so it would be sent twice)", async () => {
    const ctrl = new AbortController();
    let took = 0;
    const stream: StreamChatFn = async function* () {
      yield { type: "tool_call", name: "missing_tool_x", args: {} };
      yield { type: "done", text: "" };
      ctrl.abort();
    };
    await runAgent({
      messages: [{ role: "user", content: "kerjakan" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      signal: ctrl.signal,
      takeSteering: () => {
        took++;
        return ["telat"];
      },
      onEvent: () => {},
    }).catch(() => "");
    expect(took).toBe(0);
  });

  it("isn't read when there is nothing to take (plain turn)", async () => {
    let took = 0;
    const stream: StreamChatFn = async function* () {
      yield { type: "text", text: "Halo" };
      yield { type: "done", text: "Halo" };
    };
    await runAgent({
      messages: [{ role: "user", content: "hai" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      takeSteering: () => {
        took++;
        return [];
      },
      onEvent: () => {},
    });
    expect(took).toBe(1);
  });
});

describe("steering messages in stored sessions", () => {
  it("belong to the turn they were sent in (fork keeps them with it)", () => {
    const store = createRaffiaDb(":memory:");
    const conv = store.createConversation(null, "t");
    store.addMessage(conv.id, "user", "A");
    store.addMessage(conv.id, "user", "A2", null, null, null, null, JSON.stringify({ steered: true }));
    store.addMessage(conv.id, "assistant", "jawab A");
    store.addMessage(conv.id, "user", "B");
    store.addMessage(conv.id, "assistant", "jawab B");
    const fork = store.forkConversation(conv.id, 0)!;
    expect(store.getMessageRows(fork.id).map((r) => r.content)).toEqual(["A", "A2", "jawab A"]);
    expect(isSteeredRow({ role: "user", tool_meta: "{bad" })).toBe(false);
    expect(isSteeredRow({ role: "assistant", tool_meta: JSON.stringify({ steered: true }) })).toBe(false);
    store.close();
  });
});

describe("POST /api/conversations/:id/steer", () => {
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
  const steer = (base: string, id: string, message: unknown, lang = "id") =>
    fetch(`${base}/api/conversations/${id}/steer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": lang },
      body: JSON.stringify({ message }),
    });

  it("hands the message to the running turn; it is stored as the user's (marked) and shown in place", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    disposers.push(
      externalTools.register({
        name: "t_wait",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: async () => {
          await gate;
          return { output: "ok" };
        },
      })
    );
    let call = 0;
    const seen: string[] = [];
    const stream: StreamChatFn = async function* (msgs, tools) {
      call++;
      seen.push(lastUser(msgs) ?? "");
      if (tools.length && call === 1) {
        yield { type: "tool_call", name: "t_wait", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Siap, biru" };
        yield { type: "done", text: "Siap, biru" };
      }
    };
    const { store, base } = await startServer(stream);

    // Not working → 409 (the app sends it as an ordinary message instead)
    const idle = await steer(base, "nope", "halo", "en");
    expect(idle.status).toBe(409);
    expect(((await idle.json()) as { error: string }).error).toBe("The agent is not working in this session.");

    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "buat tombol", model: "m" }),
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let sse = "";
    let convId = "";
    let steered = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse += dec.decode(value, { stream: true });
      convId ||= /"type":"conversation","conversation":\{"id":"([^"]+)"/.exec(sse)?.[1] ?? "";
      if (!steered && sse.includes('"type":"tool_call"')) {
        steered = true;
        expect((await steer(base, convId, "   ")).status).toBe(400);
        const ok = await steer(base, convId, "  pakai warna biru  ");
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true, pending: 1 });
        // At most MAX_PENDING_MESSAGES unread at once
        for (let i = 1; i < MAX_PENDING_MESSAGES; i++) expect((await steer(base, convId, `x${i}`)).status).toBe(200);
        const full = await steer(base, convId, "kebanyakan");
        expect(full.status).toBe(429);
        release();
      }
    }
    expect(sse).toContain('"type":"steered","text":"pakai warna biru"');
    expect(seen[1]).toBe(`x${MAX_PENDING_MESSAGES - 1}`);

    const rows = store.getMessageRows(convId);
    const users = rows.filter((r) => r.role === "user");
    expect(users).toHaveLength(1 + MAX_PENDING_MESSAGES);
    expect(users.filter(isTurnStart)).toHaveLength(1);
    expect(users.filter((r) => isSteeredRow(r)).map((r) => r.content)[0]).toBe("pakai warna biru");

    // Display: request → steps (on a reply of their own) → steering messages → answer
    const shown = store.getDisplayMessages(convId);
    expect(shown[0]).toMatchObject({ role: "user", content: "buat tombol" });
    expect(shown[0].turnId).toBeTypeOf("number");
    expect(shown[1]).toMatchObject({ role: "assistant", content: "" });
    expect(shown[1].activities?.[0]?.name).toBe("t_wait");
    expect(shown[2]).toMatchObject({ role: "user", content: "pakai warna biru", steered: true });
    expect(shown[2].turnId).toBeUndefined();
    expect(shown[shown.length - 1]).toMatchObject({ role: "assistant", content: "Siap, biru" });

    // The turn is over: steering is refused again
    expect((await steer(base, convId, "telat")).status).toBe(409);
  });

  it("refuses a message that is too long", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const stream: StreamChatFn = async function* () {
      await gate;
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    const { base } = await startServer(stream);
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hai", model: "m" }),
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let sse = "";
    let checked = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse += dec.decode(value, { stream: true });
      const id = /"type":"conversation","conversation":\{"id":"([^"]+)"/.exec(sse)?.[1];
      if (id && !checked) {
        checked = true;
        expect((await steer(base, id, "a".repeat(20_001))).status).toBe(400);
        release();
      }
    }
    expect(checked).toBe(true);
  });
});
