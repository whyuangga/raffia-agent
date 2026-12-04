import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";

describe("SQLite RaffiaStore (:memory:)", () => {
  let store: RaffiaStore;

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  it("manages folders and nested conversations", () => {
    const f1 = store.createFolder("Work");
    const f2 = store.createFolder("Archive");
    expect(store.listFolders().map((f) => f.name)).toEqual(["Work", "Archive"]);

    const c1 = store.createConversation(f1.id, "API Integration");
    const c2 = store.createConversation(null, "Quick question");

    expect(store.listConversations(f1.id)).toHaveLength(1);
    expect(store.listConversations(f1.id)[0].folderId).toBe(f1.id);
    expect(store.listConversations(null)).toHaveLength(2);

    // Move c2 into Archive folder
    const moved = store.updateConversation(c2.id, { folderId: f2.id, title: "Archived chat" });
    expect(moved?.folderId).toBe(f2.id);
    expect(moved?.title).toBe("Archived chat");

    // Deleting folder sets conversation folder_id to NULL (ON DELETE SET NULL)
    store.deleteFolder(f1.id);
    expect(store.getConversation(c1.id)?.folderId).toBeNull();
  });

  it("stores tool call steps and collapses them into display activities", () => {
    const conv = store.createConversation(null, "Tool test");
    store.addMessage(conv.id, "user", "Check files");
    store.addMessage(
      conv.id,
      "assistant",
      "",
      "search_files",
      JSON.stringify({ pattern: "README" }),
      null,
      "call_1"
    );
    store.addMessage(conv.id, "tool", "", null, null, "[file] README.md", "call_1");
    store.addMessage(conv.id, "assistant", "Found README.md in the root.");

    const agentHistory = store.getAgentMessages(conv.id);
    expect(agentHistory).toHaveLength(4);
    expect(agentHistory[1].toolCall?.name).toBe("search_files");
    expect(agentHistory[2].toolResult).toBe("[file] README.md");

    const display = store.getDisplayMessages(conv.id);
    expect(display).toHaveLength(2);
    expect(display[0]).toMatchObject({ role: "user", content: "Check files", turnId: expect.any(Number) });
    expect(display[1].content).toBe("Found README.md in the root.");
    expect(display[1].activities).toHaveLength(1);
    expect(display[1].activities?.[0].name).toBe("search_files");
    expect(display[1].activities?.[0].output).toBe("[file] README.md");
  });
});
