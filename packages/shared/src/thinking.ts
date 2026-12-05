// Thinking level ("how hard the model thinks"): chosen next to the model, remembered per model.
// Only reasoning models take it; everything else gets no control (and nothing changes).

export type ThinkingLevel = "auto" | "off" | "low" | "medium" | "high";

/** Every level, in menu order ("auto" = the provider's default, i.e. nothing is sent). */
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["auto", "off", "low", "medium", "high"];

export const isThinkingLevel = (v: unknown): v is ThinkingLevel =>
  typeof v === "string" && (THINKING_LEVELS as readonly string[]).includes(v);

/** OpenRouter takes `reasoning: { effort }`; every other OpenAI-compatible API takes `reasoning_effort`. */
export const isOpenRouter = (baseUrl?: string) => /(^|\/\/|\.)openrouter\.ai(:|\/|$)/i.test(baseUrl ?? "");

const EFFORT: ThinkingLevel[] = ["auto", "low", "medium", "high"];
const WITH_OFF: ThinkingLevel[] = ["auto", "off", "low", "medium", "high"];

/**
 * Levels this model accepts, or null when it has no thinking control.
 * Matched on the model id without its "vendor/" prefix ("openai/gpt-oss-120b" → "gpt-oss-120b").
 * "off" only where the model can really stop thinking (GPT-5.1+, Gemini Flash, hybrid models on OpenRouter).
 * A provider that still rejects the setting is handled by the agent (asked again without it).
 */
export function thinkingLevels(model: string, baseUrl?: string): ThinkingLevel[] | null {
  const m = model.trim().toLowerCase().split("/").pop() ?? "";
  if (!m) return null;
  const router = isOpenRouter(baseUrl);

  // OpenAI: o1/o3/o4…, GPT-5 (not the non-reasoning "chat" variant); 5.1 and later can turn thinking off
  if (/^o[1-9](-|$)/.test(m)) return EFFORT;
  if (/^gpt-5/.test(m) && !/chat/.test(m)) return /^gpt-5\.\d/.test(m) ? WITH_OFF : EFFORT;
  // Open-weight gpt-oss (Groq, OpenRouter, local servers)
  if (/^gpt-oss/.test(m)) return EFFORT;
  // Gemini 2.5 and later; Flash can turn thinking off, Pro cannot
  if (/^gemini-(2\.5|[3-9])/.test(m)) return /flash/.test(m) ? WITH_OFF : EFFORT;

  if (router) {
    // OpenRouter maps the effort onto each vendor's own thinking setting
    if (/^claude-(3\.7|3-7|sonnet-4|opus-4|haiku-4|[4-9])/.test(m)) return WITH_OFF;
    if (/^(qwen3|glm-(4\.[5-9]|[5-9])|deepseek-(v3\.[1-9]|chat-v3\.1))/.test(m)) return WITH_OFF;
    if (/^(deepseek-r1|grok-(3-mini|[4-9])|kimi-k2-thinking|minimax-m|magistral)/.test(m)) return EFFORT;
  }
  return null;
}
