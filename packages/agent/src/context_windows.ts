/**
 * Context window per model (plan item 33 parts 5 + 6), so switching to a model with a smaller window is safe.
 *
 * Where the size comes from, first match wins:
 *  1. Settings → Agent loop "Context window" typed by the user (one number for every model)
 *  2. LLM_CONTEXT_WINDOW in .env, when set
 *  3. learned: the provider's model list (OpenRouter `context_length`, vLLM `max_model_len`, …) or a provider error
 *     that names the limit ("maximum context length is 131072 tokens"), saved automatically
 *  4. a built-in list of well-known models
 *  5. 128 000
 */
import type { AgentLoopSettings, ContextWindowInfo } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";

const STORE_KEY = "contextWindows.v1";
const FALLBACK = 128_000;
const MIN = 4_000;
const MAX = 20_000_000;

let store: RaffiaStore | null = null;
let learned: Record<string, number> = {};

export function setContextWindowStore(s: RaffiaStore | null): void {
  store = s;
  learned = {};
  if (!s) return;
  try {
    const raw = JSON.parse(s.getSetting(STORE_KEY) ?? "{}") as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw)) if (typeof v === "number" && v >= MIN && v <= MAX) learned[k] = Math.round(v);
  } catch {
    learned = {};
  }
}

/** "openai/gpt-4o-mini" and "gpt-4o-mini" are the same model for the size */
export function modelKey(model: string): string {
  return model.trim().toLowerCase().replace(/^models\//, "");
}
const baseName = (model: string) => modelKey(model).split("/").pop() ?? modelKey(model);

/** Well-known families (conservative: the provider's own number wins when known) */
const KNOWN: [RegExp, number][] = [
  [/gpt-4\.1/, 1_047_576],
  [/gpt-5/, 400_000],
  [/gpt-4o|gpt-4-turbo|chatgpt-4o/, 128_000],
  [/\bo[134](-mini|-pro)?\b/, 200_000],
  [/claude-(opus|sonnet)-4|claude-sonnet-4/, 200_000],
  [/claude/, 200_000],
  [/gemini-(1\.5-pro|2\.\d|3)/, 1_048_576],
  [/gemini-1\.5-flash/, 1_048_576],
  [/gemini/, 1_000_000],
  [/deepseek-v4|deepseek-4/, 1_000_000],
  [/deepseek/, 128_000],
  [/qwen3-coder/, 256_000],
  [/qwen/, 128_000],
  [/kimi-k2/, 256_000],
  [/glm-4\.[5-9]|glm-5/, 128_000],
  [/grok-4/, 256_000],
  [/grok/, 128_000],
  [/llama-?4/, 1_000_000],
  [/llama-?3\.[1-3]/, 128_000],
  [/mistral-large|mistral-medium|codestral/, 128_000],
  [/minimax/, 1_000_000],
];

export function knownContextWindow(model: string): number | undefined {
  const name = baseName(model);
  for (const [re, n] of KNOWN) if (re.test(name)) return n;
  return undefined;
}

function save(): void {
  store?.setSetting(STORE_KEY, JSON.stringify(learned));
}

/** Remember a model's window (from a provider list or error). Returns true when it changed. */
export function learnContextWindow(model: string, tokens: number): boolean {
  const n = Math.round(tokens);
  if (!model.trim() || !(n >= MIN && n <= MAX)) return false;
  const key = modelKey(model);
  if (learned[key] === n) return false;
  learned[key] = n;
  save();
  return true;
}

/** Many at once (a provider's model list): saved in one write */
export function learnContextWindows(sizes: Record<string, number>): number {
  let changed = 0;
  for (const [model, tokens] of Object.entries(sizes)) {
    const n = Math.round(tokens);
    const key = modelKey(model);
    if (!key || !(n >= MIN && n <= MAX) || learned[key] === n) continue;
    learned[key] = n;
    changed += 1;
  }
  if (changed) save();
  return changed;
}

/** Sizes in a provider's /models answer: { data: [{ id, context_length | context_window | max_model_len | … }] } */
export function contextWindowsFromList(json: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const list = Array.isArray(json) ? json : Array.isArray((json as { data?: unknown })?.data) ? (json as { data: unknown[] }).data : Array.isArray((json as { models?: unknown })?.models) ? (json as { models: unknown[] }).models : [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : typeof o.name === "string" ? o.name : "";
    const top = o.top_provider as Record<string, unknown> | undefined;
    const n = [o.context_length, o.context_window, o.max_model_len, o.max_context_length, o.inputTokenLimit, o.input_token_limit, top?.context_length].find(
      (v) => typeof v === "number" && v >= MIN && v <= MAX
    ) as number | undefined;
    if (id && n) out[id.replace(/^models\//, "")] = Math.round(n);
  }
  return out;
}

/** The window a provider error names, e.g. "This model's maximum context length is 131072 tokens" */
export function contextWindowFromError(message: string): number | undefined {
  const m =
    /(?:maximum|max|maximal|limit(?:ed)?(?: to)?|context(?: window| length)?(?: of| is)?)[^0-9]{0,40}?(\d[\d,. ]{3,12})\s*(?:tokens?|token)/i.exec(message) ??
    /(\d[\d,.]{3,12})\s*(?:tokens?)\s*(?:context|maximum|limit)/i.exec(message);
  if (!m) return undefined;
  if (!/context|maximum|max|limit|token/i.test(message)) return undefined;
  const n = Number(m[1].replace(/[,. ]/g, ""));
  return n >= MIN && n <= MAX ? n : undefined;
}

/** A failed request: when the error names the model's limit, it is remembered. */
export function learnFromError(model: string, message: string): number | undefined {
  if (!/context|token/i.test(message)) return undefined;
  const n = contextWindowFromError(message);
  if (n && learnContextWindow(model, n)) return n;
  return undefined;
}

function envWindow(): number | undefined {
  const raw = process.env.LLM_CONTEXT_WINDOW;
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** The window used for a model, with where the number came from. */
export function contextWindowInfo(s: Partial<Pick<AgentLoopSettings, "contextWindow">>, model?: string): ContextWindowInfo {
  if (s.contextWindow) return { tokens: s.contextWindow, source: "settings" };
  const env = envWindow();
  if (env) return { tokens: env, source: "env" };
  if (model) {
    const key = modelKey(model);
    const hit = learned[key] ?? learned[baseName(model)] ?? Object.entries(learned).find(([k]) => k.split("/").pop() === baseName(model))?.[1];
    if (hit) return { tokens: hit, source: "provider" };
    const known = knownContextWindow(model);
    if (known) return { tokens: known, source: "known" };
  }
  return { tokens: FALLBACK, source: "default" };
}

/** Tests */
export function resetContextWindows(): void {
  learned = {};
}
