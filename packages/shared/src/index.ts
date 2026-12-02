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
  // wall-clock duration of the tool call in milliseconds (when known)
  durationMs?: number;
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

// Accent theme identifiers (Primal pink default, Abyssal red, Chaos blue)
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
  // host name of the machine running the agent (shown in the composer chips)
  hostName: string;
  // approximate context window of the configured model, used for the usage ring
  contextWindow: number;
}

// Workspace file browser (right panel)
export interface WorkspaceEntry {
  name: string;
  // path relative to the workspace root, using forward slashes
  path: string;
  type: "dir" | "file";
  size?: number;
}

export interface ChangedFile {
  path: string;
  // git porcelain status code, e.g. "M", "A", "D", "??"
  status: string;
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  truncated: boolean;
  binary: boolean;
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
