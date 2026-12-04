/**
 * JSON-RPC 2.0 over newline-delimited JSON — the transport of the Agent Client Protocol (ACP): the editor
 * starts the agent as a child process and both sides exchange one JSON message per line on stdin/stdout.
 *
 * Both sides send requests: the editor asks the agent (`session/prompt`, …) and the agent asks the editor
 * (`session/request_permission`). Handlers run concurrently, so a long `session/prompt` never blocks a
 * `session/cancel` arriving meanwhile.
 */
import type { Readable, Writable } from "node:stream";

export type RpcId = string | number | null;

/** Error answered to the other side as `{ error: { code, message, data } }`. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
  }
}

export const RPC_PARSE_ERROR = -32700;
export const RPC_INVALID_REQUEST = -32600;
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_INTERNAL_ERROR = -32603;

export interface RpcHandlers {
  onRequest(method: string, params: unknown): Promise<unknown>;
  onNotification(method: string, params: unknown): void;
}

/** What the agent needs from the editor side of the connection. */
export interface RpcPeer {
  request(method: string, params: unknown): Promise<unknown>;
  notify(method: string, params: unknown): void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export class JsonRpcConnection implements RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<RpcId, Pending>();
  private buffer = "";
  private closedFlag = false;
  /** Resolves when the input stream ends (the editor closed the agent). */
  readonly closed: Promise<void>;
  private markClosed!: () => void;

  constructor(
    input: Readable,
    private readonly output: Writable,
    private readonly handlers: RpcHandlers
  ) {
    this.closed = new Promise((r) => (this.markClosed = r));
    input.setEncoding?.("utf8");
    input.on("data", (chunk: string | Buffer) => this.feed(String(chunk)));
    input.on("end", () => this.close());
    input.on("close", () => this.close());
    input.on("error", () => this.close());
  }

  get isClosed(): boolean {
    return this.closedFlag;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.closedFlag) return Promise.reject(new Error("connection closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private write(msg: unknown): void {
    if (this.closedFlag) return;
    try {
      this.output.write(`${JSON.stringify(msg)}\n`);
    } catch {
      /* the editor went away */
    }
  }

  private close(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    for (const p of this.pending.values()) p.reject(new Error("connection closed"));
    this.pending.clear();
    this.markClosed();
  }

  private feed(text: string): void {
    this.buffer += text;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.write({ jsonrpc: "2.0", id: null, error: { code: RPC_PARSE_ERROR, message: "Parse error" } });
      return;
    }
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      this.write({ jsonrpc: "2.0", id: null, error: { code: RPC_INVALID_REQUEST, message: "Invalid request" } });
      return;
    }
    const hasId = "id" in msg && msg.id !== undefined;
    const id = (hasId ? msg.id : null) as RpcId;

    if (typeof msg.method === "string") {
      if (!hasId) {
        try {
          this.handlers.onNotification(msg.method, msg.params);
        } catch {
          /* notifications have no answer */
        }
        return;
      }
      void this.answer(id, msg.method, msg.params);
      return;
    }

    // A response to one of our requests
    if (hasId) {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      const err = msg.error as { code?: number; message?: string; data?: unknown } | undefined;
      if (err) p.reject(new RpcError(Number(err.code ?? RPC_INTERNAL_ERROR), String(err.message ?? "error"), err.data));
      else p.resolve(msg.result);
    }
  }

  private async answer(id: RpcId, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.handlers.onRequest(method, params);
      this.write({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (e) {
      const err =
        e instanceof RpcError
          ? { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) }
          : { code: RPC_INTERNAL_ERROR, message: (e as Error)?.message ?? String(e) };
      this.write({ jsonrpc: "2.0", id, error: err });
    }
  }
}
