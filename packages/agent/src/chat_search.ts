/**
 * Search the old conversations (plan item 15 + item 33 part 3).
 *
 * The sidebar searches the words in every session (GET /api/search). The agent gets `search_chats`: in this
 * session (also the messages it no longer sees after a summary or after old messages were left out — nothing is
 * deleted, so it can look things up again) or in all sessions, and it can read one found message in full.
 */
import type { ChatSearchHit, ToolResult } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { pick } from "./i18n.js";

export const SEARCH_CHATS_TOOL = "search_chats";

let store: RaffiaStore | null = null;
export function setChatSearchStore(s: RaffiaStore | null): void {
  store = s;
}
export function chatSearchEnabled(): boolean {
  return store !== null;
}

export const searchChatsSchema: ToolSchema = {
  type: "function",
  function: {
    name: SEARCH_CHATS_TOOL,
    description:
      "Search older conversation content. scope this = this session (including old messages that were summarized or left out of your context; tool output is searched too); " +
      "scope all = every session of the user (to recall context from other chats). Results: message id + a snippet. " +
      "Give message_id to read one message in full. Use it when the user refers to something from an earlier chat or a detail no longer in your context.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find (all must appear; quotes keep a phrase)" },
        scope: { type: "string", enum: ["this", "all"], description: "Default this" },
        message_id: { type: "number", description: "Read one message in full (id from the search results)" },
        limit: { type: "number", description: "Number of results, default 10, max 30" },
      },
    },
  },
};

/** Words of a query (quotes keep a phrase together) */
export function queryWords(q: string): string[] {
  const out: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) out.push((m[1] ?? m[2]).trim());
  return out.filter((w) => w.length > 0).slice(0, 8);
}

/** A piece of `text` around the first word found (whitespace squeezed) */
export function snippetOf(text: string, words: string[], width = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const low = flat.toLowerCase();
  let at = -1;
  for (const w of words) {
    const i = low.indexOf(w.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0 || flat.length <= width) return flat.slice(0, width) + (flat.length > width ? "…" : "");
  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** The sidebar search over every session */
export function searchAllChats(s: RaffiaStore, q: string, limit = 30): ChatSearchHit[] {
  const words = queryWords(q).filter((w) => w.length >= 2 || queryWords(q).length === 1);
  if (!words.length || q.trim().length < 2) return [];
  return s.searchMessages(words, { limit }).map((r) => ({
    conversationId: r.conversation_id,
    title: r.title,
    folderId: r.folder_id,
    messageId: r.id,
    role: r.role === "user" ? "user" : "assistant",
    snippet: snippetOf(r.content, words),
    createdAt: r.created_at,
  }));
}

function rowText(r: { role: string; content: string; tool_name: string | null; tool_args: string | null; tool_result: string | null }): string {
  if (r.role === "tool") return r.tool_result ?? "";
  if (r.tool_name) return `${r.content ? `${r.content}\n` : ""}[${r.tool_name}] ${r.tool_args ?? ""}`;
  return r.content;
}

export function searchChatsTool(args: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const lang = ctx.lang;
  const L = (id: string, en: string) => pick(lang, id, en);
  if (!store) return { output: L("Pencarian chat tidak tersedia di sini.", "Chat search isn't available here.") };
  const convId = ctx.chat?.conversationId;
  const id = typeof args.message_id === "number" ? args.message_id : Number(args.message_id);
  if (Number.isInteger(id) && id > 0) {
    const r = store.getMessageRow(id);
    if (!r) return { output: L(`Pesan ${id} tidak ditemukan.`, `Message ${id} not found.`) };
    const text = rowText(r);
    const body = text.length > 8_000 ? `${text.slice(0, 8_000)}\n${L("[… dipotong]", "[… cut]")}` : text;
    return { output: `#${r.id} · ${r.role}${r.conversation_id === convId ? "" : ` · ${L("sesi", "session")} "${r.title}"`} · ${new Date(r.created_at).toISOString().slice(0, 16)}\n${body}` };
  }
  const q = typeof args.query === "string" ? args.query : "";
  const words = queryWords(q);
  if (!words.length) return { output: L("Isi query (kata yang dicari) atau message_id.", "Give query (the words to find) or message_id.") };
  const all = args.scope === "all" || !convId;
  const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
  const rows = store.searchMessages(words, all ? { limit } : { convId, tools: true, limit });
  if (!rows.length) return { output: L(`Tidak ada pesan yang berisi "${q}"${all ? " di semua sesi" : " di sesi ini"}.`, `No message contains "${q}"${all ? " in any session" : " in this session"}.`) };
  const lines = rows.map((r) => {
    const where = r.conversation_id === convId ? "" : ` · "${r.title}"`;
    const who = r.role === "tool" ? L("hasil alat", "tool output") : r.tool_name ? `${r.role} → ${r.tool_name}` : r.role;
    return `#${r.id} · ${who}${where} · ${new Date(r.created_at).toISOString().slice(0, 10)}\n  ${snippetOf(rowText(r), words, 220)}`;
  });
  return { output: `${L(`${rows.length} pesan ditemukan (terbaru dulu)`, `${rows.length} message(s) found (newest first)`)}:\n${lines.join("\n")}` };
}
