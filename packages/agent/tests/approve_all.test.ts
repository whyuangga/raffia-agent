/** "Setujui semua": approve this request and every later one until the reply ends; the next message asks again. */
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createRaffiaDb } from "../src/db.js";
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

/** A tool that asks for approval `times` times per call and records the answers */
function askingTool(times: number, answers: boolean[], afterFirst?: () => Promise<void>) {
  let first = true;
  disposers.push(
    externalTools.register({
      name: "t_ask",
      description: "",
      parameters: { type: "object", properties: {} },
      owner: "test",
      run: async (_args, ctx) => {
        for (let i = 0; i < times; i++) {
          answers.push(await ctx.confirm!("t_ask", "write", { i }, "Boleh menulis?"));
          if (first && afterFirst) {
            first = false;
            await afterFirst();
          }
        }
        return { output: "ok" };
      },
    })
  );
}

/** Two tool steps, then an answer */
const twoSteps: StreamChatFn = async function* (msgs, tools) {
  // Tool results since the latest user message = steps already done in this reply
  const sinceUser = msgs.length - 1 - [...msgs].reverse().findIndex((m) => m.role === "user");
  const toolsThisTurn = msgs.slice(sinceUser).filter((m) => m.role === "tool").length;
  if (tools.length && toolsThisTurn < 2) {
    yield { type: "tool_call", name: "t_ask", args: {} };
    yield { type: "done", text: "" };
  } else {
    yield { type: "text", text: "Selesai" };
    yield { type: "done", text: "Selesai" };
  }
};

/** Sends a message and answers every approval request with `answer(n)` (n = 0, 1, …) */
async function chat(
  base: string,
  body: Record<string, unknown>,
  answer: (n: number) => Record<string, unknown>,
  onConv?: (id: string) => void
) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "m", ...body }),
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let sse = "";
  const answered = new Set<string>();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sse += dec.decode(value, { stream: true });
    const conv = /"type":"conversation","conversation":\{"id":"([^"]+)"/.exec(sse)?.[1];
    if (conv) onConv?.(conv);
    for (const m of sse.matchAll(/"type":"confirm_request","id":"([^"]+)"/g)) {
      if (answered.has(m[1])) continue;
      const r = await fetch(`${base}/api/confirm/${m[1]}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(answer(answered.size)),
      });
      expect(r.status).toBe(200);
      answered.add(m[1]);
    }
  }
  const count = (type: string) => sse.split(`"type":"${type}"`).length - 1;
  return { sse, requests: count("confirm_request"), autos: count("confirm_auto") };
}

describe("Setujui semua (approve all for the rest of the reply)", () => {
  it("approves the rest of this reply without asking, then asks again on the next message", async () => {
    const answers: boolean[] = [];
    askingTool(3, answers);
    const { base } = await startServer(twoSteps);
    let convId = "";
    const first = await chat(base, { message: "tulis" }, () => ({ approved: true, all: true }), (id) => (convId = id));
    expect(first.requests).toBe(1);
    // 2 more in the first step + 3 in the second step
    expect(first.autos).toBe(5);
    expect(first.sse).toContain('"type":"confirm_auto","tool":"t_ask","action":"write"');
    expect(answers).toEqual([true, true, true, true, true, true]);

    // Next message in the same session: asked again
    answers.length = 0;
    const second = await chat(base, { message: "lagi", conversationId: convId }, (n) => ({ approved: n % 2 === 0 }));
    expect(second.autos).toBe(0);
    expect(second.requests).toBe(6);
    expect(answers).toEqual([true, false, true, false, true, false]);
  });

  it("a denial with all:true doesn't turn anything on", async () => {
    const answers: boolean[] = [];
    askingTool(2, answers);
    const { base } = await startServer(twoSteps);
    const r = await chat(base, { message: "tulis" }, () => ({ approved: false, all: true }));
    expect(r.autos).toBe(0);
    expect(r.requests).toBe(4);
    expect(answers).toEqual([false, false, false, false]);
  });

  it("Cancel turns it off: the reply's next approvals are asked again", async () => {
    const answers: boolean[] = [];
    let base = "";
    let convId = "";
    askingTool(2, answers, async () => {
      const r = await fetch(`${base}/api/conversations/${convId}/auto-approve`, { method: "DELETE" });
      expect(await r.json()).toEqual({ ok: true, running: true });
    });
    ({ base } = await startServer(twoSteps));
    const r = await chat(base, { message: "tulis" }, (n) => (n === 0 ? { approved: true, all: true } : { approved: false }), (id) => (convId = id));
    // 1st asked + approve all, then cancelled right away → the 3 others are asked (and denied)
    expect(r.autos).toBe(0);
    expect(r.requests).toBe(4);
    expect(answers).toEqual([true, false, false, false]);

    // Not working: nothing to turn off, still fine
    const idle = await fetch(`${base}/api/conversations/${convId}/auto-approve`, { method: "DELETE" });
    expect(await idle.json()).toEqual({ ok: true, running: false });
  });

  it("“Selalu izinkan di <situs>”: offered on the card, saved only when approved, and the live picture skips the saved chat", async () => {
    const remembered: string[] = [];
    disposers.push(
      externalTools.register({
        name: "t_site",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: async (_args, ctx) => {
          const ok = await ctx.confirm!("t_site", "click", {}, "Klik?", { remember: { site: "chatgpt.com", onRemember: () => remembered.push("chatgpt.com") } });
          return { output: ok ? "diklik" : "ditolak", view: { data: "AAAA", mimeType: "image/jpeg", caption: "di chatgpt.com · klik", url: "https://chatgpt.com/" } };
        },
      })
    );
    const oneStep: StreamChatFn = async function* (msgs, tools) {
      if (tools.length && !msgs.some((m) => m.role === "tool")) {
        yield { type: "tool_call", name: "t_site", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      }
    };
    const { base, store } = await startServer(oneStep);
    // Deny + remember: nothing is saved
    const denied = await chat(base, { message: "klik" }, () => ({ approved: false, remember: true }));
    expect(denied.sse).toContain('"remember":"chatgpt.com"');
    expect(remembered).toEqual([]);
    let convId = "";
    const ok = await chat(base, { message: "klik" }, () => ({ approved: true, remember: true }), (id) => (convId = id));
    expect(remembered).toEqual(["chatgpt.com"]);
    expect(ok.sse).toContain('"type":"browser_view","tool":"t_site","data":"AAAA"');
    expect(JSON.stringify(store.getMessageRows(convId))).toContain("diklik");
    expect(JSON.stringify(store.getMessageRows(convId))).not.toContain("AAAA");
  });

  it("risky Kendali PC steps (always: true) are still asked after “Setujui semua”", async () => {
    const answers: boolean[] = [];
    disposers.push(
      externalTools.register({
        name: "t_ask",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: async (_args, ctx) => {
          answers.push(await ctx.confirm!("t_ask", "click", {}, "Klik Simpan?"));
          answers.push(await ctx.confirm!("t_ask", "click", {}, "Klik Batal?"));
          answers.push(await ctx.confirm!("t_ask", "click", {}, "Langkah berisiko: Klik Kirim?", { always: true }));
          return { output: "ok" };
        },
      })
    );
    const oneStep: StreamChatFn = async function* (msgs, tools) {
      if (tools.length && !msgs.some((m) => m.role === "tool")) {
        yield { type: "tool_call", name: "t_ask", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      }
    };
    const { base } = await startServer(oneStep);
    const r = await chat(base, { message: "klik" }, (n) => (n === 0 ? { approved: true, all: true } : { approved: false }));
    expect(r.requests).toBe(2);
    expect(r.autos).toBe(1);
    expect(r.sse).toContain("Langkah berisiko: Klik Kirim?");
    expect(answers).toEqual([true, true, false]);
  });

  it("an unknown or expired request says so in the user's language", async () => {
    const { base } = await startServer(twoSteps);
    const post = (lang: string) =>
      fetch(`${base}/api/confirm/nope`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": lang },
        body: JSON.stringify({ approved: true, all: true }),
      });
    const id = await post("id");
    expect(id.status).toBe(404);
    expect(((await id.json()) as { error: string }).error).toBe("Permintaan izin ini sudah kedaluwarsa atau tidak ditemukan.");
    expect(((await (await post("en")).json()) as { error: string }).error).toBe("This approval request expired or was not found.");
  });
});
