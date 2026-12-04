import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RestorePreview, RestoreResult, CheckpointTurn, RestoreUndoInfo, UndoRestoreResult } from "@raffia/shared";
import { runTool, type ToolContext } from "../src/tools.js";
import { resetSettings } from "../src/settings.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { checkpointTurns, previewRestore, recordCheckpoint, restoreFrom, restoreUndoInfo, turnIdAt, undoRestore } from "../src/checkpoints.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";

describe("checkpoints (undo file changes of a turn)", () => {
  let ws = "";
  let store: RaffiaStore;
  let convId = "";

  /** A user turn: the message row + a tool context that records into it */
  const turn = (prompt: string) => {
    const turnId = store.addMessage(convId, "user", prompt);
    const ctx: ToolContext = {
      workspaceDir: ws,
      mode: "workspace-write",
      checkpoint: (op) => recordCheckpoint(store, convId, turnId, op),
    };
    return { turnId, ctx };
  };
  const read = (p: string) => readFile(path.join(ws, p), "utf8");

  beforeEach(async () => {
    resetSettings();
    ws = await mkdtemp(path.join(os.tmpdir(), "raffia-ckpt-"));
    store = createRaffiaDb(":memory:");
    convId = store.createConversation(null, "test", "workspace-write", ws).id;
    await writeFile(path.join(ws, "keep.txt"), "original\n", "utf8");
    await writeFile(path.join(ws, "gone.txt"), "delete me\n", "utf8");
    await writeFile(path.join(ws, "img.bin"), Buffer.from([0, 1, 2, 255, 0, 9]));
    await writeFile(path.join(ws, "old-name.md"), "# title\n", "utf8");
    await mkdir(path.join(ws, "folder/inner"), { recursive: true });
    await writeFile(path.join(ws, "folder/inner/x.txt"), "x\n", "utf8");
  });

  afterEach(async () => {
    store.close();
    resetSettings();
    await rm(ws, { recursive: true, force: true });
  });

  it("undoes create, edit, delete (binary too) and move of one turn, removing created folders", async () => {
    const { turnId, ctx } = turn("ubah semuanya");
    await runTool("write_file", { path: "new/deep/file.ts", content: "export {};\n" }, ctx);
    await runTool("edit_file", { path: "keep.txt", old_text: "original", new_text: "changed" }, ctx);
    await runTool("edit_file", { path: "keep.txt", old_text: "changed", new_text: "changed twice" }, ctx);
    await runTool("delete_file", { path: "gone.txt" }, ctx);
    await runTool("delete_file", { path: "img.bin" }, ctx);
    await runTool("move_file", { from: "old-name.md", to: "docs/new-name.md" }, ctx);
    await runTool("move_file", { from: "folder", to: "moved-folder" }, ctx);
    expect(await read("keep.txt")).toBe("changed twice\n");
    expect(existsSync(path.join(ws, "moved-folder/inner/x.txt"))).toBe(true);

    expect(checkpointTurns(store, convId)).toEqual([{ turnId, turnIndex: 0, files: 8 }]);
    const preview = await previewRestore(store, convId, turnId);
    const byPath = Object.fromEntries(preview.files.map((f) => [f.path, f]));
    expect(byPath["new/deep/file.ts"]).toMatchObject({ action: "delete", conflict: false });
    expect(byPath["keep.txt"]).toMatchObject({ action: "restore", conflict: false });
    expect(byPath["gone.txt"]).toMatchObject({ action: "recreate" });
    expect(byPath["img.bin"]).toMatchObject({ action: "recreate" });
    expect(byPath["old-name.md"]).toMatchObject({ action: "move-back", from: "docs/new-name.md" });
    expect(byPath["folder"]).toMatchObject({ action: "move-back", from: "moved-folder" });
    expect(preview.files.every((f) => !f.conflict)).toBe(true);
    expect(preview.shell).toBe(0);

    const r = await restoreFrom(store, convId, turnId);
    expect(r.failed).toEqual([]);
    expect(await read("keep.txt")).toBe("original\n");
    expect(await read("gone.txt")).toBe("delete me\n");
    expect([...(await readFile(path.join(ws, "img.bin")))]).toEqual([0, 1, 2, 255, 0, 9]);
    expect(await read("old-name.md")).toBe("# title\n");
    expect(await read("folder/inner/x.txt")).toBe("x\n");
    expect(existsSync(path.join(ws, "new"))).toBe(false); // created parent folders are gone too
    expect(existsSync(path.join(ws, "docs"))).toBe(false);
    expect(existsSync(path.join(ws, "moved-folder"))).toBe(false);
    expect((await readdir(ws)).sort()).toEqual(["folder", "gone.txt", "img.bin", "keep.txt", "old-name.md"]);
    // the undo point is used up
    expect(checkpointTurns(store, convId)).toEqual([]);
  });

  it("restores to the state before the chosen turn when later turns changed the same files", async () => {
    const t1 = turn("buat");
    await runTool("write_file", { path: "a.txt", content: "v1\n" }, t1.ctx);
    const t2 = turn("ubah");
    await runTool("edit_file", { path: "a.txt", old_text: "v1", new_text: "v2" }, t2.ctx);
    const t3 = turn("pindah");
    await runTool("move_file", { from: "a.txt", to: "b.txt" }, t3.ctx);
    await runTool("edit_file", { path: "b.txt", old_text: "v2", new_text: "v3" }, t3.ctx);

    expect(checkpointTurns(store, convId).map((t) => t.turnIndex)).toEqual([0, 1, 2]);
    expect(turnIdAt(store, convId, 1)).toBe(t2.turnId);

    // From turn 2: a.txt back to v1, b.txt gone
    const p2 = await previewRestore(store, convId, t2.turnId);
    expect(p2.files).toEqual([{ path: "a.txt", from: "b.txt", action: "move-back", conflict: false }]);
    await restoreFrom(store, convId, t2.turnId);
    expect(await read("a.txt")).toBe("v1\n");
    expect(existsSync(path.join(ws, "b.txt"))).toBe(false);
    expect(checkpointTurns(store, convId).map((t) => t.turnIndex)).toEqual([0]);

    // From turn 1: the file never existed
    await restoreFrom(store, convId, t1.turnId);
    expect(existsSync(path.join(ws, "a.txt"))).toBe(false);
  });

  it("a file created then moved within the restored range is deleted at its new place", async () => {
    const t = turn("buat lalu pindah");
    await runTool("write_file", { path: "draft.txt", content: "d\n" }, t.ctx);
    await runTool("move_file", { from: "draft.txt", to: "final.txt" }, t.ctx);
    const p = await previewRestore(store, convId, t.turnId);
    expect(p.files).toEqual([{ path: "final.txt", action: "delete", conflict: false }]);
    await restoreFrom(store, convId, t.turnId);
    expect(existsSync(path.join(ws, "final.txt"))).toBe(false);
    expect(existsSync(path.join(ws, "draft.txt"))).toBe(false);
  });

  it("flags files changed outside Raffia, still restores them, and counts shell commands", async () => {
    const t = turn("ubah");
    await runTool("edit_file", { path: "keep.txt", old_text: "original", new_text: "by raffia" }, t.ctx);
    await runTool("write_file", { path: "made.txt", content: "m\n" }, t.ctx);
    store.addMessage(convId, "assistant", "", "shell", JSON.stringify({ command: "echo hi > other.txt" }), null, "c1");
    await writeFile(path.join(ws, "keep.txt"), "edited by hand\n", "utf8");
    await rm(path.join(ws, "made.txt"));

    const p = await previewRestore(store, convId, t.turnId);
    expect(p.shell).toBe(1);
    // made.txt is already gone: nothing to do for it
    expect(p.files).toEqual([{ path: "keep.txt", action: "restore", conflict: true }]);
    await restoreFrom(store, convId, t.turnId);
    expect(await read("keep.txt")).toBe("original\n");
  });

  it("keeps going when one file cannot be restored and reports it", async () => {
    const t = turn("pindah");
    await runTool("move_file", { from: "old-name.md", to: "renamed.md" }, t.ctx);
    await runTool("edit_file", { path: "keep.txt", old_text: "original", new_text: "x" }, t.ctx);
    await rm(path.join(ws, "renamed.md")); // the moved file disappeared
    const r = await restoreFrom(store, convId, t.turnId);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].path).toBe("old-name.md");
    expect(r.restored).toBe(1);
    expect(await read("keep.txt")).toBe("original\n");
  });

  it("can cut the chat back to before the turn and hands back its prompt", async () => {
    store.addMessage(convId, "user", "halo");
    store.addMessage(convId, "assistant", "hai");
    const t = turn("buat file");
    await runTool("write_file", { path: "n.txt", content: "n\n" }, t.ctx);
    store.addMessage(convId, "assistant", "sudah");
    const r = await restoreFrom(store, convId, t.turnId, { truncate: true });
    expect(r).toMatchObject({ truncated: true, prompt: "buat file", restored: 1 });
    expect(store.getDisplayMessages(convId).map((m) => m.content)).toEqual(["halo", "hai"]);
    expect(existsSync(path.join(ws, "n.txt"))).toBe(false);
  });

  it("drops the oldest whole turns when the copies grow too big, and backups restores clear them", async () => {
    const t1 = turn("a");
    await runTool("edit_file", { path: "keep.txt", old_text: "original", new_text: "one" }, t1.ctx);
    const t2 = turn("b");
    await runTool("edit_file", { path: "keep.txt", old_text: "one", new_text: "two" }, t2.ctx);
    expect(store.pruneCheckpoints(1_000_000)).toBe(0);
    expect(store.pruneCheckpoints(5)).toBe(1); // "original\n" (9 bytes) goes, "one\n" (4) stays
    expect(checkpointTurns(store, convId).map((t) => t.turnId)).toEqual([t2.turnId]);
    store.replaceTables({ conversations: [], messages: [] });
    expect(store.listCheckpoints(convId)).toEqual([]);
  });

  it("deleting a conversation removes its checkpoints", async () => {
    const t = turn("a");
    await runTool("write_file", { path: "z.txt", content: "z\n" }, t.ctx);
    expect(store.listCheckpoints(convId)).toHaveLength(1);
    store.deleteConversation(convId);
    expect(store.listCheckpoints(convId)).toHaveLength(0);
  });

  it("random turns of edits: restoring any turn brings back exactly the files as they were", async () => {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    const names = ["a.txt", "b.txt", "d/c.txt", "d/e/f.txt"];
    /** Every file under the workspace → content */
    const state = async () => {
      const out: Record<string, string> = {};
      const walk = async (dir: string) => {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          const abs = path.join(dir, e.name);
          if (e.isDirectory()) {
            out[path.relative(ws, abs).split(path.sep).join("/") + "/"] = "";
            await walk(abs);
          } else out[path.relative(ws, abs).split(path.sep).join("/")] = await readFile(abs, "utf8");
        }
      };
      await walk(ws);
      return out;
    };
    for (let round = 0; round < 12; round++) {
      await rm(ws, { recursive: true, force: true });
      await mkdir(ws, { recursive: true });
      await writeFile(path.join(ws, "a.txt"), "start\n", "utf8");
      const before: Record<string, string>[] = [];
      const turns: number[] = [];
      for (let k = 0; k < 4; k++) {
        before.push(await state());
        const t = turn(`turn ${k}`);
        turns.push(t.turnId);
        for (let j = 0; j < 4; j++) {
          const p = names[rnd(names.length)];
          const q = names[rnd(names.length)];
          const op = rnd(4);
          if (op === 0) await runTool("write_file", { path: p, content: `w${round}-${k}-${j}\n` }, t.ctx);
          else if (op === 1) await runTool("edit_file", { path: p, edits: [{ old_text: "\n", new_text: `-e${j}\n` }] }, t.ctx);
          else if (op === 2) await runTool("delete_file", { path: p }, t.ctx);
          else await runTool("move_file", { from: p, to: q, overwrite: rnd(2) === 0 }, t.ctx);
        }
      }
      const pick = rnd(turns.length);
      const end = await state();
      const ckBefore = store.listCheckpoints(convId).length;
      const preview = await previewRestore(store, convId, turns[pick]);
      const r = await restoreFrom(store, convId, turns[pick]);
      expect(r.failed).toEqual([]);
      expect(await state()).toEqual(before[pick]);
      // Undo the restore: back to the end state, with every undo point again; then restore once more
      if ((await restoreUndoInfo(store, convId)).available) {
        const u = await undoRestore(store, convId);
        expect(u.failed).toEqual([]);
        expect(await state()).toEqual(end);
        expect(store.listCheckpoints(convId)).toHaveLength(ckBefore);
        expect((await restoreFrom(store, convId, turns[pick])).failed).toEqual([]);
        expect(await state()).toEqual(before[pick]);
      }
      // everything the preview promised to bring back exists again
      for (const f of preview.files) {
        if (f.action === "restore" || f.action === "recreate" || f.action === "move-back") expect(existsSync(path.join(ws, f.path))).toBe(true);
        if (f.action === "delete") expect(existsSync(path.join(ws, f.path))).toBe(false);
      }
      store.truncateConversation(convId, 1);
    }
  });

  it("undoes a restore (files, chat and undo points) until the next message, with conflicts flagged", async () => {
    store.addMessage(convId, "user", "halo");
    store.addMessage(convId, "assistant", "hai");
    const t = turn("ubah semua");
    await runTool("edit_file", { path: "keep.txt", old_text: "original", new_text: "changed" }, t.ctx);
    await runTool("write_file", { path: "new/made.txt", content: "m\n" }, t.ctx);
    await runTool("move_file", { from: "folder", to: "moved" }, t.ctx);
    store.addMessage(convId, "assistant", "sudah");
    expect((await restoreUndoInfo(store, convId)).available).toBe(false);

    await restoreFrom(store, convId, t.turnId, { truncate: true });
    expect(store.getDisplayMessages(convId).map((m) => m.content)).toEqual(["halo", "hai"]);
    const info = await restoreUndoInfo(store, convId);
    expect(info).toMatchObject({ available: true, chat: true, prompt: "ubah semua" });
    const byPath = Object.fromEntries(info.files.map((f) => [f.path, f]));
    expect(byPath["keep.txt"]).toMatchObject({ action: "restore", conflict: false });
    expect(byPath["new/made.txt"]).toMatchObject({ action: "recreate", conflict: false });
    expect(byPath["moved"]).toMatchObject({ action: "move-back", from: "folder" });

    // a hand edit after the restore shows up as a conflict
    await writeFile(path.join(ws, "keep.txt"), "by hand\n", "utf8");
    expect((await restoreUndoInfo(store, convId)).files.find((f) => f.path === "keep.txt")?.conflict).toBe(true);

    const u = await undoRestore(store, convId);
    expect(u).toMatchObject({ failed: [], chatRestored: true, prompt: "ubah semua", restored: 3 });
    expect(await read("keep.txt")).toBe("changed\n");
    expect(await read("new/made.txt")).toBe("m\n");
    expect(await read("moved/inner/x.txt")).toBe("x\n");
    expect(existsSync(path.join(ws, "folder"))).toBe(false);
    expect(store.getDisplayMessages(convId).map((m) => m.content)).toEqual(["halo", "hai", "ubah semua", "sudah"]);
    expect(checkpointTurns(store, convId)).toEqual([{ turnId: t.turnId, turnIndex: 1, files: 4 }]);
    expect((await restoreUndoInfo(store, convId)).available).toBe(false);
    await expect(undoRestore(store, convId)).rejects.toThrow();

    // restore again works; a new message drops the undo
    await restoreFrom(store, convId, t.turnId);
    expect(await read("keep.txt")).toBe("original\n");
    expect((await restoreUndoInfo(store, convId)).available).toBe(true);
    store.clearRestoreUndo(convId);
    expect((await restoreUndoInfo(store, convId)).available).toBe(false);
  });

  it("forks carry the undo points of the turns they copy", async () => {
    const t1 = turn("satu");
    await runTool("write_file", { path: "one.txt", content: "1\n" }, t1.ctx);
    store.addMessage(convId, "assistant", "ok");
    const t2 = turn("dua");
    await runTool("write_file", { path: "two.txt", content: "2\n" }, t2.ctx);
    store.addMessage(convId, "assistant", "ok");

    const fork = store.forkConversation(convId, 0)!;
    expect(store.getMessageRows(fork.id).map((r) => r.content)).toEqual(["satu", "ok"]);
    const turns = checkpointTurns(store, fork.id);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ turnIndex: 0, files: 1 });
    expect(turns[0].turnId).not.toBe(t1.turnId);
    const full = store.forkConversation(convId)!;
    expect(checkpointTurns(store, full.id).map((t) => t.turnIndex)).toEqual([0, 1]);

    // restoring in the fork works on the same files; the original flags the change as a conflict
    await restoreFrom(store, fork.id, turns[0].turnId);
    expect(existsSync(path.join(ws, "one.txt"))).toBe(false);
    expect(existsSync(path.join(ws, "two.txt"))).toBe(true);
    expect(checkpointTurns(store, convId)).toHaveLength(2);
    const p = await previewRestore(store, convId, t1.turnId);
    expect(p.files.map((f) => f.path)).toEqual(["two.txt"]); // one.txt is already gone
  });

  it("tools without a recorder change files without keeping anything", async () => {
    await runTool("write_file", { path: "free.txt", content: "f\n" }, { workspaceDir: ws, mode: "workspace-write" });
    expect(store.listCheckpoints(convId)).toHaveLength(0);
  });
});

describe("checkpoint HTTP API", () => {
  let ws = "";
  let store: RaffiaStore;

  beforeEach(async () => {
    resetSettings();
    ws = await mkdtemp(path.join(os.tmpdir(), "raffia-ckpt-http-"));
    store = createRaffiaDb(":memory:");
    await writeFile(path.join(ws, "notes.txt"), "before\n", "utf8");
  });

  afterEach(async () => {
    store.close();
    await rm(ws, { recursive: true, force: true });
  });

  it("records chat turns, previews and restores them", async () => {
    let call = 0;
    const mockStream: StreamChatFn = async function* () {
      call++;
      if (call === 1) {
        yield { type: "tool_call", name: "edit_file", args: { path: "notes.txt", old_text: "before", new_text: "after" } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      }
    };
    const app = createServer({ store, streamFn: mockStream, plugins: null });
    const server = app.listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const post = (p: string, body: unknown) =>
      fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
      const chat = await post("/api/chat", { message: "ubah catatan", model: "m", workspaceDir: ws, accessMode: "workspace-write" });
      const sse = await chat.text();
      expect(await readFile(path.join(ws, "notes.txt"), "utf8")).toBe("after\n");
      const convId = store.listConversations(null)[0].id;
      // the app learns the stored id of the sent message (to find its turn), loaded history carries it too
      const userRow = store.getMessageRows(convId).find((r) => r.role === "user")!;
      expect(sse).toContain(`"type":"turn","turnId":${userRow.id}`);
      expect(store.getDisplayMessages(convId)[0]).toMatchObject({ role: "user", turnId: userRow.id });
      // previews never load the file copies
      expect(store.listCheckpoints(convId, 0, false)[0].before).toBeNull();
      expect(store.listCheckpoints(convId)[0].before).not.toBeNull();

      const turns = (await (await fetch(`${base}/api/conversations/${convId}/checkpoints`)).json()) as CheckpointTurn[];
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ turnIndex: 0, files: 1 });

      const preview = (await (await fetch(`${base}/api/conversations/${convId}/checkpoints/${turns[0].turnId}`)).json()) as RestorePreview;
      expect(preview.files).toEqual([{ path: "notes.txt", action: "restore", conflict: false }]);

      expect((await post(`/api/conversations/${convId}/restore`, { turnId: 999999 })).status).toBe(404);
      expect((await fetch(`${base}/api/conversations/nope/checkpoints`)).status).toBe(404);

      const res = (await (await post(`/api/conversations/${convId}/restore`, { turnId: turns[0].turnId, truncate: true })).json()) as RestoreResult;
      expect(res).toMatchObject({ restored: 1, failed: [], truncated: true, prompt: "ubah catatan" });
      expect(await readFile(path.join(ws, "notes.txt"), "utf8")).toBe("before\n");
      expect(store.getDisplayMessages(convId)).toEqual([]);

      const info = (await (await fetch(`${base}/api/conversations/${convId}/restore-undo`)).json()) as RestoreUndoInfo;
      expect(info).toMatchObject({ available: true, chat: true, prompt: "ubah catatan" });
      const undo = (await (await post(`/api/conversations/${convId}/restore-undo`, {})).json()) as UndoRestoreResult;
      expect(undo).toMatchObject({ restored: 1, chatRestored: true });
      expect(await readFile(path.join(ws, "notes.txt"), "utf8")).toBe("after\n");
      expect(store.getDisplayMessages(convId)).toHaveLength(2);
      expect((await post(`/api/conversations/${convId}/restore-undo`, {})).status).toBe(404);

      // a new chat message drops a pending undo
      await restoreFrom(store, convId, turns[0].turnId);
      expect(store.getRestoreUndo(convId)).toBeDefined();
      await (await post("/api/chat", { message: "lagi", model: "m", conversationId: convId })).text();
      expect(store.getRestoreUndo(convId)).toBeUndefined();
    } finally {
      server.close();
    }
  });
});

describe("fork by turn id", () => {
  it("forks up to the turn with that stored message id", async () => {
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, plugins: null });
    const server = app.listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const conv = store.createConversation(null, "x");
      store.addMessage(conv.id, "user", "a");
      store.addMessage(conv.id, "assistant", "1");
      const second = store.addMessage(conv.id, "user", "b");
      store.addMessage(conv.id, "assistant", "2");
      store.addMessage(conv.id, "user", "c");
      // the app counted a failed message too (index 2), but the id is exact
      const res = await fetch(`${base}/api/conversations/${conv.id}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upToTurn: 2, upToTurnId: second }),
      });
      const forked = (await res.json()) as { id: string };
      expect(store.getMessageRows(forked.id).map((r) => r.content)).toEqual(["a", "1", "b", "2"]);
    } finally {
      server.close();
      store.close();
    }
  });
});
