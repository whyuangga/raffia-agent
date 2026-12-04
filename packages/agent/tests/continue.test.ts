import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AgentLoopSettings, ChatEvent } from "@raffia/shared";
import { LIMIT_PROMPT, runAgent, StatusMarkerFilter, type StepRecord } from "../src/agent.js";
import { createRaffiaDb, limitFields, limitMeta } from "../src/db.js";
import { externalTools } from "../src/external_tools.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { DEFAULT_SETTINGS, resetSettings, setSettingsForTests } from "../src/settings.js";

const agentSettings = (p: Partial<AgentLoopSettings> = {}): AgentLoopSettings => ({ ...DEFAULT_SETTINGS.agent, ...p });

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
});

function loopTool() {
  disposers.push(
    externalTools.register({
      name: "t_loop",
      description: "",
      parameters: { type: "object", properties: {} },
      owner: "test",
      run: async () => ({ output: "ok" }),
    })
  );
}

/** Calls the tool whenever tools are offered; answers in text when they are not (or after `answerAfter` calls). */
const looping = (answerAfter = Infinity): StreamChatFn => {
  let call = 0;
  return async function* (_messages, tools) {
    call++;
    if (tools.length && call <= answerAfter) {
      yield { type: "tool_call", name: "t_loop", args: {} };
      yield { type: "done", text: "" };
    } else {
      yield { type: "text", text: "Selesai" };
      yield { type: "done", text: "Selesai" };
    }
  };
};

describe('"Continue" after the tool-step limit', () => {
  it("marks the final reply and emits a limit event (stop and summarize)", async () => {
    loopTool();
    for (const onLimit of ["stop", "summarize"] as const) {
      const events: ChatEvent[] = [];
      const steps: StepRecord[] = [];
      await runAgent({
        messages: [{ role: "user", content: "loop" }],
        model: "m",
        trusted: true,
        streamFn: looping(),
        settings: agentSettings({ maxSteps: 1, onLimit }),
        onEvent: (e) => events.push(e),
        onStep: (s) => steps.push(s),
      });
      const types = events.map((e) => e.type);
      expect(types.slice(-2)).toEqual(["limit", "message_end"]);
      expect(events.find((e) => e.type === "limit")).toEqual({ type: "limit", steps: 1 });
      expect(steps[steps.length - 1]).toMatchObject({ role: "assistant", limit: true });
    }
  });

  it("a normal reply or a stopped chat gets no limit mark", async () => {
    loopTool();
    const events: ChatEvent[] = [];
    const steps: StepRecord[] = [];
    await runAgent({
      messages: [{ role: "user", content: "loop" }],
      model: "m",
      trusted: true,
      streamFn: looping(1),
      settings: agentSettings({ maxSteps: 5 }),
      onEvent: (e) => events.push(e),
      onStep: (s) => steps.push(s),
    });
    expect(events.some((e) => e.type === "limit")).toBe(false);
    expect(steps.some((s) => s.limit)).toBe(false);

    const aborted: ChatEvent[] = [];
    const ac = new AbortController();
    ac.abort();
    await runAgent({
      messages: [{ role: "user", content: "loop" }],
      model: "m",
      trusted: true,
      streamFn: looping(),
      settings: agentSettings({ maxSteps: 1 }),
      signal: ac.signal,
      onEvent: (e) => aborted.push(e),
    });
    expect(aborted.some((e) => e.type === "limit")).toBe(false);
  });

  it("only a quiet link when the model says the whole request is already done", async () => {
    loopTool();
    const run = async (answer: string[]) => {
      const events: ChatEvent[] = [];
      const steps: StepRecord[] = [];
      let lastPrompt = "";
      const stream: StreamChatFn = async function* (messages, tools) {
        if (tools.length) {
          yield { type: "tool_call", name: "t_loop", args: {} };
        } else {
          lastPrompt = String((messages[messages.length - 1] as { content?: unknown }).content ?? "");
          for (const text of answer) yield { type: "text", text };
        }
        yield { type: "done", text: "" };
      };
      const out = await runAgent({
        messages: [{ role: "user", content: "buat file" }],
        model: "m",
        trusted: true,
        streamFn: stream,
        settings: agentSettings({ maxSteps: 1, onLimit: "summarize" }),
        onEvent: (e) => events.push(e),
        onStep: (s) => steps.push(s),
      });
      const streamed = events.flatMap((e) => (e.type === "token" ? [e.text] : [])).join("");
      const limit = events.find((e) => e.type === "limit");
      const last = steps[steps.length - 1];
      return { out, streamed, limit, mark: { limit: last.limit, limitDone: last.limitDone }, lastPrompt };
    };

    // marker split over chunks: stripped from what is streamed and stored
    const done = await run(["File laporan.xlsx sudah dibuat. Semua beres.\n[", "[DO", "NE]]"]);
    expect(done.lastPrompt).toBe(LIMIT_PROMPT(1));
    expect(done.out).toBe("File laporan.xlsx sudah dibuat. Semua beres.");
    expect(done.streamed).toBe(done.out);
    expect(done.limit).toEqual({ type: "limit", steps: 1, done: true });
    expect(done.mark).toEqual({ limit: true, limitDone: true });

    const notDone = await run(["Baru 2 dari 5 file.", " [[NOT_DONE]]"]);
    expect(notDone.out).toBe("Baru 2 dari 5 file.");
    expect(notDone.streamed).toBe(notDone.out);
    expect(notDone.limit).toEqual({ type: "limit", steps: 1 });
    expect(notDone.mark).toEqual({ limit: true, limitDone: undefined });

    // no marker (weak model): not known to be done, the button stays
    expect((await run(["Sebagian selesai."])).limit).toEqual({ type: "limit", steps: 1 });
    // only a marker, no text: the standard stop note + button
    const empty = await run(["[[DONE]]"]);
    expect(empty.out).toMatch(/Berhenti: batas 1 langkah/);
    expect(empty.limit).toEqual({ type: "limit", steps: 1 });
  });

  it("filters the status marker out of a stream", () => {
    const f = new StatusMarkerFilter();
    const text = "Halo, ini teks yang cukup panjang untuk dialirkan. [[ not_done ]]";
    const out = [...text].map((c) => f.push(c)).join("") + f.end();
    expect(out).toBe("Halo, ini teks yang cukup panjang untuk dialirkan.");
    expect(f.done).toBe(false);
    const g = new StatusMarkerFilter();
    expect(g.push("Selesai [[DONE]] ") + g.end()).toBe("Selesai");
    expect(g.done).toBe(true);
  });

  it("reads the stored mark defensively", () => {
    expect(limitFields(limitMeta())).toEqual({ stoppedAtLimit: true });
    expect(limitFields(limitMeta(true))).toEqual({ stoppedAtLimit: true, limitDone: true });
    expect(limitFields(null)).toEqual({});
    expect(limitFields("{oops")).toEqual({});
    expect(limitFields(JSON.stringify({ diffs: [] }))).toEqual({});
    expect(limitFields(JSON.stringify({ done: true }))).toEqual({});
  });

  it("keeps the mark in the history, and continuing clears it from the latest reply", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    loopTool();
    const store = createRaffiaDb(":memory:");
    // 1st chat: always calls the tool (hits the limit); 2nd chat ("Lanjutkan"): one tool call, then an answer
    let phase = 1;
    let call = 0;
    let continueSaw: { role: string; content?: unknown }[] = [];
    const stream: StreamChatFn = async function* (m, tools) {
      call++;
      if (phase === 2 && call === 1) continueSaw = m as { role: string; content?: unknown }[];
      const useTool = tools.length && (phase === 1 || call === 1);
      if (useTool) {
        yield { type: "tool_call", name: "t_loop", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Beres" };
        yield { type: "done", text: "Beres" };
      }
    };
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    setSettingsForTests({ agent: { maxSteps: 1, onLimit: "stop" } });
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const chat = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", ...body }) });
      return res.text();
    };
    try {
      const sse = await chat({ message: "kerjakan banyak" });
      expect(sse).toContain('"type":"limit","steps":1');
      const conv = store.listConversations(null)[0];
      let msgs = store.getDisplayMessages(conv.id);
      expect(msgs[msgs.length - 1]).toMatchObject({ role: "assistant", stoppedAtLimit: true });
      expect(msgs[msgs.length - 1].content).toMatch(/Lanjutkan/);

      phase = 2;
      call = 0;
      setSettingsForTests({ agent: { maxSteps: 5 } });
      const sse2 = await chat({ message: "Lanjutkan", conversationId: conv.id });
      expect(sse2).not.toContain('"type":"limit"');
      msgs = store.getDisplayMessages(conv.id);
      expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
      expect(msgs[1].stoppedAtLimit).toBe(true);
      expect(msgs[3].stoppedAtLimit).toBeUndefined();
      expect(msgs[3].content).toBe("Beres");
      // No context lost: the model still gets the first request, the earlier tool results and the stop note
      const text = (role: string) => continueSaw.filter((x) => x.role === role).map((x) => String(x.content ?? ""));
      expect(text("user")).toEqual(expect.arrayContaining(["kerjakan banyak", "Lanjutkan"]));
      expect(text("tool")).toContain("ok");
      expect(text("assistant").some((c) => /Berhenti: batas 1 langkah/.test(c))).toBe(true);
    } finally {
      server.close();
    }
  });
});
