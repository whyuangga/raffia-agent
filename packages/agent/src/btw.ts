/**
 * "/btw": a quick side question about the current chat, asked while the agent may still be working.
 *
 * - The model sees the chat so far (as a plain transcript, plus the summary of older turns) and the question.
 * - No tools: it only answers. Nothing is stored: the question and the answer are not part of the chat, so they
 *   never reach the agent's context.
 * - The running turn is not touched (no stop, no steering, no queue).
 */
import type { AgentLoopSettings, CallUsage, UiLang } from "@raffia/shared";
import { buildTranscript, CHARS_PER_TOKEN, contextWindow } from "./compact.js";
import type { RaffiaStore } from "./db.js";
import { streamChat, type LlmEndpoint, type OpenAIMessageParam, type StreamChatFn } from "./llm.js";
import { nowPrompt } from "./agent.js";

/** Longest side question that is sent (characters) */
export const BTW_MAX_QUESTION = 4_000;
/** Share of the context window the transcript may use */
const TRANSCRIPT_RATIO = 0.5;

export const BTW_PROMPT =
  "You are Raffia, a personal AI agent. The user asks a quick side question (\"by the way\") about the conversation below, " +
  "possibly while you are still working on their task. Answer only that question, briefly and directly, from the conversation " +
  "and your general knowledge. You cannot use tools, run commands, open files or change anything in this answer. If the question " +
  "needs that, say so in one sentence and suggest sending it as a normal message. Do not continue or restart the task, and do " +
  "not repeat the whole conversation. This answer is not saved in the chat. Reply in the language the user writes in.";

export interface BtwOptions {
  store: RaffiaStore;
  convId: string;
  question: string;
  model: string;
  endpoint?: LlmEndpoint;
  streamFn?: StreamChatFn;
  signal?: AbortSignal;
  settings: AgentLoopSettings;
  /** The agent is working on this chat right now (the transcript may stop mid-task) */
  running?: boolean;
  /** What the agent is writing right now (not saved yet) */
  liveText?: string;
  lang?: UiLang;
  /** The answer so far (thinking blocks removed), after each piece of text */
  onText?: (text: string) => void;
  onUsage?: (u: CallUsage) => void;
}

/** The request for the side question: system prompt + one user message with the transcript and the question. */
export function btwMessages(o: Pick<BtwOptions, "store" | "convId" | "question" | "settings" | "running" | "liveText"> & { model?: string }): OpenAIMessageParam[] {
  const summary = o.store.getSummary(o.convId);
  const rows = o.store.getMessageRows(o.convId).filter((r) => r.id > (summary?.uptoId ?? 0));
  const maxChars = Math.floor(contextWindow(o.settings, o.model) * TRANSCRIPT_RATIO * CHARS_PER_TOKEN);
  const transcript = rows.length ? buildTranscript(rows, maxChars) : "(no messages yet)";
  const live = visibleAnswer(o.liveText ?? "").trim();
  const parts = [
    summary ? `Summary of the earlier conversation:\n${summary.content}` : "",
    `Conversation so far:\n${transcript}`,
    o.running ? "(Raffia is still working on the latest request right now, so the conversation may stop mid-task.)" : "",
    o.running && live ? `What Raffia is writing right now (unfinished):\n${live}` : "",
    `---\nSide question from the user (answer only this):\n${o.question.slice(0, BTW_MAX_QUESTION)}`,
  ];
  return [
    { role: "system", content: `${BTW_PROMPT}\n${nowPrompt()}` },
    { role: "user", content: parts.filter(Boolean).join("\n\n") },
  ];
}

/** Text without reasoning blocks; an unfinished `<think>` hides everything after it (it is still thinking). */
export function visibleAnswer(text: string): string {
  const closed = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const open = closed.search(/<think>/i);
  return (open >= 0 ? closed.slice(0, open) : closed).replace(/^\s+/, "");
}

/** Asks the side question; resolves with the whole answer (empty when the model gave none). */
export async function askBtw(o: BtwOptions): Promise<string> {
  const streamFn = o.streamFn ?? streamChat;
  let text = "";
  let done = "";
  let shown = "";
  const stream = streamFn(btwMessages(o), [], o.model, o.signal, o.endpoint, {
    temperature: o.settings.temperature,
    // Reasoning models need room to think: no cap, like the summary
    maxTokens: null,
  });
  for await (const chunk of stream) {
    if (chunk.type === "text" && chunk.text) {
      text += chunk.text;
      const next = visibleAnswer(text);
      if (next !== shown) {
        shown = next;
        o.onText?.(shown);
      }
    } else if (chunk.type === "done" && chunk.text) done = chunk.text;
    else if (chunk.type === "usage" && chunk.usage) o.onUsage?.(chunk.usage);
  }
  const answer = visibleAnswer(text || done).trim();
  if (answer && answer !== shown) o.onText?.(answer);
  return answer;
}
