/**
 * Review panel (right panel → File → Berubah): every change in the work folder against the last commit, as
 * line diffs; revert one hunk or a whole file; commit, push, and open a pull request (GitHub CLI).
 *
 * These are the user's own buttons, so they are not gated by the chat's access mode. git runs without
 * terminal prompts (a push that needs a login fails with git's message instead of hanging); logging in is done
 * in the built-in terminal (`gh auth login`) or by asking Raffia in chat.
 */
import { execFile } from "node:child_process";
import { lstat, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import type { DiffHunk, ReviewActionResult, ReviewFile, ReviewRevertRequest, ReviewState, UiLang } from "@raffia/shared";
import { splitLines } from "@raffia/shared";
import { pick } from "./i18n.js";
import { which } from "./shells.js";

/** git's empty tree: the base of a repo without any commit */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_FILES = 300;
/** Diff lines per file shown in the panel */
const MAX_FILE_LINES = 3000;
/** New (untracked) files bigger than this are listed without lines */
const MAX_NEW_BYTES = 512 * 1024;

interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** git is not installed */
  missing?: boolean;
}

/** Environment for git / gh: never wait for a password prompt, plain English-independent output is not needed */
function quietEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GCM_INTERACTIVE: "never", NO_COLOR: "1" };
}

export function run(file: string, args: string[], cwd: string, opts: { input?: string; timeout?: number } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { cwd, timeout: opts.timeout ?? 15_000, maxBuffer: 32 * 1024 * 1024, env: quietEnv(), windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : null) : 0;
        resolve({
          code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? "") || (err && code === null ? (err as Error).message : ""),
          missing: (err as NodeJS.ErrnoException | null)?.code === "ENOENT",
        });
      }
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

const git = (cwd: string, args: string[], opts?: { input?: string; timeout?: number }) =>
  run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], cwd, opts);

/** A C-quoted git path ("a\tb") back to text */
export function unquotePath(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  const body = p.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") {
      bytes.push(...Buffer.from(c, "utf8"));
      continue;
    }
    const nx = body[++i];
    if (/[0-7]/.test(nx)) {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push(({ n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 } as Record<string, number>)[nx] ?? nx.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripPrefix(p: string): string | null {
  if (p === "/dev/null") return null;
  const u = unquotePath(p);
  return u.startsWith("a/") || u.startsWith("b/") ? u.slice(2) : u;
}

/** One file of a unified git diff: what the panel shows plus the raw text (to build a one-hunk patch) */
export interface ParsedFile {
  oldPath: string | null;
  newPath: string | null;
  kind: "create" | "edit" | "delete" | "move";
  binary: boolean;
  hunks: DiffHunk[];
  /** Raw lines of each hunk, header included ("\ No newline at end of file" kept) */
  raw: string[][];
}

/** Parses `git diff` output */
export function parseGitDiff(text: string): ParsedFile[] {
  const files: ParsedFile[] = [];
  let cur: ParsedFile | null = null;
  let hunk: DiffHunk | null = null;
  let raw: string[] | null = null;
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      cur = { oldPath: null, newPath: null, kind: "edit", binary: false, hunks: [], raw: [] };
      hunk = null;
      raw = null;
      files.push(cur);
      // Fallback paths (binary files have no ---/+++ lines): "diff --git a/x b/x"
      const m = /^diff --git (".*?"|\S+) (".*?"|\S+)$/.exec(line);
      if (m) {
        cur.oldPath = stripPrefix(m[1]);
        cur.newPath = stripPrefix(m[2]);
      }
      continue;
    }
    if (!cur) continue;
    if (hunk && raw && (line.startsWith(" ") || line.startsWith("+") || line.startsWith("-") || line === "")) {
      // An empty line inside a hunk is a context line whose space was trimmed by some tools
      const l = line === "" ? " " : line;
      hunk.lines.push(l);
      raw.push(l);
      continue;
    }
    if (hunk && raw && line.startsWith("\\")) {
      raw.push(line);
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      hunk = {
        oldStart: Number(h[1]),
        oldLines: h[2] === undefined ? 1 : Number(h[2]),
        newStart: Number(h[3]),
        newLines: h[4] === undefined ? 1 : Number(h[4]),
        lines: [],
      };
      raw = [line];
      cur.hunks.push(hunk);
      cur.raw.push(raw);
      continue;
    }
    hunk = null;
    raw = null;
    if (line.startsWith("new file mode")) cur.kind = "create";
    else if (line.startsWith("deleted file mode")) cur.kind = "delete";
    else if (line.startsWith("rename from ")) {
      cur.oldPath = unquotePath(line.slice(12));
      cur.kind = "move";
    } else if (line.startsWith("rename to ")) {
      cur.newPath = unquotePath(line.slice(10));
      cur.kind = "move";
    } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) cur.binary = true;
    else if (line.startsWith("--- ")) cur.oldPath = stripPrefix(line.slice(4).replace(/\t.*$/, ""));
    else if (line.startsWith("+++ ")) cur.newPath = stripPrefix(line.slice(4).replace(/\t.*$/, ""));
  }
  for (const f of files) {
    if (f.kind === "create") f.oldPath = null;
    if (f.kind === "delete") f.newPath = null;
  }
  return files;
}

/** Path inside the work folder (no absolute paths, no "..") */
function safeRel(root: string, rel: string): string {
  const clean = String(rel ?? "").replace(/\\/g, "/");
  const abs = path.resolve(root, clean);
  const back = path.relative(root, abs);
  if (!clean || path.isAbsolute(clean) || !back || back.startsWith("..") || path.isAbsolute(back)) throw new Error("path");
  return back.split(path.sep).join("/");
}

async function hasCommit(root: string): Promise<boolean> {
  return (await git(root, ["rev-parse", "-q", "--verify", "HEAD"])).code === 0;
}

async function diffText(root: string, base: string, only?: string[]): Promise<string> {
  const args = ["diff", base, "--no-ext-diff", "--no-textconv", "-M", "-U3", "--src-prefix=a/", "--dst-prefix=b/"];
  const r = await git(root, only ? [...args, "--", ...only] : args, { timeout: 30_000 });
  return r.code === 0 ? r.stdout : "";
}

function toReviewFile(root: string, f: ParsedFile, status: string): ReviewFile {
  const p = f.newPath ?? f.oldPath ?? "";
  let added = 0;
  let removed = 0;
  for (const h of f.hunks) for (const l of h.lines) l[0] === "+" ? added++ : l[0] === "-" && removed++;
  let hunks = f.hunks;
  let truncated = false;
  let count = 0;
  const kept: DiffHunk[] = [];
  for (const h of hunks) {
    if (count + h.lines.length > MAX_FILE_LINES) {
      truncated = true;
      break;
    }
    count += h.lines.length;
    kept.push(h);
  }
  hunks = kept;
  return {
    path: f.kind === "move" ? (f.oldPath ?? p) : p,
    absPath: path.join(root, p),
    kind: f.kind,
    ...(f.kind === "move" && f.newPath ? { newPath: f.newPath, newAbsPath: path.join(root, f.newPath) } : {}),
    added,
    removed,
    hunks,
    ...(truncated ? { truncated: true } : {}),
    ...(f.binary ? { binary: true } : {}),
    status,
  };
}

/** An untracked file as an all-new diff */
async function untrackedFile(root: string, rel: string): Promise<ReviewFile> {
  const abs = path.join(root, rel);
  const base: ReviewFile = { path: rel, absPath: abs, kind: "create", added: 0, removed: 0, hunks: [], status: "??" };
  try {
    const st = await lstat(abs);
    if (!st.isFile() || st.size > MAX_NEW_BYTES) return { ...base, binary: true };
    const buf = await readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) return { ...base, binary: true };
    const all = splitLines(buf.toString("utf8").replace(/^\uFEFF/, ""));
    const lines = all.slice(0, MAX_FILE_LINES).map((l) => `+${l}`);
    return {
      ...base,
      added: all.length,
      hunks: lines.length ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines }] : [],
      ...(all.length > MAX_FILE_LINES ? { truncated: true } : {}),
    };
  } catch {
    return base;
  }
}

/** git status letter of a parsed file */
function statusOf(f: ParsedFile): string {
  return f.kind === "create" ? "A" : f.kind === "delete" ? "D" : f.kind === "move" ? "R" : "M";
}

export async function getReview(root: string): Promise<ReviewState> {
  const gh = Boolean(which("gh"));
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.missing) return { repo: false, noGit: true, branch: "", remote: false, ahead: null, files: [], gh };
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { repo: false, branch: "", remote: false, ahead: null, files: [], gh };
  const [branchR, commit, remotes, aheadR, untrackedR] = await Promise.all([
    git(root, ["symbolic-ref", "--short", "-q", "HEAD"]),
    hasCommit(root),
    git(root, ["remote"]),
    git(root, ["rev-list", "--count", "@{u}..HEAD"]),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const parsed = parseGitDiff(await diffText(root, commit ? "HEAD" : EMPTY_TREE));
  const files: ReviewFile[] = parsed.slice(0, MAX_FILES).map((f) => toReviewFile(root, f, statusOf(f)));
  const untracked = untrackedR.code === 0 ? untrackedR.stdout.split("\0").filter(Boolean) : [];
  const room = Math.max(0, MAX_FILES - files.length);
  for (const rel of untracked.slice(0, room)) files.push(await untrackedFile(root, rel));
  return {
    repo: true,
    branch: branchR.code === 0 ? branchR.stdout.trim() : "",
    ...(commit ? {} : { noCommit: true }),
    remote: remotes.stdout.trim().length > 0,
    ahead: aheadR.code === 0 ? Number(aheadR.stdout.trim()) || 0 : null,
    files,
    ...(parsed.length + untracked.length > MAX_FILES ? { truncated: true } : {}),
    gh,
  };
}

const fail = (output: string): ReviewActionResult => ({ ok: false, output: output.trim() });
const outOf = (r: GitResult) => `${r.stdout}\n${r.stderr}`.trim();

/** Undo one hunk, or the whole file, back to the last commit */
export async function revertChange(root: string, req: ReviewRevertRequest, lang?: UiLang): Promise<ReviewActionResult> {
  const L = (id: string, en: string) => pick(lang, id, en);
  let rel: string;
  try {
    rel = safeRel(root, req.path);
  } catch {
    return fail(L("Path tidak valid.", "Invalid path."));
  }
  const commit = await hasCommit(root);
  // Untracked file: reverting = deleting it
  const tracked = (await git(root, ["ls-files", "--error-unmatch", "--", rel])).code === 0;
  if (!tracked) {
    const inHead = commit && (await git(root, ["cat-file", "-e", `HEAD:${rel}`])).code === 0;
    if (!inHead) {
      // Only a file git itself lists as new is deleted (never something behind a folder link or an ignored file)
      const listed = await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", rel]);
      if (listed.code !== 0 || !listed.stdout.split("\0").includes(rel)) return fail(L("Tidak ada perubahan lagi di file ini.", "This file has no changes anymore."));
      try {
        await unlink(path.join(root, rel));
        return { ok: true, output: "" };
      } catch (e) {
        return fail((e as Error).message);
      }
    }
  }
  const base = commit ? "HEAD" : EMPTY_TREE;
  // The whole diff, not just this path: git only sees a rename when both names are in the comparison
  const parsed = parseGitDiff(await diffText(root, base));
  // A rename shows up under both names: find the entry whose current (new) path is this file, or its old path
  const f = parsed.find((x) => x.newPath === rel) ?? parsed.find((x) => x.oldPath === rel);
  if (!f) return fail(L("Tidak ada perubahan lagi di file ini.", "This file has no changes anymore."));

  const wholeFile = req.hunk === undefined || f.kind === "create" || f.kind === "delete" || f.binary;
  if (!wholeFile) {
    const idx = req.hunk as number;
    const h = f.hunks[idx];
    if (!h || (req.lines && JSON.stringify(req.lines) !== JSON.stringify(h.lines))) {
      return fail(L("File ini berubah sejak panel dimuat. Muat ulang lalu coba lagi.", "This file changed since the panel loaded. Reload and try again."));
    }
    const p = f.newPath ?? rel;
    const qa = /[\s"\\]/.test(p) ? JSON.stringify(`a/${p}`) : `a/${p}`;
    const qb = /[\s"\\]/.test(p) ? JSON.stringify(`b/${p}`) : `b/${p}`;
    const patch = `diff --git ${qa} ${qb}\n--- ${qa}\n+++ ${qb}\n${f.raw[idx].join("\n")}\n`;
    const r = await git(root, ["apply", "-R", "--whitespace=nowarn", "--recount", "-"], { input: patch });
    return r.code === 0 ? { ok: true, output: "" } : fail(outOf(r));
  }

  // Whole file
  if (f.kind === "create" || !commit) {
    // Added in the index but not in the last commit: take it out of git and delete it
    const r = await git(root, ["rm", "-f", "-q", "--", f.newPath ?? rel]);
    return r.code === 0 ? { ok: true, output: "" } : fail(outOf(r));
  }
  if (f.kind === "move" && f.oldPath && f.newPath) {
    const back = await git(root, ["checkout", "HEAD", "--", f.oldPath]);
    if (back.code !== 0) return fail(outOf(back));
    const rm = await git(root, ["rm", "-f", "-q", "--ignore-unmatch", "--", f.newPath]);
    if (rm.code !== 0) await unlink(path.join(root, f.newPath)).catch(() => undefined);
    return { ok: true, output: "" };
  }
  const r = await git(root, ["checkout", "HEAD", "--", f.oldPath ?? rel]);
  return r.code === 0 ? { ok: true, output: "" } : fail(outOf(r));
}

/** Default commit message: the changed files */
export function defaultCommitMessage(paths: string[], lang?: UiLang): string {
  const names = paths.slice(0, 3).map((p) => p.split("/").pop() ?? p);
  const more = paths.length > 3 ? pick(lang, ` dan ${paths.length - 3} lainnya`, ` and ${paths.length - 3} more`) : "";
  return pick(lang, `Ubah ${names.join(", ")}${more}`, `Update ${names.join(", ")}${more}`);
}

/** Commit every change (git add -A) */
export async function commitAll(root: string, message: string, lang?: UiLang): Promise<ReviewActionResult> {
  const add = await git(root, ["add", "-A"], { timeout: 60_000 });
  if (add.code !== 0) return fail(outOf(add));
  let msg = message.trim();
  if (!msg) {
    const names = await git(root, ["diff", "--cached", "--name-only"]);
    const paths = names.stdout.split("\n").filter(Boolean);
    if (!paths.length) return fail(pick(lang, "Tidak ada perubahan untuk di-commit.", "Nothing to commit."));
    msg = defaultCommitMessage(paths, lang);
  }
  const r = await git(root, ["commit", "-q", "-m", msg], { timeout: 60_000 });
  if (r.code !== 0) {
    const out = outOf(r);
    if (/user\.(email|name)|Please tell me who you are|empty ident/i.test(out)) {
      return fail(
        pick(
          lang,
          `git belum tahu nama dan email kamu. Jalankan di Terminal:\ngit config --global user.name "Nama Kamu"\ngit config --global user.email "email@kamu.com"\n\n${out}`,
          `git doesn't know your name and email yet. Run in the Terminal:\ngit config --global user.name "Your Name"\ngit config --global user.email "you@example.com"\n\n${out}`
        )
      );
    }
    return fail(out);
  }
  const head = await git(root, ["log", "-1", "--format=%h %s"]);
  return { ok: true, output: head.stdout.trim() };
}

const loginHint = (lang: UiLang | undefined, out: string) =>
  /auth|credential|permission|denied|403|401|could not read Username|terminal prompts disabled/i.test(out)
    ? pick(
        lang,
        `\n\nSepertinya perlu login dulu. Buka Terminal lalu jalankan: gh auth login (atau minta Raffia membantu di chat).`,
        `\n\nLooks like a login is needed first. Open the Terminal and run: gh auth login (or ask Raffia for help in chat).`
      )
    : "";

/** Push the branch (sets the upstream the first time) */
export async function pushBranch(root: string, lang?: UiLang): Promise<ReviewActionResult> {
  const branch = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim();
  if (!branch) return fail(pick(lang, "Tidak sedang di sebuah branch (detached HEAD).", "Not on a branch (detached HEAD)."));
  const upstream = (await git(root, ["rev-parse", "--abbrev-ref", "@{u}"])).code === 0;
  let args = ["push"];
  if (!upstream) {
    const remotes = (await git(root, ["remote"])).stdout.split("\n").filter(Boolean);
    if (!remotes.length) return fail(pick(lang, "Repo ini belum punya remote (mis. GitHub).", "This repo has no remote yet (e.g. GitHub)."));
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    args = ["push", "-u", remote, branch];
  }
  const r = await git(root, args, { timeout: 180_000 });
  const out = outOf(r);
  return r.code === 0 ? { ok: true, output: out } : fail(out + loginHint(lang, out));
}

/** Open a pull request with the GitHub CLI (pushes first when needed) */
export async function createPr(root: string, lang?: UiLang): Promise<ReviewActionResult> {
  const gh = which("gh");
  if (!gh) {
    return fail(
      pick(
        lang,
        "GitHub CLI (gh) belum terpasang. Minta Raffia membuatkan PR di chat, atau pasang gh dari https://cli.github.com.",
        "The GitHub CLI (gh) is not installed. Ask Raffia to open the PR in chat, or install gh from https://cli.github.com."
      )
    );
  }
  const aheadR = await git(root, ["rev-list", "--count", "@{u}..HEAD"]);
  if (aheadR.code !== 0 || Number(aheadR.stdout.trim()) > 0) {
    const push = await pushBranch(root, lang);
    if (!push.ok) return push;
  }
  const r = await run(gh, ["pr", "create", "--fill"], root, { timeout: 120_000 });
  const out = outOf(r);
  const url = /https:\/\/\S+\/pull\/\d+/.exec(out)?.[0];
  if (r.code === 0 || url) return { ok: true, output: out, ...(url ? { url } : {}) };
  return fail(out + loginHint(lang, out));
}
