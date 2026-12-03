import OpenAI from "openai";
import type { ChatMessage } from "@raffia/shared";
import { config } from "./config.js";

export type ToolSchema = OpenAI.Chat.Completions.ChatCompletionTool;

export interface StreamYield {
  type: "text" | "tool_call" | "done";
  text?: string;
  name?: string;
  args?: Record<string, unknown>;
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
- find_plugins / install_plugin / set_plugin: search, install, enable/disable, reload or uninstall DSH plugins (they add tools)
- memory: facts about the user saved across chats (see the Memory section below, when enabled)
- schedule_task / list_tasks / cancel_task: run a prompt automatically later or on a schedule ("tiap pagi jam 7 …"); each run's result arrives as a new chat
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
}

/** Per-request sampling options (Settings → Agent loop). */
export interface StreamOptions {
  temperature?: number | null;
  maxTokens?: number | null;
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

  const client = new OpenAI({
    // Local servers (Ollama / LM Studio) accept any key; the SDK requires a non-empty string.
    apiKey: target.apiKey || "raffia-local",
    baseURL: target.baseUrl,
  });

  const stream = await client.chat.completions.create(
    {
      model,
      messages,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
      ...(typeof options.maxTokens === "number" ? { max_tokens: options.maxTokens } : {}),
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
