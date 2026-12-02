import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import type { ChatMessage, Conversation, Folder, ToolActivity } from "@rune/shared";

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: string;
  content: string;
  tool_name: string | null;
  tool_args: string | null;
  tool_result: string | null;
  tool_call_id: string | null;
  created_at: number;
}

export interface RuneStore {
  listFolders(): Folder[];
  createFolder(name: string): Folder;
  renameFolder(id: string, name: string): void;
  deleteFolder(id: string): void;

  listConversations(folderId?: string | null): Conversation[];
  getConversation(id: string): Conversation | undefined;
  createConversation(folderId: string | null, title: string): Conversation;
  updateConversation(
    id: string,
    patch: { title?: string; folderId?: string | null }
  ): Conversation | undefined;
  deleteConversation(id: string): void;
  forkConversation(id: string, upToTurn?: number): Conversation | undefined;

  getMessageRows(convId: string): MessageRow[];
  getDisplayMessages(convId: string): ChatMessage[];
  getAgentMessages(convId: string): ChatMessage[];
  addMessage(
    convId: string,
    role: string,
    content: string,
    toolName?: string | null,
    toolArgs?: string | null,
    toolResult?: string | null,
    toolCallId?: string | null
  ): void;
  close(): void;
}

export function createRuneDb(dbPath: string = config.dbPath): RuneStore {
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
  `);

  return {
    listFolders(): Folder[] {
      return db
        .prepare("SELECT id, name, created_at AS createdAt FROM folders ORDER BY created_at ASC")
        .all() as Folder[];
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

    deleteFolder(id: string): void {
      db.prepare("DELETE FROM folders WHERE id = ?").run(id);
    },

    listConversations(folderId?: string | null): Conversation[] {
      if (folderId) {
        return db
          .prepare(
            `SELECT id, folder_id AS folderId, title, created_at AS createdAt, updated_at AS updatedAt
             FROM conversations WHERE folder_id = ? ORDER BY updated_at DESC`
          )
          .all(folderId) as Conversation[];
      }
      return db
        .prepare(
          `SELECT id, folder_id AS folderId, title, created_at AS createdAt, updated_at AS updatedAt
           FROM conversations ORDER BY updated_at DESC`
        )
        .all() as Conversation[];
    },

    getConversation(id: string): Conversation | undefined {
      return db
        .prepare(
          `SELECT id, folder_id AS folderId, title, created_at AS createdAt, updated_at AS updatedAt
           FROM conversations WHERE id = ?`
        )
        .get(id) as Conversation | undefined;
    },

    createConversation(folderId: string | null, title: string): Conversation {
      const id = randomUUID();
      const now = Date.now();
      db.prepare(
        "INSERT INTO conversations (id, folder_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      ).run(id, folderId ?? null, title, now, now);
      return { id, folderId: folderId ?? null, title, createdAt: now, updatedAt: now };
    },

    updateConversation(
      id: string,
      patch: { title?: string; folderId?: string | null }
    ): Conversation | undefined {
      const existing = this.getConversation(id);
      if (!existing) return undefined;
      const nextTitle = patch.title !== undefined ? patch.title : existing.title;
      const nextFolder = patch.folderId !== undefined ? patch.folderId : existing.folderId;
      const now = Date.now();
      db.prepare(
        "UPDATE conversations SET title = ?, folder_id = ?, updated_at = ? WHERE id = ?"
      ).run(nextTitle, nextFolder ?? null, now, id);
      return { ...existing, title: nextTitle, folderId: nextFolder ?? null, updatedAt: now };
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
        if (r.role === "user") {
          if (upToTurn !== undefined && userSeen > upToTurn) break;
          userSeen += 1;
        }
        copy.push(r);
      }
      const forked = this.createConversation(source.folderId, `${source.title} (fork)`);
      const insert = db.prepare(
        `INSERT INTO messages
          (conversation_id, role, content, tool_name, tool_args, tool_result, tool_call_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const tx = db.transaction((items: MessageRow[]) => {
        for (const r of items) {
          insert.run(
            forked.id,
            r.role,
            r.content,
            r.tool_name,
            r.tool_args,
            r.tool_result,
            r.tool_call_id,
            r.created_at
          );
        }
      });
      tx(copy);
      return forked;
    },

    getMessageRows(convId: string): MessageRow[] {
      return db
        .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC")
        .all(convId) as MessageRow[];
    },

    // Full message history for OpenAI tool-call replay
    getAgentMessages(convId: string): ChatMessage[] {
      return this.getMessageRows(convId).map(rowToAgentMessage);
    },

    // Compact message list for UI display (collapses intermediate tool steps into activities on the assistant reply)
    getDisplayMessages(convId: string): ChatMessage[] {
      const rows = this.getMessageRows(convId);
      const display: ChatMessage[] = [];
      let pendingActivities: ToolActivity[] = [];
      let lastToolStartedAt = 0;

      for (const r of rows) {
        if (r.role === "user") {
          pendingActivities = [];
          display.push({ role: "user", content: r.content });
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
            if (lastToolStartedAt) {
              last.durationMs = Math.max(0, r.created_at - lastToolStartedAt);
            }
          }
        } else if (r.role === "assistant") {
          display.push({
            role: "assistant",
            content: r.content,
            activities: pendingActivities.length ? [...pendingActivities] : undefined,
          });
          pendingActivities = [];
        }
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
      toolCallId: string | null = null
    ): void {
      const now = Date.now();
      db.prepare(
        `INSERT INTO messages
          (conversation_id, role, content, tool_name, tool_args, tool_result, tool_call_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(convId, role, content, toolName, toolArgs, toolResult, toolCallId, now);
      db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, convId);
    },

    close(): void {
      db.close();
    },
  };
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
  return { role: r.role as ChatMessage["role"], content: r.content };
}

let defaultStore: RuneStore | null = null;
export function getStore(): RuneStore {
  if (!defaultStore) {
    defaultStore = createRuneDb(config.dbPath);
  }
  return defaultStore;
}
