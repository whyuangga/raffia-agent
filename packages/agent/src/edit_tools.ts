/**
 * File edit tools: write_file, edit_file (exact search → replace, several edits per call), delete_file, move_file.
 *
 * - Every change returns a FileDiff (shown as red/green lines in chat, in the approval card, and in ACP editors).
 * - Access modes: Read-only → each change needs the user's approval; Workspace → inside the workspace (and temp)
 *   is fine, outside needs approval; Full access → anywhere. Settings → Shell → "confirmEdits" asks every time.
 * - edit_file is tolerant like Cline/Kilo: line endings are matched to the file (CRLF/LF), and when the exact text
 *   is not found it retries line by line ignoring indentation/trailing spaces and smart quotes; edits are atomic
 *   (one failing edit → nothing is written).
 */
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, cp, stat, unlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeDiff, formatHunks, type FileDiff, type ToolResult, type UiLang } from "@raffia/shared";
import { config } from "./config.js";
import { contextMode, MODE_LABEL } from "./access.js";
import { getSettings } from "./settings.js";
import { errMsg, pick } from "./i18n.js";
import { fileHash, snapshot, type CheckpointOp, type Snapshot } from "./checkpoints.js";
import type { ToolContext } from "./tools.js";

/** Largest text file the tools read or write */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;
/** Full texts above this size are not sent to code editors (only hunks) */
const MAX_EDITOR_TEXT = 200 * 1024;

export interface Target {
  abs: string;
  /** Relative to the workspace when inside it (forward slashes), else absolute */
  display: string;
  inside: boolean;
  /** Path with symlinks resolved (used for the access policy) */
  real: string;
}

class EditError extends Error {}

const L = (lang: UiLang | undefined, id: string, en: string) => pick(lang, id, en);

const toSlash = (p: string) => p.split(path.sep).join("/");

function insideRoot(abs: string, root: string): boolean {
  const rel = path.relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Real path of `abs` or of its nearest existing parent (symlinks resolved), plus the missing tail. */
async function realOf(abs: string): Promise<string> {
  let cur = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(await realpath(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

let realTmp: string | undefined;
function isTemp(abs: string): boolean {
  const tmp = path.resolve(os.tmpdir());
  if (insideRoot(abs, tmp)) return true;
  // Windows short names (RUNNER~1) / macOS /private: compare with the resolved temp folder too
  if (realTmp === undefined) {
    try {
      realTmp = realpathSync.native(tmp);
    } catch {
      realTmp = tmp;
    }
  }
  if (insideRoot(abs, realTmp)) return true;
  return process.platform !== "win32" && /^\/tmp(\/|$)|^\/var\/tmp(\/|$)/.test(abs);
}

/** Resolve a path argument (relative to the workspace, absolute, or ~/…). */
export async function resolveTarget(root: string, p: string, lang?: UiLang): Promise<Target> {
  let t = p.trim();
  if (!t) throw new EditError(L(lang, "Path kosong.", "The path is empty."));
  if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) t = path.join(os.homedir(), t.slice(1));
  const absRoot = path.resolve(root);
  const abs = path.resolve(absRoot, t);
  // Symlinks may not lead out of the workspace unnoticed
  const real = await realOf(abs);
  const inside = insideRoot(abs, absRoot) && insideRoot(real, await realOf(absRoot));
  return { abs, inside, real, display: inside ? toSlash(path.relative(absRoot, abs)) || "." : abs };
}

/** Diff without the full texts (for storage, approval cards and the model). */
export function lightDiff(d: FileDiff): FileDiff {
  const { oldText: _o, newText: _n, ...rest } = d;
  return rest;
}

function makeDiff(target: Target, kind: FileDiff["kind"], oldText: string | null, newText: string, extra: Partial<FileDiff> = {}): FileDiff {
  const { hunks, added, removed, truncated } = computeDiff(oldText ?? "", newText);
  const small = (oldText ?? "").length <= MAX_EDITOR_TEXT && newText.length <= MAX_EDITOR_TEXT;
  return {
    path: target.display,
    absPath: target.abs,
    kind,
    added,
    removed,
    hunks,
    ...(truncated ? { truncated: true } : {}),
    ...(small ? { oldText, newText } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------- access policy

/**
 * Ask for approval when the change falls outside the access mode (or Settings ask every time).
 * Returns a refusal message for the model, or null when the change may go ahead.
 */
async function authorize(
  ctx: ToolContext,
  tool: string,
  targets: Target[],
  diffs: FileDiff[],
  args: Record<string, unknown>
): Promise<string | null> {
  const lang = ctx.lang;
  const mode = contextMode(ctx);
  const label = MODE_LABEL[mode];
  const outside = targets.filter((t) => !t.inside && !(isTemp(t.abs) && isTemp(t.real)));
  let reason = "";
  if (mode === "read-only") {
    reason = L(lang, `Mode ${label}: tool ini akan mengubah file.`, `${label} mode: this tool will change files.`);
  } else if (mode === "workspace-write" && outside.length) {
    reason = L(lang, `Mode ${label}: ${outside[0].abs} di luar workspace.`, `${label} mode: ${outside[0].abs} is outside the workspace.`);
  }
  const askAlways = getSettings().shell.confirmEdits;
  if (!reason && !askAlways) return null;
  if (!ctx.confirm) {
    if (!reason) return null; // nobody to ask (e.g. an unattended task) and the mode allows it
    return mode === "read-only"
      ? L(
          lang,
          `Perubahan file ditolak oleh mode ${label}. Minta pengguna mengganti mode akses ke Workspace (atau Full access) bila perubahan memang diperlukan.`,
          `File change refused by ${label} mode. Ask the user to switch the access mode to Workspace (or Full access) if the change is really needed.`
        )
      : L(
          lang,
          `Perubahan file ditolak oleh mode ${label} (${outside[0]?.abs} di luar workspace). Minta pengguna mengganti mode akses ke Full access bila memang perlu.`,
          `File change refused by ${label} mode (${outside[0]?.abs} is outside the workspace). Ask the user to switch the access mode to Full access if really needed.`
        );
  }
  const what = targets.map((t) => t.display).join(" → ");
  const question = L(lang, `Izinkan agent mengubah file: ${what}?`, `Allow the agent to change this file: ${what}?`);
  const ok = await ctx.confirm(tool, "write", args, reason ? `${reason}\n${question}` : question, { diffs: diffs.map(lightDiff) });
  if (ok) return null;
  return L(lang, `Perubahan file ditolak pengguna: ${what}`, `File change refused by the user: ${what}`);
}

// ---------------------------------------------------------------- reading / writing text

interface TextFile {
  exists: boolean;
  text: string;
  bom: boolean;
  eol: "\n" | "\r\n";
  binary: boolean;
}

async function readText(abs: string, lang: UiLang | undefined, allowBinary = false): Promise<TextFile> {
  let st;
  try {
    st = await stat(abs);
  } catch {
    return { exists: false, text: "", bom: false, eol: "\n", binary: false };
  }
  if (st.isDirectory()) throw new EditError(L(lang, `Path adalah direktori, bukan file: ${abs}`, `The path is a directory, not a file: ${abs}`));
  if (st.size > MAX_EDIT_BYTES) {
    if (allowBinary) return { exists: true, text: "", bom: false, eol: "\n", binary: true };
    throw new EditError(L(lang, `File terlalu besar untuk diedit (> 2 MB): ${abs}`, `File too large to edit (> 2 MB): ${abs}`));
  }
  const buf = await readFile(abs);
  if (buf.includes(0)) {
    if (allowBinary) return { exists: true, text: "", bom: false, eol: "\n", binary: true };
    throw new EditError(L(lang, `File biner tidak bisa diedit sebagai teks: ${abs}`, `A binary file cannot be edited as text: ${abs}`));
  }
  let text = buf.toString("utf8");
  const bom = text.charCodeAt(0) === 0xfeff;
  if (bom) text = text.slice(1);
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  return { exists: true, text, bom, eol: crlf > lf ? "\r\n" : "\n", binary: false };
}

async function writeText(abs: string, text: string, bom: boolean): Promise<void> {
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, (bom ? "\uFEFF" : "") + text, "utf8");
}

const withEol = (s: string, eol: "\n" | "\r\n") => (eol === "\r\n" ? s.replace(/\r?\n/g, "\r\n") : s.replace(/\r\n/g, "\n"));

/** Models sometimes wrap a whole file in a markdown fence: unwrap it (not for markdown files). */
export function stripFence(content: string, file: string): string {
  if (/\.(md|mdx|markdown)$/i.test(file)) return content;
  const m = /^```[\w.+-]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(content);
  return m ? `${m[1]}\n` : content;
}

// ---------------------------------------------------------------- edit matching

export interface Edit {
  old_text: string;
  new_text: string;
  replace_all?: boolean;
}

/** Smart quotes, non-breaking spaces and surrounding whitespace do not matter in the fuzzy pass. */
const norm = (l: string) =>
  l
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/[\u2013\u2014]/g, "-")
    .trim();

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;
const leadWs = (s: string) => /^[ \t]*/.exec(s)?.[0] ?? "";

function occurrences(hay: string, needle: string): number[] {
  const out: number[] = [];
  let i = hay.indexOf(needle);
  while (i >= 0) {
    out.push(i);
    i = hay.indexOf(needle, i + needle.length);
  }
  return out;
}

/** Apply one edit; returns the new text and whether the fuzzy (whitespace-tolerant) pass was needed. */
export function applyEdit(content: string, edit: Edit, eol: "\n" | "\r\n", lang?: UiLang): { text: string; fuzzy: boolean; count: number } {
  const oldT = withEol(edit.old_text, eol);
  const newT = withEol(edit.new_text, eol);
  if (oldT === newT) throw new EditError(L(lang, "old_text dan new_text sama persis; tidak ada yang diubah.", "old_text and new_text are identical; nothing to change."));
  if (!oldT) throw new EditError(L(lang, "old_text kosong. Isi dengan teks yang mau diganti (atau pakai write_file untuk menulis ulang file).", "old_text is empty. Fill it with the text to replace (or use write_file to rewrite the file)."));

  // 1) exact
  const hits = occurrences(content, oldT);
  if (hits.length === 1 || (hits.length > 1 && edit.replace_all)) {
    let out = "";
    let last = 0;
    for (const h of hits) {
      out += content.slice(last, h) + newT;
      last = h + oldT.length;
    }
    return { text: out + content.slice(last), fuzzy: false, count: hits.length };
  }
  if (hits.length > 1) {
    const lines = hits.slice(0, 6).map((h) => lineOf(content, h)).join(", ");
    throw new EditError(
      L(
        lang,
        `old_text ditemukan ${hits.length} kali (baris ${lines}). Tambahkan baris di sekitarnya agar unik, atau set replace_all: true untuk mengganti semuanya.`,
        `old_text was found ${hits.length} times (lines ${lines}). Add surrounding lines to make it unique, or set replace_all: true to replace all of them.`
      )
    );
  }

  // 2) line by line, ignoring indentation / trailing spaces / smart quotes
  const fileLines = content.split(eol);
  const starts: number[] = [];
  let pos = 0;
  for (const l of fileLines) {
    starts.push(pos);
    pos += l.length + eol.length;
  }
  let oldLines = oldT.split(eol);
  let newLines = newT.split(eol);
  let lead = 0;
  while (lead < oldLines.length && !oldLines[lead].trim()) lead++;
  let trail = 0;
  while (trail < oldLines.length - lead && !oldLines[oldLines.length - 1 - trail].trim()) trail++;
  oldLines = oldLines.slice(lead, oldLines.length - trail);
  if (!oldLines.length) throw new EditError(L(lang, "old_text hanya berisi spasi/baris kosong.", "old_text only contains whitespace/blank lines."));
  // Drop the same blank lines around new_text
  for (let i = 0; i < lead && newLines.length && !newLines[0].trim(); i++) newLines = newLines.slice(1);
  for (let i = 0; i < trail && newLines.length && !newLines[newLines.length - 1].trim(); i++) newLines = newLines.slice(0, -1);

  const want = oldLines.map(norm);
  const found: number[] = [];
  for (let i = 0; i + want.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (norm(fileLines[i + j]) !== want[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      found.push(i);
      i += want.length - 1;
    }
  }
  if (found.length === 1 || (found.length > 1 && edit.replace_all)) {
    const j0 = oldLines.findIndex((l) => l.trim());
    let out = content;
    for (const i of [...found].reverse()) {
      const fileIndent = leadWs(fileLines[i + j0]);
      const oldIndent = leadWs(oldLines[j0]);
      const re = fileIndent === oldIndent ? newLines : newLines.map((l) => (!l.trim() ? l : l.startsWith(oldIndent) ? fileIndent + l.slice(oldIndent.length) : l));
      const start = starts[i];
      const endLine = i + oldLines.length - 1;
      let end = starts[endLine] + fileLines[endLine].length;
      const removeOnly = re.every((l) => !l.trim());
      // Deleting whole lines: take the line break too, so no blank line is left behind
      if (removeOnly && end < out.length) end += eol.length;
      out = out.slice(0, start) + (removeOnly ? "" : re.join(eol)) + out.slice(end);
    }
    return { text: out, fuzzy: true, count: found.length };
  }
  if (found.length > 1) {
    const lines = found.slice(0, 6).map((i) => i + 1).join(", ");
    throw new EditError(
      L(
        lang,
        `old_text (abaikan spasi) cocok di ${found.length} tempat (baris ${lines}). Tambahkan baris di sekitarnya agar unik, atau set replace_all: true.`,
        `old_text (ignoring whitespace) matches ${found.length} places (lines ${lines}). Add surrounding lines to make it unique, or set replace_all: true.`
      )
    );
  }

  // 3) not found: point at the closest place to help the next try
  const first = want.find(Boolean) ?? "";
  const near = fileLines.map((l, i) => (first && norm(l) === first ? i + 1 : 0)).filter(Boolean).slice(0, 5);
  const hint = near.length
    ? L(
        lang,
        ` Baris pertamanya ada di baris ${near.join(", ")}, tapi baris berikutnya berbeda.`,
        ` Its first line is at line ${near.join(", ")}, but the following lines differ.`
      )
    : "";
  throw new EditError(
    L(
      lang,
      `old_text tidak ditemukan di file.${hint} Baca ulang file dengan read_file lalu salin teksnya persis (termasuk indentasi).`,
      `old_text was not found in the file.${hint} Read the file again with read_file and copy the text exactly (including indentation).`
    )
  );
}

// ---------------------------------------------------------------- tools

function summary(lang: UiLang | undefined, verb: string, d: FileDiff, extra = ""): string {
  const counts = `+${d.added} −${d.removed}`;
  // A new file's content is already in the call's arguments: do not send it back to the model again
  const body = d.hunks.length && d.kind !== "create" ? `\n\`\`\`diff\n${formatHunks(d.hunks, 3000)}\n\`\`\`` : "";
  const cut = d.truncated && d.kind !== "create" ? L(lang, "\n(diff dipotong)", "\n(diff truncated)") : "";
  return `${verb} ${d.path} (${counts}${extra})${body}${cut}`;
}

/** Old state of a path, only when the chat keeps undo points. */
const before = async (ctx: ToolContext, abs: string): Promise<Snapshot | null> => (ctx.checkpoint ? snapshot(abs).catch(() => null) : null);

/** Note a finished change for "Restore" (never fails the tool). */
async function remember(ctx: ToolContext, snap: Snapshot | null, op: Omit<CheckpointOp, "before" | "afterHash">, hashOf?: string): Promise<void> {
  if (!ctx.checkpoint || !snap) return;
  try {
    ctx.checkpoint({ ...op, before: snap, afterHash: hashOf ? await fileHash(hashOf) : null });
  } catch {
    // only the undo point is lost
  }
}

const rootOf = (ctx: ToolContext) => ctx.workspaceDir ?? config.workspaceDir;
const fail = (ctx: ToolContext, e: unknown): ToolResult => ({ output: `Error: ${errMsg(e, ctx.lang)}` });

export async function writeFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  try {
    const rawPath = String(args.path ?? "");
    const target = await resolveTarget(rootOf(ctx), rawPath, lang);
    if (typeof args.content !== "string") throw new EditError(L(lang, "Parameter content wajib diisi (isi file lengkap).", "The content parameter is required (the full file content)."));
    let content = stripFence(args.content, target.abs);
    if (Buffer.byteLength(content) > MAX_EDIT_BYTES) throw new EditError(L(lang, "Isi file terlalu besar (> 2 MB).", "The content is too large (> 2 MB)."));
    const cur = await readText(target.abs, lang, true);
    if (cur.exists && cur.eol === "\r\n") content = withEol(content, "\r\n");
    if (cur.exists && !cur.binary && cur.text === content) {
      return { output: L(lang, `Tidak ada perubahan: isi ${target.display} sudah sama.`, `No change: ${target.display} already has this content.`) };
    }
    const diff = makeDiff(target, cur.exists ? "edit" : "create", cur.exists ? (cur.binary ? "" : cur.text) : null, content);
    const refused = await authorize(ctx, "write_file", [target], [diff], { path: target.display });
    if (refused) return { output: refused };
    const snap = await before(ctx, target.abs);
    await writeText(target.abs, content, cur.bom);
    await remember(ctx, snap, { op: "write", path: target.abs }, target.abs);
    const verb = cur.exists ? L(lang, "Menulis ulang", "Rewrote") : L(lang, "Membuat", "Created");
    return { output: summary(lang, verb, diff), diffs: [diff] };
  } catch (e) {
    return fail(ctx, e);
  }
}

/** Edits from the arguments: `edits: [...]` (array or JSON string), or a single old_text/new_text pair. */
export function parseEdits(args: Record<string, unknown>, lang?: UiLang): Edit[] {
  let raw: unknown = args.edits;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new EditError(L(lang, "edits harus berupa array [{old_text, new_text}].", "edits must be an array of {old_text, new_text}."));
    }
  }
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  if (!list.length && (typeof args.old_text === "string" || typeof args.new_text === "string")) {
    list.push({ old_text: args.old_text, new_text: args.new_text, replace_all: args.replace_all });
  }
  if (!list.length) throw new EditError(L(lang, "Isi edits: [{old_text, new_text}].", "Provide edits: [{old_text, new_text}]."));
  return list.map((e, i) => {
    const o = (e ?? {}) as Record<string, unknown>;
    const oldText = o.old_text ?? o.oldText ?? o.search ?? o.old_string;
    const newText = o.new_text ?? o.newText ?? o.replace ?? o.new_string;
    if (typeof oldText !== "string" || typeof newText !== "string") {
      throw new EditError(L(lang, `Edit #${i + 1}: old_text dan new_text wajib berupa teks.`, `Edit #${i + 1}: old_text and new_text must be strings.`));
    }
    return { old_text: oldText, new_text: newText, replace_all: o.replace_all === true || o.replaceAll === true };
  });
}

export async function editFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  try {
    const target = await resolveTarget(rootOf(ctx), String(args.path ?? ""), lang);
    const edits = parseEdits(args, lang);
    const cur = await readText(target.abs, lang);
    let text: string;
    let fuzzy = 0;
    let replaced = 0;
    if (!cur.exists || !cur.text) {
      // New (or empty) file: one edit with an empty old_text writes new_text
      if (edits.length !== 1 || edits[0].old_text !== "") {
        if (!cur.exists) throw new EditError(L(lang, `File tidak ditemukan: ${target.display}. Pakai write_file untuk membuat file baru.`, `File not found: ${target.display}. Use write_file to create a new file.`));
        throw new EditError(L(lang, `File ${target.display} kosong. Pakai write_file, atau satu edit dengan old_text kosong.`, `${target.display} is empty. Use write_file, or a single edit with an empty old_text.`));
      }
      text = edits[0].new_text;
      replaced = 1;
    } else {
      text = cur.text;
      for (let i = 0; i < edits.length; i++) {
        try {
          const r = applyEdit(text, edits[i], cur.eol, lang);
          text = r.text;
          replaced += r.count;
          if (r.fuzzy) fuzzy++;
        } catch (e) {
          const prefix = edits.length > 1 ? L(lang, `Edit #${i + 1} gagal (tidak ada yang ditulis): `, `Edit #${i + 1} failed (nothing was written): `) : "";
          throw new EditError(prefix + (e as Error).message);
        }
      }
    }
    if (cur.exists && text === cur.text) {
      return { output: L(lang, `Tidak ada perubahan di ${target.display}.`, `No change in ${target.display}.`) };
    }
    const diff = makeDiff(target, cur.exists ? "edit" : "create", cur.exists ? cur.text : null, text);
    const refused = await authorize(ctx, "edit_file", [target], [diff], { path: target.display, edits: edits.length });
    if (refused) return { output: refused };
    const snap = await before(ctx, target.abs);
    await writeText(target.abs, text, cur.bom);
    await remember(ctx, snap, { op: "write", path: target.abs }, target.abs);
    const extra =
      L(lang, `, ${replaced} penggantian`, `, ${replaced} replacement${replaced === 1 ? "" : "s"}`) +
      (fuzzy ? L(lang, `, ${fuzzy} cocok dengan toleransi spasi`, `, ${fuzzy} matched ignoring whitespace`) : "");
    return { output: summary(lang, cur.exists ? L(lang, "Mengedit", "Edited") : L(lang, "Membuat", "Created"), diff, extra), diffs: [diff] };
  } catch (e) {
    return fail(ctx, e);
  }
}

export async function deleteFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  try {
    const target = await resolveTarget(rootOf(ctx), String(args.path ?? ""), lang);
    if (target.inside && target.display === ".") throw new EditError(L(lang, "Folder workspace tidak boleh dihapus.", "The workspace folder cannot be deleted."));
    let st;
    try {
      st = await lstat(target.abs);
    } catch {
      return { output: L(lang, `File tidak ditemukan: ${target.display}`, `File not found: ${target.display}`) };
    }
    let diff: FileDiff;
    if (st.isDirectory()) {
      if ((await readdir(target.abs)).length) {
        throw new EditError(L(lang, `Folder ${target.display} tidak kosong. delete_file hanya menghapus file atau folder kosong.`, `Folder ${target.display} is not empty. delete_file only deletes files or empty folders.`));
      }
      diff = { path: target.display, absPath: target.abs, kind: "delete", added: 0, removed: 0, hunks: [] };
    } else {
      const cur = st.isSymbolicLink() ? null : await readText(target.abs, lang, true);
      diff = makeDiff(target, "delete", cur && !cur.binary ? cur.text : "", "");
    }
    const refused = await authorize(ctx, "delete_file", [target], [diff], { path: target.display });
    if (refused) return { output: refused };
    const snap = await before(ctx, target.abs);
    if (st.isDirectory()) await rmdir(target.abs);
    else await unlink(target.abs);
    await remember(ctx, snap, { op: "delete", path: target.abs });
    return { output: L(lang, `Menghapus ${target.display} (−${diff.removed} baris)`, `Deleted ${target.display} (−${diff.removed} lines)`), diffs: [diff] };
  } catch (e) {
    return fail(ctx, e);
  }
}

export async function moveFileTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  try {
    const root = rootOf(ctx);
    const from = await resolveTarget(root, String(args.from ?? args.path ?? args.source ?? ""), lang);
    const to = await resolveTarget(root, String(args.to ?? args.new_path ?? args.destination ?? ""), lang);
    if (from.abs === to.abs) throw new EditError(L(lang, "Path asal dan tujuan sama.", "Source and destination are the same."));
    if (from.inside && from.display === ".") throw new EditError(L(lang, "Folder workspace tidak boleh dipindah.", "The workspace folder cannot be moved."));
    try {
      await lstat(from.abs);
    } catch {
      return { output: L(lang, `File tidak ditemukan: ${from.display}`, `File not found: ${from.display}`) };
    }
    let replacedText: string | null = null;
    try {
      const st = await lstat(to.abs);
      if (args.overwrite !== true) {
        throw new EditError(L(lang, `Tujuan sudah ada: ${to.display}. Set overwrite: true untuk menimpanya.`, `The destination already exists: ${to.display}. Set overwrite: true to replace it.`));
      }
      if (st.isDirectory()) throw new EditError(L(lang, `Tujuan adalah folder yang sudah ada: ${to.display}`, `The destination is an existing folder: ${to.display}`));
      const cur = await readText(to.abs, lang, true);
      replacedText = cur.binary ? "" : cur.text;
    } catch (e) {
      if (e instanceof EditError) throw e;
    }
    const diff: FileDiff =
      replacedText === null
        ? { path: from.display, absPath: from.abs, kind: "move", newPath: to.display, newAbsPath: to.abs, added: 0, removed: 0, hunks: [] }
        : { ...lightDiff(makeDiff(to, "move", replacedText, "")), path: from.display, absPath: from.abs, newPath: to.display, newAbsPath: to.abs };
    const refused = await authorize(ctx, "move_file", [from, to], [diff], { from: from.display, to: to.display });
    if (refused) return { output: refused };
    const snap = await before(ctx, to.abs);
    await mkdir(path.dirname(to.abs), { recursive: true });
    try {
      await rename(from.abs, to.abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      await cp(from.abs, to.abs, { recursive: true, force: true });
      await rm(from.abs, { recursive: true, force: true });
    }
    await remember(ctx, snap, { op: "move", path: from.abs, toPath: to.abs }, to.abs);
    return { output: L(lang, `Memindahkan ${from.display} → ${to.display}`, `Moved ${from.display} → ${to.display}`), diffs: [diff] };
  } catch (e) {
    return fail(ctx, e);
  }
}
