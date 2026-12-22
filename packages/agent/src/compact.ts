/**
 * Long chats near the model's context limit.
 *
 * 1. Summary (between turns): when the chat would use more than `compactAt` % of the context window, the older
 *    turns are summarized by the chat's own model. The summary replaces them for the model (system prompt); the
 *    app keeps showing the whole history with a marker. The newest turns stay word for word.
 *    The older part goes to the model in pieces (at most CHUNK_TOKENS_MAX each, oldest first), never as one huge
 *    request: a piece the provider rejects or that hangs is retried smaller, and every finished piece is saved at
 *    once, so a failure later on keeps what was done. If summarizing still fails, the rest of the older part can be
 *    left out of the model's memory (setting `compactDropOnFail`) with a visible marker, instead of going on with a
 *    request that no longer fits.
 * 2. Trimming (inside a turn): a long tool loop can outgrow the window on its own. Before each model call, old
 *    tool output is cut short (the newest results stay whole) until the request fits again. Nothing stored changes.
 *
 * Sizes are estimated at ~4 characters per token, like the context ring in the app, and corrected by the ratio of
 * the provider's real token counts to that estimate when the provider reports them (`tokenRatio`).
 */
import type { AgentLoopSettings, CallUsage, ChatMessage, UiLang } from "@raffia/shared";
import { config } from "./config.js";
import { DROP_NOTE_START, DROP_ON_PURPOSE, isTurnStart, type MessageRow, type RaffiaStore } from "./db.js";
import { streamChat, type LlmEndpoint, type StreamChatFn } from "./llm.js";
import { pick } from "./i18n.js";
import { contextWindowInfo } from "./context_windows.js";

export const CHARS_PER_TOKEN = 4;
/** Share of the window the newest turns may keep word for word after a summary */
const KEEP_RATIO = 0.3;
/** Share of the window one piece sent to the summarizer may use */
const TRANSCRIPT_RATIO = 0.5;
/** Largest piece sent to the summarizer in one request (estimated tokens), whatever the window */
export const CHUNK_TOKENS_MAX = 60_000;
/** A failing piece is retried smaller down to this size */
const CHUNK_TOKENS_MIN = 6_000;
/** Failed summary requests allowed in one go before giving up */
const MAX_FAILURES = 4;
/** A summary request that sends nothing for this long counts as failed (and is retried smaller) */
const IDLE_TIMEOUT_MS = 180_000;

/** Old tool output is cut to this many characters when a turn grows too big */
const TRIMMED_TOOL_CHARS = 400;
/** The newest tool results that are never trimmed */
const KEEP_TOOL_RESULTS = 3;

/** Real tokens per estimated token (from the provider's counts), kept in a sane range. */
export function clampRatio(r: number | undefined): number {
  return typeof r === "number" && Number.isFinite(r) && r > 0 ? Math.min(2.5, Math.max(0.5, r)) : 1;
}

/** The model's context window: Settings → .env → learned per model → built-in list → 128 000 (context_windows.ts) */
export function contextWindow(s: Partial<Pick<AgentLoopSettings, "contextWindow">>, model?: string): number {
  if (s.contextWindow) return s.contextWindow;
  return model ? contextWindowInfo(s, model).tokens : config.contextWindow;
}

/** Tokens at which the summary starts. */
export function compactBudget(s: Partial<Pick<AgentLoopSettings, "contextWindow" | "compactAt">>, model?: string): number {
  const at = typeof s.compactAt === "number" && Number.isFinite(s.compactAt) ? s.compactAt : 80;
  return Math.floor((contextWindow(s, model) * at) / 100);
}

/** Tokens at which old tool output is trimmed inside a turn (auto-summary off: only right before the limit). */
export function trimBudget(s: Partial<Pick<AgentLoopSettings, "contextWindow" | "compactAt" | "autoCompact">>, model?: string): number {
  return s.autoCompact === false ? Math.floor(contextWindow(s, model) * 0.95) : compactBudget(s, model);
}

export const tokensOf = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

function messageChars(m: ChatMessage): number {
  return m.content.length + (m.toolResult?.length ?? 0) + (m.toolCall ? JSON.stringify(m.toolCall.args ?? {}).length + m.toolCall.name.length : 0);
}

export function estimateMessageTokens(messages: ChatMessage[]): number {
  return tokensOf(messages.reduce((n, m) => n + messageChars(m), 0));
}

function rowChars(r: MessageRow): number {
  return r.content.length + (r.tool_args?.length ?? 0) + (r.tool_result?.length ?? 0);
}

/**
 * Inside a turn: cut old tool output short until the messages fit `budgetTokens` (the newest results stay whole).
 * Returns the same array when nothing needs to change.
 */
export function trimToolOutput(messages: ChatMessage[], budgetTokens: number, lang?: UiLang): ChatMessage[] {
  let total = estimateMessageTokens(messages);
  if (total <= budgetTokens) return messages;
  const toolIdx = messages.flatMap((m, i) => (m.role === "tool" ? [i] : []));
  const trimmable = toolIdx.slice(0, Math.max(0, toolIdx.length - KEEP_TOOL_RESULTS));
  if (!trimmable.length) return messages;
  const out = [...messages];
  const note = pick(lang, "[… hasil tool lama dipangkas agar muat di context]", "[… old tool output trimmed to fit the context]");
  for (const i of trimmable) {
    const m = out[i];
    const text = m.toolResult ?? "";
    if (text.length <= TRIMMED_TOOL_CHARS + note.length) continue;
    const short = `${text.slice(0, TRIMMED_TOOL_CHARS)}\n${note}`;
    total -= tokensOf(text.length - short.length);
    out[i] = { ...m, toolResult: short, images: undefined };
    if (total <= budgetTokens) break;
  }
  return out;
}

export const SUMMARY_PROMPT =
  "You summarize a conversation between a user and Raffia (an AI agent) so the work can continue without the old messages. " +
  "Write in the language the user writes in, as short bullet points, at most ~800 words. Always include: the user's goals and requests, " +
  "decisions and preferences already agreed on (including answers to questions), files created/changed/deleted (full paths), " +
  "important commands or results, open problems, and the next steps. If there is a previous summary, merge its content in. " +
  "Do not add new information and do not greet: write only the summary.";

/** The older messages as plain text for the summarizer (tool output clipped so the transcript fits). */
export function buildTranscript(rows: MessageRow[], maxChars: number): string {
  const render = (toolClip: number, textClip: number) =>
    rows
      .map((r) => {
        const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)} […]` : s);
        if (r.role === "user") return `User: ${clip(r.content, textClip)}`;
        if (r.role === "assistant" && r.tool_name) {
          const said = r.content.trim() ? `Raffia: ${clip(r.content, textClip)}\n` : "";
          return `${said}Raffia used tool ${r.tool_name}(${clip(r.tool_args ?? "", 300)})`;
        }
        if (r.role === "tool") return `Tool result: ${clip(r.tool_result ?? "", toolClip)}`;
        return `Raffia: ${clip(r.content, textClip)}`;
      })
      .join("\n\n");
  for (const [toolClip, textClip] of [
    [1500, 6000],
    [600, 3000],
    [200, 1500],
    [80, 600],
  ]) {
    const text = render(toolClip, textClip);
    if (text.length <= maxChars) return text;
  }
  // Still too long: the newest part wins (older content is mostly in the previous summary anyway)
  const text = render(80, 600);
  return `[…]\n${text.slice(text.length - maxChars)}`;
}

export interface CompactResult {
  /** Stored id of the first user message that is still sent word for word */
  fromTurnId: number;
  /** Messages now covered by the summary */
  summarized: number;
  summaryChars: number;
  /** Summary requests that succeeded (the older part went in this many pieces) */
  parts: number;
  /** Older messages left out of the model's memory because summarizing them failed (compactDropOnFail) */
  dropped?: number;
  /** Mode "drop": the older messages were left out on purpose (no summary request) */
  droppedAll?: boolean;
  /** Messages the model no longer sees word for word (everything before fromTurnId) */
  count: number;
  /** Why summarizing (part of) the older messages failed */
  error?: string;
}

export interface CompactProgress {
  /** Pieces summarized so far */
  done: number;
  /** Pieces in total (grows when a failing piece is split) */
  total: number;
}

export interface CompactOptions {
  store: RaffiaStore;
  convId: string;
  model: string;
  endpoint?: LlmEndpoint;
  streamFn?: StreamChatFn;
  signal?: AbortSignal;
  settings: AgentLoopSettings;
  /** Summarize even below the threshold ("Summarize now") */
  force?: boolean;
  /** Extra tokens each request carries (system prompt, tool list) */
  overheadTokens?: number;
  /** Tokens of the summary call (added to the session's totals) */
  onUsage?: (u: CallUsage) => void;
  /** Real tokens per estimated token of this chat (see clampRatio); 1 when unknown */
  tokenRatio?: number;
  /** After each piece */
  onProgress?: (p: CompactProgress) => void;
  /** Wait before retrying a failed piece (tests use 0) */
  retryDelayMs?: number;
  /** See IDLE_TIMEOUT_MS (tests use a short one) */
  idleTimeoutMs?: number;
  /** Language of the reasons shown to the user */
  lang?: UiLang;
  /** The chat's model, when the summary is written by another one (sizes follow the chat's model) */
  chatModel?: string;
  /** Leave the older messages out without a summary (default: when compactMode is "drop" and not forced) */
  dropOnly?: boolean;
}

/** Tokens the next request would roughly use (summary + pinned messages before it + messages after it + overhead). */
export function conversationTokens(store: RaffiaStore, convId: string, overheadTokens = 0): number {
  const summary = store.getSummary(convId);
  const pinned = summary ? pinnedPrompt(store.pinnedBeforeSummary(convId)) : "";
  return estimateMessageTokens(store.getAgentMessages(convId)) + tokensOf((summary?.content.length ?? 0) + pinned.length) + overheadTokens;
}

export function shouldCompact(o: CompactOptions): boolean {
  if (o.force) return true;
  if (!o.settings.autoCompact) return false;
  return conversationTokens(o.store, o.convId, o.overheadTokens) * clampRatio(o.tokenRatio) >= compactBudget(o.settings, o.chatModel ?? o.model);
}

/** Rough size of a stored message in the summarizer's transcript (first clip level of buildTranscript). */
function transcriptChars(r: MessageRow): number {
  if (r.role === "tool") return Math.min(r.tool_result?.length ?? 0, 1500) + 16;
  return Math.min(r.content.length, 6000) + (r.tool_name ? Math.min(r.tool_args?.length ?? 0, 300) + 40 : 10);
}

/** Splits rows (starting at a turn) into turns: a steering message stays with the turn it was sent in. */
function splitTurns(rows: MessageRow[]): MessageRow[][] {
  const turns: MessageRow[][] = [];
  for (const r of rows) {
    if (isTurnStart(r) || !turns.length) turns.push([r]);
    else turns[turns.length - 1].push(r);
  }
  return turns;
}

/** Whole turns grouped into pieces of at most `maxChars` (a bigger single turn is a piece of its own). */
function groupTurns(turns: MessageRow[][], maxChars: number): MessageRow[][][] {
  const pieces: MessageRow[][][] = [];
  let cur: MessageRow[][] = [];
  let size = 0;
  for (const t of turns) {
    const n = t.reduce((x, r) => x + transcriptChars(r), 0);
    if (cur.length && size + n > maxChars) {
      pieces.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(t);
    size += n;
  }
  if (cur.length) pieces.push(cur);
  return pieces;
}

const quietError = (lang: UiLang | undefined, ms: number) =>
  pick(lang, `model tidak menjawab selama ${Math.round(ms / 1000)} detik`, `no answer from the model for ${Math.round(ms / 1000)} s`);

const NOT_RETRYABLE = /\b(401|403|404)\b|unauthori[sz]ed|invalid api key|incorrect api key|model not found|does not exist/i;

const errorText = (e: unknown) => ((e as Error)?.message ?? String(e)).trim() || "error";

/** One summary request: the previous summary + one piece. Fails on an empty answer or when the provider goes quiet. */
class QuietError extends Error {}

async function summarizePiece(o: CompactOptions, previous: string | undefined, rows: MessageRow[], maxChars: number): Promise<string> {
  const transcript = buildTranscript(rows, maxChars);
  const input = (previous ? `Previous summary:\n${previous}\n\n` : "") + `Conversation to summarize:\n${transcript}`;
  const streamFn = o.streamFn ?? streamChat;
  const idle = new AbortController();
  const idleMs = o.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), idleMs);
  };
  const signal = o.signal ? AbortSignal.any([o.signal, idle.signal]) : idle.signal;
  let text = "";
  let done = "";
  try {
    arm();
    const stream = streamFn(
      [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: input },
      ],
      [],
      o.model,
      signal,
      o.endpoint,
      // The user's sampling (some models reject a custom temperature; reasoning models need room for thinking)
      { temperature: o.settings.temperature, maxTokens: null }
    );
    for await (const chunk of stream) {
      arm();
      if (idle.signal.aborted) break;
      if (chunk.type === "text" && chunk.text) text += chunk.text;
      else if (chunk.type === "done" && chunk.text) done = chunk.text;
      else if (chunk.type === "usage" && chunk.usage) o.onUsage?.(chunk.usage);
    }
  } catch (e) {
    if (idle.signal.aborted && !o.signal?.aborted) throw new QuietError(quietError(o.lang, idleMs));
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (idle.signal.aborted && !o.signal?.aborted) throw new QuietError(quietError(o.lang, idleMs));
  // Some reasoning models put their thinking in the text: keep only the summary
  const summary = (text || done).replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!summary) throw new Error(pick(o.lang, "model mengirim ringkasan kosong", "the model sent an empty summary"));
  return summary;
}

/**
 * Summarize the older turns of a chat. The newest turns that fit KEEP_RATIO of the window stay (always at least
 * the last turn). The older part goes in pieces, oldest first; each finished piece is saved right away.
 * Returns null when there is nothing older to summarize. Throws when not a single piece could be summarized and
 * nothing was left out (see `compactDropOnFail`; never for "Summarize now", which passes `force`).
 */
export async function compactConversation(o: CompactOptions): Promise<CompactResult | null> {
  const window = contextWindow(o.settings, o.chatModel ?? o.model);
  const previous = o.store.getSummary(o.convId);
  const rows = o.store.getMessageRows(o.convId).filter((r) => r.id > (previous?.uptoId ?? 0));
  // Cut only where a turn starts (a steering message belongs to the turn it was sent in)
  const userIdx = rows.flatMap((r, i) => (isTurnStart(r) ? [i] : []));
  if (userIdx.length < 2) return null;

  // Newest turns first, while they fit the keep budget; the last turn always stays. With a set number of turns
  // to keep, exactly that many stay (still at most what fits ~half of the window, so the request fits).
  const keepBudget = (window * (o.settings.compactKeepTurns > 0 ? 0.5 : KEEP_RATIO)) / clampRatio(o.tokenRatio);
  const keepTurns = o.settings.compactKeepTurns > 0 ? o.settings.compactKeepTurns : Infinity;
  let cut = userIdx[userIdx.length - 1];
  let kept = tokensOf(rows.slice(cut).reduce((n, r) => n + rowChars(r), 0));
  for (let k = userIdx.length - 2, turns = 1; k >= 1 && turns < keepTurns; k--, turns++) {
    const start = userIdx[k];
    const add = tokensOf(rows.slice(start, cut).reduce((n, r) => n + rowChars(r), 0));
    if (kept + add > keepBudget) break;
    kept += add;
    cut = start;
  }
  const older = rows.slice(0, cut);
  if (!older.length) return null;
  const count = o.store.getMessageRows(o.convId).filter((r) => r.id < rows[cut].id).length;

  // "Buang yang lama": no summary request (free): the older part is simply left out, with a note for the model
  if (o.dropOnly ?? (o.settings.compactMode === "drop" && !o.force)) {
    const note = dropNote(older.length, true);
    const content = previous ? `${previous.content}\n\n${note}` : note;
    o.store.setSummary(o.convId, older[older.length - 1].id, content);
    return { fromTurnId: rows[cut].id, summarized: 0, summaryChars: content.length, parts: 0, dropped: older.length, droppedAll: true, count };
  }

  const pieceTokens = Math.max(CHUNK_TOKENS_MIN, Math.min(CHUNK_TOKENS_MAX, Math.floor((window * TRANSCRIPT_RATIO) / clampRatio(o.tokenRatio))));
  const queue = groupTurns(splitTurns(older), pieceTokens * CHARS_PER_TOKEN).map((turns) => ({ turns, maxChars: pieceTokens * CHARS_PER_TOKEN }));
  let summary = previous?.content;
  let coveredId = previous?.uptoId ?? 0;
  let covered = 0;
  let parts = 0;
  let failures = 0;
  let quiet = 0;
  let lastError: string | undefined;
  let total = queue.length;
  while (queue.length) {
    const piece = queue[0];
    const pieceRows = piece.turns.flat();
    try {
      const next = await summarizePiece(o, summary, pieceRows, piece.maxChars);
      if (o.signal?.aborted) throw new Error("aborted");
      queue.shift();
      summary = next;
      coveredId = pieceRows[pieceRows.length - 1].id;
      covered += pieceRows.length;
      parts += 1;
      o.store.setSummary(o.convId, coveredId, summary);
      o.onProgress?.({ done: parts, total });
    } catch (e) {
      if (o.signal?.aborted) throw e;
      lastError = errorText(e);
      failures += 1;
      if (e instanceof QuietError) quiet += 1;
      // A wrong key or model does not get better with smaller pieces; a provider that went quiet twice is not
      // waited for again (each wait is IDLE_TIMEOUT_MS)
      if (failures >= MAX_FAILURES || quiet >= 2 || NOT_RETRYABLE.test(lastError)) break;
      // Smaller next time: split the piece in two (by turns), or clip a single turn harder
      if (piece.turns.length > 1) {
        const half = Math.ceil(piece.turns.length / 2);
        queue.splice(0, 1, { turns: piece.turns.slice(0, half), maxChars: piece.maxChars }, { turns: piece.turns.slice(half), maxChars: piece.maxChars });
        total += 1;
      } else if (piece.maxChars / 2 >= CHUNK_TOKENS_MIN * CHARS_PER_TOKEN) {
        piece.maxChars = Math.floor(piece.maxChars / 2);
      } else break;
      const wait = o.retryDelayMs ?? 2_000 * failures;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (o.signal?.aborted) throw new Error("aborted");
    }
  }
  const lastOlder = older[older.length - 1];
  const base = { summarized: covered + (previous ? 1 : 0), parts, count };
  if (!queue.length) return { ...base, fromTurnId: rows[cut].id, summaryChars: summary!.length };

  // Some of the older part is still not summarized
  const left = rows.filter((r) => r.id > coveredId && r.id <= lastOlder.id).length;
  if (!o.force && o.settings.compactDropOnFail) {
    const note = dropNote(left, false);
    const content = summary ? `${summary}\n\n${note}` : note;
    o.store.setSummary(o.convId, lastOlder.id, content);
    return { ...base, fromTurnId: rows[cut].id, summaryChars: content.length, dropped: left, error: lastError };
  }
  if (parts > 0) {
    // What was done stays; the model sees the rest word for word
    const from = rows.find((r) => r.id > coveredId && isTurnStart(r));
    const fromId = from?.id ?? rows[cut].id;
    const partCount = o.store.getMessageRows(o.convId).filter((r) => r.id < fromId).length;
    return { ...base, count: partCount, fromTurnId: fromId, summaryChars: summary!.length, error: lastError };
  }
  throw new Error(lastError ?? "summary failed");
}

/** The note the model gets for messages left out (they stay stored: search_chats finds them again) */
export function dropNote(n: number, onPurpose: boolean): string {
  return (
    `${DROP_NOTE_START} to fit the context window: ${n} message(s) ${onPurpose ? DROP_ON_PURPOSE : "could not be summarized"}. ` +
    "They are still stored: use the search_chats tool (scope this) to look up details from earlier, or ask the user.]"
  );
}

/** Pinned messages from before the summary: they go to the model word for word (clipped when huge) */
export function pinnedPrompt(rows: { content: string }[]): string {
  if (!rows.length) return "";
  const items = rows.map((r) => `- ${r.content.length > 4_000 ? `${r.content.slice(0, 4_000)} […]` : r.content}`);
  return "## Pinned messages\nThe user pinned these earlier messages so they are always remembered word for word:\n" + items.join("\n");
}

/** For the system prompt: what the model gets instead of the summarized messages. */
export function summaryPrompt(content: string): string {
  return (
    "## Summary of the earlier conversation\n" +
    "The older messages of this session were summarized automatically (the original messages are no longer sent, but they are still stored: " +
    "search_chats with scope this finds details from them). Continue the work based on this summary:\n" +
    content
  );
}
