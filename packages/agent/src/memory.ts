import { randomBytes } from "node:crypto";
import type { MemoryConfigPatch, MemoryItem, MemoryState, ToolResult, UiLang } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import type { ToolSchema } from "./llm.js";
import { errMsg, pick } from "./i18n.js";

/**
 * Cross-chat memory: short, durable facts about the user (preferences, setup, projects).
 * Kept in the settings table (key "memory"), sent to the model as part of the system prompt,
 * and editable in Settings → Memori. The agent saves through the `memory` tool.
 */

const STORE_KEY = "memory";
export const MEMORY_MAX_ITEMS = 200;
export const MEMORY_MAX_CHARS = 500;
/** Characters of memory text sent with every request (newest first when over budget). */
const PROMPT_BUDGET = 4_000;

let store: RaffiaStore | null = null;
let state: MemoryState = { enabled: true, autoSave: true, items: [] };

export class MemoryError extends Error {}

function newId(): string {
  return randomBytes(4).toString("hex").slice(0, 6);
}

function load(): void {
  state = { enabled: true, autoSave: true, items: [] };
  if (!store) return;
  try {
    const raw = JSON.parse(store.getSetting(STORE_KEY) ?? "{}") as Partial<MemoryState>;
    state = {
      enabled: raw.enabled !== false,
      autoSave: raw.autoSave !== false,
      items: Array.isArray(raw.items)
        ? raw.items
            .filter((m): m is MemoryItem => Boolean(m && typeof m.id === "string" && typeof m.text === "string"))
            .slice(0, MEMORY_MAX_ITEMS)
        : [],
    };
  } catch {
    /* corrupt value: start empty */
  }
}

function save(): void {
  store?.setSetting(STORE_KEY, JSON.stringify(state));
}

/** Load memories from the server store (null = in-memory only, for tests). */
export function setMemoryStore(s: RaffiaStore | null): void {
  store = s;
  load();
}

export function memoryState(): MemoryState {
  return { ...state, items: state.items.map((m) => ({ ...m })) };
}

/** Passwords, tokens and keys never belong in memory (it is sent with every request). */
export function looksSecret(text: string): boolean {
  return (
    /\b(sk-[a-z0-9_-]{16,}|ghp_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|xox[abpr]-[a-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|tvly-[a-z0-9-]{10,})/i.test(text) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ||
    /\b(password|passwd|kata sandi|sandi|pin|api[ _-]?key|token|secret)\b(\s+[\p{L}\d]+){0,3}?\s*(is|adalah|=|:)\s*\S{4,}/iu.test(text)
  );
}

function clean(text: unknown): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) throw new MemoryError("Teks ingatan kosong.");
  if (t.length > MEMORY_MAX_CHARS) throw new MemoryError(`Terlalu panjang (maks ${MEMORY_MAX_CHARS} karakter). Ringkas jadi satu kalimat.`);
  if (looksSecret(t)) throw new MemoryError("Tidak disimpan: terlihat seperti password/token/API key. Rahasia tidak boleh masuk ingatan.");
  return t;
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function addMemory(text: unknown, source: MemoryItem["source"] = "user"): { item: MemoryItem; duplicate: boolean } {
  const t = clean(text);
  const same = state.items.find((m) => norm(m.text) === norm(t));
  if (same) return { item: { ...same }, duplicate: true };
  if (state.items.length >= MEMORY_MAX_ITEMS) {
    throw new MemoryError(`Ingatan penuh (${MEMORY_MAX_ITEMS}). Hapus yang sudah tidak relevan dulu.`);
  }
  const now = Date.now();
  let id = newId();
  while (state.items.some((m) => m.id === id)) id = newId();
  const item: MemoryItem = { id, text: t, source, createdAt: now, updatedAt: now };
  state.items.unshift(item);
  save();
  return { item: { ...item }, duplicate: false };
}

export function updateMemory(id: string, text: unknown): MemoryItem {
  const m = state.items.find((x) => x.id === id);
  if (!m) throw new MemoryError(`Ingatan ${id} tidak ada.`);
  m.text = clean(text);
  m.updatedAt = Date.now();
  save();
  return { ...m };
}

export function deleteMemory(id: string): MemoryItem {
  const i = state.items.findIndex((x) => x.id === id);
  if (i < 0) throw new MemoryError(`Ingatan ${id} tidak ada.`);
  const [gone] = state.items.splice(i, 1);
  save();
  return gone;
}

export function clearMemories(): void {
  state.items = [];
  save();
}

export function setMemoryConfig(patch: MemoryConfigPatch): MemoryState {
  if (typeof patch.enabled === "boolean") state.enabled = patch.enabled;
  if (typeof patch.autoSave === "boolean") state.autoSave = patch.autoSave;
  save();
  return memoryState();
}

/** System-prompt block (empty when memory is off). */
export function memoryPrompt(): string {
  if (!state.enabled) return "";
  const lines: string[] = [];
  let used = 0;
  for (const m of state.items) {
    const line = `- [${m.id}] ${m.text}`;
    if (used + line.length > PROMPT_BUDGET) break;
    lines.push(line);
    used += line.length + 1;
  }
  const hidden = state.items.length - lines.length;
  const saving = state.autoSave
    ? 'When the user shares a durable fact or preference about themselves, their setup or their projects (or says "ingat …" / "remember …"), save it with memory action="add" as one short sentence, and tell the user briefly. Fix outdated entries with action="update" or "delete".'
    : 'Only save a memory when the user explicitly asks you to remember something (memory action="add"). Fix outdated entries with action="update" or "delete" when asked.';
  return [
    "## Memory (saved across chats)",
    lines.length
      ? "What you know about the user from earlier chats (id: fact). Use it when relevant; do not recite it unprompted:"
      : "No memories saved yet.",
    ...lines,
    ...(hidden > 0 ? [`(+${hidden} older memories not shown — memory action="list" shows all)`] : []),
    `${saving} Never save secrets (passwords, tokens, API keys) or one-off task details. The user can review memories in Settings → Memori.`,
  ].join("\n");
}

export const memoryToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "memory",
      description:
        "Ingatan antar-percakapan tentang pengguna (preferensi, perangkat, proyek). add = simpan satu fakta singkat yang tahan lama; " +
        "update/delete = perbaiki/hapus berdasarkan id dari daftar Memory di system prompt; list = tampilkan semua. Jangan simpan rahasia.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "update", "delete", "list"] },
          text: { type: "string", description: "Untuk add/update: satu kalimat singkat, mis. \"Pengguna memakai Windows 11 dan PowerShell\"" },
          id: { type: "string", description: "Untuk update/delete: id ingatan (6 karakter)" },
        },
        required: ["action"],
      },
    },
  },
];

export function memoryToolsEnabled(): boolean {
  return state.enabled;
}

export function runMemoryTool(args: Record<string, unknown>, lang?: UiLang): ToolResult {
  const L = (id: string, en: string) => pick(lang, id, en);
  if (!state.enabled) return { output: L("Ingatan sedang dimatikan di Settings → Memori.", "Memory is turned off in Settings → Memory.") };
  const action = String(args.action ?? "");
  try {
    switch (action) {
      case "add": {
        const { item, duplicate } = addMemory(args.text, "chat");
        return {
          output: duplicate
            ? L(`Sudah tersimpan sebelumnya [${item.id}]: ${item.text}`, `Already saved earlier [${item.id}]: ${item.text}`)
            : L(`Disimpan [${item.id}]: ${item.text}`, `Saved [${item.id}]: ${item.text}`),
        };
      }
      case "update": {
        const m = updateMemory(String(args.id ?? ""), args.text);
        return { output: L(`Diperbarui [${m.id}]: ${m.text}`, `Updated [${m.id}]: ${m.text}`) };
      }
      case "delete": {
        const m = deleteMemory(String(args.id ?? ""));
        return { output: L(`Dihapus [${m.id}]: ${m.text}`, `Deleted [${m.id}]: ${m.text}`) };
      }
      case "list":
        return {
          output: state.items.length
            ? `${L(`${state.items.length} ingatan`, `${state.items.length} memories`)}:\n${state.items.map((m) => `- [${m.id}] ${m.text}`).join("\n")}`
            : L("Belum ada ingatan.", "No memories yet."),
        };
      default:
        return { output: L(`Aksi tidak dikenal: ${action}. Pakai add, update, delete, atau list.`, `Unknown action: ${action}. Use add, update, delete or list.`) };
    }
  } catch (e) {
    return { output: errMsg(e, lang) };
  }
}
