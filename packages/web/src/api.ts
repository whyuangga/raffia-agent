import type {
  Attachment,
  ChatEvent,
  ChatMessage,
  Conversation,
  Folder,
  PublicConfig,
} from "@rune/shared";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export const getPublicConfig = () => fetch("/api/config").then(json<PublicConfig>);

export const listFolders = () => fetch("/api/folders").then(json<Folder[]>);
export const createFolder = (name: string) =>
  fetch("/api/folders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  }).then(json<Folder>);
export const deleteFolder = (id: string) =>
  fetch(`/api/folders/${id}`, { method: "DELETE" }).then(json<{ ok: boolean }>);

export const listConversations = (folderId: string | null = null) =>
  fetch(`/api/conversations${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`).then(
    json<Conversation[]>
  );
export const createConversation = (folderId: string | null, title?: string) =>
  fetch("/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderId, title }),
  }).then(json<Conversation>);
export const updateConversation = (
  id: string,
  patch: { title?: string; folderId?: string | null }
) =>
  fetch(`/api/conversations/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).then(json<Conversation>);
export const deleteConversation = (id: string) =>
  fetch(`/api/conversations/${id}`, { method: "DELETE" }).then(json<{ ok: boolean }>);
export const getConversationMessages = (id: string) =>
  fetch(`/api/conversations/${id}/messages`).then(json<ChatMessage[]>);

export const respondConfirmation = (id: string, approved: boolean) =>
  fetch(`/api/confirm/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved }),
  }).then(json<{ ok: boolean }>);

export interface ChatOptions {
  message: string;
  model: string;
  conversationId?: string;
  folderId?: string | null;
  trusted: boolean;
  attachments?: Attachment[];
  signal?: AbortSignal;
}

export async function* streamChat(opts: ChatOptions): AsyncGenerator<ChatEvent> {
  const { signal, ...payload } = opts;
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error ?? `HTTP ${res.status}: ${res.statusText}`);
  }
  if (!res.body) {
    throw new Error("Response stream kosong");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";

    for (const block of blocks) {
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (!dataLines.length) continue;
      const rawJson = dataLines.join("\n").trim();
      if (!rawJson || rawJson === "{}") continue;
      try {
        const parsed = JSON.parse(rawJson) as ChatEvent;
        if (parsed && typeof parsed === "object" && "type" in parsed) {
          yield parsed;
        }
      } catch {
        // skip malformed frame
      }
    }
  }
}
