// Shared types between the Rune backend (agent) and frontend (web / mobile).

export type Role = "user" | "assistant" | "tool";

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  // when role === "assistant" and the model requested a tool
  toolCall?: ToolCall;
  // when role === "tool" (result of a tool call)
  toolResult?: string;
  // id linking an assistant tool_call with its tool result message
  toolCallId?: string;
  // concise list of tools executed during this assistant turn (for activity line)
  activities?: ToolActivity[];
}

export interface ToolActivity {
  name: string;
  args: Record<string, unknown>;
  output?: string;
  status: "running" | "done";
}

export interface Conversation {
  id: string;
  folderId: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
}

export interface ToolResult {
  output: string;
}

export interface Attachment {
  name: string;
  content: string;
}

// SSE events streamed from POST /api/chat
export type ChatEvent =
  | { type: "conversation"; conversation: Conversation }
  | { type: "message_start" }
  | { type: "token"; text: string }
  | { type: "tool_call"; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; name: string; output: string }
  | {
      type: "confirm_request";
      id: string;
      tool: string;
      action: string;
      args: Record<string, unknown>;
    }
  | { type: "message_end" }
  | { type: "error"; message: string };

// Accent theme identifiers (Abyssal red, Primal magenta, Chaos cyan-indigo default)
export type AccentTheme = "abyssal" | "primal" | "chaos";

export interface HealthStatus {
  ok: boolean;
  authRequired: boolean;
  version: string;
}

// Safe runtime configuration exposed by GET /api/config (never contains secrets)
export interface PublicConfig {
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
  cdpTarget: string;
  workspaceName: string;
  authRequired: boolean;
}

// Request body for POST /api/chat
export interface ChatRequest {
  message: string;
  model?: string;
  conversationId?: string;
  folderId?: string | null;
  trusted?: boolean;
  attachments?: Attachment[];
}
