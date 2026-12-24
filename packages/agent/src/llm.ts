// Types only: the SDK itself is loaded on the first model call (faster start-up of the server)
import type OpenAI from "openai";
import type { CallUsage } from "@raffia/shared";
import type { ChatMessage, ThinkingLevel } from "@raffia/shared";
import { isOpenRouter, thinkingLevels } from "@raffia/shared";
import { config } from "./config.js";
import { keyOrder, keyProblem, restKey, type PoolKey } from "./key_pool.js";
import type { ProviderKeyMode } from "@raffia/shared";

/** A function tool (Raffia only sends function tools, never "custom" free-text tools) */
export type ToolSchema = OpenAI.Chat.Completions.ChatCompletionFunctionTool;

export interface StreamYield {
  type: "text" | "tool_call" | "usage" | "notice" | "thought" | "alive" | "done";
  text?: string;
  name?: string;
  args?: Record<string, unknown>;
  /** type "usage" (just before "done"): tokens of this call */
  usage?: CallUsage;
  /** type "notice": the chosen thinking level was not sent (the model rejected it) / the next API key took over */
  notice?: "thinking_unsupported" | "key_switched";
  /** type "notice" "key_switched": name of the key now used */
  label?: string;
  /** type "thought": how long the model thought before its answer started (ms) */
  ms?: number;
}

/** While the model streams only thinking, an "alive" chunk at most this often (so callers can tell it is not stuck) */
const ALIVE_EVERY_MS = 10_000;

/** Providers (base URLs) that rejected `stream_options`: asked without it from then on. */
const noUsageOption = new Set<string>();
/** Thinking levels a model rejected ("baseUrl|model|level"): asked without it from then on.
 *  Per level: a model that refuses "off" (reasoning_effort "none") may still take "high". */
const noThinking = new Set<string>();

/** Request fields for a thinking level; null = send nothing ("auto", or a model without thinking control). */
export function thinkingParams(level: ThinkingLevel | undefined, model: string, baseUrl: string): Record<string, unknown> | null {
  if (!level || level === "auto" || !thinkingLevels(model, baseUrl)?.includes(level)) return null;
  if (isOpenRouter(baseUrl)) return { reasoning: level === "off" ? { enabled: false } : { effort: level } };
  return { reasoning_effort: level === "off" ? "none" : level };
}

/** A 400/422 that names an unknown or unsupported request field (or value) */
const rejected = (e: unknown, words: RegExp) => {
  const status = (e as { status?: number })?.status;
  return (status === 400 || status === 422) && words.test(String((e as Error)?.message ?? ""));
};
const USAGE_WORDS = /stream_options|include_usage/i;
const THINKING_WORDS = /reasoning|effort|thinking/i;
/** Words of a "field not allowed" error (the stream_options fallback has used these since the start) */
const UNKNOWN_FIELD = /unrecognized|unknown|extra|additional|not permitted|unsupported/i;
/** …plus the wider wording some providers use for a value they don't take (only blamed on the thinking level) */
const UNKNOWN_VALUE = /unrecognized|unknown|extra|additional|not permitted|unsupported|not supported|invalid/i;
/** An error that names another field is not about the thinking level */
const OTHER_FIELD = /temperature|max_tokens|max_completion_tokens|tool|stream_options|messages/i;

/** Token counts in an OpenAI-compatible `usage` object (cached input: OpenAI/Groq/OpenRouter, DeepSeek, Moonshot). */
export function parseUsage(raw: unknown): { input: number; output: number; cached?: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const input = num(u.prompt_tokens) ?? num(u.input_tokens);
  const output = num(u.completion_tokens) ?? num(u.output_tokens);
  if (input === undefined && output === undefined) return null;
  const details = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
  const cached = num(details?.cached_tokens) ?? num(u.prompt_cache_hit_tokens) ?? num(u.cached_tokens);
  return { input: input ?? 0, output: output ?? 0, ...(cached !== undefined ? { cached } : {}) };
}

/** A streamed piece of the model's thinking (DeepSeek/Qwen `reasoning_content`, OpenRouter `reasoning` / `reasoning_details`). */
export function hasReasoning(delta: unknown): boolean {
  if (!delta || typeof delta !== "object") return false;
  const d = delta as { reasoning_content?: unknown; reasoning?: unknown; reasoning_details?: unknown };
  const text = (v: unknown) => typeof v === "string" && v.length > 0;
  return text(d.reasoning_content) || text(d.reasoning) || (Array.isArray(d.reasoning_details) && d.reasoning_details.length > 0);
}

/** Thinking tokens a provider counted but did not show (OpenAI o-series / GPT-5 `completion_tokens_details.reasoning_tokens`). */
export function reasoningTokens(raw: unknown): number {
  if (!raw || typeof raw !== "object") return 0;
  const d = (raw as { completion_tokens_details?: { reasoning_tokens?: unknown }; output_tokens_details?: { reasoning_tokens?: unknown } });
  const v = d.completion_tokens_details?.reasoning_tokens ?? d.output_tokens_details?.reasoning_tokens;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Rough token count of a text (no tokenizer: about 4 characters per token). */
const estimateTokens = (chars: number) => Math.ceil(chars / 4);
/** Characters an attached picture counts as in the estimate (~1100 tokens, a 1280-px picture), not its base64 size */
const IMAGE_CHARS = 4400;
/** Size of the request for the estimate, with each `data:` picture counted as IMAGE_CHARS */
export function estimateChars(v: unknown): number {
  let images = 0;
  const json = JSON.stringify(v, (k, x) => (k === "url" && typeof x === "string" && x.startsWith("data:") ? (images++, "") : x));
  return (json?.length ?? 0) + images * IMAGE_CHARS;
}

/** Output speed; null for answers too short or too fast to measure honestly. */
export function tokensPerSecond(output: number, ms: number): number | undefined {
  if (output < 16 || ms < 250) return undefined;
  return Math.round((output / ms) * 1000);
}

const SYSTEM_PROMPT = `You are Raffia, a fast, minimal personal AI agent.
Code is modern magic — be concise, accurate, and practical. Answer in the user's language.
Built-in tools (use only when helpful):
- web_search: search the web for current information; then read promising pages with web_fetch
- web_fetch: fetch the readable text of an HTTP/HTTPS URL (blocked/JS-only/PDF pages fall back to Parallel's free reader)
- read_file / search_files: read inside the workspace folder
- shell: the user's own shell, started in the workspace, limited by the chat's access mode (see below)
- browser (built-in plugin): the user's own desktop Chrome/Edge/Brave over CDP. Start with action "snapshot" to get
  numbered interactive elements, then click/type with ref=<number>. Risky actions ask the user for approval.
- use_skill / list_skills: agent skills (SKILL.md playbooks) installed in Raffia — see the skill index below
- preview_skills / install_skill / set_skill: find skills in a GitHub repo, awesome list or folder; install, enable/disable, uninstall
- save_skill: save a skill you write yourself (e.g. a browser "recipe" from browser action "recipe" when the user asks to save the steps)
- find_plugins / install_plugin / set_plugin: search, install, enable/disable, reload or uninstall DSH plugins (they add tools)
- memory: facts about the user saved across chats (see the Memory section below, when enabled)
- schedule_task / list_tasks / cancel_task: run a prompt automatically later or on a schedule ("tiap pagi jam 7 …"); each run's result arrives as a new chat
- manage_provider: add/edit/remove/test AI providers and their API keys when the user asks (an API key typed in chat is fine: it is saved and masked)
- change_setting: read or change Raffia's settings (default model, language, access mode, agent loop, web search, …); say what changed, it can be undone
- search_chats: look things up in older messages of this session (also ones summarized or left out of your context) or in other sessions
Managing skills/plugins runs directly in Full access and asks the user in the other modes. Only install what the user asked for or agreed to.
More tools may come from installed DeepSeek Harness (DSH) plugins; their schemas describe them.
When you used web results, mention the source URLs. Explain results clearly.`;

export type OpenAIMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export interface ToOpenAIOptions {
  /** Send tool images (browser screenshots) as image_url parts */
  vision?: boolean;
  /** Keep only the most recent N images; older ones become a text placeholder */
  maxImages?: number;
  /** Extra system context appended to the prompt (e.g. the workspace access mode) */
  systemExtra?: string;
}

export function toOpenAIMessages(messages: ChatMessage[], opts: ToOpenAIOptions = {}): OpenAIMessageParam[] {
  const system = opts.systemExtra ? `${SYSTEM_PROMPT}\n${opts.systemExtra}` : SYSTEM_PROMPT;
  const out: OpenAIMessageParam[] = [{ role: "system", content: system }];
  // Index of the first message whose images are still sent (newest maxImages images win).
  let budget = opts.vision ? Math.max(0, opts.maxImages ?? 2) : 0;
  const keepImages = new Set<number>();
  for (let i = messages.length - 1; i >= 0 && budget > 0; i--) {
    const n = messages[i].images?.length ?? 0;
    if (n > 0) {
      keepImages.add(i);
      budget -= n;
    }
  }
  messages.forEach((m, i) => {
    if (m.role === "tool") {
      out.push({
        role: "tool",
        content: m.toolResult ?? "",
        tool_call_id: m.toolCallId ?? "call_0",
      });
      if (m.images?.length && keepImages.has(i)) {
        // Tool messages are text-only in the Chat Completions API: attach the image in a user turn.
        out.push({
          role: "user",
          content: [
            { type: "text", text: `[Gambar dari hasil tool di atas (${m.images.length}) — dilampirkan otomatis oleh Raffia]` },
            ...m.images.map((img) => ({
              type: "image_url" as const,
              image_url: { url: `data:${img.mimeType};base64,${img.data}` },
            })),
          ],
        });
      }
    } else if (m.role === "assistant" && m.toolCall) {
      out.push({
        role: "assistant",
        content: m.content || null,
        tool_calls: [
          {
            id: m.toolCallId ?? "call_0",
            type: "function",
            function: {
              name: m.toolCall.name,
              arguments: JSON.stringify(m.toolCall.args ?? {}),
            },
          },
        ],
      });
    } else if (m.role === "user" && m.images?.length && keepImages.has(i)) {
      out.push({
        role: "user",
        content: [
          { type: "text", text: m.content },
          ...m.images.map((img) => ({
            type: "image_url" as const,
            image_url: { url: `data:${img.mimeType};base64,${img.data}` },
          })),
        ],
      });
    } else {
      out.push({
        role: m.role === "user" ? "user" : "assistant",
        content: m.content,
      });
    }
  });
  return out;
}

/** Endpoint + secret for one request (Settings → Models or .env). */
export interface LlmEndpoint {
  baseUrl: string;
  apiKey: string;
  /** Several keys of the provider: a key that is limited/refused hands over to the next one (same model) */
  keys?: PoolKey[];
  keyMode?: ProviderKeyMode;
  /** Id of the key set (the provider id) */
  poolId?: string;
}

/** Per-request sampling options (Settings → Agent loop). */
export interface StreamOptions {
  temperature?: number | null;
  maxTokens?: number | null;
  /** How hard a reasoning model thinks (the composer's model menu); absent/"auto" = nothing is sent */
  thinking?: ThinkingLevel;
}

export type StreamChatFn = (
  messages: OpenAIMessageParam[],
  tools: ToolSchema[],
  model: string,
  signal?: AbortSignal,
  endpoint?: LlmEndpoint,
  options?: StreamOptions
) => AsyncGenerator<StreamYield>;

export const streamChat: StreamChatFn = async function* (
  messages: OpenAIMessageParam[],
  tools: ToolSchema[],
  model: string,
  signal?: AbortSignal,
  endpoint?: LlmEndpoint,
  options: StreamOptions = {}
): AsyncGenerator<StreamYield> {
  const target = endpoint ?? { baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey };
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:|\/|$)/.test(target.baseUrl);
  if (!target.apiKey && !isLocal) {
    throw new Error(
      "API key belum diisi. Tambahkan provider di Settings → Models, atau isi LLM_API_KEY di file .env."
    );
  }

  const { default: OpenAIClient } = await import("openai");
  // Several keys: tried in turn on the same model (key_pool.ts)
  const pool = target.poolId ?? target.baseUrl;
  const keys = target.keys?.length ? keyOrder(pool, target.keys, target.keyMode) : [{ id: "main", label: "", key: target.apiKey }];
  let keyAt = 0;
  const makeClient = () =>
    new OpenAIClient({
      // Local servers (Ollama / LM Studio) accept any key; the SDK requires a non-empty string.
      apiKey: keys[keyAt].key || "raffia-local",
      baseURL: target.baseUrl,
      // With another key waiting, a limited key is not retried: the next key goes right away
      ...(keyAt < keys.length - 1 ? { maxRetries: 0 } : {}),
    });
  let client = makeClient();

  const thinkingKey = `${target.baseUrl}|${model}|${options.thinking ?? ""}`;
  const wanted = thinkingParams(options.thinking, model, target.baseUrl);
  const request = (withUsage: boolean, thinking: Record<string, unknown> | null) =>
    client.chat.completions.create(
      {
        model,
        messages,
        tools: tools.length ? tools : undefined,
        tool_choice: tools.length ? "auto" : undefined,
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        ...(typeof options.maxTokens === "number" ? { max_tokens: options.maxTokens } : {}),
        ...(thinking ?? {}),
        stream: true,
        // Token counts in the last chunk (the row under the chat box)
        ...(withUsage ? { stream_options: { include_usage: true } } : {}),
      },
      { signal }
    );
  const startedAt = Date.now();
  let withUsage = !noUsageOption.has(target.baseUrl);
  let thinking = wanted && !noThinking.has(thinkingKey) ? wanted : null;
  let thinkingDropped = Boolean(wanted && !thinking);
  let stream;
  // An older/stricter server may reject stream_options or the thinking level: ask again without it (and remember).
  // At most one retry per field, so a real error still surfaces.
  for (;;) {
    try {
      stream = await request(withUsage, thinking);
      break;
    } catch (e) {
      if (signal?.aborted) throw e;
      if (withUsage && rejected(e, USAGE_WORDS)) {
        noUsageOption.add(target.baseUrl);
        withUsage = false;
      } else if (thinking && (rejected(e, THINKING_WORDS) || rejected(e, UNKNOWN_VALUE)) && !rejected(e, OTHER_FIELD)) {
        noThinking.add(thinkingKey);
        thinking = null;
        thinkingDropped = true;
      } else if (withUsage && rejected(e, UNKNOWN_FIELD)) {
        noUsageOption.add(target.baseUrl);
        withUsage = false;
      } else if (keyAt < keys.length - 1 && keyProblem(e)) {
        restKey(pool, keys[keyAt].key, e);
        keyAt += 1;
        client = makeClient();
        yield { type: "notice", notice: "key_switched", label: keys[keyAt].label };
      } else throw e;
    }
  }
  if (thinkingDropped) yield { type: "notice", notice: "thinking_unsupported" };

  let text = "";
  const toolBuffers = new Map<number, { name: string; args: string }>();
  let reported: ReturnType<typeof parseUsage> = null;
  let firstAt = 0;
  // Thinking shown by the provider (reasoning text): from its first piece to the start of the answer
  let thinkFrom = 0;
  let answerAt = 0;
  let thoughtSent = false;
  let hiddenThinking = false;
  let lastAlive = Date.now();

  for await (const chunk of stream) {
    const usage = parseUsage((chunk as { usage?: unknown }).usage);
    if (usage) reported = usage;
    if (reasoningTokens((chunk as { usage?: unknown }).usage) > 0) hiddenThinking = true;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    const reasoning = hasReasoning(delta);
    if (reasoning && Date.now() - lastAlive >= ALIVE_EVERY_MS) {
      lastAlive = Date.now();
      yield { type: "alive" };
    }
    if (!firstAt && (delta.content || delta.tool_calls || reasoning)) firstAt = Date.now();
    if (reasoning && !thinkFrom && !answerAt) thinkFrom = Date.now();
    if (!answerAt && (delta.content || delta.tool_calls)) {
      answerAt = Date.now();
      if (thinkFrom) {
        thoughtSent = true;
        yield { type: "thought", ms: answerAt - thinkFrom };
      }
    }

    if (delta.content) {
      text += delta.content;
      yield { type: "text", text: delta.content };
    }

    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const cur = toolBuffers.get(idx) ?? { name: "", args: "" };
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        toolBuffers.set(idx, cur);
      }
    }
  }

  // Thought but never answered (cut off), or the provider hides the thinking and only counts it: the wait before the answer
  if (!thoughtSent && thinkFrom) yield { type: "thought", ms: Date.now() - thinkFrom };
  else if (!thoughtSent && answerAt && hiddenThinking) yield { type: "thought", ms: answerAt - startedAt };

  for (const [, call] of [...toolBuffers.entries()].sort((a, b) => a[0] - b[0])) {
    if (!call.name) continue;
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.args || "{}");
    } catch {
      args = {};
    }
    yield { type: "tool_call", name: call.name, args };
  }

  // Tokens of this call: as reported, else estimated from the text sizes
  const genMs = Date.now() - (firstAt || startedAt);
  const toolChars = [...toolBuffers.values()].reduce((n, c) => n + c.name.length + c.args.length, 0);
  const usage: CallUsage = reported
    ? { input: reported.input, output: reported.output, ...(reported.cached !== undefined ? { cached: reported.cached } : {}) }
    : {
        input: estimateTokens(estimateChars(messages) + (tools.length ? JSON.stringify(tools).length : 0)),
        output: estimateTokens(text.length + toolChars),
        estimated: true,
      };
  const tps = tokensPerSecond(usage.output, genMs);
  if (tps !== undefined) usage.tps = tps;
  yield { type: "usage", usage };

  yield { type: "done", text };
};
