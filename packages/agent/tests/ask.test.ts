import { describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { askUserTool, formatAnswers, normalizeAnswers, normalizeQuestions } from "../src/ask.js";
import { getToolSchemas, runTool } from "../src/tools.js";

describe("ask_user arguments", () => {
  it("cleans the model's questions", () => {
    const qs = normalizeQuestions([
      { question: "  Formatnya?  ", options: ["Excel", { label: "PDF", description: "siap cetak" }, "excel", ""], multiple: "true" },
      { question: "Satu pilihan saja", options: ["A"] }, // fewer than 2 options: dropped
      { question: "", options: ["A", "B"] }, // no question: dropped
      { question: "Gaya?", options: [{ label: "Formal" }, { label: "Santai" }], allow_custom: false },
    ]);
    expect(qs).toEqual([
      { id: "q1", question: "Formatnya?", options: [{ label: "Excel" }, { label: "PDF", description: "siap cetak" }], multiple: true, allowCustom: true },
      { id: "q2", question: "Gaya?", options: [{ label: "Formal" }, { label: "Santai" }], allowCustom: false },
    ]);
    // a JSON string (some models) works too; at most 4 questions / 6 options
    const many = Array.from({ length: 6 }, (_, i) => ({ question: `Q${i}`, options: Array.from({ length: 9 }, (_, j) => `o${j}`) }));
    const parsed = normalizeQuestions(JSON.stringify(many));
    expect(parsed).toHaveLength(4);
    expect(parsed[0].options).toHaveLength(6);
    expect(normalizeQuestions("nope")).toEqual([]);
  });

  it("keeps only answers that fit the questions", () => {
    const qs = normalizeQuestions([
      { question: "Format?", options: ["Excel", "PDF"] },
      { question: "Bagian?", options: ["Ringkasan", "Grafik", "Tabel"], multiple: true },
      { question: "Gaya?", options: ["Formal", "Santai"], allow_custom: false },
    ]);
    const a = normalizeAnswers(qs, [
      { id: "q1", selected: ["Excel", "PDF", "Word"] },
      { id: "q2", selected: ["Grafik", "Tabel", "Grafik"], custom: "  plus catatan  " },
      { id: "q3", selected: [], custom: "ignored" },
      { id: "zz", selected: ["x"] },
    ]);
    expect(a).toEqual([
      { id: "q1", selected: ["Excel"] },
      { id: "q2", selected: ["Grafik", "Tabel"], custom: "plus catatan" },
      { id: "q3", selected: [] },
    ]);
    expect(formatAnswers(qs, a)).toBe(
      'Jawaban pengguna:\n- Format? → Excel\n- Bagian? → Grafik, Tabel, "plus catatan"\n- Gaya? → (tidak dijawab — putuskan sendiri)'
    );
    expect(formatAnswers(qs, a, "en")).toContain("The user's answers:");
  });

  it("is a built-in tool; without anybody to ask the model decides itself", async () => {
    expect(getToolSchemas().some((t) => t.function.name === "ask_user")).toBe(true);
    const args = { questions: [{ question: "Format?", options: ["Excel", "PDF"] }] };
    expect((await runTool("ask_user", args, {})).output).toMatch(/Tidak ada pengguna yang bisa ditanya/);
    expect((await askUserTool(args, { ask: async () => [], chat: { model: "m", scheduled: true } })).output).toMatch(/tugas otomatis/);
    expect((await askUserTool({ questions: [] }, { ask: async () => [] })).output).toMatch(/minimal 1 pertanyaan/);
    expect((await askUserTool(args, { ask: async () => null, lang: "en" })).output).toMatch(/skipped/);
    let seen: unknown;
    const out = await askUserTool(args, {
      ask: async (q) => {
        seen = q;
        return [{ id: "q1", selected: ["PDF"] }];
      },
    });
    expect(seen).toEqual([{ id: "q1", question: "Format?", options: [{ label: "Excel" }, { label: "PDF" }], allowCustom: true }]);
    expect(out.output).toBe("Jawaban pengguna:\n- Format? → PDF");
  });
});

describe("ask_user over HTTP (choice cards)", () => {
  async function chatWithQuestion(answer: (base: string, id: string) => Promise<Response>) {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let call = 0;
    let toolOutput = "";
    const stream: StreamChatFn = async function* (messages) {
      call++;
      if (call === 1) {
        yield { type: "tool_call", name: "ask_user", args: { questions: [{ question: "Formatnya mau apa?", options: ["Excel", "Word", "PDF"] }] } };
        yield { type: "done", text: "" };
      } else {
        const last = messages[messages.length - 1] as { role: string; content: string };
        toolOutput = last.role === "tool" ? String(last.content) : "";
        yield { type: "text", text: "Siap" };
        yield { type: "done", text: "Siap" };
      }
    };
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "buat laporan", model: "m" }),
      });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let sse = "";
      let answered: Response | undefined;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sse += dec.decode(value, { stream: true });
        const m = /"type":"ask_request","id":"([^"]+)"/.exec(sse);
        if (m && !answered) answered = await answer(base, m[1]);
      }
      return { sse, toolOutput, answered: answered!, base, store };
    } finally {
      server.close();
    }
  }

  it("streams the question, takes the answer and hands it to the model", async () => {
    const r = await chatWithQuestion((base, id) =>
      fetch(`${base}/api/ask/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: [{ id: "q1", selected: ["PDF", "Hacked"] }] }),
      })
    );
    expect(r.answered.status).toBe(200);
    expect(r.sse).toContain('"questions":[{"id":"q1","question":"Formatnya mau apa?"');
    expect(r.toolOutput).toBe("Jawaban pengguna:\n- Formatnya mau apa? → PDF");
    expect(r.sse).toContain("Siap");
    // the step is kept in the history (shown as "Ask(…)" after reloading)
    const conv = r.store.listConversations(null)[0];
    const steps = r.store.getDisplayMessages(conv.id).flatMap((m) => m.activities ?? []);
    expect(steps[0]).toMatchObject({ name: "ask_user", output: "Jawaban pengguna:\n- Formatnya mau apa? → PDF" });
  });

  it("skip lets the agent decide; an unknown id is a 404", async () => {
    const r = await chatWithQuestion(async (base, id) => {
      const missing = await fetch(`${base}/api/ask/nope`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(missing.status).toBe(404);
      return fetch(`${base}/api/ask/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skipped: true }) });
    });
    expect(r.toolOutput).toMatch(/melewati pertanyaan/);
  });
});
