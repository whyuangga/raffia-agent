/**
 * Checkpoints: undo the file changes the edit tools made from a chat turn onwards ("Restore" in chat).
 *
 * - Right before write_file / edit_file / delete_file / move_file change something, the old state is copied
 *   (file bytes, a symlink target, an empty folder, or "did not exist"), and after the change the new file's hash
 *   is noted. Rows live in the `checkpoints` table, keyed by the turn's user message.
 * - Restoring undoes those operations newest → oldest, so a file ends up as it was before the turn.
 * - A file that changed after Raffia's last edit (by the user, the shell, another program) is a "conflict":
 *   the preview flags it and restoring overwrites it (the user confirmed).
 * - Shell commands are not recorded: their changes cannot be undone, the preview only counts them.
 * - A restore records its own steps the same way, so it can be undone ("Undo") until the next chat message;
 *   undoing it also brings back the used-up checkpoints and the chat messages it removed.
 * - Forks copy the checkpoints of the turns they copy.
 * - Editing a sent message is a restore that cuts the chat back (files optional) followed by the edited message;
 *   its undo also takes the edited message, its reply and that reply's file changes back out.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readlink, rename, rm, rmdir, cp, symlink, unlink, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { RestoreFile, RestorePreview, RestoreResult, RestoreUndoInfo, UiLang, UndoRestoreResult } from "@raffia/shared";
import { isTurnStart, type CheckpointRow, type MessageRow, type RaffiaStore, type RestoreUndoSet } from "./db.js";
import { config } from "./config.js";
import { errMsg, pick } from "./i18n.js";

/** Largest file copy kept per change (bigger files are changed but cannot be restored) */
export const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024;
/** All file copies together; the oldest turns are dropped beyond this */
export const MAX_CHECKPOINT_BYTES = 512 * 1024 * 1024;

export type SnapshotKind = "absent" | "file" | "symlink" | "dir" | "big";

export interface Snapshot {
  kind: SnapshotKind;
  /** file: bytes; symlink: target; absent: JSON list of parent folders that did not exist either */
  data: Buffer | null;
}

export interface CheckpointOp {
  op: "write" | "delete" | "move";
  path: string;
  toPath?: string;
  /** write/delete: state of `path` before; move: state of the destination before (replaced file or nothing) */
  before: Snapshot;
  /** Hash of the file after the change (write: `path`, move: destination); null for folders / deletions */
  afterHash: string | null;
}

/** Records one operation of the current turn (set by the server on the tool context). */
export type CheckpointRecorder = (op: CheckpointOp) => void;

/** Parent folders of `abs` that do not exist yet (deepest first). */
async function missingParents(abs: string): Promise<string[]> {
  const out: string[] = [];
  let dir = path.dirname(abs);
  for (let i = 0; i < 64; i++) {
    try {
      await lstat(dir);
      break;
    } catch {
      out.push(dir);
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return out;
}

/** The current state of a path, to put it back later. */
export async function snapshot(abs: string): Promise<Snapshot> {
  let st;
  try {
    st = await lstat(abs);
  } catch {
    const parents = await missingParents(abs);
    return { kind: "absent", data: parents.length ? Buffer.from(JSON.stringify(parents)) : null };
  }
  if (st.isSymbolicLink()) return { kind: "symlink", data: Buffer.from(await readlink(abs)) };
  if (st.isDirectory()) return { kind: "dir", data: null };
  if (st.size > MAX_SNAPSHOT_BYTES) return { kind: "big", data: null };
  return { kind: "file", data: await readFile(abs) };
}

/** sha256 of a file (size-only signature for very large files), null when it is missing or not a file. */
export async function fileHash(abs: string): Promise<string | null> {
  try {
    const st = await lstat(abs);
    if (!st.isFile()) return st.isSymbolicLink() ? `link:${await readlink(abs)}` : null;
    if (st.size > MAX_SNAPSHOT_BYTES) return `big:${st.size}`;
    return createHash("sha256").update(await readFile(abs)).digest("hex");
  } catch {
    return null;
  }
}

async function exists(abs: string): Promise<boolean> {
  try {
    await lstat(abs);
    return true;
  } catch {
    return false;
  }
}

const toSlash = (p: string) => p.split(path.sep).join("/");

function display(abs: string, root: string): string {
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? toSlash(rel) : abs;
}

function rootOf(store: RaffiaStore, convId: string): string {
  return path.resolve(store.getConversation(convId)?.workspaceDir || config.workspaceDir);
}

/** The user message rows that start a turn (turn index = position; steering messages are part of their turn). */
function userTurns(store: RaffiaStore, convId: string) {
  return store.getMessageRows(convId).filter(isTurnStart);
}

/** Turns of a conversation whose edit tools changed files. */
export function checkpointTurns(store: RaffiaStore, convId: string) {
  const index = new Map(userTurns(store, convId).map((r, i) => [r.id, i]));
  return store
    .checkpointTurns(convId)
    .filter((t) => index.has(t.turnId))
    .map((t) => ({ turnId: t.turnId, turnIndex: index.get(t.turnId)!, files: t.files }));
}

/** Turn id of the `turnIndex`-th user message, or undefined. */
export function turnIdAt(store: RaffiaStore, convId: string, turnIndex: number): number | undefined {
  return userTurns(store, convId)[turnIndex]?.id;
}

interface Expect {
  exists: boolean;
  hash?: string | null;
}

/** Marks "this path did not exist right after the operation" in after_hash (restore's own operations). */
const GONE = "-";

/** What undoing `ops` (newest first) will do, file by file (net effect), with conflicts. */
async function previewOps(ops: CheckpointRow[], root: string, lang?: UiLang): Promise<RestoreFile[]> {
  const final = new Map<string, { action: RestoreFile["action"]; from?: string; reason?: string }>();
  // Expected current state of each path = the state right after the newest operation that touched it
  const expect = new Map<string, Expect>();
  const setExpect = (p: string, e: Expect) => {
    if (!expect.has(p)) expect.set(p, e);
  };
  const tooBig = pick(lang, "File terlalu besar untuk dicadangkan (> 25 MB).", "The file was too large to back up (> 25 MB).");

  /** An older change of `p`: when a later move took the file away, it now happens where the file is (`from`) */
  const plan = (p: string, next: { action: RestoreFile["action"]; reason?: string }) => {
    const movedTo = final.get(p)?.from;
    if (!movedTo) final.set(p, next);
    else if (next.action === "delete" || next.action === "skip") final.set(p, { ...next, from: movedTo });
    // restore/recreate + move back = the file returns to `p` with its old content: still a move back
  };
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i];
    if (o.op === "write") {
      setExpect(o.path, o.after_hash === GONE ? { exists: false } : { exists: true, hash: o.after_hash });
      plan(o.path, o.before_kind === "absent" ? { action: "delete" } : o.before_kind === "big" ? { action: "skip", reason: tooBig } : { action: "restore" });
    } else if (o.op === "delete") {
      setExpect(o.path, { exists: false });
      plan(o.path, o.before_kind === "big" ? { action: "skip", reason: tooBig } : { action: "recreate" });
    } else if (o.op === "move" && o.to_path) {
      setExpect(o.path, { exists: false });
      setExpect(o.to_path, { exists: true, ...(o.after_hash ? { hash: o.after_hash } : {}) });
      // Whatever is planned for the destination now happens at the source (it moves back)
      const atDest = final.get(o.to_path);
      final.delete(o.to_path);
      const src = atDest?.from ?? o.to_path; // moved several times: it is at the newest place
      final.set(o.path, atDest?.action === "delete" || atDest?.action === "skip" ? { ...atDest, from: src } : { action: "move-back", from: src });
      if (o.before_kind !== "absent") {
        final.set(o.to_path, o.before_kind === "big" ? { action: "skip", reason: tooBig } : { action: "restore" });
      }
    }
  }

  const files: RestoreFile[] = [];
  for (const [abs, f] of final) {
    const watch = f.from ?? abs;
    let conflict = false;
    for (const p of f.from ? [f.from, abs] : [abs]) {
      const e = expect.get(p);
      if (!e) continue;
      const now = await exists(p);
      if (now !== e.exists) conflict = true;
      else if (now && e.hash) conflict = conflict || (await fileHash(p)) !== e.hash;
    }
    // A file that is to be deleted but is already gone needs nothing
    if (f.action === "delete" && !(await exists(watch))) continue;
    // Bringing back a file that is not there now = recreating it
    const action = f.action === "restore" && !(await exists(abs)) ? "recreate" : f.action;
    const item: RestoreFile = { path: display((f.action === "delete" || f.action === "skip") && f.from ? f.from : abs, root), action, conflict };
    if (f.action === "move-back" && f.from) item.from = display(f.from, root);
    if (f.reason) item.reason = f.reason;
    files.push(item);
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

/** What restoring from `turnId` will do, file by file (net effect), plus conflicts and the shell count. */
export async function previewRestore(store: RaffiaStore, convId: string, turnId: number, lang?: UiLang): Promise<RestorePreview> {
  const files = await previewOps(store.listCheckpoints(convId, turnId, false), rootOf(store, convId), lang);
  const shell = store.getMessageRows(convId).filter((r) => r.id >= turnId && r.role === "assistant" && r.tool_name === "shell").length;
  return { turnId, files, shell };
}

/** Put a snapshot back at `abs`. */
async function putBack(abs: string, snap: { kind: string; data: Buffer | null }, lang?: UiLang): Promise<void> {
  if (snap.kind === "big") {
    throw new Error(pick(lang, "File terlalu besar untuk dicadangkan (> 25 MB).", "The file was too large to back up (> 25 MB)."));
  }
  let cur;
  try {
    cur = await lstat(abs);
  } catch {
    cur = null;
  }
  if (snap.kind === "absent") {
    if (cur) {
      if (cur.isDirectory()) {
        if ((await readdir(abs)).length) throw new Error(pick(lang, "Sekarang berupa folder yang berisi file.", "It is now a folder with files in it."));
        await rmdir(abs);
      } else {
        await unlink(abs);
      }
    }
    // Remove the parent folders the change created, when they are empty again
    let parents: string[] = [];
    try {
      parents = snap.data ? (JSON.parse(snap.data.toString("utf8")) as string[]) : [];
    } catch {
      parents = [];
    }
    for (const dir of parents) {
      try {
        if ((await readdir(dir)).length) break;
        await rmdir(dir);
      } catch {
        break;
      }
    }
    return;
  }
  if (snap.kind === "dir") {
    if (cur && !cur.isDirectory()) await unlink(abs);
    await mkdir(abs, { recursive: true });
    return;
  }
  if (cur?.isDirectory()) throw new Error(pick(lang, "Sekarang berupa folder, bukan file.", "It is now a folder, not a file."));
  await mkdir(path.dirname(abs), { recursive: true });
  if (snap.kind === "symlink") {
    if (cur) await unlink(abs);
    await symlink(snap.data?.toString("utf8") ?? "", abs);
    return;
  }
  // A symlink in the way is replaced (writing would follow it to another file)
  if (cur?.isSymbolicLink()) await unlink(abs);
  await writeFile(abs, snap.data ?? Buffer.alloc(0));
}

async function moveBack(o: CheckpointRow, lang?: UiLang): Promise<void> {
  const to = o.to_path!;
  if (!(await exists(to))) {
    throw new Error(pick(lang, `Tidak ditemukan di tujuan pindah: ${to}`, `Not found at the move destination: ${to}`));
  }
  if (await exists(o.path)) {
    const st = await lstat(o.path);
    if (st.isDirectory()) throw new Error(pick(lang, `Sudah ada folder di lokasi asal: ${o.path}`, `A folder already exists at the original location: ${o.path}`));
  }
  await mkdir(path.dirname(o.path), { recursive: true });
  try {
    await rename(to, o.path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    await cp(to, o.path, { recursive: true, force: true });
    await rm(to, { recursive: true, force: true });
  }
}

/** After-state of a path for a recorded restore step: its hash, or GONE. */
async function afterState(abs: string): Promise<string | null> {
  return (await exists(abs)) ? fileHash(abs) : GONE;
}

/**
 * Undo `ops` newest first. Each step is itself recorded (as write/move operations with the state it replaced),
 * so the whole undo can be undone again.
 */
async function undoOps(ops: CheckpointRow[], lang?: UiLang) {
  const touched = new Set<string>();
  const failedAt = new Map<string, string>();
  const redo: CheckpointOp[] = [];
  const put = async (abs: string, snap: { kind: string; data: Buffer | null }) => {
    const prev = await snapshot(abs);
    await putBack(abs, snap, lang);
    redo.push({ op: "write", path: abs, before: prev, afterHash: await afterState(abs) });
  };
  for (let i = ops.length - 1; i >= 0; i--) {
    const o = ops[i];
    try {
      if (o.op === "write" || o.op === "delete") {
        touched.add(o.path);
        await put(o.path, { kind: o.before_kind, data: o.before });
      } else if (o.op === "move" && o.to_path) {
        touched.add(o.path);
        const prev = await snapshot(o.path);
        await moveBack(o, lang);
        redo.push({ op: "move", path: o.to_path, toPath: o.path, before: prev, afterHash: await fileHash(o.path) });
        if (o.before_kind !== "absent") {
          touched.add(o.to_path);
          await put(o.to_path, { kind: o.before_kind, data: o.before });
        } else {
          await putBack(o.to_path, { kind: "absent", data: o.before }, lang).catch(() => undefined);
        }
      }
    } catch (e) {
      failedAt.set(o.path, errMsg(e, lang));
    }
  }
  return { touched, failedAt, redo };
}

const opRow = (convId: string, turnId: number, op: CheckpointOp): Omit<CheckpointRow, "id" | "created_at"> => ({
  conversation_id: convId,
  turn_id: turnId,
  op: op.op,
  path: op.path,
  to_path: op.toPath ?? null,
  before_kind: op.before.kind,
  before: op.before.data,
  after_hash: op.afterHash,
});

/**
 * Undo every recorded file operation from `turnId` on (newest first) and forget those checkpoints.
 * With `truncate`, the chat is cut back to before that turn too. Everything it did is kept so
 * "Undo" can bring it back until the next chat message.
 */
export async function restoreFrom(
  store: RaffiaStore,
  convId: string,
  turnId: number,
  opts: { truncate?: boolean; lang?: UiLang; /** false: leave the files as they are (only with truncate) */ files?: boolean } = {}
): Promise<RestoreResult> {
  const { lang } = opts;
  const root = rootOf(store, convId);
  const ops = store.listCheckpoints(convId, turnId);
  // Keeping the files only makes sense when the chat is cut back (the used-up checkpoints still come back on undo)
  const keepFiles = opts.files === false && opts.truncate === true;
  const { touched, failedAt, redo } = keepFiles
    ? { touched: new Set<string>(), failedAt: new Map<string, string>(), redo: [] as CheckpointOp[] }
    : await undoOps(ops, lang);
  const failed = [...failedAt].map(([p, error]) => ({ path: display(p, root), error }));

  let prompt: string | undefined;
  let removed: MessageRow[] | null = null;
  if (opts.truncate) {
    const rows = store.getMessageRows(convId);
    const row = rows.find((r) => r.id === turnId);
    if (row?.role === "user") {
      prompt = row.content;
      removed = rows.filter((r) => r.id >= turnId);
    }
  }
  try {
    if (redo.length || removed?.length) {
      store.saveRestoreUndo({ conversation_id: convId, turn_id: turnId, messages: removed, redo: redo.map((op) => opRow(convId, turnId, op)), saved: ops });
    } else {
      store.clearRestoreUndo(convId);
    }
  } catch {
    // the restore still happened; it just cannot be undone
  }
  store.deleteCheckpoints(convId, turnId);
  const truncated = removed ? store.truncateConversation(convId, turnId) > 0 : false;
  return { restored: Math.max(0, touched.size - failedAt.size), failed, truncated, ...(prompt !== undefined ? { prompt } : {}) };
}

/**
 * The file operations undoing a restore takes back, oldest first: the restore's own steps, and after a message
 * edit also the changes the edited message's turn made since (undone first, being newer).
 */
function undoSetOps(store: RaffiaStore, convId: string, set: RestoreUndoSet, withData: boolean): CheckpointRow[] {
  return set.edit_turn ? [...set.redo, ...store.listCheckpoints(convId, set.edit_turn, withData)] : set.redo;
}

/** Whether the last "Restore" of a conversation can be undone, and what undoing it does. */
export async function restoreUndoInfo(store: RaffiaStore, convId: string, lang?: UiLang): Promise<RestoreUndoInfo> {
  const set = store.getRestoreUndo(convId, false);
  if (!set) return { available: false, files: [], chat: false };
  const files = await previewOps(undoSetOps(store, convId, set, false), rootOf(store, convId), lang);
  const prompt = set.messages?.find((m) => m.id === set.turn_id)?.content;
  return {
    available: true,
    files,
    chat: Boolean(set.messages?.length),
    ...(prompt !== undefined ? { prompt } : {}),
    createdAt: set.created_at,
    ...(set.edit_turn ? { edited: true } : {}),
  };
}

/** Undo the last "Restore": files, used-up checkpoints and removed chat messages come back. */
export async function undoRestore(store: RaffiaStore, convId: string, lang?: UiLang): Promise<UndoRestoreResult> {
  const set = store.getRestoreUndo(convId);
  if (!set) {
    throw new Error(pick(lang, "Tidak ada pemulihan yang bisa diurungkan.", "There is no restore to undo."));
  }
  const root = rootOf(store, convId);
  const { touched, failedAt } = await undoOps(undoSetOps(store, convId, set, true), lang);
  if (set.edit_turn) {
    // The edited message and everything after it make way for the old part of the chat
    store.deleteCheckpoints(convId, set.edit_turn);
    store.truncateConversation(convId, set.edit_turn);
  }
  store.reinsertRows(set.messages ?? [], set.saved);
  store.clearRestoreUndo(convId);
  const prompt = set.messages?.find((m) => m.id === set.turn_id)?.content;
  return {
    restored: Math.max(0, touched.size - failedAt.size),
    failed: [...failedAt].map(([p, error]) => ({ path: display(p, root), error })),
    chatRestored: Boolean(set.messages?.length),
    ...(prompt !== undefined ? { prompt } : {}),
  };
}

/** Save one operation (errors never break the tool that made the change). */
export function recordCheckpoint(store: RaffiaStore, convId: string, turnId: number, op: CheckpointOp): void {
  try {
    store.addCheckpoint(opRow(convId, turnId, op));
    if ((op.before.data?.length ?? 0) > 1024 * 1024) store.pruneCheckpoints(MAX_CHECKPOINT_BYTES);
  } catch {
    // the change itself already happened; only its undo point is lost
  }
}
