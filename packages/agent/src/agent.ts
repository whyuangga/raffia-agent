import { randomUUID } from "node:crypto";
import type { ChatEvent, ChatMessage } from "@rune/shared";
import { streamChat, toOpenAIMessages, type LlmEndpoint, type StreamChatFn } from "./llm.js";
import { getToolSchemas, runTool, type ToolContext } from "./tools.js";

export interface StepRecord {
  role: "assistant" | "tool";
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: string;
  toolCallId?: string;
}

export interface RunOptions {
  messages: ChatMessage[];
  model: string;
  /** Provider endpoint; omitted = .env (LLM_BASE_URL / LLM_API_KEY) */
  endpoint?: LlmEndpoint;
  trusted: boolean;
  workspaceDir?: string;
  signal?: AbortSignal;
  confirm?: ToolContext["confirm"];
  streamFn?: StreamChatFn;
  onEvent: (e: ChatEvent) => void;
  onStep?: (step: StepRecord) => void;
}

const MAX_TURNS = 10;

export async function runAgent(opts: RunOptions): Promise<string> {
  const {
    messages,
    model,
    endpoint,
    trusted,
    workspaceDir,
    signal,
    confirm,
    streamFn = streamChat,
    onEvent,
    onStep,
  } = opts;

  onEvent({ type: "message_start" });

  const history: ChatMessage[] = [...messages];
  let finalText = "";

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let text = "";
    const toolCalls: { name: string; args: Record<string, unknown> }[] = [];

    const stream = streamFn(toOpenAIMessages(history), getToolSchemas(), model, signal, endpoint);
    for await (const chunk of stream) {
      if (chunk.type === "text" && chunk.text) {
        text += chunk.text;
        onEvent({ type: "token", text: chunk.text });
      } else if (chunk.type === "tool_call" && chunk.name) {
        toolCalls.push({ name: chunk.name, args: chunk.args ?? {} });
      }
    }

    if (toolCalls.length === 0) {
      history.push({ role: "assistant", content: text });
      finalText = text;
      onStep?.({ role: "assistant", content: text });
      onEvent({ type: "message_end" });
      return finalText;
    }

    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      const callId = randomUUID();
      const partialText = i === 0 ? text : "";

      onEvent({ type: "tool_call", name: tc.name, args: tc.args });
      const result = await runTool(tc.name, tc.args, {
        trusted,
        workspaceDir,
        signal,
        confirm,
      });
      onEvent({ type: "tool_result", name: tc.name, output: result.output });

      history.push({
        role: "assistant",
        content: partialText,
        toolCall: { name: tc.name, args: tc.args },
        toolCallId: callId,
      });
      history.push({
        role: "tool",
        content: "",
        toolResult: result.output,
        toolCallId: callId,
      });

      onStep?.({
        role: "assistant",
        content: partialText,
        toolName: tc.name,
        toolArgs: tc.args,
        toolCallId: callId,
      });
      onStep?.({
        role: "tool",
        content: "",
        toolResult: result.output,
        toolCallId: callId,
      });
    }
  }

  onEvent({ type: "message_end" });
  return finalText;
}
