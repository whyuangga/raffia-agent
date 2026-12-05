import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RestoreUndoInfo, UndoRestoreResult } from "@raffia/shared";
import { resetSettings } from "../src/settings.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";

/**
 * Editing a sent message: the chat is cut back to before that turn (files optionally restored), the edited
 * message is sent in its place, and "Undo" brings the old part back until the next message.
 */
describe("edit a sent message", () => {
  let ws = "";
  let store: RaffiaStore;
  let base = "";
  let server: ReturnType<ReturnType<typeof createServer>["listen"]>;

  // "tulis X" → the agent writes X into notes.txt, then answers "ditulis X"
  const mockStream: StreamChatFn = async function* (messages) {
    const last = messages[messages.length - 1];
    if (last.role === "user") {
      const text = String(last.content);
      const m = /tulis (\w+)/.exec(text);
      if (m) {
        yield { type: "tool_call", name: "write_file", args: { path: "notes.txt", content: `${m[1]}\n` } };
        yield { type: "done", text: "" };
        return;
      }
      yield { type: "text", text: `jawab: ${text}` };
      yield { type: "done", text: `jawab: ${text}` };
      return;
    }
    const prompt = [...messages].reverse().find((x) => x.role === "user");
    const answer = `ditulis ${/tulis (\w+)/.exec(String(prompt?.content))?.[1]}`;
    yield { type: "text", text: answer };
    yield { type: "done", text: answer };
  };

  const post = (p: string, body: unknown) =>
    fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const chat = async (body: Record<string, unknown>) => {
    const res = await post("/api/chat", { model: "m", accessMode: "workspace-write", ...body });
    return { status: res.status, sse: await res.text() };
  };
  const notes = () => readFile(path.join(ws, "notes.txt"), "utf8");
  const contents = (convId: string) => store.getDisplayMessages(convId).map((m) => `${m.role}:${m.content}`);
  const userIds = (convId: string) => store.getDisplayMessages(convId).filter((m) => m.role === "user").map((m) => m.turnId!);

  beforeEach(async () => {
    resetSettings();
    ws = await mkdtemp(path.join(os.tmpdir(), "raffia-edit-"));
    store = createRaffiaDb(":memory:");
    await writeFile(path.join(ws, "notes.txt"), "awal\n", "utf8");
    server = createServer({ store, streamFn: mockStream, plugins: null, mcp: null, scheduler: null }).listen(0);
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterEach(async () => {
    server.close();
    store.close();
    resetSettings();
    await rm(ws, { recursive: true, force: true });
  });

  /** Two turns: "halo" (no files) then "tulis satu" (notes.txt = satu) */
  const twoTurns = async () => {
    await chat({ message: "halo", workspaceDir: ws });
    const convId = store.listConversations(null)[0].id;
    await chat({ message: "tulis satu", conversationId: convId });
    expect(await notes()).toBe("satu\n");
    return convId;
  };

  it("replaces the turn and what came after, restoring files when asked, and undo brings it all back", async () => {
    const convId = await twoTurns();
    const [, second] = userIds(convId);

    const { sse } = await chat({ message: "tulis dua", conversationId: convId, edit: { turnId: second, restoreFiles: true } });
    expect(sse).toContain(`"type":"edit","restored":1,"failed":[]`);
    expect(contents(convId)).toEqual(["user:halo", "assistant:jawab: halo", "user:tulis dua", "assistant:ditulis dua"]);
    expect(await notes()).toBe("dua\n");

    // undo: the edited turn's file change goes, the old turn's comes back
    const info = (await (await fetch(`${base}/api/conversations/${convId}/restore-undo`)).json()) as RestoreUndoInfo;
    expect(info).toMatchObject({ available: true, chat: true, edited: true, prompt: "tulis satu" });
    expect(info.files.map((f) => f.path)).toEqual(["notes.txt"]);
    expect(info.files[0].conflict).toBe(false);
    const undo = (await (await post(`/api/conversations/${convId}/restore-undo`, {})).json()) as UndoRestoreResult;
    expect(undo).toMatchObject({ chatRestored: true, failed: [] });
    expect(contents(convId)).toEqual(["user:halo", "assistant:jawab: halo", "user:tulis satu", "assistant:ditulis satu"]);
    expect(await notes()).toBe("satu\n");
    // the old turn can be restored again (its checkpoints are back)
    expect(store.checkpointTurns(convId).map((c) => c.turnId)).toEqual([second]);
  });

  it("keeps the files when not asked to restore them; undo then only takes the edited turn's changes back", async () => {
    const convId = await twoTurns();
    const [, second] = userIds(convId);

    const { sse } = await chat({ message: "apa kabar", conversationId: convId, edit: { turnId: second } });
    expect(sse).toContain(`"type":"edit","restored":0`);
    expect(await notes()).toBe("satu\n");
    expect(contents(convId).slice(2)).toEqual(["user:apa kabar", "assistant:jawab: apa kabar"]);

    await (await post(`/api/conversations/${convId}/restore-undo`, {})).json();
    expect(await notes()).toBe("satu\n");
    expect(contents(convId).slice(2)).toEqual(["user:tulis satu", "assistant:ditulis satu"]);
  });

  it("editing the first message keeps nothing before it", async () => {
    const convId = await twoTurns();
    const [first] = userIds(convId);
    await chat({ message: "tulis nol", conversationId: convId, edit: { turnId: first, restoreFiles: true } });
    expect(contents(convId)).toEqual(["user:tulis nol", "assistant:ditulis nol"]);
    expect(await notes()).toBe("nol\n");
  });

  it("the next normal message ends the chance to undo the edit", async () => {
    const convId = await twoTurns();
    const [, second] = userIds(convId);
    await chat({ message: "tulis dua", conversationId: convId, edit: { turnId: second, restoreFiles: true } });
    expect(store.getRestoreUndo(convId)?.edit_turn).toBeGreaterThan(second);
    await chat({ message: "lanjut", conversationId: convId });
    expect(store.getRestoreUndo(convId)).toBeUndefined();
  });

  it("refuses a message that is not one of the session's turns, changing nothing", async () => {
    const convId = await twoTurns();
    const before = contents(convId);
    const steps = store.getMessageRows(convId);
    const replyId = steps.find((r) => r.role === "assistant")!.id;
    for (const turnId of [999999, replyId, -1, "x"]) {
      const res = await chat({ message: "tulis dua", conversationId: convId, edit: { turnId, restoreFiles: true } });
      expect(res.status).toBe(404);
    }
    // a turn of another session does not count either
    await chat({ message: "lain", workspaceDir: ws });
    const other = store.listConversations(null).find((c) => c.id !== convId)!.id;
    const res = await chat({ message: "x", conversationId: other, edit: { turnId: userIds(convId)[0] } });
    expect(res.status).toBe(404);
    expect(contents(convId)).toEqual(before);
    expect(await notes()).toBe("satu\n");
  });
});
