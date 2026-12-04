import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isSecretPath,
  listWorkspaceDir,
  parsePorcelain,
  readWorkspaceFile,
} from "../src/workspace.js";
import { createRaffiaDb } from "../src/db.js";

describe("workspace browser", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "raffia-ws-"));
    mkdirSync(path.join(root, "src"));
    mkdirSync(path.join(root, "node_modules"));
    writeFileSync(path.join(root, "src", "index.ts"), "export const a = 1;\n");
    writeFileSync(path.join(root, "README.md"), "# hi\n");
    writeFileSync(path.join(root, ".env"), "LLM_API_KEY=secret\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lists directories first and hides node_modules", async () => {
    const entries = await listWorkspaceDir(root, "");
    expect(entries[0]).toMatchObject({ name: "src", type: "dir", path: "src" });
    expect(entries.map((e) => e.name)).not.toContain("node_modules");
    const nested = await listWorkspaceDir(root, "src");
    expect(nested[0]).toMatchObject({ name: "index.ts", path: "src/index.ts", type: "file" });
  });

  it.skipIf(process.platform === "win32")("does not follow symlinks out of the workspace", async () => {
    const outside = mkdtempSync(path.join(tmpdir(), "raffia-out-"));
    try {
      writeFileSync(path.join(outside, "private.txt"), "secret\n");
      symlinkSync(outside, path.join(root, "link-out"));
      symlinkSync(path.join(root, "README.md"), path.join(root, "link-in.md"));
      await expect(readWorkspaceFile(root, "link-out/private.txt")).rejects.toThrow(/di luar workspace/);
      await expect(listWorkspaceDir(root, "link-out")).rejects.toThrow(/di luar workspace/);
      expect((await readWorkspaceFile(root, "link-in.md")).content).toBe("# hi\n");
    } finally {
      rmSync(path.join(root, "link-out"), { force: true });
      rmSync(path.join(root, "link-in.md"), { force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("previews only the start of a big file", async () => {
    writeFileSync(path.join(root, "big.log"), "x".repeat(300 * 1024));
    const f = await readWorkspaceFile(root, "big.log");
    expect(f.truncated).toBe(true);
    expect(f.content.length).toBe(200 * 1024);
    rmSync(path.join(root, "big.log"));
  });

  it("rejects paths outside the workspace and secret files", async () => {
    await expect(listWorkspaceDir(root, "../")).rejects.toThrow();
    await expect(readWorkspaceFile(root, ".env")).rejects.toThrow();
    expect(isSecretPath(".env.example")).toBe(false);
    const file = await readWorkspaceFile(root, "README.md");
    expect(file.content).toContain("# hi");
    expect(file.binary).toBe(false);
  });

  it("parses git porcelain output", () => {
    const parsed = parsePorcelain(" M src/a.ts\n?? new.txt\nR  old.ts -> renamed.ts\n");
    expect(parsed).toEqual([
      { path: "src/a.ts", status: "M" },
      { path: "new.txt", status: "??" },
      { path: "renamed.ts", status: "R" },
    ]);
  });
});

describe("conversation fork", () => {
  it("copies messages up to the requested turn", () => {
    const store = createRaffiaDb(":memory:");
    const conv = store.createConversation(null, "Original");
    store.addMessage(conv.id, "user", "first");
    store.addMessage(conv.id, "assistant", "answer 1");
    store.addMessage(conv.id, "user", "second");
    store.addMessage(conv.id, "assistant", "answer 2");

    const forked = store.forkConversation(conv.id, 0);
    expect(forked?.title).toBe("Original (fork)");
    const msgs = store.getDisplayMessages(forked!.id);
    expect(msgs.map((m) => m.content)).toEqual(["first", "answer 1"]);

    const full = store.forkConversation(conv.id);
    expect(store.getDisplayMessages(full!.id)).toHaveLength(4);
    store.close();
  });
});
