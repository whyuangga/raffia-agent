import OpenAI from "openai";
import type { ChatMessage } from "@rune/shared";
import { config } from "./config.js";

export type ToolSchema = OpenAI.Chat.Completions.ChatCompletionTool;

export interface StreamYield {
  type: "text" | "tool_call" | "done";
  text?: string;
  name?: string;
  args?: Record<string, unknown>;
}

const SYSTEM_PROMPT = `You are Rune, a fast, minimal personal AI agent.
Code is modern magic — be concise, accurate, and practical.
You have 5 tools available when needed:
- shell: run shell commands in the workspace (requires user's Workspace trust toggle)
- read_file: read text files in the workspace (requires Workspace trust)
- search_files: search file names and text patterns in the workspace (requires Workspace trust)
- web_fetch: fetch plain text content from an HTTP/HTTPS URL
- browser: inspect or control the user's Chromium desktop browser over CDP (risky actions ask confirmation)
Additional tools may come from installed DeepSeek Harness (DSH) plugins; their schemas describe them.
Use tools only when helpful, and explain results clearly.`;

export type OpenAIMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export function toOpenAIMessages(messages: ChatMessage[]): OpenAIMessageParam[] {
  const out: OpenAIMessageParam[] = [{ role: "system", content: SYSTEM_PROMPT }];
  for (const m of messages) {
    if (m.role === "tool") {
      out.push({
        role: "tool",
        content: m.toolResult ?? "",
        tool_call_id: m.toolCallId ?? "call_0",
      });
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
    } else {
      out.push({
        role: m.role === "user" ? "user" : "assistant",
        content: m.content,
      });
    }
  }
  return out;
}

/** Endpoint + secret for one request (Settings → Models or .env). */
export interface LlmEndpoint {
  baseUrl: string;
  apiKey: string;
}

export type StreamChatFn = (
  messages: OpenAIMessageParam[],
  tools: ToolSchema[],
  model: string,
  signal?: AbortSignal,
  endpoint?: LlmEndpoint
) => AsyncGenerator<StreamYield>;

export const streamChat: StreamChatFn = async function* (
  messages: OpenAIMessageParam[],
  tools: ToolSchema[],
  model: string,
  signal?: AbortSignal,
  endpoint?: LlmEndpoint
): AsyncGenerator<StreamYield> {
  const target = endpoint ?? { baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey };
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:|\/|$)/.test(target.baseUrl);
  if (!target.apiKey && !isLocal) {
    throw new Error(
      "API key belum diisi. Tambahkan provider di Settings → Models, atau isi LLM_API_KEY di file .env."
    );
  }

  const client = new OpenAI({
    // Local servers (Ollama / LM Studio) accept any key; the SDK requires a non-empty string.
    apiKey: target.apiKey || "rune-local",
    baseURL: target.baseUrl,
  });

  const stream = await client.chat.completions.create(
    {
      model,
      messages,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      stream: true,
    },
    { signal }
  );

  let text = "";
  const toolBuffers = new Map<number, { name: string; args: string }>();

  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta;
    if (!delta) continue;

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

  yield { type: "done", text };
};
