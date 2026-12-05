// Messages typed while the agent works: they wait per session ("Antre") and go out one by one when the reply ends.
import { MAX_PENDING_MESSAGES, type Attachment } from "@raffia/shared";

export { MAX_PENDING_MESSAGES };

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: Attachment[];
}

/** Queue of each session; NEW_CHAT_KEY holds the one of a chat whose session isn't created yet. */
export type Queues = Record<string, QueuedMessage[]>;

export const NEW_CHAT_KEY = "__new__";

let seq = 0;
export function queuedMessage(text: string, attachments: Attachment[] = []): QueuedMessage {
  seq += 1;
  return { id: `q${Date.now().toString(36)}${seq}`, text, attachments };
}

export const queueOf = (q: Queues, key: string | null): QueuedMessage[] => q[key ?? NEW_CHAT_KEY] ?? [];

function withList(q: Queues, key: string, list: QueuedMessage[]): Queues {
  const next = { ...q };
  if (list.length) next[key] = list;
  else delete next[key];
  return next;
}

/** Adds at the end; null when the session already has MAX_PENDING_MESSAGES waiting. */
export function enqueue(q: Queues, key: string | null, item: QueuedMessage): Queues | null {
  const k = key ?? NEW_CHAT_KEY;
  const list = q[k] ?? [];
  if (list.length >= MAX_PENDING_MESSAGES) return null;
  return withList(q, k, [...list, item]);
}

/** Puts messages back in front (steering the agent didn't read in time); the limit doesn't drop them. */
export function prepend(q: Queues, key: string | null, items: QueuedMessage[]): Queues {
  if (!items.length) return q;
  const k = key ?? NEW_CHAT_KEY;
  return withList(q, k, [...items, ...(q[k] ?? [])]);
}

export function removeQueued(q: Queues, key: string | null, id: string): Queues {
  const k = key ?? NEW_CHAT_KEY;
  const list = q[k];
  if (!list?.some((m) => m.id === id)) return q;
  return withList(
    q,
    k,
    list.filter((m) => m.id !== id)
  );
}

/** The first waiting message and the queue without it (null = nothing waits). */
export function takeFirst(q: Queues, key: string | null): { item: QueuedMessage; rest: Queues } | null {
  const k = key ?? NEW_CHAT_KEY;
  const list = q[k];
  if (!list?.length) return null;
  return { item: list[0], rest: withList(q, k, list.slice(1)) };
}

/** A new chat got its session id: its queue moves along. */
export function moveQueue(q: Queues, from: string, to: string): Queues {
  const list = q[from];
  if (!list?.length || from === to) return q;
  return withList(withList(q, from, []), to, [...(q[to] ?? []), ...list]);
}

/**
 * Steering messages the server stored in the last turn (the user's messages marked `steered` after the turn's own
 * message). After Stop, one may have been read just before the stop without its event reaching the app.
 */
export function steeredInLastTurn(messages: { role: string; content: string; steered?: boolean }[]): string[] {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && !messages[i].steered) {
      start = i;
      break;
    }
  }
  return messages
    .slice(start + 1)
    .filter((m) => m.role === "user" && m.steered)
    .map((m) => m.content.trim());
}

// ---------- Kept across a restart ----------
export const QUEUE_STORAGE_KEY = "raffia.queue";

/** Queues saved by a previous run of the app; malformed entries are dropped. */
export function loadQueues(storage: Pick<Storage, "getItem"> | null = safeStorage()): Queues {
  try {
    const raw = storage?.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Queues = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const items = list
        .filter((m): m is QueuedMessage => Boolean(m) && typeof m.id === "string" && typeof m.text === "string")
        .map((m) => ({
          id: m.id,
          text: m.text,
          attachments: Array.isArray(m.attachments)
            ? m.attachments.filter((a) => a && typeof a.name === "string" && typeof a.content === "string")
            : [],
        }))
        .filter((m) => m.text.trim() || m.attachments.length)
        .slice(0, MAX_PENDING_MESSAGES);
      if (items.length) out[key] = items;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Saves the queues so a restart (update, closing Raffia) doesn't lose them. When the browser storage is full,
 * attachments are left out (the text is kept); empty queues remove the entry.
 */
export function saveQueues(q: Queues, storage: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()): void {
  if (!storage) return;
  try {
    if (!Object.keys(q).length) return storage.removeItem(QUEUE_STORAGE_KEY);
    try {
      storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(q));
    } catch {
      const light: Queues = {};
      for (const [k, list] of Object.entries(q)) {
        const items = list.filter((m) => m.text.trim()).map((m) => ({ ...m, attachments: [] }));
        if (items.length) light[k] = items;
      }
      storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(light));
    }
  } catch {
    /* storage unavailable: the queue just isn't kept */
  }
}

/** Sessions whose saved queue waits for "Kirim" after a restart (nothing sends by itself). */
export function heldAfterRestart(q: Queues): Record<string, true> {
  return Object.fromEntries(Object.keys(q).map((k) => [k, true as const]));
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Short one-line preview of a queued message ("⏳ Antre: …"). */
export function queuePreview(m: QueuedMessage, max = 120): string {
  const line = m.text.replace(/\s+/g, " ").trim();
  const text = line.length > max ? `${line.slice(0, max - 1)}…` : line;
  if (text) return text;
  return m.attachments.map((a) => a.name).join(", ");
}

/**
 * Steering texts the agent didn't read before the turn ended: each sent one is taken off once per "steered"
 * event carrying the same text; what's left goes back to the queue as ordinary messages.
 */
export function unreadSteers(sent: string[], read: string[]): string[] {
  const left = [...sent];
  for (const r of read) {
    const i = left.indexOf(r);
    if (i >= 0) left.splice(i, 1);
  }
  return left;
}
