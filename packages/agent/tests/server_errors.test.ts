import express from "express";
import { describe, expect, it } from "vitest";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { catchAsyncErrors, createServer } from "../src/server.js";

async function withServer<T>(app: express.Express, fn: (base: string) => Promise<T>): Promise<T> {
  const server = app.listen(0);
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  try {
    return await fn(base);
  } finally {
    server.close();
  }
}

describe("server error handling", () => {
  it("routes rejected async handlers to the error handler instead of crashing", async () => {
    const app = express();
    catchAsyncErrors(app);
    app.get("/boom", async () => {
      await Promise.resolve();
      throw new Error("kaboom");
    });
    app.get("/sync", () => {
      throw new Error("sync kaboom");
    });
    app.get("/ok", async (_req, res) => {
      res.json({ ok: true });
    });
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: err.message });
    });
    expect(app.get("env")).toBeTypeOf("string");
    await withServer(app, async (base) => {
      const boom = await fetch(`${base}/boom`);
      expect(boom.status).toBe(500);
      expect(await boom.json()).toEqual({ error: "kaboom" });
      expect((await (await fetch(`${base}/sync`)).json()).error).toBe("sync kaboom");
      // still alive
      expect(await (await fetch(`${base}/ok`)).json()).toEqual({ ok: true });
    });
  });

  it("answers JSON for bad bodies, unknown API routes and server failures", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const bad = await fetch(`${base}/api/providers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not json",
      });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: "Isi permintaan bukan JSON yang valid." });

      const badEn = await fetch(`${base}/api/providers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: "{",
      });
      expect(await badEn.json()).toEqual({ error: "The request body is not valid JSON." });

      const missing = await fetch(`${base}/api/does-not-exist`);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: "Endpoint API tidak ditemukan." });

      const missingEn = await fetch(`${base}/api/nope`, { headers: { "Accept-Language": "en" } });
      expect(await missingEn.json()).toEqual({ error: "API endpoint not found." });
    });
  });

  it("runs one chat turn at a time per session", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const mockStream: StreamChatFn = async function* (_m, _t, _model, signal) {
      await Promise.race([gate, new Promise((r) => signal?.addEventListener("abort", r, { once: true }))]);
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    const app = createServer({ store, streamFn: mockStream, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const post = (body: unknown, signal?: AbortSignal) =>
        fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
      const conv = store.createConversation(null, "x", "read-only");
      const first = await post({ message: "satu", model: "m", conversationId: conv.id });
      // wait until the turn is registered (the user message is stored)
      for (let i = 0; i < 50 && store.getMessageRows(conv.id).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      const second = await post({ message: "dua", model: "m", conversationId: conv.id });
      expect(second.status).toBe(409);
      expect((await second.json()).error).toContain("masih menjalankan");
      // another session is not blocked
      const other = store.createConversation(null, "y", "read-only");
      release();
      expect(await (await post({ message: "lain", model: "m", conversationId: other.id })).text()).toContain("ok");
      await first.text();
      // free again once the turn is over; only one "dua" was never stored
      expect(await (await post({ message: "tiga", model: "m", conversationId: conv.id })).text()).toContain("ok");
      expect(store.getMessageRows(conv.id).filter((r) => r.role === "user").map((r) => r.content)).toEqual(["satu", "tiga"]);
    });
  });

  it("lets a just-stopped turn wind down before the next message", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let calls = 0;
    const mockStream: StreamChatFn = async function* (_m, _t, _model, signal) {
      calls++;
      // The stop may arrive before the model call starts (slow CI): an already-stopped signal ends the wait too
      if (calls === 1)
        await new Promise((r) => {
          if (signal?.aborted) setTimeout(r, 200);
          else signal?.addEventListener("abort", () => setTimeout(r, 200), { once: true });
        });
      yield { type: "done", text: "" };
    };
    const app = createServer({ store, streamFn: mockStream, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const conv = store.createConversation(null, "x", "read-only");
      const ctl = new AbortController();
      const first = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "satu", model: "m", conversationId: conv.id }),
        signal: ctl.signal,
      });
      for (let i = 0; i < 50 && store.getMessageRows(conv.id).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      first.body?.cancel().catch(() => {});
      ctl.abort();
      await new Promise((r) => setTimeout(r, 50));
      const next = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "dua", model: "m", conversationId: conv.id }),
      });
      expect(next.status).toBe(200);
      await next.text();
    });
  });

  it("renames or moves a session without changing its time, and refuses an empty title", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const conv = store.createConversation(null, "Percakapan lama", "read-only");
      const patch = (body: unknown, lang = "id") =>
        fetch(`${base}/api/conversations/${conv.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Accept-Language": lang },
          body: JSON.stringify(body),
        });
      await new Promise((r) => setTimeout(r, 5));
      const ok = await patch({ title: "  Rencana   rilis\n v1 " });
      expect(ok.status).toBe(200);
      const after = store.getConversation(conv.id)!;
      expect(after.title).toBe("Rencana rilis v1");
      // still in the same place in the list (and the same time group)
      expect(after.updatedAt).toBe(conv.updatedAt);
      expect(((await ok.json()) as { title: string }).title).toBe("Rencana rilis v1");

      const long = await patch({ title: "a".repeat(500) });
      expect(((await long.json()) as { title: string }).title).toHaveLength(120);

      for (const title of ["   ", "", 42]) {
        const bad = await patch({ title });
        expect(bad.status).toBe(400);
        expect((await bad.json()).error).toBe("Judul sesi tidak boleh kosong.");
      }
      expect((await (await patch({ title: " " }, "en")).json()).error).toBe("The session title can't be empty.");
      expect(store.getConversation(conv.id)!.title).toBe("a".repeat(120));

      // moving to another workspace (and back, the undo) keeps its time too
      const folder = store.createFolder("Toko");
      await new Promise((r) => setTimeout(r, 5));
      await patch({ folderId: folder.id });
      expect(store.getConversation(conv.id)!.folderId).toBe(folder.id);
      await patch({ folderId: null });
      expect(store.getConversation(conv.id)!.folderId).toBeNull();
      expect(store.getConversation(conv.id)!.updatedAt).toBe(conv.updatedAt);
      // a change that comes with chatting (access mode) is an update
      await new Promise((r) => setTimeout(r, 5));
      store.updateConversation(conv.id, { accessMode: "danger-full-access" });
      expect(store.getConversation(conv.id)!.updatedAt).toBeGreaterThan(conv.updatedAt);
    });
  });

  it("deletes a session, waiting for a just-stopped turn and refusing a running one", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const mockStream: StreamChatFn = async function* (_m, _t, _model, signal) {
      // An already-stopped signal (slow CI) ends the wait too
      await Promise.race([
        gate,
        new Promise((r) => {
          if (signal?.aborted) setTimeout(r, 150);
          else signal?.addEventListener("abort", () => setTimeout(r, 150), { once: true });
        }),
      ]);
      yield { type: "done", text: "" };
    };
    const app = createServer({ store, streamFn: mockStream, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const del = (id: string) => fetch(`${base}/api/conversations/${id}`, { method: "DELETE" });
      // a quiet session just goes
      const idle = store.createConversation(null, "idle", "read-only");
      expect((await del(idle.id)).status).toBe(200);
      expect(store.getConversation(idle.id)).toBeUndefined();

      const conv = store.createConversation(null, "x", "read-only");
      const ctl = new AbortController();
      const run = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "satu", model: "m", conversationId: conv.id }),
        signal: ctl.signal,
      });
      for (let i = 0; i < 50 && store.getMessageRows(conv.id).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      // still working (e.g. from another device): not deleted under it
      const busy = await del(conv.id);
      expect(busy.status).toBe(409);
      expect((await busy.json()).error).toContain("Hentikan dulu");
      expect(store.getConversation(conv.id)).toBeDefined();

      // the app stops it first, then deletes: the turn winds down and the session goes
      run.body?.cancel().catch(() => {});
      ctl.abort();
      await new Promise((r) => setTimeout(r, 30));
      const gone = await del(conv.id);
      expect(gone.status).toBe(200);
      expect(store.getConversation(conv.id)).toBeUndefined();
      expect(store.getMessageRows(conv.id)).toEqual([]);
      release();
    });
  });
});
