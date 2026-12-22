/**
 * "Sesi terpisah" (plan item 4): a session can work in its own git worktree, so several tasks run on one project
 * at the same time without touching each other's files. The worktree gets its own branch (raffia/<id>) made from
 * the project's current branch; "Gabungkan ke main" commits what the session changed and merges it back into
 * that branch, then removes the worktree. "Buang" removes it without merging.
 *
 * These are the user's own buttons (like the Review panel), so they don't follow the chat's access mode.
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { UiLang, WorktreeInfo } from "@raffia/shared";
import { pick } from "./i18n.js";
import { run } from "./review.js";

const git = (cwd: string, args: string[], timeout = 60_000) => run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], cwd, { timeout });

export class WorktreeError extends Error {}

const firstLine = (s: string) => s.trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300);

/** The repository root of a folder, or null when it isn't inside a git repository (or git is missing) */
export async function repoRootOf(dir: string): Promise<string | null> {
  const r = await git(dir, ["rev-parse", "--show-toplevel"], 15_000);
  return r.code === 0 ? path.resolve(r.stdout.trim()) : null;
}

/** Folder-safe short name of a session */
export function worktreeSlug(convId: string): string {
  return (convId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "sesi").toLowerCase();
}

/**
 * Make a worktree for a session working in `workDir`. When workDir is a subfolder of the repository, the session
 * keeps working in the same subfolder inside the worktree.
 */
export async function createWorktree(convId: string, workDir: string, baseDir: string, lang?: UiLang): Promise<WorktreeInfo> {
  const repoDir = await repoRootOf(workDir);
  if (!repoDir)
    throw new WorktreeError(
      pick(lang, "Folder kerja ini bukan repository git. Sesi terpisah butuh git (jalankan git init dulu).", "This work folder isn't a git repository. Separate sessions need git (run git init first).")
    );
  const head = await git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const baseBranch = head.stdout.trim();
  if (head.code !== 0 || !baseBranch || baseBranch === "HEAD")
    throw new WorktreeError(pick(lang, "Repository belum punya commit atau tidak sedang di sebuah branch.", "The repository has no commit yet or isn't on a branch."));
  const slug = worktreeSlug(convId);
  let branch = `raffia/${slug}`;
  let root = path.join(baseDir, `${path.basename(repoDir)}-${slug}`);
  for (let i = 2; existsSync(root) || (await git(repoDir, ["rev-parse", "--verify", "--quiet", branch])).code === 0; i++) {
    branch = `raffia/${slug}-${i}`;
    root = path.join(baseDir, `${path.basename(repoDir)}-${slug}-${i}`);
    if (i > 50) throw new WorktreeError("worktree name");
  }
  await mkdir(baseDir, { recursive: true });
  const add = await git(repoDir, ["worktree", "add", "-b", branch, root, baseBranch], 120_000);
  if (add.code !== 0) throw new WorktreeError(pick(lang, `Gagal membuat worktree: ${firstLine(add.stderr)}`, `Could not create the worktree: ${firstLine(add.stderr)}`));
  const rel = path.relative(repoDir, path.resolve(workDir));
  const sub = rel && !rel.startsWith("..") ? path.join(root, rel) : root;
  return { path: existsSync(sub) ? sub : root, branch, baseBranch, repoDir };
}

/** The worktree's top folder (the session may work in a subfolder of it) */
async function worktreeRoot(wt: WorktreeInfo): Promise<string> {
  return (await repoRootOf(wt.path)) ?? wt.path;
}

/** Files changed in the worktree and commits ahead of the base branch */
export async function worktreeStatus(wt: WorktreeInfo): Promise<{ changed: number; ahead: number }> {
  const root = await worktreeRoot(wt);
  const st = await git(root, ["status", "--porcelain"]);
  const ahead = await git(root, ["rev-list", "--count", `${wt.baseBranch}..HEAD`]);
  return { changed: st.stdout.split("\n").filter(Boolean).length, ahead: Number(ahead.stdout.trim()) || 0 };
}

/** git refuses to commit without a name: Raffia's own then (only for this commit) */
async function identityArgs(cwd: string): Promise<string[]> {
  const email = await git(cwd, ["config", "user.email"]);
  return email.code === 0 && email.stdout.trim() ? [] : ["-c", "user.name=Raffia", "-c", "user.email=raffia@localhost"];
}

export interface MergeResult {
  /** Commits brought into the base branch */
  merged: number;
  /** Files that conflicted (the merge was undone; nothing changed in the main folder) */
  conflicts?: string[];
}

/**
 * "Gabungkan ke main": commit what the session changed, merge the branch into the base branch in the main folder,
 * then remove the worktree and its branch. On a conflict the merge is undone and the worktree stays.
 */
export async function mergeWorktree(wt: WorktreeInfo, message: string, lang?: UiLang): Promise<MergeResult> {
  const root = await worktreeRoot(wt);
  const id = await identityArgs(wt.repoDir);
  const st = await git(root, ["status", "--porcelain"]);
  if (st.stdout.trim()) {
    const add = await git(root, ["add", "-A"]);
    if (add.code !== 0) throw new WorktreeError(firstLine(add.stderr));
    const commit = await run("git", [...id, "commit", "-q", "-m", message], root, { timeout: 60_000 });
    if (commit.code !== 0) throw new WorktreeError(pick(lang, `Gagal commit: ${firstLine(commit.stderr || commit.stdout)}`, `Commit failed: ${firstLine(commit.stderr || commit.stdout)}`));
  }
  const ahead = Number((await git(root, ["rev-list", "--count", `${wt.baseBranch}..HEAD`])).stdout.trim()) || 0;
  if (ahead > 0) {
    const cur = (await git(wt.repoDir, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    if (cur !== wt.baseBranch)
      throw new WorktreeError(
        pick(lang, `Folder utama sedang di branch ${cur}, bukan ${wt.baseBranch}. Pindah ke ${wt.baseBranch} dulu.`, `The main folder is on branch ${cur}, not ${wt.baseBranch}. Switch to ${wt.baseBranch} first.`)
      );
    const merge = await run("git", [...id, "merge", "--no-ff", "-m", message, wt.branch], wt.repoDir, { timeout: 120_000 });
    if (merge.code !== 0) {
      const unmerged = await git(wt.repoDir, ["diff", "--name-only", "--diff-filter=U"]);
      const conflicts = unmerged.stdout.split("\n").filter(Boolean);
      await git(wt.repoDir, ["merge", "--abort"]);
      if (conflicts.length) return { merged: 0, conflicts };
      throw new WorktreeError(pick(lang, `Gagal menggabungkan: ${firstLine(merge.stderr || merge.stdout)}`, `Merge failed: ${firstLine(merge.stderr || merge.stdout)}`));
    }
  }
  await removeWorktree(wt, "merged");
  return { merged: ahead };
}

/**
 * Remove the worktree folder. Its branch: "merged" deletes it (already in the base branch), "discard" deletes it
 * with its commits, "keep" leaves it (a deleted session: its work stays reachable in git).
 */
export async function removeWorktree(wt: WorktreeInfo, branch: "merged" | "discard" | "keep"): Promise<void> {
  const root = await worktreeRoot(wt).catch(() => wt.path);
  await git(wt.repoDir, ["worktree", "remove", "--force", root]);
  await git(wt.repoDir, ["worktree", "prune"]);
  if (branch !== "keep") await git(wt.repoDir, ["branch", branch === "merged" ? "-d" : "-D", wt.branch]);
}
