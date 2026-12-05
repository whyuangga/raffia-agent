import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";

async function withServer(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const savedToken = process.env.RAFFIA_AUTH_TOKEN;
afterEach(() => {
  if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedToken;
});

describe("pinned sessions", () => {
  it("stores the pin, keeps the first pin time and doesn't move the session in time", async () => {
    const store = createRaffiaDb(":memory:");
    const conv = store.createConversation(null, "Penting");
    expect(store.getConversation(conv.id)!.pinnedAt).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    const pinned = store.updateConversation(conv.id, { pinned: true })!;
    expect(pinned.pinnedAt).toBeGreaterThan(0);
    expect(pinned.updatedAt).toBe(conv.updatedAt);
    expect(store.getConversation(conv.id)!.pinnedAt).toBe(pinned.pinnedAt);
    expect(store.listConversations()[0].pinnedAt).toBe(pinned.pinnedAt);

    // pinning again (e.g. from a second device) keeps the original time; other changes keep the pin
    await new Promise((r) => setTimeout(r, 5));
    expect(store.updateConversation(conv.id, { pinned: true })!.pinnedAt).toBe(pinned.pinnedAt);
    expect(store.updateConversation(conv.id, { title: "Sangat penting" })!.pinnedAt).toBe(pinned.pinnedAt);
    expect(store.updateConversation(conv.id, { accessMode: "read-only" })!.pinnedAt).toBe(pinned.pinnedAt);

    // a fork is a new session: not pinned
    expect(store.forkConversation(conv.id)!.pinnedAt).toBeUndefined();

    const unpinned = store.updateConversation(conv.id, { pinned: false })!;
    expect(unpinned.pinnedAt).toBeUndefined();
    expect(store.getConversation(conv.id)!.pinnedAt).toBeUndefined();
    store.close();
  });

  it("survives a backup and restore", () => {
    const store = createRaffiaDb(":memory:");
    const conv = store.createConversation(null, "Penting");
    const t = store.updateConversation(conv.id, { pinned: true })!.pinnedAt;
    const dump = store.dumpTables();
    const other = createRaffiaDb(":memory:");
    other.replaceTables(dump);
    expect(other.getConversation(conv.id)!.pinnedAt).toBe(t);
    store.close();
    other.close();
  });

  it("pins over the API and refuses a value that isn't true/false", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const conv = store.createConversation(null, "Penting");
      const patch = (body: unknown, lang = "id") =>
        fetch(`${base}/api/conversations/${conv.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Accept-Language": lang },
          body: JSON.stringify(body),
        });
      const ok = await patch({ pinned: true });
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as { pinnedAt?: number; updatedAt: number };
      expect(body.pinnedAt).toBeGreaterThan(0);
      expect(body.updatedAt).toBe(conv.updatedAt);
      const list = (await (await fetch(`${base}/api/conversations`)).json()) as { id: string; pinnedAt?: number }[];
      expect(list.find((c) => c.id === conv.id)?.pinnedAt).toBe(body.pinnedAt);

      for (const pinned of ["ya", 1, null]) {
        const bad = await patch({ pinned });
        expect(bad.status).toBe(400);
        expect((await bad.json()).error).toBe("Nilai sematan tidak valid.");
      }
      expect((await (await patch({ pinned: "x" }, "en")).json()).error).toBe("Invalid pin value.");
      expect(store.getConversation(conv.id)!.pinnedAt).toBe(body.pinnedAt);

      const off = await patch({ pinned: false });
      expect(((await off.json()) as { pinnedAt?: number }).pinnedAt).toBeUndefined();
      expect((await patch({ pinned: true }, "id")).status).toBe(200);
    });
    store.close();
  });

  it("pins a workspace over the API, keeps the first pin time and survives a backup", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const toko = store.createFolder("Toko");
      const patch = (id: string, body: unknown, lang = "id") =>
        fetch(`${base}/api/folders/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Accept-Language": lang },
          body: JSON.stringify(body),
        });
      expect(store.listFolders()[0].pinnedAt).toBeUndefined();
      const ok = await patch(toko.id, { pinned: true });
      expect(ok.status).toBe(200);
      const { folder } = (await ok.json()) as { folder: { pinnedAt?: number; name: string } };
      expect(folder.pinnedAt).toBeGreaterThan(0);
      expect(folder.name).toBe("Toko");
      await new Promise((r) => setTimeout(r, 5));
      await patch(toko.id, { pinned: true });
      const listed = (await (await fetch(`${base}/api/folders`)).json()) as { id: string; pinnedAt?: number }[];
      expect(listed[0].pinnedAt).toBe(folder.pinnedAt);

      // renaming keeps the pin; pin + rename in one go works too
      expect((await patch(toko.id, { name: "Toko online" })).status).toBe(200);
      expect((await patch(toko.id, { name: "Toko batik", pinned: true })).status).toBe(200);
      expect(store.listFolders()[0]).toMatchObject({ name: "Toko batik", pinnedAt: folder.pinnedAt });

      // backup / restore keeps it
      const other = createRaffiaDb(":memory:");
      other.replaceTables(store.dumpTables());
      expect(other.listFolders()[0].pinnedAt).toBe(folder.pinnedAt);
      other.close();

      for (const pinned of ["ya", 1, null]) expect((await patch(toko.id, { pinned })).status).toBe(400);
      const missing = await patch("nope", { pinned: true }, "en");
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as { error: string }).error).toBe("Workspace not found.");
      // still the old rule for an empty rename; with a pin in the same request nothing changes
      expect((await patch(toko.id, { name: "  " })).status).toBe(400);
      expect((await patch(toko.id, { name: "", pinned: false })).status).toBe(400);
      expect(store.listFolders()[0].pinnedAt).toBe(folder.pinnedAt);

      await patch(toko.id, { pinned: false });
      expect(store.listFolders()[0].pinnedAt).toBeUndefined();
    });
    store.close();
  });
});
