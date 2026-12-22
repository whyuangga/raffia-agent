/** Sesi terpisah (plan item 4): a session works in its own git worktree + branch, then merges back. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createWorktree, mergeWorktree, removeWorktree, repoRootOf, worktreeSlug, WorktreeError, worktreeStatus } from "../src/worktree.js";
import { run } from "../src/review.js";
import type { Server } from "node:http";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";
import { resetSettings } from "../src/settings.js";

const git = (cwd: string, ...args: string[]) => run("git", args, cwd, { timeout: 30_000 });

/** A tiny repository with one committed file */
async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "raffia-wt-"));
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "t@t");
  await git(dir, "config", "user.name", "t");
  await writeFile(path.join(dir, "a.txt"), "awal\n");
  await writeFile(path.join(dir, "README.md"), "baca\n");
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src", "index.js"), "export {};\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-q", "-m", "awal");
  return dir;
}

describe("worktrees", () => {
  const dirs: string[] = [];
  const clean: (() => void)[] = [];
  beforeEach(() => {
    dirs.length = 0;
  });
  afterEach(async () => {
    while (clean.length) clean.pop()!();
    for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => {});
  });

  async function tmp() {
    const d = await mkdtemp(path.join(os.tmpdir(), "raffia-"));
    dirs.push(d);
    return d;
  }

  it("a folder outside a git repository is refused with a clear reason", async () => {
    const plain = await tmp();
    await expect(createWorktree("c1", plain, plain, "id")).rejects.toThrow(/bukan repository git/);
    await expect(createWorktree("c1", plain, plain, "en")).rejects.toThrow(/isn't a git repository/);
    expect(await repoRootOf(plain)).toBeNull();
  });

  it("create: a new branch + a folder copy; the session keeps its subfolder", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await tmp();
    const wt = await createWorktree("11111111-aaaa", repo, wtDir);
    expect(await repoRootOf(repo)).toBe(repo);
    expect(wt.baseBranch).toBe("main");
    expect(wt.branch).toBe("raffia/11111111");
    expect(wt.repoDir).toBe(repo);
    expect(wt.path).toBe(path.join(wtDir, `${path.basename(repo)}-11111111`));
    expect(existsSync(path.join(wt.path, "a.txt"))).toBe(true);
    expect((await git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).stdout.trim()).toBe("raffia/11111111");
    // A second session with the same id gets its own name
    const wt2 = await createWorktree("11111111-aaaa", repo, wtDir);
    expect(wt2.branch).toBe("raffia/11111111-2");
    // Session inside a subfolder of the repository: it keeps the same subfolder
    const sub = path.join(repo, "src");
    await mkdir(sub, { recursive: true });
    const subWt = await createWorktree("22222222-bbbb", sub, wtDir);
    expect(subWt.path.endsWith(`${path.basename(repo)}-22222222${path.sep}src`)).toBe(true);
    expect(existsSync(path.join(subWt.path, "index.js"))).toBe(true); // the subfolder inside the worktree
    expect(existsSync(path.join(path.dirname(subWt.path), "a.txt"))).toBe(true); // the rest of the project at the top
    expect(worktreeSlug("3")).toBe("3");
    expect(worktreeSlug("id-rakus, aneh!")).toBe("idrakusa"); // folder-safe, at most 8 characters
  });

  it("status: changed files and commits ahead; discard leaves the branch behind", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await tmp();
    const wt = await createWorktree("33333333", repo, wtDir);
    expect(await worktreeStatus(wt)).toEqual({ changed: 0, ahead: 0 });
    await writeFile(path.join(wt.path, "a.txt"), "diubah\n");
    await writeFile(path.join(wt.path, "baru.txt"), "baru\n");
    expect(await worktreeStatus(wt)).toEqual({ changed: 2, ahead: 0 });
    await removeWorktree(wt, "discard");
    expect(existsSync(wt.path)).toBe(false);
    // The base branch is untouched
    expect((await git(repo, "status", "--porcelain")).stdout.trim()).toBe("");
    expect((await git(repo, "branch", "--list")).stdout).not.toContain("raffia/33333333");
  });

  it("merge: commits the session's work into main and removes the worktree + branch", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await tmp();
    const wt = await createWorktree("44444444", repo, wtDir);
    await writeFile(path.join(wt.path, "a.txt"), "selesai\n");
    await writeFile(path.join(wt.path, "fitur.txt"), "isi fitur\n");
    const r = await mergeWorktree(wt, "Raffia: tes");
    expect(r).toEqual({ merged: 1 });
    expect(r.conflicts).toBeUndefined();
    expect(existsSync(wt.path)).toBe(false);
    expect((await git(repo, "show", "HEAD:a.txt")).stdout).toBe("selesai\n");
    expect((await git(repo, "show", "HEAD:fitur.txt")).stdout).toBe("isi fitur\n");
    // The branch went in and was deleted
    expect((await git(repo, "branch", "--list")).stdout).not.toContain("raffia/44444444");
    // Without changes nothing is committed
    const wt2 = await createWorktree("44444444-2", repo, wtDir);
    expect(await mergeWorktree(wt2, "Raffia: kosong")).toEqual({ merged: 0 });
    expect(existsSync(wt2.path)).toBe(false);
  });

  it("merge: on a conflict nothing in the main folder changes; the session stays, and only after a fix it goes in", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await tmp();
    const wt = await createWorktree("55555555", repo, wtDir);
    // Main moves on in the same file; the session changes it too
    await writeFile(path.join(repo, "a.txt"), "utama\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "utama jalan");
    await writeFile(path.join(wt.path, "a.txt"), "sesi\n");
    const r = await mergeWorktree(wt, "Raffia: bentrok");
    expect(r.conflicts).toEqual(["a.txt"]);
    expect(r.merged).toBe(0);
    // The merge was undone: the main folder still has the un-conflicted state
    expect((await git(repo, "status", "--porcelain")).stdout.trim()).toBe("");
    expect((await git(repo, "show", "HEAD:a.txt")).stdout).toBe("utama\n");
    // The worktree and its branch are still there
    expect(existsSync(path.join(wt.path, "a.txt"))).toBe(true);
    // The session takes main's version of the file and adds its own: now the merge goes through
    await writeFile(path.join(wt.path, "a.txt"), "utama\n");
    await writeFile(path.join(wt.path, "fitur.txt"), "sesi punya\n");
    // Both commits of the session go in: the one that conflicted and the fix
    expect(await mergeWorktree(wt, "Raffia: beres")).toEqual({ merged: 2 });
    expect((await git(repo, "show", "HEAD:a.txt")).stdout).toBe("utama\n");
    expect((await git(repo, "show", "HEAD:fitur.txt")).stdout).toBe("sesi punya\n");
  });

  it("keep: a deleted session leaves its commits reachable on the branch", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await tmp();
    const wt = await createWorktree("66666666", repo, wtDir);
    await writeFile(path.join(wt.path, "sisa.txt"), "sisa\n");
    await git(wt.path, "add", ".");
    await git(wt.path, "commit", "-q", "-m", "sesi berhenti di tengah");
    await removeWorktree(wt, "keep");
    expect(existsSync(wt.path)).toBe(false);
    expect((await git(repo, "branch", "--list")).stdout).toContain("raffia/66666666");
    expect((await git(repo, "show", "raffia/66666666:sisa.txt")).stdout).toBe("sisa\n");
    await git(repo, "branch", "-D", "raffia/66666666");
  });

  it("a commit without a name: Raffia's identity is used for this commit only", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const bare = await tmp();
    await git(bare, "init", "-b", "main");
    await git(repo, "remote", "add", "x", bare);
    const wtDir = await tmp();
    const wt = await createWorktree("77777777", repo, wtDir);
    // No identity in the main repo: git would refuse the commit
    await git(repo, "config", "--unset", "user.email");
    await git(repo, "config", "--unset", "user.name");
    await writeFile(path.join(wt.path, "tanpa-identitas.txt"), "ok\n");
    const r = await mergeWorktree(wt, "Raffia: identitas");
    expect(r).toEqual({ merged: 1 });
    expect((await git(repo, "show", "-s", "--format=%an/%ae", "HEAD")).stdout.trim()).toBe("Raffia/raffia@localhost");
  });
});

describe("worktree routes over HTTP", () => {
  const dirs: string[] = [];
  const savedWt = process.env.RAFFIA_WORKTREE_DIR;
  const savedToken = process.env.RAFFIA_AUTH_TOKEN;
  afterEach(() => {
    resetSettings();
    while (dirs.length) rm(dirs.pop()!, { recursive: true, force: true }).catch(() => {});
    if (savedWt === undefined) delete process.env.RAFFIA_WORKTREE_DIR;
    else process.env.RAFFIA_WORKTREE_DIR = savedWt;
    if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
    else process.env.RAFFIA_AUTH_TOKEN = savedToken;
  });

  async function withServer<T>(stream: StreamChatFn, run2: (base: string, store: RaffiaStore) => Promise<T>): Promise<T> {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      return await run2(base, store);
    } finally {
      server.close();
      store.close();
    }
  }

  const chat = (base: string, convId: string, message: string) =>
    fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, model: "m", conversationId: convId, accessMode: "danger-full-access" }),
    });

  it("create → status → merge back; 409 while the session is running", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const wtDir = await mkdtemp(path.join(os.tmpdir(), "raffia-api-"));
    dirs.push(wtDir);
    process.env.RAFFIA_WORKTREE_DIR = wtDir;
    // A chat that stays running until the request is aborted
    const stream: StreamChatFn = async function* (_messages, _tools, _model, signal) {
      yield { type: "text", text: "mulai" };
      await new Promise((r) => signal?.addEventListener("abort", r, { once: true }));
      yield { type: "done", text: "mulai" };
    };
    await withServer(stream, async (base, store) => {
      const conv = store.createConversation(null, "kerja", "workspace-write", repo);
      // While the reply is running: no worktree yet
      const ac = new AbortController();
      const res = await chat(base, conv.id, "kerjakan");
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (!buf.includes('"type":"turn"')) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
      }
      const busy = await fetch(`${base}/api/conversations/${conv.id}/worktree`, { method: "POST" });
      expect(busy.status).toBe(409);
      ac.abort();
      await reader.cancel().catch(() => {});
      // Wait for the turn to end
      let created: Response | undefined;
      for (let i = 0; i < 40 && !created; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const r = await fetch(`${base}/api/conversations/${conv.id}/worktree`, { method: "POST" });
        if (r.status !== 409) created = r;
      }
      const body = (await created!.json()) as { conversation: { worktree?: { branch: string; prevDir?: string }; workspaceDir?: string } };
      expect(body.conversation.worktree?.branch).toBe("raffia/" + conv.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase());
      expect(body.conversation.worktree?.prevDir).toBe(repo);
      expect(body.conversation.workspaceDir).toContain(wtDir);

      const get = () => (fetch(`${base}/api/conversations/${conv.id}/worktree`).then((r) => r.json()) as Promise<{ changed: number; ahead: number }>);
      expect(await get()).toMatchObject({ changed: 0, ahead: 0 });
      // The session changes a file: the bar shows it
      await writeFile(path.join(body.conversation.workspaceDir!, "baru.txt"), "halo\n");
      expect(await get()).toMatchObject({ changed: 1, ahead: 0 });
      // Merge back into main: the worktree folder and its branch are gone, the session folder is restored
      const merged = (await (
        await fetch(`${base}/api/conversations/${conv.id}/worktree/merge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).json()) as { merged?: number; conflicts?: string[]; conversation: { worktree?: unknown; workspaceDir?: string } };
      expect(merged.merged).toBe(1);
      expect(merged.conflicts).toBeUndefined();
      expect(merged.conversation.worktree).toBeUndefined();
      expect(merged.conversation.workspaceDir).toBe(repo);
      expect((await git(repo, "show", "HEAD:baru.txt")).stdout).toBe("halo\n");
      // Nothing to merge anymore
      expect((await (await fetch(`${base}/api/conversations/${conv.id}/worktree/merge`, { method: "POST" })).json()).error).toBeTruthy();

      // A second worktree, this time thrown away: its branch goes too
      const again = (await (
        await fetch(`${base}/api/conversations/${conv.id}/worktree`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).json()) as { conversation: { worktree: { path: string; branch: string } } };
      expect(existsSync(again.conversation.worktree.path)).toBe(true);
      const gone = (await (
        await fetch(`${base}/api/conversations/${conv.id}/worktree`, { method: "DELETE" })
      ).json()) as { conversation: { worktree?: unknown; workspaceDir?: string } };
      expect(gone.conversation.worktree).toBeUndefined();
      expect(gone.conversation.workspaceDir).toBe(repo);
      expect(existsSync(again.conversation.worktree.path)).toBe(false);
      expect((await git(repo, "branch", "--list")).stdout).not.toContain(again.conversation.worktree.branch);
      // Deleting the session keeps the branch of a kept worktree (covered in the unit test above)
      expect((await (await fetch(`${base}/api/conversations/nope/worktree`)).status)).toBe(404);
    });
  });
});
