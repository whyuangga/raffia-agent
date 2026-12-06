/** "/btw": a side question about the chat, answered without tools, not saved, and the running turn goes on. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { BtwEvent } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { OpenAIMessageParam, StreamChatFn } from "../src/llm.js";
import { getSettings, resetSettings } from "../src/settings.js";
import { askBtw, BTW_PROMPT, btwMessages, visibleAnswer } from "../src/btw.js";

const textOf = (m: OpenAIMessageParam) => String((m as { content: unknown }).content);

function chat(store: RaffiaStore): string {
  const convId = store.createConversation(null, "kerja").id;
  store.addMessage(convId, "user", "Buat file laporan.md berisi ringkasan");
  store.addMessage(convId, "assistant", "Saya buat filenya.", "write_file", JSON.stringify({ path: "laporan.md" }), null, "c1");
  store.addMessage(convId, "tool", "", null, null, "File laporan.md ditulis (12 baris).", "c1");
  store.addMessage(convId, "assistant", "Selesai: laporan.md sudah dibuat.");
  return convId;
}

describe("btw request", () => {
  beforeEach(() => resetSettings());

  it("sends the chat as a transcript plus the question, with no tools", async () => {
    const store = createRaffiaDb(":memory:");
    const convId = chat(store);
    const seen: { messages: OpenAIMessageParam[]; tools: number }[] = [];
    const stream: StreamChatFn = async function* (messages, tools) {
      seen.push({ messages, tools: tools.length });
      yield { type: "text", text: "File itu " };
      yield { type: "text", text: "laporan.md." };
      yield { type: "usage", usage: { input: 50, output: 5 } };
      yield { type: "done", text: "File itu laporan.md." };
    };
    const texts: string[] = [];
    let usage = 0;
    const answer = await askBtw({
      store,
      convId,
      question: "file apa yang tadi dibuat?",
      model: "m",
      streamFn: stream,
      settings: getSettings().agent,
      onText: (t) => texts.push(t),
      onUsage: (u) => (usage += u.input),
    });
    expect(answer).toBe("File itu laporan.md.");
    expect(texts).toEqual(["File itu ", "File itu laporan.md."]);
    expect(usage).toBe(50);
    expect(seen).toHaveLength(1);
    expect(seen[0].tools).toBe(0);
    expect(seen[0].messages).toHaveLength(2);
    expect(textOf(seen[0].messages[0])).toContain(BTW_PROMPT);
    const user = textOf(seen[0].messages[1]);
    expect(user).toContain("User: Buat file laporan.md");
    expect(user).toContain("Raffia used tool write_file");
    expect(user).toContain("Tool result: File laporan.md ditulis");
    expect(user).toMatch(/Side question from the user \(answer only this\):\nfile apa yang tadi dibuat\?$/);
    // Nothing was stored
    expect(store.getMessageRows(convId)).toHaveLength(4);
    store.close();
  });

  it("uses the summary of older turns and says when the agent is still working", () => {
    const store = createRaffiaDb(":memory:");
    const convId = chat(store);
    const rows = store.getMessageRows(convId);
    store.setSummary(convId, rows[1].id, "- pengguna minta laporan");
    const msgs = btwMessages({ store, convId, question: "sudah sampai mana?", settings: getSettings().agent, running: true });
    const user = textOf(msgs[1]);
    expect(user).toContain("Summary of the earlier conversation:\n- pengguna minta laporan");
    expect(user).not.toContain("User: Buat file laporan.md"); // covered by the summary
    expect(user).toContain("Selesai: laporan.md sudah dibuat.");
    expect(user).toContain("still working on the latest request");
    store.close();
  });

  it("adds the reply being written while the agent works (without its thinking)", () => {
    const store = createRaffiaDb(":memory:");
    const convId = chat(store);
    const base = { store, convId, question: "lagi apa?", settings: getSettings().agent };
    const live = "<think>rencana rahasia</think>Sekarang menambah grafik ke laporan.md";
    const working = textOf(btwMessages({ ...base, running: true, liveText: live })[1]);
    expect(working).toContain("What Raffia is writing right now (unfinished):\nSekarang menambah grafik ke laporan.md");
    expect(working).not.toContain("rencana rahasia");
    // The question stays last
    expect(working.indexOf("Sekarang menambah grafik")).toBeLessThan(working.indexOf("lagi apa?"));
    // Not working (or nothing being written): no such part
    expect(textOf(btwMessages({ ...base, running: false, liveText: live })[1])).not.toContain("writing right now");
    expect(textOf(btwMessages({ ...base, running: true, liveText: "<think>hmm" })[1])).not.toContain("writing right now");
    store.close();
  });

  it("hides reasoning blocks, also while they are still open", () => {
    expect(visibleAnswer("<think>hmm")).toBe("");
    expect(visibleAnswer("<think>hmm</think>\nJawaban")).toBe("Jawaban");
    expect(visibleAnswer("Jawaban <think>lagi")).toBe("Jawaban ");
  });
});

describe("btw over HTTP", () => {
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

  const events = (sse: string): BtwEvent[] =>
    sse
      .split("\n\n")
      .map((b) => b.split("\n").find((l) => l.startsWith("data:")))
      .filter((l): l is string => Boolean(l))
      .map((l) => JSON.parse(l.slice(5)) as BtwEvent);

  const post = (base: string, id: string, body: unknown, lang = "id") =>
    fetch(`${base}/api/conversations/${id}/btw`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": lang },
      body: JSON.stringify(body),
    });

  it("streams the answer and the new token totals; nothing is saved in the chat", async () => {
    const stream: StreamChatFn = async function* () {
      yield { type: "text", text: "Jawab" };
      yield { type: "text", text: "an singkat." };
      yield { type: "usage", usage: { input: 40, output: 4 } };
      yield { type: "done", text: "Jawaban singkat." };
    };
    await withServer(stream, async (base, store) => {
      const convId = chat(store);
      const res = await post(base, convId, { question: "apa itu?", model: "m" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const ev = events(await res.text());
      expect(ev.filter((e) => e.type === "text").at(-1)).toEqual({ type: "text", text: "Jawaban singkat." });
      expect(ev.find((e) => e.type === "usage")).toMatchObject({ total: { input: 40, output: 4, calls: 1 } });
      expect(ev.at(-1)).toEqual({ type: "done" });
      expect(store.getMessageRows(convId)).toHaveLength(4);
      expect(store.getConversation(convId)?.usage).toMatchObject({ input: 40, output: 4 });
    });
  });

  it("errors are clear, in the UI language", async () => {
    const empty: StreamChatFn = async function* () {
      yield { type: "done", text: "" };
    };
    await withServer(empty, async (base, store) => {
      const r404 = await post(base, "nope", { question: "x", model: "m" }, "en");
      expect(r404.status).toBe(404);
      expect((await r404.json()).error).toBe("Conversation not found.");
      const convId = chat(store);
      const noQ = await post(base, convId, { question: "  ", model: "m" });
      expect(noQ.status).toBe(400);
      expect((await noQ.json()).error).toBe("Tulis pertanyaannya setelah /btw.");
      const none = events(await (await post(base, convId, { question: "halo", model: "m" }, "en")).text());
      expect(none.at(-1)).toEqual({ type: "error", message: "The model gave no answer. Try again." });
    });
    const broken: StreamChatFn = async function* () {
      yield* [];
      throw new Error("model down");
    };
    await withServer(broken, async (base, store) => {
      const ev = events(await (await post(base, chat(store), { question: "halo", model: "m" })).text());
      expect(ev.at(-1)).toEqual({ type: "error", message: "model down" });
    });
  });

  it("works while the agent is still answering in the same chat, without disturbing it", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const btwSeen: string[] = [];
    let typing = false;
    const stream: StreamChatFn = async function* (messages, tools) {
      if (!tools.length) {
        // The side question
        btwSeen.push(textOf(messages[1]));
        yield { type: "text", text: "Masih menulis laporan." };
        yield { type: "done", text: "Masih menulis laporan." };
        return;
      }
      yield { type: "text", text: "Sedang mengerjakan…" };
      typing = true;
      await gate;
      yield { type: "done", text: "Sedang mengerjakan…" };
    };
    await withServer(stream, async (base, store) => {
      const convId = chat(store);
      const turn = fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "tambah grafik", model: "m", conversationId: convId }),
      });
      // Wait until the turn is running
      for (let i = 0; i < 200 && !typing; i++) await new Promise((r) => setTimeout(r, 10));
      const ev = events(await (await post(base, convId, { question: "sudah sampai mana?", model: "m" })).text());
      expect(ev.at(-1)).toEqual({ type: "done" });
      expect(btwSeen[0]).toContain("User: tambah grafik");
      expect(btwSeen[0]).toContain("still working on the latest request");
      // The reply being written is not saved yet, but the side question sees it
      expect(btwSeen[0]).toContain("What Raffia is writing right now (unfinished):\nSedang mengerjakan…");
      release();
      const sse = await (await turn).text();
      expect(sse).toContain('"type":"message_end"');
      const rows = store.getMessageRows(convId);
      // The turn's own messages only: the side question is not in the chat
      expect(rows.map((r) => r.content)).not.toContain("sudah sampai mana?");
      expect(rows.at(-1)?.content).toBe("Sedang mengerjakan…");
    });
  });
});
