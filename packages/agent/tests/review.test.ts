import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { commitAll, defaultCommitMessage, getReview, parseGitDiff, pushBranch, revertChange, unquotePath } from "../src/review.js";

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}

beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "Raffia Test";
  process.env.GIT_AUTHOR_EMAIL = "test@example.com";
  process.env.GIT_COMMITTER_NAME = "Raffia Test";
  process.env.GIT_COMMITTER_EMAIL = "test@example.com";
});

const g = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });

function repo(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-review-"));
  g(d, "init", "-q");
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(d, "a.txt"), `${lines.join("\n")}\n`);
  fs.writeFileSync(path.join(d, "gone.txt"), "bye\n");
  fs.writeFileSync(path.join(d, "old name.txt"), "same\ncontent\nhere\n");
  g(d, "add", "-A");
  g(d, "commit", "-q", "-m", "first");
  return d;
}

describe("parseGitDiff", () => {
  it("reads files, hunks, new/deleted/renamed and binary entries", () => {
    const text = [
      "diff --git a/x.ts b/x.ts",
      "index 1..2 100644",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,3 +1,3 @@",
      " a",
      "-b",
      "+B",
      " c",
      "@@ -10 +10,2 @@",
      "-z",
      "\\ No newline at end of file",
      "+z",
      "+zz",
      "diff --git a/new.md b/new.md",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.md",
      "@@ -0,0 +1 @@",
      "+hi",
      "diff --git a/del.md b/del.md",
      "deleted file mode 100644",
      "--- a/del.md",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      'diff --git "a/sp ace.txt" "b/sp ace2.txt"',
      "similarity index 90%",
      "rename from sp ace.txt",
      "rename to sp ace2.txt",
      "diff --git a/img.png b/img.png",
      "Binary files a/img.png and b/img.png differ",
      "",
    ].join("\n");
    const files = parseGitDiff(text);
    expect(files.map((f) => [f.kind, f.oldPath, f.newPath, f.binary])).toEqual([
      ["edit", "x.ts", "x.ts", false],
      ["create", null, "new.md", false],
      ["delete", "del.md", null, false],
      ["move", "sp ace.txt", "sp ace2.txt", false],
      ["edit", "img.png", "img.png", true],
    ]);
    expect(files[0].hunks).toHaveLength(2);
    expect(files[0].hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [" a", "-b", "+B", " c"] });
    expect(files[0].hunks[1]).toMatchObject({ oldStart: 10, oldLines: 1, newStart: 10, newLines: 2 });
    // The raw hunk keeps the "no newline" marker (needed to undo it exactly)
    expect(files[0].raw[1]).toContain("\\ No newline at end of file");
    expect(files[0].hunks[1].lines).not.toContain("\\ No newline at end of file");
  });

  it("unquotes C-style paths", () => {
    expect(unquotePath('"a\\tb"')).toBe("a\tb");
    expect(unquotePath('"caf\\303\\251.txt"')).toBe("café.txt");
    expect(unquotePath("plain.txt")).toBe("plain.txt");
  });

  it("default commit message names a few files", () => {
    expect(defaultCommitMessage(["src/a.ts", "b.md"], "en")).toBe("Update a.ts, b.md");
    expect(defaultCommitMessage(["a", "b", "c", "d", "e"], "id")).toBe("Ubah a, b, c dan 2 lainnya");
  });
});

describe.skipIf(!hasGit)("review panel on a real repo", () => {
  it("not a repo", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-norepo-"));
    const r = await getReview(d);
    expect(r.repo).toBe(false);
    expect(r.files).toEqual([]);
  });

  it("lists edits, deletions, renames and new files against the last commit", async () => {
    const d = repo();
    const a = fs.readFileSync(path.join(d, "a.txt"), "utf8").replace("line 2\n", "line two\n").replace("line 28\n", "line 28\nadded\n");
    fs.writeFileSync(path.join(d, "a.txt"), a);
    fs.rmSync(path.join(d, "gone.txt"));
    g(d, "mv", "old name.txt", "new name.txt");
    fs.writeFileSync(path.join(d, "fresh.md"), "one\ntwo\n");
    const r = await getReview(d);
    expect(r.repo).toBe(true);
    expect(r.branch).toBe("main");
    expect(r.remote).toBe(false);
    expect(r.ahead).toBeNull();
    const by = Object.fromEntries(r.files.map((f) => [f.newPath ?? f.path, f]));
    expect(by["a.txt"]).toMatchObject({ status: "M", added: 2, removed: 1 });
    expect(by["a.txt"].hunks).toHaveLength(2);
    expect(by["gone.txt"]).toMatchObject({ status: "D", kind: "delete" });
    expect(by["new name.txt"]).toMatchObject({ status: "R", kind: "move", path: "old name.txt" });
    expect(by["fresh.md"]).toMatchObject({ status: "??", kind: "create", added: 2 });
    expect(by["fresh.md"].hunks[0].lines).toEqual(["+one", "+two"]);
  });

  it("reverts one hunk and keeps the other", async () => {
    const d = repo();
    const a = fs.readFileSync(path.join(d, "a.txt"), "utf8").replace("line 2\n", "line two\n").replace("line 28\n", "line 28\nadded\n");
    fs.writeFileSync(path.join(d, "a.txt"), a);
    const before = await getReview(d);
    const file = before.files.find((f) => f.path === "a.txt")!;
    const r = await revertChange(d, { path: "a.txt", hunk: 1, lines: file.hunks[1].lines }, "en");
    expect(r).toEqual({ ok: true, output: "" });
    const now = fs.readFileSync(path.join(d, "a.txt"), "utf8");
    expect(now).toContain("line two\n");
    expect(now).not.toContain("added");
    // A stale view (the hunk's lines differ) is refused
    const stale = await revertChange(d, { path: "a.txt", hunk: 0, lines: ["-nope"] }, "en");
    expect(stale.ok).toBe(false);
    expect(stale.output).toMatch(/changed since/);
  });

  it("reverts a whole file: edited, deleted, renamed, untracked", async () => {
    const d = repo();
    fs.writeFileSync(path.join(d, "a.txt"), "rewritten\n");
    fs.rmSync(path.join(d, "gone.txt"));
    g(d, "mv", "old name.txt", "new name.txt");
    fs.writeFileSync(path.join(d, "fresh.md"), "x\n");
    for (const p of ["a.txt", "gone.txt", "new name.txt", "fresh.md"]) {
      const r = await revertChange(d, { path: p }, "en");
      expect(r.ok, `${p}: ${r.output}`).toBe(true);
    }
    expect(fs.readFileSync(path.join(d, "a.txt"), "utf8")).toMatch(/^line 1\n/);
    expect(fs.existsSync(path.join(d, "gone.txt"))).toBe(true);
    expect(fs.existsSync(path.join(d, "old name.txt"))).toBe(true);
    expect(fs.existsSync(path.join(d, "new name.txt"))).toBe(false);
    expect(fs.existsSync(path.join(d, "fresh.md"))).toBe(false);
    expect((await getReview(d)).files).toEqual([]);
  });

  it("refuses paths outside the work folder", async () => {
    const d = repo();
    expect((await revertChange(d, { path: "../x" }, "en")).ok).toBe(false);
    expect((await revertChange(d, { path: "/etc/passwd" }, "en")).ok).toBe(false);
  });

  it.skipIf(process.platform === "win32")("never deletes through a folder link or an ignored file", async () => {
    const d = repo();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-outside-"));
    fs.writeFileSync(path.join(outside, "keep.txt"), "mine\n");
    fs.symlinkSync(outside, path.join(d, "link"));
    fs.writeFileSync(path.join(d, ".gitignore"), "secret.env\n");
    fs.writeFileSync(path.join(d, "secret.env"), "KEY=1\n");
    expect((await revertChange(d, { path: "link/keep.txt" }, "en")).ok).toBe(false);
    expect(fs.existsSync(path.join(outside, "keep.txt"))).toBe(true);
    expect((await revertChange(d, { path: "secret.env" }, "en")).ok).toBe(false);
    expect(fs.existsSync(path.join(d, "secret.env"))).toBe(true);
  });

  it("commits everything (with a default message) and reports a push without a remote", async () => {
    const d = repo();
    fs.writeFileSync(path.join(d, "fresh.md"), "x\n");
    const c = await commitAll(d, "", "en");
    expect(c.ok, c.output).toBe(true);
    expect(c.output).toMatch(/Update fresh\.md/);
    expect((await getReview(d)).files).toEqual([]);
    expect((await commitAll(d, "again", "en")).ok).toBe(false);
    const p = await pushBranch(d, "en");
    expect(p.ok).toBe(false);
    expect(p.output).toMatch(/no remote/);
  });

  it("pushes to a remote and counts unpushed commits", async () => {
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-remote-"));
    g(remote, "init", "-q", "--bare");
    const d = repo();
    g(d, "remote", "add", "origin", remote);
    const p = await pushBranch(d, "en");
    expect(p.ok, p.output).toBe(true);
    expect((await getReview(d)).ahead).toBe(0);
    fs.writeFileSync(path.join(d, "b.txt"), "b\n");
    await commitAll(d, "add b", "en");
    const r = await getReview(d);
    expect(r.remote).toBe(true);
    expect(r.ahead).toBe(1);
  });

  it("a repo without any commit yet", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-empty-"));
    g(d, "init", "-q");
    fs.writeFileSync(path.join(d, "first.txt"), "hello\n");
    const r = await getReview(d);
    expect(r.noCommit).toBe(true);
    expect(r.files.map((f) => f.path)).toEqual(["first.txt"]);
    g(d, "add", "first.txt");
    const staged = await getReview(d);
    expect(staged.files[0]).toMatchObject({ path: "first.txt", kind: "create", added: 1 });
    expect((await revertChange(d, { path: "first.txt" }, "en")).ok).toBe(true);
    expect(fs.existsSync(path.join(d, "first.txt"))).toBe(false);
  });
});
