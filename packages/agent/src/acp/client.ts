/**
 * HTTP client of the ACP bridge: talks to the Raffia server that is already running (desktop app or
 * `npm run dev` / `npm start`), so editor sessions use the same models, MCP servers, skills, memory and access policy
 * as the app — and show up in its sidebar.
 */
import type { AskResponse, ChatEvent, ChatRequest, ChatMessage, Conversation, ProviderInfo, PublicConfig } from "@raffia/shared";
import { pick, type UiLang } from "../i18n.js";

export interface RaffiaEndpoint {
  /** http://127.0.0.1:<port> (no trailing slash) */
  url: string;
  /** Bearer token the server requires ("" = none) */
  token: string;
}

/** The server answered with an error (`status` = HTTP status, 0 = not reachable). */
export class RaffiaHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export class RaffiaApi {
  constructor(
    private readonly endpoint: () => Promise<RaffiaEndpoint>,
    private readonly lang: UiLang,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const ep = await this.endpoint();
    const headers: Record<string, string> = {
      "Accept-Language": this.lang,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(ep.token ? { Authorization: `Bearer ${ep.token}` } : {}),
    };
    let res: Response;
    try {
      res = await this.fetchFn(`${ep.url}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw e;
      throw new RaffiaHttpError(
        0,
        pick(
          this.lang,
          `Raffia tidak bisa dihubungi di ${ep.url}. Pastikan aplikasi Raffia Agent sedang berjalan (ikon di tray).`,
          `Can't reach Raffia at ${ep.url}. Make sure the Raffia Agent app is running (tray icon).`
        )
      );
    }
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) message = j.error;
      } catch {
        /* not JSON */
      }
      if (res.status === 401) {
        message = pick(
          this.lang,
          "Token akses Raffia ditolak. Tutup sesi ini lalu buka lagi; kalau masih gagal, mulai ulang Raffia.",
          "Raffia rejected the access token. Close this session and open it again; if it still fails, restart Raffia."
        );
      }
      throw new RaffiaHttpError(res.status, message);
    }
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await (await this.call(path, init)).json()) as T;
  }

  /** Reachable and the token (if any) is accepted. */
  async check(): Promise<PublicConfig> {
    return this.json<PublicConfig>("/api/config");
  }

  providers(): Promise<ProviderInfo[]> {
    return this.json<ProviderInfo[]>("/api/providers");
  }

  conversations(): Promise<Conversation[]> {
    return this.json<Conversation[]>("/api/conversations");
  }

  messages(id: string): Promise<ChatMessage[]> {
    return this.json<ChatMessage[]>(`/api/conversations/${encodeURIComponent(id)}/messages`);
  }

  async patchConversation(id: string, patch: Partial<Pick<Conversation, "title" | "accessMode">>): Promise<Conversation | null> {
    try {
      return await this.json<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
    } catch (e) {
      if (e instanceof RaffiaHttpError && e.status === 404) return null;
      throw e;
    }
  }

  /** Answer an approval card; false when it already expired (the agent then treats it as denied). */
  async confirm(id: string, approved: boolean): Promise<boolean> {
    try {
      await this.call(`/api/confirm/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ approved }) });
      return true;
    } catch {
      return false;
    }
  }

  /** Answer the agent's questions (ask_user); false when they already expired. */
  async answer(id: string, body: AskResponse): Promise<boolean> {
    try {
      await this.call(`/api/ask/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(body) });
      return true;
    } catch {
      return false;
    }
  }

  /** One chat turn: POST /api/chat and hand every SSE event to `onEvent` until the stream ends. */
  async chat(body: ChatRequest, signal: AbortSignal, onEvent: (e: ChatEvent) => void): Promise<void> {
    const res = await this.call("/api/chat", { method: "POST", body: JSON.stringify(body), signal });
    if (!res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const flush = (block: string) => {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) return;
      try {
        onEvent(JSON.parse(data) as ChatEvent);
      } catch {
        /* a broken event is skipped */
      }
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let cut: number;
        while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut).replace(/^\r?\n\r?\n/, "");
          flush(block);
        }
      }
      if (buf.trim()) flush(buf);
    } finally {
      reader.releaseLock?.();
    }
  }
}
