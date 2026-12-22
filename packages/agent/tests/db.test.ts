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

  it("keeps how a tool step ended (Kendali PC: Tidak jadi dipasang)", () => {
    const conv = store.createConversation(null, "PC");
    store.addMessage(conv.id, "user", "Pasang VLC");
    store.addMessage(conv.id, "assistant", "", "pc", JSON.stringify({ action: "install_package", id: "VideoLAN.VLC" }), null, "c1");
    store.addMessage(conv.id, "tool", "", null, null, "Pengguna memilih tidak memasang VLC.", "c1", JSON.stringify({ outcome: "declined" }));
    store.addMessage(conv.id, "assistant", "", "pc", JSON.stringify({ action: "open_app", name: "Notepad" }), null, "c2");
    store.addMessage(conv.id, "tool", "", null, null, "Notepad dibuka.", "c2", JSON.stringify({ outcome: "bogus" }));
    store.addMessage(conv.id, "assistant", "Oke.");
    const acts = store.getDisplayMessages(conv.id)[1].activities!;
    expect(acts[0].outcome).toBe("declined");
    expect(acts[1].outcome).toBeUndefined();
  });

  it("the newer migrations: messages.pinned, conversations.goal and conversations.worktree", () => {
    const conv = store.createConversation(null, "t", "workspace-write", "/kerja");
    // pinned
    const id = store.addMessage(conv.id, "user", "penting");
    expect(store.getMessageRows(conv.id)[0].pinned).toBe(0); // not pinned yet
    expect(store.setMessagePinned(conv.id, id, true)).toBe(true);
    expect(store.getMessageRows(conv.id)[0].pinned).toBe(1);
    expect(store.setMessagePinned(conv.id, 999_999, true)).toBe(false); // unknown message
    // goal
    const goal = {
      text: "selesai",
      check: true,
      status: "paused" as const,
      rounds: 2,
      maxRounds: 6,
      tokensAtStart: 10,
      maxTokens: null,
      startId: id,
      startedAt: 1,
      updatedAt: 2,
      missing: "tes",
    };
    store.setGoal(conv.id, goal);
    expect(store.getConversation(conv.id)?.goal).toEqual(goal);
    store.setGoal(conv.id, null);
    expect(store.getConversation(conv.id)?.goal).toBeUndefined();
    // worktree: the session folder moves into the worktree and back on discard/merge
    const wt = { path: "/wt/proj-abc", branch: "raffia/abc", baseBranch: "main", repoDir: "/proj", prevDir: "/kerja" };
    store.setWorktree(conv.id, wt);
    const withWt = store.getConversation(conv.id)!;
    expect(withWt.worktree).toEqual(wt);
    expect(withWt.workspaceDir).toBe("/wt/proj-abc");
    // Forking a worktree session goes back to the original folder (not the temporary worktree) and keeps pinned flags
    const forked = store.forkConversation(conv.id)!;
    expect(forked.worktree).toBeUndefined();
    expect(forked.workspaceDir).toBe("/kerja");
    expect(store.getMessageRows(forked.id)[0].pinned).toBe(1);
    store.setWorktree(conv.id, null, withWt.worktree!.prevDir ?? null);
    const back = store.getConversation(conv.id)!;
    expect(back.worktree).toBeUndefined();
    expect(back.workspaceDir).toBe("/kerja");
  });
});
