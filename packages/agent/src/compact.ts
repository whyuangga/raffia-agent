/**
 * Long chats near the model's context limit.
 *
 * 1. Summary (between turns): when the chat would use more than `compactAt` % of the context window, the older
 *    turns are summarized by the chat's own model. The summary replaces them for the model (system prompt); the
 *    app keeps showing the whole history with a marker. The newest turns stay word for word.
 * 2. Trimming (inside a turn): a long tool loop can outgrow the window on its own. Before each model call, old
 *    tool output is cut short (the newest results stay whole) until the request fits again. Nothing stored changes.
 *
 * Sizes are estimated at ~4 characters per token, like the context ring in the app.
 */
import type { AgentLoopSettings, CallUsage, ChatMessage, UiLang } from "@raffia/shared";
import { config } from "./config.js";
import { isTurnStart, type MessageRow, type RaffiaStore } from "./db.js";
import { streamChat, type LlmEndpoint, type StreamChatFn } from "./llm.js";
import { pick } from "./i18n.js";

export const CHARS_PER_TOKEN = 4;
/** Share of the window the newest turns may keep word for word after a summary */
const KEEP_RATIO = 0.3;
/** Share of the window the transcript sent to the summarizer may use */
const TRANSCRIPT_RATIO = 0.5;
/** Old tool output is cut to this many characters when a turn grows too big */
const TRIMMED_TOOL_CHARS = 400;
/** The newest tool results that are never trimmed */
const KEEP_TOOL_RESULTS = 3;

export function contextWindow(s: Partial<Pick<AgentLoopSettings, "contextWindow">>): number {
  return s.contextWindow ?? config.contextWindow;
}

/** Tokens at which the summary starts. */
export function compactBudget(s: Partial<Pick<AgentLoopSettings, "contextWindow" | "compactAt">>): number {
  const at = typeof s.compactAt === "number" && Number.isFinite(s.compactAt) ? s.compactAt : 80;
  return Math.floor((contextWindow(s) * at) / 100);
}

/** Tokens at which old tool output is trimmed inside a turn (auto-summary off: only right before the limit). */
export function trimBudget(s: Partial<Pick<AgentLoopSettings, "contextWindow" | "compactAt" | "autoCompact">>): number {
  return s.autoCompact === false ? Math.floor(contextWindow(s) * 0.95) : compactBudget(s);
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
  "Write in the language the user writes in, as short bullet points, at most ~500 words. Always include: the user's goals and requests, " +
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
}

/** Tokens the next request would roughly use (summary + messages after it + overhead). */
export function conversationTokens(store: RaffiaStore, convId: string, overheadTokens = 0): number {
  const summary = store.getSummary(convId);
  return estimateMessageTokens(store.getAgentMessages(convId)) + tokensOf(summary?.content.length ?? 0) + overheadTokens;
}

export function shouldCompact(o: CompactOptions): boolean {
  if (o.force) return true;
  if (!o.settings.autoCompact) return false;
  return conversationTokens(o.store, o.convId, o.overheadTokens) >= compactBudget(o.settings);
}

/**
 * Summarize the older turns of a chat. The newest turns that fit KEEP_RATIO of the window stay (always at least
 * the last turn). Returns null when there is nothing older to summarize or the model gave no summary.
 */
export async function compactConversation(o: CompactOptions): Promise<CompactResult | null> {
  const window = contextWindow(o.settings);
  const previous = o.store.getSummary(o.convId);
  const rows = o.store.getMessageRows(o.convId).filter((r) => r.id > (previous?.uptoId ?? 0));
  // Cut only where a turn starts (a steering message belongs to the turn it was sent in)
  const userIdx = rows.flatMap((r, i) => (isTurnStart(r) ? [i] : []));
  if (userIdx.length < 2) return null;

  // Newest turns first, while they fit the keep budget; the last turn always stays
  const keepBudget = window * KEEP_RATIO;
  let cut = userIdx[userIdx.length - 1];
  let kept = tokensOf(rows.slice(cut).reduce((n, r) => n + rowChars(r), 0));
  for (let k = userIdx.length - 2; k >= 1; k--) {
    const start = userIdx[k];
    const add = tokensOf(rows.slice(start, cut).reduce((n, r) => n + rowChars(r), 0));
    if (kept + add > keepBudget) break;
    kept += add;
    cut = start;
  }
  const older = rows.slice(0, cut);
  if (!older.length) return null;

  const transcript = buildTranscript(older, Math.floor(window * TRANSCRIPT_RATIO * CHARS_PER_TOKEN));
  const input =
    (previous ? `Previous summary:\n${previous.content}\n\n` : "") + `Conversation to summarize:\n${transcript}`;
  const streamFn = o.streamFn ?? streamChat;
  let text = "";
  let done = "";
  const stream = streamFn(
    [
      { role: "system", content: SUMMARY_PROMPT },
      { role: "user", content: input },
    ],
    [],
    o.model,
    o.signal,
    o.endpoint,
    // The user's sampling (some models reject a custom temperature; reasoning models need room for thinking)
    { temperature: o.settings.temperature, maxTokens: null }
  );
  for await (const chunk of stream) {
    if (chunk.type === "text" && chunk.text) text += chunk.text;
    else if (chunk.type === "done" && chunk.text) done = chunk.text;
    else if (chunk.type === "usage" && chunk.usage) o.onUsage?.(chunk.usage);
  }
  // Some reasoning models put their thinking in the text: keep only the summary
  const summary = (text || done).replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!summary || o.signal?.aborted) return null;
  const upto = older[older.length - 1].id;
  o.store.setSummary(o.convId, upto, summary);
  return { fromTurnId: rows[cut].id, summarized: older.length + (previous ? 1 : 0), summaryChars: summary.length };
}

/** For the system prompt: what the model gets instead of the summarized messages. */
export function summaryPrompt(content: string): string {
  return (
    "## Summary of the earlier conversation\n" +
    "The older messages of this session were summarized automatically (the original messages are no longer sent). Continue the work based on this summary:\n" +
    content
  );
}
