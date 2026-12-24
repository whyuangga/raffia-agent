import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { parseFileChanges } from "./turn_changes.js";
import { markChecksStale } from "./turn_checks.js";
import { addUsage, type AccessMode, type AltReply, type CallUsage, type ChatMessage, type Conversation, type ConversationUsage, type FileChange, type FileDiff, type Folder, type GoalState, type WorktreeInfo, type PlanProgress, type SharedFileWarning, type SubagentProgress, type ToolActivity, type ToolImage, type ToolOutcome, type TurnCheckItem, type TurnChecks } from "@raffia/shared";

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: string;
  content: string;
  tool_name: string | null;
  tool_args: string | null;
  tool_result: string | null;
  tool_call_id: string | null;
  /** JSON extras of a tool result, e.g. {"diffs":[…]} (file changes of the edit tools) */
  tool_meta?: string | null;
  /** 1 = pinned by the user: always reaches the model, even after a summary / when old messages are left out */
  pinned?: number;
  created_at: number;
}

/** One file operation of an edit tool, kept so "Restore" can undo it (see checkpoints.ts). */
export interface CheckpointRow {
  id: number;
  conversation_id: string;
  /** Row id of the user message of the turn */
  turn_id: number;
  op: "write" | "delete" | "move";
  /** Absolute path (move: the source) */
  path: string;
  /** move: absolute destination */
  to_path: string | null;
  /** State before the change: absent | file | symlink | dir | big (file too large to keep) */
  before_kind: string;
  /** file: the bytes; symlink: the link target (utf8) */
  before: Buffer | null;
  /** sha256 of the file right after the change (null = nothing / a folder) */
  after_hash: string | null;
  created_at: number;
}

/** What one "Restore" changed, kept so it can be undone until the next chat message (see checkpoints.ts). */
export interface RestoreUndoSet {
  conversation_id: string;
  turn_id: number;
  /** Chat rows the restore removed (null = the chat was not cut back) */
  messages: MessageRow[] | null;
  /** The restore's own file operations (same format as checkpoints; undoing them undoes the restore) */
  redo: CheckpointRow[];
  /** The checkpoints the restore used up (they come back) */
  saved: CheckpointRow[];
  /** Message edit: the stored id of the edited message sent in place of the removed turn (undo removes it again) */
  edit_turn: number | null;
  created_at: number;
}

/** Checkpoint columns without the file copy */
const CHECKPOINT_META = "id, conversation_id, turn_id, op, path, to_path, before_kind, after_hash, created_at";

export interface RaffiaStore {
  listFolders(): Folder[];
  createFolder(name: string): Folder;
  renameFolder(id: string, name: string): void;
  /** Pin to / unpin from the top of the list; pinning again keeps the first pin time. Undefined = no such folder */
  pinFolder(id: string, pinned: boolean): Folder | undefined;
  deleteFolder(id: string): void;

  listConversations(folderId?: string | null): Conversation[];
  getConversation(id: string): Conversation | undefined;
  /** `id`: a caller-chosen UUID (ACP session ids); default a new one */
  createConversation(folderId: string | null, title: string, accessMode?: AccessMode | null, workspaceDir?: string | null, id?: string, sshTargetId?: string | null): Conversation;
  updateConversation(
    id: string,
    patch: { title?: string; folderId?: string | null; accessMode?: AccessMode | null; workspaceDir?: string | null; pinned?: boolean; sshTargetId?: string | null; silent?: boolean }
  ): Conversation | undefined;
  deleteConversation(id: string): void;
  /** Adds one model call's tokens to the session's totals (returns the new totals); `by` also counts it on the usage page */
  addConversationUsage(id: string, u: CallUsage, by?: UsageBy): ConversationUsage | undefined;
  /** Counts one model call on the usage page (Settings → Pemakaian) */
  recordUsage(by: UsageBy, u: CallUsage, at?: Date): void;
  /** Usage per day and model from `sinceDay` (YYYY-MM-DD, local time) on */
  usageRows(sinceDay: string): UsageRow[];
  forkConversation(id: string, upToTurn?: number): Conversation | undefined;

  getMessageRows(convId: string): MessageRow[];
  /** Messages containing every word (newest first); tool output only when `tools` (one session's own search) */
  searchMessages(words: string[], opts?: { convId?: string; tools?: boolean; limit?: number }): (MessageRow & { title: string; folder_id: string | null })[];
  getMessageRow(id: number): (MessageRow & { title: string }) | undefined;
  /** Delete the message `fromMessageId` and everything after it (their checkpoints go too). */
  truncateConversation(convId: string, fromMessageId: number): number;

  // Checkpoints (undo the file changes of a turn)
  addCheckpoint(row: Omit<CheckpointRow, "id" | "created_at">): void;
  /** Operations of the turns from `fromTurnId` on, oldest first. */
  listCheckpoints(convId: string, fromTurnId?: number, withData?: boolean): CheckpointRow[];
  deleteCheckpoints(convId: string, fromTurnId: number): void;
  /** Turns that changed files: turn id → number of distinct paths. */
  checkpointTurns(convId: string): { turnId: number; files: number }[];
  /** Drop the oldest checkpoints until the kept file copies use at most `maxBytes`. */
  pruneCheckpoints(maxBytes: number): number;
  /** Keep what a restore did (replaces the conversation's previous one). */
  saveRestoreUndo(set: Omit<RestoreUndoSet, "created_at" | "redo" | "edit_turn"> & { redo: Omit<CheckpointRow, "id" | "created_at">[] }): void;
  /** `withData: false` leaves the file copies out (previews only need the metadata). */
  getRestoreUndo(convId: string, withData?: boolean): RestoreUndoSet | undefined;
  clearRestoreUndo(convId: string): void;
  /** The restore was a message edit: `turnId` is the edited message that replaced the removed turn. */
  markRestoreUndoEdit(convId: string, turnId: number): void;
  /** Forget undo sets older than `maxAgeMs`. */
  pruneRestoreUndo(maxAgeMs: number): number;
  /** Put removed chat rows and checkpoints back with their original ids. */
  reinsertRows(messages: MessageRow[], checkpoints: CheckpointRow[]): void;
  getDisplayMessages(convId: string): ChatMessage[];
  /** What the model gets: the messages after the summary (when the chat was summarized) */
  getAgentMessages(convId: string): ChatMessage[];
  // Summary of older messages (auto-summary near the context limit, see compact.ts)
  getSummary(convId: string): ConversationSummary | undefined;
  /** Messages up to and including `uptoId` are covered by `content` */
  setSummary(convId: string, uptoId: number, content: string): void;
  clearSummary(convId: string): void;
  /** /goal state of a session (null = none) */
  setGoal(id: string, goal: GoalState | null): void;
  /** The session's own git worktree (also becomes its work folder); null = back to the shared folder */
  setWorktree(id: string, worktree: WorktreeInfo | null, restoreDir?: string | null): void;
  /** Pin / unpin one message of a chat (false when it is not in that chat) */
  setMessagePinned(convId: string, messageId: number, pinned: boolean): boolean;
  /** Pinned messages the model no longer sees word for word (before the summary) */
  pinnedBeforeSummary(convId: string): MessageRow[];
  addMessage(
    convId: string,
    role: string,
    content: string,
    toolName?: string | null,
    toolArgs?: string | null,
    toolResult?: string | null,
    toolCallId?: string | null,
    toolMeta?: string | null
  ): number;
  /** Adds fields to a message's `tool_meta` JSON (e.g. the result files of a reply) */
  mergeMessageMeta(id: number, patch: Record<string, unknown>): void;
  // Settings → Models
  listProviderRows(): ProviderRow[];
  getProviderRow(id: string): ProviderRow | undefined;
  /** A secret typed in chat (API key) replaced by its masked hint in the session's messages and title */
  maskInConversation(convId: string, find: string, hint: string): void;
  insertProviderRow(
    row: Omit<ProviderRow, "created_at" | "status" | "status_message" | "checked_at" | "extra_keys" | "key_mode" | "key_label"> &
      Partial<Pick<ProviderRow, "extra_keys" | "key_mode" | "key_label">>
  ): ProviderRow;
  updateProviderRow(id: string, patch: Partial<Omit<ProviderRow, "id" | "created_at">>): ProviderRow | undefined;
  deleteProviderRow(id: string): void;

  // Settings → Plugins
  listPluginRows(): PluginRow[];
  getPluginRow(name: string): PluginRow | undefined;
  upsertPluginRow(row: PluginRow): void;
  deletePluginRow(name: string): void;

  // Settings → built-in tools (JSON values by key)
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;

  // Backup & restore (backup.ts)
  /** Every row of the tables a backup covers, as stored. */
  dumpTables(): Record<BackupTable, BackupRow[]>;
  /** Row counts of those tables. */
  countRows(): Record<BackupTable, number>;
  /**
   * Replace the contents of the backup tables in one transaction (all or nothing).
   * Columns this database doesn't know are dropped, missing ones take their default.
   * Settings listed in `keepSettings` are left as they are.
   */
  replaceTables(tables: Partial<Record<BackupTable, BackupRow[]>>, keepSettings?: string[]): void;

  close(): void;
}

export interface ConversationSummary {
  content: string;
  /** Last message id the summary covers */
  uptoId: number;
}

/** Tables in a backup, in insert order (parents before children). */
export const BACKUP_TABLES = ["folders", "conversations", "messages", "providers", "plugins", "settings"] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];
export type BackupRow = Record<string, unknown>;

/** SQLite only binds numbers, strings, bigints, buffers and null. */
function bindable(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || typeof v === "bigint" || Buffer.isBuffer(v)) return v;
  return JSON.stringify(v);
}

export interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  api_key: string;
  models: string; // JSON array
  /** Extra API keys used on the same models (JSON array of { id, label, key }) */
  extra_keys: string;
  /** How the keys are used: "order" (next key only when one is limited/refused) or "round" (taking turns) */
  key_mode: string;
  /** Name shown for the main key ("" = Key 1) */
  key_label: string;
  enabled: number;
  status: string;
  status_message: string | null;
  checked_at: number | null;
  created_at: number;
}

export interface PluginRow {
  name: string;
  version: string;
  enabled: number;
  config: string; // JSON object
  installed_at: number;
  /** "npm" | "github" | "local" */
  source: string;
  /** Original install spec (npm spec, GitHub spec, or absolute local path) */
  spec: string | null;
  /** GitHub: checked-out commit SHA */
  ref: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createRaffiaDb(dbPath: string = config.dbPath): RaffiaStore {
  const db = new Database(dbPath);
  if (dbPath !== ":memory:") {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      folder_id TEXT,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      tool_name TEXT,
      tool_args TEXT,
      tool_result TEXT,
      tool_call_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
    CREATE TABLE IF NOT EXISTS checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      turn_id INTEGER NOT NULL,
      op TEXT NOT NULL,
      path TEXT NOT NULL,
      to_path TEXT,
      before_kind TEXT NOT NULL,
      before BLOB,
      after_hash TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (turn_id) REFERENCES messages(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_checkpoints_conv ON checkpoints(conversation_id, turn_id);
    CREATE TABLE IF NOT EXISTS restore_undo (
      conversation_id TEXT PRIMARY KEY,
      turn_id INTEGER NOT NULL,
      messages TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS restore_undo_ops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      orig_id INTEGER,
      turn_id INTEGER NOT NULL,
      op TEXT NOT NULL,
      path TEXT NOT NULL,
      to_path TEXT,
      before_kind TEXT NOT NULL,
      before BLOB,
      after_hash TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES restore_undo(conversation_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'custom',
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL DEFAULT '',
      models TEXT NOT NULL DEFAULT '[]',
      extra_keys TEXT NOT NULL DEFAULT '[]',
      key_mode TEXT NOT NULL DEFAULT 'order',
      key_label TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'unknown',
      status_message TEXT,
      checked_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plugins (
      name TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      config TEXT NOT NULL DEFAULT '{}',
      installed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage_daily (
      day TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL,
      input INTEGER NOT NULL DEFAULT 0,
      output INTEGER NOT NULL DEFAULT 0,
      cached INTEGER NOT NULL DEFAULT 0,
      cache_base INTEGER NOT NULL DEFAULT 0,
      calls INTEGER NOT NULL DEFAULT 0,
      estimated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, provider, model)
    );
  `);

  // Migrations for databases created before plugin sources existed.
  const pluginCols = new Set(
    (db.prepare("PRAGMA table_info(plugins)").all() as { name: string }[]).map((c) => c.name)
  );
  if (!pluginCols.has("source")) db.exec("ALTER TABLE plugins ADD COLUMN source TEXT NOT NULL DEFAULT 'npm'");
  if (!pluginCols.has("spec")) db.exec("ALTER TABLE plugins ADD COLUMN spec TEXT");
  if (!pluginCols.has("ref")) db.exec("ALTER TABLE plugins ADD COLUMN ref TEXT");
  const convCols = new Set(
    (db.prepare("PRAGMA table_info(conversations)").all() as { name: string }[]).map((c) => c.name)
  );
  if (!convCols.has("access_mode")) db.exec("ALTER TABLE conversations ADD COLUMN access_mode TEXT");
  if (!convCols.has("workspace_dir")) db.exec("ALTER TABLE conversations ADD COLUMN workspace_dir TEXT");
  if (!convCols.has("summary")) db.exec("ALTER TABLE conversations ADD COLUMN summary TEXT");
  if (!convCols.has("summary_upto")) db.exec("ALTER TABLE conversations ADD COLUMN summary_upto INTEGER");
  if (!convCols.has("usage")) db.exec("ALTER TABLE conversations ADD COLUMN usage TEXT");
  if (!convCols.has("pinned_at")) db.exec("ALTER TABLE conversations ADD COLUMN pinned_at INTEGER");
  const folderCols = new Set((db.prepare("PRAGMA table_info(folders)").all() as { name: string }[]).map((c) => c.name));
  if (!folderCols.has("pinned_at")) db.exec("ALTER TABLE folders ADD COLUMN pinned_at INTEGER");
  const msgCols = new Set((db.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name));
  if (!msgCols.has("tool_meta")) db.exec("ALTER TABLE messages ADD COLUMN tool_meta TEXT");
  if (!msgCols.has("pinned")) db.exec("ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
  const provCols = new Set((db.prepare("PRAGMA table_info(providers)").all() as { name: string }[]).map((c) => c.name));
  if (!provCols.has("extra_keys")) db.exec("ALTER TABLE providers ADD COLUMN extra_keys TEXT NOT NULL DEFAULT '[]'");
  if (!provCols.has("key_mode")) db.exec("ALTER TABLE providers ADD COLUMN key_mode TEXT NOT NULL DEFAULT 'order'");
  if (!provCols.has("key_label")) db.exec("ALTER TABLE providers ADD COLUMN key_label TEXT NOT NULL DEFAULT ''");
  if (!convCols.has("worktree")) db.exec("ALTER TABLE conversations ADD COLUMN worktree TEXT");
  if (!convCols.has("goal")) db.exec("ALTER TABLE conversations ADD COLUMN goal TEXT");
  if (!convCols.has("ssh_target_id")) db.exec("ALTER TABLE conversations ADD COLUMN ssh_target_id TEXT");
  if (!convCols.has("silent")) db.exec("ALTER TABLE conversations ADD COLUMN silent INTEGER NOT NULL DEFAULT 0");
  const undoCols = new Set((db.prepare("PRAGMA table_info(restore_undo)").all() as { name: string }[]).map((c) => c.name));
  if (!undoCols.has("edit_turn")) db.exec("ALTER TABLE restore_undo ADD COLUMN edit_turn INTEGER");

  const CONV_COLS =
    "id, folder_id AS folderId, title, created_at AS createdAt, updated_at AS updatedAt, access_mode AS accessMode, workspace_dir AS workspaceDir, usage AS usageJson, pinned_at AS pinnedAt, goal AS goalJson, worktree AS worktreeJson, ssh_target_id AS sshTargetId, silent";
  type ConvRow = Omit<Conversation, "usage" | "pinnedAt" | "goal" | "worktree" | "sshTargetId" | "silent"> & {
    usageJson: string | null;
    pinnedAt: number | null;
    goalJson: string | null;
    worktreeJson: string | null;
    sshTargetId: string | null;
    silent: number | null;
  };
  const parseJson = <T>(raw: string | null): T | undefined => {
    if (!raw) return undefined;
    try {
      const v = JSON.parse(raw) as T;
      return v && typeof v === "object" ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const toFolder = ({ pinnedAt, ...f }: Folder & { pinnedAt: number | null }): Folder => (pinnedAt ? { ...f, pinnedAt } : f);
  const toConversation = ({ usageJson, pinnedAt, goalJson, worktreeJson, sshTargetId, silent, ...c }: ConvRow): Conversation => {
    const usage = parseConversationUsage(usageJson);
    const goal = parseJson<GoalState>(goalJson);
    const worktree = parseJson<WorktreeInfo>(worktreeJson);
    return {
      ...c,
      ...(usage ? { usage } : {}),
      ...(pinnedAt ? { pinnedAt } : {}),
      ...(goal ? { goal } : {}),
      ...(worktree ? { worktree } : {}),
      ...(sshTargetId ? { sshTargetId } : {}),
      ...(silent ? { silent: true } : {}),
    };
  };

  return {
    listFolders(): Folder[] {
      return (
        db
          .prepare("SELECT id, name, created_at AS createdAt, pinned_at AS pinnedAt FROM folders ORDER BY created_at ASC")
          .all() as (Folder & { pinnedAt: number | null })[]
      ).map(toFolder);
    },

    createFolder(name: string): Folder {
      const id = randomUUID();
      const now = Date.now();
      db.prepare("INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)").run(id, name, now);
      return { id, name, createdAt: now };
    },

    renameFolder(id: string, name: string): void {
      db.prepare("UPDATE folders SET name = ? WHERE id = ?").run(name, id);
    },

    pinFolder(id: string, pinned: boolean): Folder | undefined {
      const row = db.prepare("SELECT id, name, created_at AS createdAt, pinned_at AS pinnedAt FROM folders WHERE id = ?").get(id) as
        | (Folder & { pinnedAt: number | null })
        | undefined;
      if (!row) return undefined;
      const next = pinned ? row.pinnedAt ?? Date.now() : null;
      db.prepare("UPDATE folders SET pinned_at = ? WHERE id = ?").run(next, id);
      return toFolder({ ...row, pinnedAt: next });
    },

    deleteFolder(id: string): void {
      db.prepare("DELETE FROM folders WHERE id = ?").run(id);
    },

    listConversations(folderId?: string | null): Conversation[] {
      if (folderId) {
        return (db
          .prepare(
            `SELECT ${CONV_COLS}
             FROM conversations WHERE folder_id = ? ORDER BY updated_at DESC`
          )
          .all(folderId) as ConvRow[]).map(toConversation);
      }
      return (
        db
          .prepare(
            `SELECT ${CONV_COLS}
           FROM conversations ORDER BY updated_at DESC`
          )
          .all() as ConvRow[]
      ).map(toConversation);
    },

    getConversation(id: string): Conversation | undefined {
      const row = db
        .prepare(
          `SELECT ${CONV_COLS}
           FROM conversations WHERE id = ?`
        )
        .get(id) as ConvRow | undefined;
      return row ? toConversation(row) : undefined;
    },

    addConversationUsage(id: string, u: CallUsage, by?: UsageBy): ConversationUsage | undefined {
      if (by) this.recordUsage(by, u);
      const row = db.prepare("SELECT usage FROM conversations WHERE id = ?").get(id) as { usage: string | null } | undefined;
      if (!row) return undefined;
      const next = addUsage(parseConversationUsage(row.usage), u);
      db.prepare("UPDATE conversations SET usage = ? WHERE id = ?").run(JSON.stringify(next), id);
      return next;
    },

    recordUsage(by: UsageBy, u: CallUsage, at: Date = new Date()): void {
      const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.round(x) : 0);
      const model = (by.model || "").trim().slice(0, 200);
      if (!model) return;
      const known = typeof u.cached === "number";
      db.prepare(
        `INSERT INTO usage_daily (day, provider, model, input, output, cached, cache_base, calls, estimated) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(day, provider, model) DO UPDATE SET input = input + excluded.input, output = output + excluded.output,
           cached = cached + excluded.cached, cache_base = cache_base + excluded.cache_base, calls = calls + 1,
           estimated = MAX(estimated, excluded.estimated)`
      ).run(
        localDay(at),
        (by.providerId || "").trim().slice(0, 100),
        model,
        n(u.input),
        n(u.output),
        known ? Math.min(n(u.cached), n(u.input)) : 0,
        known ? n(u.input) : 0,
        u.estimated ? 1 : 0
      );
    },

    usageRows(sinceDay: string): UsageRow[] {
      const rows = db
        .prepare("SELECT day, provider, model, input, output, cached, cache_base, calls, estimated FROM usage_daily WHERE day >= ? ORDER BY day")
        .all(sinceDay) as { day: string; provider: string; model: string; input: number; output: number; cached: number; cache_base: number; calls: number; estimated: number }[];
      return rows.map((r) => ({
        day: r.day,
        providerId: r.provider,
        model: r.model,
        input: r.input,
        output: r.output,
        cached: r.cached,
        cacheBase: r.cache_base,
        calls: r.calls,
        ...(r.estimated ? { estimated: true } : {}),
      }));
    },

    createConversation(
      folderId: string | null,
      title: string,
      accessMode: AccessMode | null = null,
      workspaceDir: string | null = null,
      wantedId?: string,
      sshTargetId: string | null = null
    ): Conversation {
      const id = wantedId && UUID_RE.test(wantedId) ? wantedId.toLowerCase() : randomUUID();
      const now = Date.now();
      db.prepare(
        "INSERT INTO conversations (id, folder_id, title, created_at, updated_at, access_mode, workspace_dir, ssh_target_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(id, folderId ?? null, title, now, now, accessMode, workspaceDir || null, sshTargetId || null);
      return {
        id,
        folderId: folderId ?? null,
        title,
        createdAt: now,
        updatedAt: now,
        accessMode,
        workspaceDir: workspaceDir || null,
        ...(sshTargetId ? { sshTargetId } : {}),
      };
    },

    updateConversation(
      id: string,
      patch: { title?: string; folderId?: string | null; accessMode?: AccessMode | null; workspaceDir?: string | null; pinned?: boolean; sshTargetId?: string | null; silent?: boolean }
    ): Conversation | undefined {
      const existing = this.getConversation(id);
      if (!existing) return undefined;
      const nextTitle = patch.title !== undefined ? patch.title : existing.title;
      const nextFolder = patch.folderId !== undefined ? patch.folderId : existing.folderId;
      const nextMode = patch.accessMode !== undefined ? patch.accessMode : existing.accessMode ?? null;
      const nextDir = patch.workspaceDir !== undefined ? patch.workspaceDir || null : existing.workspaceDir ?? null;
      const nextSsh = patch.sshTargetId !== undefined ? patch.sshTargetId || null : existing.sshTargetId ?? null;
      const nextSilent = patch.silent !== undefined ? patch.silent : Boolean(existing.silent);
      // Pinning again keeps the original pin time (the order of pinned sessions stays put)
      const nextPin =
        patch.pinned === undefined ? existing.pinnedAt ?? null : patch.pinned ? existing.pinnedAt ?? Date.now() : null;
      // Renaming, moving to another workspace or pinning keeps the session's time (its place in the list and its
      // time group), so an undo puts it back exactly; only changes that come with chatting count as an update
      const tidyOnly = Object.entries(patch).every(
        ([k, v]) => k === "title" || k === "folderId" || k === "pinned" || k === "sshTargetId" || k === "silent" || v === undefined
      );
      const now = tidyOnly ? existing.updatedAt : Date.now();
      db.prepare(
        "UPDATE conversations SET title = ?, folder_id = ?, access_mode = ?, workspace_dir = ?, pinned_at = ?, ssh_target_id = ?, silent = ?, updated_at = ? WHERE id = ?"
      ).run(nextTitle, nextFolder ?? null, nextMode, nextDir, nextPin, nextSsh, nextSilent ? 1 : 0, now, id);
      const { pinnedAt: _old, sshTargetId: _oldSsh, silent: _oldSilent, ...rest } = existing;
      return {
        ...rest,
        title: nextTitle,
        folderId: nextFolder ?? null,
        accessMode: nextMode,
        workspaceDir: nextDir,
        updatedAt: now,
        ...(nextPin ? { pinnedAt: nextPin } : {}),
        ...(nextSsh ? { sshTargetId: nextSsh } : {}),
        ...(nextSilent ? { silent: true } : {}),
      };
    },

    setGoal(id: string, goal: GoalState | null): void {
      db.prepare("UPDATE conversations SET goal = ? WHERE id = ?").run(goal ? JSON.stringify(goal) : null, id);
    },

    setWorktree(id: string, worktree: WorktreeInfo | null, restoreDir: string | null = null): void {
      db.prepare("UPDATE conversations SET worktree = ?, workspace_dir = ? WHERE id = ?").run(
        worktree ? JSON.stringify(worktree) : null,
        worktree ? worktree.path : restoreDir,
        id
      );
    },

    deleteConversation(id: string): void {
      db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    },

    // Copy a conversation (optionally only the first `upToTurn + 1` user turns) into a new session
    forkConversation(id: string, upToTurn?: number): Conversation | undefined {
      const source = this.getConversation(id);
      if (!source) return undefined;
      const rows = this.getMessageRows(id);
      const copy: MessageRow[] = [];
      let userSeen = 0;
      for (const r of rows) {
        if (isTurnStart(r)) {
          if (upToTurn !== undefined && userSeen > upToTurn) break;
          userSeen += 1;
        }
        copy.push(r);
      }
      // A separate worktree belongs only to the source session: the fork goes back to the original folder
      const forkDir = source.worktree ? (source.worktree.prevDir ?? null) : (source.workspaceDir ?? null);
      const forked = this.createConversation(source.folderId, `${source.title} (fork)`, source.accessMode ?? null, forkDir);
      const insert = db.prepare(
        `INSERT INTO messages
          (conversation_id, role, content, tool_name, tool_args, tool_result, tool_call_id, tool_meta, pinned, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      // Undo points of the copied turns come along (re-keyed to the copied user messages)
      const copyCk = db.prepare(
        `INSERT INTO checkpoints (conversation_id, turn_id, op, path, to_path, before_kind, before, after_hash, created_at)
         SELECT ?, ?, op, path, to_path, before_kind, before, after_hash, created_at
         FROM checkpoints WHERE conversation_id = ? AND turn_id = ? ORDER BY id ASC`
      );
      // A summary of copied messages comes along (re-keyed to the copied rows)
      const summary = this.getSummary(id);
      const tx = db.transaction((items: MessageRow[]) => {
        let summaryUpto = 0;
        for (const r of items) {
          const res = insert.run(
            forked.id,
            r.role,
            r.content,
            r.tool_name,
            r.tool_args,
            r.tool_result,
            r.tool_call_id,
            r.tool_meta ?? null,
            r.pinned ? 1 : 0,
            r.created_at
          );
          if (r.role === "user") copyCk.run(forked.id, Number(res.lastInsertRowid), id, r.id);
          if (summary && r.id <= summary.uptoId) summaryUpto = Number(res.lastInsertRowid);
        }
        // Only when the fork goes past the summarized part (otherwise it simply has the full messages)
        if (summary && summaryUpto && items.some((r) => r.id > summary.uptoId)) this.setSummary(forked.id, summaryUpto, summary.content);
      });
      tx(copy);
      return forked;
    },

    searchMessages(words: string[], opts: { convId?: string; tools?: boolean; limit?: number } = {}) {
      const ws = words.map((w) => w.trim()).filter(Boolean).slice(0, 8);
      if (!ws.length) return [];
      const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const field = opts.tools ? "(m.content || ' ' || coalesce(m.tool_result, '') || ' ' || coalesce(m.tool_args, ''))" : "m.content";
      const where = ws.map(() => `${field} LIKE ? ESCAPE '\\'`).join(" AND ");
      const roles = opts.tools ? "" : " AND m.role IN ('user', 'assistant') AND m.content != ''";
      const conv = opts.convId ? " AND m.conversation_id = ?" : "";
      const limit = Math.max(1, Math.min(200, opts.limit ?? 30));
      return db
        .prepare(
          `SELECT m.*, c.title AS title, c.folder_id AS folder_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE ${where}${roles}${conv} ORDER BY m.id DESC LIMIT ${limit}`
        )
        .all(...ws.map(like), ...(opts.convId ? [opts.convId] : [])) as (MessageRow & { title: string; folder_id: string | null })[];
    },

    getMessageRow(id: number) {
      return db.prepare("SELECT m.*, c.title AS title FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?").get(id) as
        | (MessageRow & { title: string })
        | undefined;
    },

    getMessageRows(convId: string): MessageRow[] {
      return db
        .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC")
        .all(convId) as MessageRow[];
    },

    truncateConversation(convId: string, fromMessageId: number): number {
      // A summary that covers removed messages no longer matches the chat
      const s = this.getSummary(convId);
      if (s && s.uptoId >= fromMessageId) this.clearSummary(convId);
      const r = db.prepare("DELETE FROM messages WHERE conversation_id = ? AND id >= ?").run(convId, fromMessageId);
      db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(Date.now(), convId);
      return r.changes;
    },

    addCheckpoint(row): void {
      db.prepare(
        `INSERT INTO checkpoints (conversation_id, turn_id, op, path, to_path, before_kind, before, after_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(row.conversation_id, row.turn_id, row.op, row.path, row.to_path, row.before_kind, row.before, row.after_hash, Date.now());
    },

    listCheckpoints(convId: string, fromTurnId = 0, withData = true): CheckpointRow[] {
      const cols = withData ? "*" : `${CHECKPOINT_META}, NULL AS before`;
      return db
        .prepare(`SELECT ${cols} FROM checkpoints WHERE conversation_id = ? AND turn_id >= ? ORDER BY id ASC`)
        .all(convId, fromTurnId) as CheckpointRow[];
    },

    deleteCheckpoints(convId: string, fromTurnId: number): void {
      db.prepare("DELETE FROM checkpoints WHERE conversation_id = ? AND turn_id >= ?").run(convId, fromTurnId);
    },

    checkpointTurns(convId: string): { turnId: number; files: number }[] {
      const rows = db
        .prepare("SELECT turn_id, path, to_path FROM checkpoints WHERE conversation_id = ? ORDER BY turn_id ASC, id ASC")
        .all(convId) as { turn_id: number; path: string; to_path: string | null }[];
      const turns = new Map<number, Set<string>>();
      for (const r of rows) {
        const set = turns.get(r.turn_id) ?? new Set<string>();
        set.add(r.path);
        if (r.to_path) set.add(r.to_path);
        turns.set(r.turn_id, set);
      }
      return [...turns].map(([turnId, set]) => ({ turnId, files: set.size }));
    },

    pruneCheckpoints(maxBytes: number): number {
      const total = (db.prepare("SELECT COALESCE(SUM(LENGTH(before)), 0) AS n FROM checkpoints").get() as { n: number }).n;
      if (total <= maxBytes) return 0;
      // Whole turns go, oldest first (half an undo is worse than none)
      const turns = db
        .prepare("SELECT conversation_id, turn_id, SUM(COALESCE(LENGTH(before), 0)) AS n FROM checkpoints GROUP BY conversation_id, turn_id ORDER BY MIN(id) ASC")
        .all() as { conversation_id: string; turn_id: number; n: number }[];
      let left = total;
      let removed = 0;
      const del = db.prepare("DELETE FROM checkpoints WHERE conversation_id = ? AND turn_id = ?");
      for (const t of turns) {
        if (left <= maxBytes) break;
        removed += del.run(t.conversation_id, t.turn_id).changes;
        left -= t.n;
      }
      return removed;
    },

    saveRestoreUndo(set): void {
      const now = Date.now();
      const ins = db.prepare(
        `INSERT INTO restore_undo_ops (conversation_id, kind, orig_id, turn_id, op, path, to_path, before_kind, before, after_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      db.transaction(() => {
        db.prepare("DELETE FROM restore_undo WHERE conversation_id = ?").run(set.conversation_id);
        db.prepare("INSERT INTO restore_undo (conversation_id, turn_id, messages, created_at) VALUES (?, ?, ?, ?)").run(
          set.conversation_id,
          set.turn_id,
          set.messages ? JSON.stringify(set.messages) : null,
          now
        );
        for (const r of set.redo) {
          ins.run(set.conversation_id, "redo", null, r.turn_id, r.op, r.path, r.to_path, r.before_kind, r.before, r.after_hash, now);
        }
        for (const r of set.saved) {
          ins.run(set.conversation_id, "saved", r.id, r.turn_id, r.op, r.path, r.to_path, r.before_kind, r.before, r.after_hash, r.created_at);
        }
      })();
    },

    getRestoreUndo(convId: string, withData = true): RestoreUndoSet | undefined {
      const head = db.prepare("SELECT * FROM restore_undo WHERE conversation_id = ?").get(convId) as
        | { conversation_id: string; turn_id: number; messages: string | null; edit_turn: number | null; created_at: number }
        | undefined;
      if (!head) return undefined;
      const cols = withData ? "*" : `${CHECKPOINT_META}, kind, orig_id, NULL AS before`;
      const rows = db.prepare(`SELECT ${cols} FROM restore_undo_ops WHERE conversation_id = ? ORDER BY id ASC`).all(convId) as (CheckpointRow & {
        kind: string;
        orig_id: number | null;
      })[];
      const strip = ({ kind: _k, orig_id, ...r }: CheckpointRow & { kind: string; orig_id: number | null }, useOrig: boolean): CheckpointRow =>
        useOrig && orig_id ? { ...r, id: orig_id } : r;
      let messages: MessageRow[] | null = null;
      try {
        messages = head.messages ? (JSON.parse(head.messages) as MessageRow[]) : null;
      } catch {
        messages = null;
      }
      return {
        conversation_id: head.conversation_id,
        turn_id: head.turn_id,
        messages,
        redo: rows.filter((r) => r.kind === "redo").map((r) => strip(r, false)),
        saved: rows.filter((r) => r.kind === "saved").map((r) => strip(r, true)),
        edit_turn: head.edit_turn ?? null,
        created_at: head.created_at,
      };
    },

    clearRestoreUndo(convId: string): void {
      db.prepare("DELETE FROM restore_undo WHERE conversation_id = ?").run(convId);
    },

    markRestoreUndoEdit(convId: string, turnId: number): void {
      db.prepare("UPDATE restore_undo SET edit_turn = ? WHERE conversation_id = ?").run(turnId, convId);
    },

    pruneRestoreUndo(maxAgeMs: number): number {
      return db.prepare("DELETE FROM restore_undo WHERE created_at < ?").run(Date.now() - maxAgeMs).changes;
    },

    reinsertRows(messages: MessageRow[], checkpoints: CheckpointRow[]): void {
      const msg = db.prepare(
        `INSERT OR IGNORE INTO messages
          (id, conversation_id, role, content, tool_name, tool_args, tool_result, tool_call_id, tool_meta, pinned, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const ck = db.prepare(
        `INSERT OR IGNORE INTO checkpoints (id, conversation_id, turn_id, op, path, to_path, before_kind, before, after_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const hasMsg = db.prepare("SELECT 1 FROM messages WHERE id = ?");
      db.transaction(() => {
        for (const m of messages) {
          msg.run(m.id, m.conversation_id, m.role, m.content, m.tool_name, m.tool_args, m.tool_result, m.tool_call_id, m.tool_meta ?? null, m.pinned ? 1 : 0, m.created_at);
        }
        for (const c of checkpoints) {
          if (!hasMsg.get(c.turn_id)) continue; // its turn is gone: the undo point means nothing any more
          ck.run(c.id, c.conversation_id, c.turn_id, c.op, c.path, c.to_path, c.before_kind, c.before, c.after_hash, c.created_at);
        }
        if (messages.length) {
          db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(Date.now(), messages[0].conversation_id);
        }
      })();
    },

    // Message history for OpenAI tool-call replay (rows covered by the summary are left out)
    getAgentMessages(convId: string): ChatMessage[] {
      const upto = this.getSummary(convId)?.uptoId ?? 0;
      return this.getMessageRows(convId)
        .filter((r) => r.id > upto)
        .map(rowToAgentMessage);
    },

    getSummary(convId: string): ConversationSummary | undefined {
      const r = db.prepare("SELECT summary, summary_upto FROM conversations WHERE id = ?").get(convId) as
        | { summary: string | null; summary_upto: number | null }
        | undefined;
      if (!r?.summary || r.summary_upto === null) return undefined;
      return { content: r.summary, uptoId: r.summary_upto };
    },

    setSummary(convId: string, uptoId: number, content: string): void {
      db.prepare("UPDATE conversations SET summary = ?, summary_upto = ? WHERE id = ?").run(content, uptoId, convId);
    },

    setMessagePinned(convId: string, messageId: number, pinned: boolean): boolean {
      return db.prepare("UPDATE messages SET pinned = ? WHERE id = ? AND conversation_id = ?").run(pinned ? 1 : 0, messageId, convId).changes > 0;
    },

    pinnedBeforeSummary(convId: string): MessageRow[] {
      const summary = this.getSummary(convId);
      if (!summary) return [];
      return db
        .prepare("SELECT * FROM messages WHERE conversation_id = ? AND pinned = 1 AND id <= ? ORDER BY id")
        .all(convId, summary.uptoId) as MessageRow[];
    },

    clearSummary(convId: string): void {
      db.prepare("UPDATE conversations SET summary = NULL, summary_upto = NULL WHERE id = ?").run(convId);
    },

    // Compact message list for UI display (collapses intermediate tool steps into activities on the assistant reply)
    getDisplayMessages(convId: string): ChatMessage[] {
      const rows = this.getMessageRows(convId);
      const summary = this.getSummary(convId);
      let marked = !summary;
      // Summarizing failed and older messages were left out: the marker says so
      const droppedAll = !!summary && summary.content.includes(DROP_NOTE_START) && summary.content.includes(DROP_ON_PURPOSE);
      const dropped = {
        ...(summary?.content.includes(DROP_NOTE_START) ? (droppedAll ? { compactDroppedAll: true } : { compactDropped: true }) : {}),
        ...(summary ? { compactCount: rows.filter((r) => r.id <= summary.uptoId).length } : {}),
      };
      const display: ChatMessage[] = [];
      let pendingActivities: ToolActivity[] = [];
      let lastToolStartedAt = 0;

      for (const r of rows) {
        if (r.role === "user" && isSteeredRow(r)) {
          // Steering mid-turn: the steps so far stay on the reply above it, the rest goes below
          if (pendingActivities.length) display.push({ role: "assistant", content: "", activities: [...pendingActivities] });
          pendingActivities = [];
          const first = !marked && r.id > summary!.uptoId;
          if (first) marked = true;
          display.push({ role: "user", content: r.content, steered: true, ...(first ? { compactedBefore: summary!.content.length, ...dropped } : {}) });
        } else if (r.role === "user") {
          pendingActivities = [];
          const first = !marked && r.id > summary!.uptoId;
          if (first) marked = true;
          display.push({
            role: "user",
            content: r.content,
            turnId: r.id,
            ...(r.pinned ? { pinned: true } : {}),
            ...(first ? { compactedBefore: summary!.content.length, ...dropped } : {}),
          });
        } else if (r.role === "assistant" && r.tool_name) {
          let args: Record<string, unknown> = {};
          try {
            args = r.tool_args ? JSON.parse(r.tool_args) : {};
          } catch {
            args = {};
          }
          pendingActivities.push({ name: r.tool_name, args, status: "done" });
          lastToolStartedAt = r.created_at;
          if (r.content.trim()) {
            display.push({ role: "assistant", content: r.content });
          }
        } else if (r.role === "tool") {
          const last = pendingActivities[pendingActivities.length - 1];
          if (last) {
            last.output = r.tool_result ?? "";
            last.status = "done";
            const diffs = metaDiffs(r.tool_meta);
            if (diffs) last.diffs = diffs;
            const outcome = metaOutcome(r.tool_meta);
            if (outcome) last.outcome = outcome;
            const sub = metaSub(r.tool_meta);
            if (sub) last.sub = sub;
            if (lastToolStartedAt) {
              last.durationMs = Math.max(0, r.created_at - lastToolStartedAt);
            }
          }
        } else if (r.role === "assistant") {
          display.push({
            role: "assistant",
            content: r.content,
            activities: pendingActivities.length ? [...pendingActivities] : undefined,
            ...limitFields(r.tool_meta),
            ...filesField(r.tool_meta),
            ...workedField(r.tool_meta),
            ...planProgressField(r.tool_meta),
            ...sharedFilesField(r.tool_meta),
            ...checksField(r.tool_meta),
            ...replyMetaField(r.tool_meta),
          });
          pendingActivities = [];
        }
      }
      // If a later turn modified files, earlier turns' check results are stale (#29)
      let editedLater = false;
      for (let i = display.length - 1; i >= 0; i--) {
        const m = display[i]!;
        if (m.role !== "assistant") continue;
        if (editedLater && m.checks) m.checks = markChecksStale(m.checks);
        if ((m.files && m.files.length > 0) || (m.fileChanges && m.fileChanges.length > 0)) editedLater = true;
      }
      return display;
    },

    addMessage(
      convId: string,
      role: string,
      content: string,
      toolName: string | null = null,
      toolArgs: string | null = null,
      toolResult: string | null = null,
      toolCallId: string | null = null,
      toolMeta: string | null = null
    ): number {
      const now = Date.now();
      const r = db.prepare(
        `INSERT INTO messages
          (conversation_id, role, content, tool_name, tool_args, tool_result, tool_call_id, tool_meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(convId, role, content, toolName, toolArgs, toolResult, toolCallId, toolMeta, now);
      db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, convId);
      return Number(r.lastInsertRowid);
    },

    mergeMessageMeta(id: number, patch: Record<string, unknown>): void {
      const row = db.prepare("SELECT tool_meta FROM messages WHERE id = ?").get(id) as { tool_meta: string | null } | undefined;
      if (!row) return;
      let meta: Record<string, unknown> = {};
      try {
        const v = row.tool_meta ? JSON.parse(row.tool_meta) : {};
        if (v && typeof v === "object" && !Array.isArray(v)) meta = v as Record<string, unknown>;
      } catch {
        meta = {};
      }
      db.prepare("UPDATE messages SET tool_meta = ? WHERE id = ?").run(JSON.stringify({ ...meta, ...patch }), id);
    },

    maskInConversation(convId: string, find: string, hint: string): void {
      if (!find) return;
      db.prepare(
        "UPDATE messages SET content = replace(content, ?, ?), tool_args = replace(tool_args, ?, ?), tool_meta = CASE WHEN tool_meta IS NOT NULL THEN replace(tool_meta, ?, ?) ELSE NULL END WHERE conversation_id = ? AND (instr(content, ?) > 0 OR instr(tool_args, ?) > 0 OR instr(coalesce(tool_meta, ''), ?) > 0)"
      ).run(find, hint, find, hint, find, hint, convId, find, find, find);
      db.prepare("UPDATE conversations SET title = replace(title, ?, ?) WHERE id = ?").run(find, hint, convId);
    },

    listProviderRows(): ProviderRow[] {
      return db.prepare("SELECT * FROM providers ORDER BY created_at ASC").all() as ProviderRow[];
    },

    getProviderRow(id: string): ProviderRow | undefined {
      return db.prepare("SELECT * FROM providers WHERE id = ?").get(id) as ProviderRow | undefined;
    },

    insertProviderRow(row): ProviderRow {
      const full: ProviderRow = {
        extra_keys: "[]",
        key_mode: "order",
        key_label: "",
        ...row,
        status: "unknown",
        status_message: null,
        checked_at: null,
        created_at: Date.now(),
      };
      db.prepare(
        `INSERT INTO providers (id, name, kind, base_url, api_key, models, extra_keys, key_mode, key_label, enabled, status, status_message, checked_at, created_at)
         VALUES (@id, @name, @kind, @base_url, @api_key, @models, @extra_keys, @key_mode, @key_label, @enabled, @status, @status_message, @checked_at, @created_at)`
      ).run(full);
      return full;
    },

    updateProviderRow(id, patch): ProviderRow | undefined {
      const existing = this.getProviderRow(id);
      if (!existing) return undefined;
      const next: ProviderRow = { ...existing, ...patch, id, created_at: existing.created_at };
      db.prepare(
        `UPDATE providers SET name=@name, kind=@kind, base_url=@base_url, api_key=@api_key, models=@models,
           extra_keys=@extra_keys, key_mode=@key_mode, key_label=@key_label, enabled=@enabled, status=@status, status_message=@status_message, checked_at=@checked_at WHERE id=@id`
      ).run(next);
      return next;
    },

    deleteProviderRow(id: string): void {
      db.prepare("DELETE FROM providers WHERE id = ?").run(id);
    },

    getSetting(key: string): string | undefined {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
      return row?.value;
    },

    setSetting(key: string, value: string): void {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
      ).run(key, value, Date.now());
    },

    listPluginRows(): PluginRow[] {
      return db.prepare("SELECT * FROM plugins ORDER BY installed_at ASC").all() as PluginRow[];
    },

    getPluginRow(name: string): PluginRow | undefined {
      return db.prepare("SELECT * FROM plugins WHERE name = ?").get(name) as PluginRow | undefined;
    },

    upsertPluginRow(row: PluginRow): void {
      db.prepare(
        `INSERT INTO plugins (name, version, enabled, config, installed_at, source, spec, ref)
         VALUES (@name, @version, @enabled, @config, @installed_at, @source, @spec, @ref)
         ON CONFLICT(name) DO UPDATE SET version=excluded.version, enabled=excluded.enabled, config=excluded.config,
           source=excluded.source, spec=excluded.spec, ref=excluded.ref`
      ).run(row);
    },

    deletePluginRow(name: string): void {
      db.prepare("DELETE FROM plugins WHERE name = ?").run(name);
    },

    dumpTables(): Record<BackupTable, BackupRow[]> {
      const out = {} as Record<BackupTable, BackupRow[]>;
      for (const t of BACKUP_TABLES) {
        out[t] = db.prepare(`SELECT * FROM ${t}${t === "messages" ? " ORDER BY id ASC" : ""}`).all() as BackupRow[];
      }
      return out;
    },

    countRows(): Record<BackupTable, number> {
      const out = {} as Record<BackupTable, number>;
      for (const t of BACKUP_TABLES) {
        out[t] = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      }
      return out;
    },

    replaceTables(tables: Partial<Record<BackupTable, BackupRow[]>>, keepSettings: string[] = []): void {
      const keep = new Set(keepSettings);
      db.transaction(() => {
        // Message ids change with a restore: the old undo points no longer match
        db.prepare("DELETE FROM checkpoints").run();
        db.prepare("DELETE FROM restore_undo").run();
        // Children first (messages → conversations → folders) so foreign keys never block the wipe.
        for (const t of [...BACKUP_TABLES].reverse()) {
          if (t === "settings" && keep.size) {
            db.prepare(`DELETE FROM settings WHERE key NOT IN (${[...keep].map(() => "?").join(", ")})`).run(...keep);
          } else {
            db.prepare(`DELETE FROM ${t}`).run();
          }
        }
        for (const t of BACKUP_TABLES) {
          const rows = tables[t];
          if (!Array.isArray(rows) || rows.length === 0) continue;
          const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
          const stmts = new Map<string, Database.Statement>();
          for (const row of rows) {
            if (!row || typeof row !== "object") continue;
            if (t === "settings" && keep.has(String(row.key))) continue;
            const use = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c));
            if (use.length === 0) continue;
            const sig = use.join(",");
            let st = stmts.get(sig);
            if (!st) {
              st = db.prepare(`INSERT INTO ${t} (${use.map((c) => `"${c}"`).join(", ")}) VALUES (${use.map(() => "?").join(", ")})`);
              stmts.set(sig, st);
            }
            st.run(...use.map((c) => bindable(row[c])));
          }
        }
      })();
    },

    close(): void {
      db.close();
    },
  };
}

/** `tool_meta` of a final reply that stopped at the tool-step limit (`done`: the model said it finished anyway). */
export const limitMeta = (done = false): string => JSON.stringify(done ? { limit: true, done: true } : { limit: true });

/** Display fields of a final reply that stopped at the tool-step limit (ignores malformed JSON). */
export function limitFields(meta: string | null | undefined): { stoppedAtLimit?: true; limitDone?: true } {
  if (!meta) return {};
  try {
    const v = JSON.parse(meta) as { limit?: unknown; done?: unknown };
    if (v.limit !== true) return {};
    return v.done === true ? { stoppedAtLimit: true, limitDone: true } : { stoppedAtLimit: true };
  } catch {
    return {};
  }
}

/** A session's stored token totals (ignores malformed JSON). */
export function parseConversationUsage(json: string | null | undefined): ConversationUsage | undefined {
  if (!json) return undefined;
  try {
    const v = JSON.parse(json) as Partial<ConversationUsage>;
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
    if (!v || typeof v !== "object") return undefined;
    return {
      input: n(v.input),
      output: n(v.output),
      cached: n(v.cached),
      cacheBase: n(v.cacheBase),
      calls: n(v.calls),
      ...(typeof v.tps === "number" && v.tps > 0 ? { tps: v.tps } : {}),
      ...(v.estimated ? { estimated: true } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Result files stored on a final reply's `tool_meta` (workspace-relative paths; ignores malformed JSON). */
export function filesField(meta: string | null | undefined): { files?: string[]; fileChanges?: FileChange[] } {
  if (!meta) return {};
  try {
    const v = JSON.parse(meta) as { files?: unknown; fileChanges?: unknown };
    const files = Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === "string" && f.length > 0) : [];
    // The net change per file (Ringkasan card); an empty list is kept: "nothing changed in the end"
    const fileChanges = parseFileChanges(v.fileChanges);
    return { ...(files.length ? { files } : {}), ...(fileChanges ? { fileChanges } : {}) };
  } catch {
    return {};
  }
}

/** A user message sent with "Arahkan sekarang" while the agent worked (part of that turn, not a new one). */
export function isSteeredRow(r: { role: string; tool_meta?: string | null }): boolean {
  if (r.role !== "user" || !r.tool_meta) return false;
  try {
    return (JSON.parse(r.tool_meta) as { steered?: unknown }).steered === true;
  } catch {
    return false;
  }
}

/** The user message that starts a turn (steering messages belong to the turn they were sent in). */
/** Start of the note (in the summary) that stands in for older messages left out after summarizing failed */
export const DROP_NOTE_START = "[Older messages were left out";
/** In the drop note when the messages were left out on purpose (mode "drop") */
export const DROP_ON_PURPOSE = "are no longer sent";

export const isTurnStart = (r: { role: string; tool_meta?: string | null }) => r.role === "user" && !isSteeredRow(r);

/** How long the agent worked on a final reply, stored on its `tool_meta` (ignores malformed JSON). */
export function workedField(meta: string | null | undefined): { workedMs?: number; thoughtMs?: number } {
  if (!meta) return {};
  try {
    const v = JSON.parse(meta) as { workedMs?: unknown; thoughtMs?: unknown };
    const ms = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
    const worked = ms(v.workedMs);
    const thought = ms(v.thoughtMs);
    return { ...(worked !== undefined ? { workedMs: worked } : {}), ...(thought !== undefined ? { thoughtMs: thought } : {}) };
  } catch {
    return {};
  }
}

/** The approved plan a reply carried out, with its ticked tasks (Plan mode), from its `tool_meta`. */
export function planProgressField(meta: string | null | undefined): { planProgress?: PlanProgress } {
  if (!meta) return {};
  try {
    const p = (JSON.parse(meta) as { planProgress?: { tasks?: unknown; done?: unknown } }).planProgress;
    if (!p || !Array.isArray(p.tasks) || !Array.isArray(p.done)) return {};
    const tasks = p.tasks.filter((x): x is string => typeof x === "string");
    if (!tasks.length) return {};
    const doneArr = p.done;
    return { planProgress: { tasks, done: tasks.map((_, i) => doneArr[i] === true) } };
  } catch {
    return {};
  }
}

/** Usage page: who made a model call */
export interface UsageBy {
  model: string;
  providerId?: string;
}

/** One day × provider × model on the usage page */
export interface UsageRow {
  day: string;
  providerId: string;
  model: string;
  input: number;
  output: number;
  cached: number;
  cacheBase: number;
  calls: number;
  estimated?: boolean;
}

/** YYYY-MM-DD in the PC's local time */
export function localDay(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A subagent step's count + model (`tool_meta.sub`) */
export function metaSub(meta: string | null | undefined): SubagentProgress | undefined {
  if (!meta) return undefined;
  try {
    const v = (JSON.parse(meta) as { sub?: { steps?: unknown; model?: unknown } }).sub;
    if (!v || typeof v.steps !== "number" || !Number.isFinite(v.steps)) return undefined;
    return { steps: Math.max(0, Math.round(v.steps)), ...(typeof v.model === "string" && v.model ? { model: v.model.slice(0, 200) } : {}) };
  } catch {
    return undefined;
  }
}

/** Files of a reply that another chat changed shortly before (`tool_meta.sharedFiles`) */
export function sharedFilesField(meta: string | null | undefined): { sharedFiles?: SharedFileWarning[] } {
  if (!meta) return {};
  try {
    const v = (JSON.parse(meta) as { sharedFiles?: unknown }).sharedFiles;
    if (!Array.isArray(v)) return {};
    const files = v
      .filter((x): x is SharedFileWarning => !!x && typeof x.path === "string" && typeof x.conversationId === "string")
      .slice(0, 50)
      .map((x) => ({ path: x.path, conversationId: x.conversationId, title: typeof x.title === "string" ? x.title : "", at: typeof x.at === "number" ? x.at : 0 }));
    return files.length ? { sharedFiles: files } : {};
  } catch {
    return {};
  }
}

const CHECK_STATUSES: readonly string[] = ["passed", "failed", "unchecked"];

/** Build/test check summary stored on a final reply (`tool_meta.checks`, #29). */
export function checksField(meta: string | null | undefined): { checks?: TurnChecks } {
  if (!meta) return {};
  try {
    const c = (JSON.parse(meta) as { checks?: { items?: unknown; suggestedCommand?: unknown; updatedAt?: unknown } }).checks;
    if (!c || !Array.isArray(c.items)) return {};
    const items: TurnCheckItem[] = [];
    for (const raw of c.items.slice(0, 30)) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.status !== "string" || !CHECK_STATUSES.includes(r.status)) continue;
      items.push({
        command: typeof r.command === "string" ? r.command : "",
        status: r.status as TurnCheckItem["status"],
        ...(r.exitCode === null || typeof r.exitCode === "number" ? { exitCode: r.exitCode as number | null } : {}),
        ...(typeof r.durationMs === "number" && r.durationMs >= 0 ? { durationMs: r.durationMs } : {}),
        ...(typeof r.output === "string" && r.output ? { output: r.output } : {}),
        ...(r.stale === true ? { stale: true } : {}),
        ...(r.origin === "agent" || r.origin === "auto" || r.origin === "manual" ? { origin: r.origin } : {}),
      });
    }
    if (!items.length) return {};
    return {
      checks: {
        items,
        ...(typeof c.suggestedCommand === "string" && c.suggestedCommand ? { suggestedCommand: c.suggestedCommand } : {}),
        ...(typeof c.updatedAt === "number" ? { updatedAt: c.updatedAt } : {}),
      },
    };
  } catch {
    return {};
  }
}

/** Model id + older reply versions stored on a final reply (`tool_meta.replyModel`, `tool_meta.altReplies`, #30). */
export function replyMetaField(meta: string | null | undefined): { replyModel?: string; altReplies?: AltReply[] } {
  if (!meta) return {};
  try {
    const v = JSON.parse(meta) as { replyModel?: unknown; altReplies?: unknown };
    const replyModel = typeof v.replyModel === "string" && v.replyModel.trim() ? v.replyModel.trim() : undefined;
    const altReplies = Array.isArray(v.altReplies)
      ? v.altReplies
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as { content?: unknown }).content === "string")
          .slice(0, 10)
          .map((x) => ({
            model: typeof x.model === "string" ? x.model : "",
            ...(typeof x.providerId === "string" && x.providerId ? { providerId: x.providerId } : {}),
            content: String(x.content),
            ...(typeof x.workedMs === "number" && x.workedMs >= 0 ? { workedMs: x.workedMs } : {}),
            createdAt: typeof x.createdAt === "number" ? x.createdAt : 0,
          }))
      : [];
    return {
      ...(replyModel ? { replyModel } : {}),
      ...(altReplies.length ? { altReplies } : {}),
    };
  } catch {
    return {};
  }
}

const OUTCOMES: readonly string[] = ["declined", "expired", "failed", "unchanged", "stopped"];

/** How a tool call ended (`tool_meta.outcome`), when it was not a plain success. */
export function metaOutcome(meta: string | null | undefined): ToolOutcome | undefined {
  if (!meta) return undefined;
  try {
    const v = JSON.parse(meta) as { outcome?: unknown };
    return typeof v.outcome === "string" && OUTCOMES.includes(v.outcome) ? (v.outcome as ToolOutcome) : undefined;
  } catch {
    return undefined;
  }
}

/** File diffs stored in a tool row's `tool_meta` (ignores malformed JSON). */
export function metaDiffs(meta: string | null | undefined): FileDiff[] | undefined {
  if (!meta) return undefined;
  try {
    const v = JSON.parse(meta) as { diffs?: unknown };
    return Array.isArray(v.diffs) && v.diffs.length ? (v.diffs as FileDiff[]) : undefined;
  } catch {
    return undefined;
  }
}

/** User-attached images / extracted video frames stored in a user row's `tool_meta` (#21). */
export function userImagesField(meta: string | null | undefined): ToolImage[] | undefined {
  if (!meta) return undefined;
  try {
    const v = JSON.parse(meta) as { images?: unknown };
    if (!Array.isArray(v.images)) return undefined;
    const imgs = v.images.filter(
      (x): x is ToolImage =>
        Boolean(x) &&
        typeof x === "object" &&
        typeof (x as { mimeType?: unknown }).mimeType === "string" &&
        typeof (x as { data?: unknown }).data === "string" &&
        (x as { data: string }).data.length > 0
    );
    return imgs.length ? imgs.slice(0, 8) : undefined;
  } catch {
    return undefined;
  }
}

export function rowToAgentMessage(r: MessageRow): ChatMessage {
  if (r.role === "tool") {
    return {
      role: "tool",
      content: "",
      toolResult: r.tool_result ?? "",
      toolCallId: r.tool_call_id ?? undefined,
    };
  }
  if (r.tool_name) {
    let args: Record<string, unknown> = {};
    try {
      args = r.tool_args ? JSON.parse(r.tool_args) : {};
    } catch {
      args = {};
    }
    return {
      role: "assistant",
      content: r.content,
      toolCall: { name: r.tool_name, args },
      toolCallId: r.tool_call_id ?? undefined,
    };
  }
  const images = r.role === "user" ? userImagesField(r.tool_meta) : undefined;
  return {
    role: r.role as ChatMessage["role"],
    content: r.content,
    ...(images ? { images } : {}),
  };
}

let defaultStore: RaffiaStore | null = null;
export function getStore(): RaffiaStore {
  if (!defaultStore) {
    defaultStore = createRaffiaDb(config.dbPath);
  }
  return defaultStore;
}
