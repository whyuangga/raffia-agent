import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { Server } from "node:http";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import { createProvider } from "../src/providers.js";
import type { StreamChatFn } from "../src/llm.js";
import { RaffiaAcpAgent, describeTool, memoryPrefs, samePath } from "../src/acp/bridge.js";
import { RaffiaApi } from "../src/acp/client.js";
import { JsonRpcConnection, RPC_METHOD_NOT_FOUND } from "../src/acp/rpc.js";
import { locateEndpoint, resolveEndpoint } from "../src/acp/main.js";

type Msg = { jsonrpc: "2.0"; id?: number | string | null; method?: string; params?: any; result?: any; error?: any };

/** A fake code editor: sends requests, collects notifications, answers permission prompts. */
class FakeEditor {
  readonly toAgent = new PassThrough();
  readonly fromAgent = new PassThrough();
  readonly updates: any[] = [];
  readonly permissionRequests: any[] = [];
  /** optionId to pick ("allow", "reject", "o1", "skip", …) or "cancel" */
  permissionAnswer = "allow";
  private id = 0;
  private readonly waiting = new Map<number, (m: Msg) => void>();
  private buf = "";

  constructor() {
    this.fromAgent.setEncoding("utf8");
    this.fromAgent.on("data", (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        if (line.trim()) this.onMessage(JSON.parse(line) as Msg);
      }
    });
  }

  private send(m: Msg) {
    this.toAgent.write(`${JSON.stringify(m)}\n`);
  }

  private onMessage(m: Msg) {
    if (m.method === "session/update") {
      this.updates.push(m.params);
      return;
    }
    if (m.method === "session/request_permission") {
      this.permissionRequests.push(m.params);
      const outcome = this.permissionAnswer === "cancel" ? { outcome: "cancelled" } : { outcome: "selected", optionId: this.permissionAnswer };
      this.send({ jsonrpc: "2.0", id: m.id, result: { outcome } });
      return;
    }
    if (typeof m.id === "number" && this.waiting.has(m.id)) {
      this.waiting.get(m.id)!(m);
      this.waiting.delete(m.id);
    }
  }

  request(method: string, params: unknown): Promise<Msg> {
    const id = ++this.id;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async call(method: string, params: unknown): Promise<any> {
    const m = await this.request(method, params);
    if (m.error) throw new Error(`${m.error.code}: ${m.error.message}`);
    return m.result;
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  text(sessionId: string): string {
    return this.updates
      .filter((u) => u.sessionId === sessionId && u.update.sessionUpdate === "agent_message_chunk")
      .map((u) => u.update.content.text)
      .join("");
  }

  kinds(sessionId: string): string[] {
    return this.updates.filter((u) => u.sessionId === sessionId).map((u) => u.update.sessionUpdate);
  }
}

describe("JSON-RPC (ndjson) transport", () => {
  it("answers requests, reports unknown methods and parse errors", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.setEncoding("utf8");
    const lines: any[] = [];
    output.on("data", (c: string) => c.split("\n").filter(Boolean).forEach((l) => lines.push(JSON.parse(l))));
    const notes: string[] = [];
    new JsonRpcConnection(input, output, {
      onRequest: async (method) => {
        if (method === "ping") return { pong: true };
        const { RpcError } = await import("../src/acp/rpc.js");
        throw new RpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
      },
      onNotification: (method) => notes.push(method),
    });
    // two messages in one chunk + one split across chunks
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","method":"hello"}\n{"jsonrpc":"2.0","id":2,');
    input.write('"method":"nope"}\nnot json\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(lines).toContainEqual({ jsonrpc: "2.0", id: 1, result: { pong: true } });
    expect(lines.find((l) => l.id === 2)?.error.code).toBe(RPC_METHOD_NOT_FOUND);
    expect(lines.find((l) => l.id === null)?.error.code).toBe(-32700);
    expect(notes).toEqual(["hello"]);
  });
});

describe("ACP helpers", () => {
  it("describes tool calls for the editor", () => {
    expect(describeTool("shell", { command: "npm test" }, "/p", "en")).toMatchObject({ title: "npm test", kind: "execute" });
    expect(describeTool("read_file", { path: "src/a.ts" }, "/p", "id")).toMatchObject({ title: "Baca src/a.ts", kind: "read", locations: [{ path: path.resolve("/p", "src/a.ts") }] });
    expect(describeTool("memory_add", {}, "/p", "en")).toMatchObject({ title: "memory_add", kind: "other" });
  });

  it("compares project folders like the OS does", () => {
    expect(samePath("/home/a/proj/", "/home/a/proj", "linux")).toBe(true);
    expect(samePath("/home/a/Proj", "/home/a/proj", "linux")).toBe(false);
    expect(samePath("C:\\Users\\A\\Proj\\", "c:\\users\\a\\proj", "win32")).toBe(true);
  });

  it("finds the running server: RAFFIA_URL, desktop state file, then the default port", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "raffia-acp-ep-"));
    try {
      expect(resolveEndpoint({ RAFFIA_URL: "http://10.0.0.2:9000/", RAFFIA_AUTH_TOKEN: "t" })).toEqual({ url: "http://10.0.0.2:9000", token: "t" });
      const state = path.join(dir, "server.json");
      expect(resolveEndpoint({ RAFFIA_DESKTOP_STATE: state })).toEqual({ url: "http://127.0.0.1:8787", token: "" });
      writeFileSync(state, JSON.stringify({ url: "http://127.0.0.1:8790", token: "abc" }));
      expect(resolveEndpoint({ RAFFIA_DESKTOP_STATE: state })).toEqual({ url: "http://127.0.0.1:8790", token: "abc" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("from a clone, also finds the server of `npm run dev` / `npm start` (port 3000)", async () => {
    const up = (ports: number[]) => async (ep: { url: string }) => ports.some((p) => ep.url.endsWith(`:${p}`));
    expect(await locateEndpoint({ RAFFIA_AUTH_TOKEN: "t" }, up([3000]))).toEqual({ url: "http://127.0.0.1:3000", token: "t" });
    expect(await locateEndpoint({}, up([8787, 3000]))).toEqual({ url: "http://127.0.0.1:8787", token: "" });
    expect(await locateEndpoint({}, up([]))).toEqual({ url: "http://127.0.0.1:8787", token: "" });
    // an explicit PORT, or the desktop app (it starts its own server), never probes
    expect(await locateEndpoint({ PORT: "4000" }, up([3000]))).toEqual({ url: "http://127.0.0.1:4000", token: "" });
    expect(await locateEndpoint({ RAFFIA_DESKTOP_STATE: "/nonexistent/server.json" }, up([3000]))).toEqual({ url: "http://127.0.0.1:8787", token: "" });
  });
});

describe("Raffia as an ACP agent (bridge ↔ running server)", () => {
  let store: RaffiaStore;
  let server: Server;
  let project: string;
  let editor: FakeEditor;
  let stream: StreamChatFn;
  let prevToken: string | undefined;

  const start = async () => {
    const app = createServer({ store, streamFn: (...a) => stream(...a), plugins: null, mcp: null, scheduler: null, backup: null });
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const api = new RaffiaApi(async () => ({ url: `http://127.0.0.1:${port}`, token: "" }), "en");
    editor = new FakeEditor();
    let agent: RaffiaAcpAgent | null = null;
    const conn = new JsonRpcConnection(editor.toAgent, editor.fromAgent, {
      onRequest: (m, p) => agent!.handle(m, p),
      onNotification: (m, p) => agent!.notification(m, p),
    });
    agent = new RaffiaAcpAgent(conn, api, { version: "9.9.9", lang: "en", prefs: memoryPrefs() });
  };

  beforeEach(async () => {
    prevToken = process.env.RAFFIA_AUTH_TOKEN;
    delete process.env.RAFFIA_AUTH_TOKEN;
    store = createRaffiaDb(":memory:");
    createProvider(store, { name: "Local", baseUrl: "http://127.0.0.1:11434/v1", models: ["m1", "m2"] });
    project = mkdtempSync(path.join(os.tmpdir(), "raffia-acp-proj-"));
    stream = async function* () {
      yield { type: "text", text: "Hello from Raffia" };
      yield { type: "done", text: "Hello from Raffia" };
    };
    await start();
  });

  afterEach(() => {
    server?.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
    if (prevToken !== undefined) process.env.RAFFIA_AUTH_TOKEN = prevToken;
  });

  it("initialize → new session → prompt: streams the reply, keeps the project folder, lists and reloads the session", async () => {
    const init = await editor.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    expect(init.protocolVersion).toBe(1);
    expect(init.agentCapabilities.loadSession).toBe(true);
    expect(init.agentInfo).toMatchObject({ name: "raffia-agent", version: "9.9.9" });

    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });
    expect(s.modes.currentModeId).toBe("workspace-write");
    expect(s.modes.availableModes.map((m: any) => m.id)).toEqual(["read-only", "workspace-write", "danger-full-access"]);
    const model = s.configOptions.find((o: any) => o.id === "model");
    expect(model.options.map((o: any) => o.name)).toEqual(["m1", "m2"]);
    // nothing is saved until the first message
    expect(store.listConversations(null)).toHaveLength(0);

    const r = await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "Hi" }] });
    expect(r.stopReason).toBe("end_turn");
    expect(editor.text(s.sessionId)).toBe("Hello from Raffia");

    const conv = store.getConversation(s.sessionId);
    expect(conv?.workspaceDir).toBe(path.resolve(project));
    expect(conv?.accessMode).toBe("workspace-write");

    const list = await editor.call("session/list", { cwd: project });
    expect(list.sessions).toEqual([expect.objectContaining({ sessionId: s.sessionId, cwd: path.resolve(project), title: "Hi" })]);
    expect((await editor.call("session/list", { cwd: os.tmpdir() })).sessions).toEqual([]);

    editor.updates.length = 0;
    await editor.call("session/load", { sessionId: s.sessionId, cwd: project, mcpServers: [] });
    expect(editor.kinds(s.sessionId)).toEqual(["user_message_chunk", "agent_message_chunk"]);
    expect(editor.text(s.sessionId)).toBe("Hello from Raffia");

    // resume = continue without replaying the history
    expect(init.agentCapabilities.sessionCapabilities.resume).toEqual({});
    editor.updates.length = 0;
    const resumed = await editor.call("session/resume", { sessionId: s.sessionId, cwd: project, mcpServers: [] });
    expect(resumed.modes.currentModeId).toBe("workspace-write");
    expect(editor.kinds(s.sessionId)).toEqual([]);
    await expect(editor.call("session/resume", { sessionId: s.sessionId, cwd: "relative/dir" })).rejects.toThrow(/-32602/);
  });

  it("switches model and access mode; the chat uses them", async () => {
    let seenModel = "";
    stream = async function* (_m, _t, model) {
      seenModel = model;
      yield { type: "done", text: "ok" };
    };
    await editor.call("initialize", { protocolVersion: 1 });
    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });
    const m2 = s.configOptions.find((o: any) => o.id === "model").options.find((o: any) => o.name === "m2").value;
    const res = await editor.call("session/set_config_option", { sessionId: s.sessionId, configId: "model", value: m2 });
    expect(res.configOptions.find((o: any) => o.id === "model").currentValue).toBe(m2);
    await editor.call("session/set_mode", { sessionId: s.sessionId, modeId: "read-only" });
    await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "x" }] });
    expect(seenModel).toBe("m2");
    expect(store.getConversation(s.sessionId)?.accessMode).toBe("read-only");
    await expect(editor.call("session/set_mode", { sessionId: s.sessionId, modeId: "root" })).rejects.toThrow(/-32602/);
  });

  it("turns Raffia's approval cards into editor permission prompts (deny, then allow)", async () => {
    let calls = 0;
    stream = async function* () {
      calls += 1;
      if (calls % 2 === 1) {
        yield { type: "tool_call", name: "shell", args: { command: "echo hi > made-by-raffia.txt" } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "done", text: "done" };
      }
    };
    await editor.call("initialize", { protocolVersion: 1 });
    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });
    await editor.call("session/set_mode", { sessionId: s.sessionId, modeId: "read-only" });

    editor.permissionAnswer = "reject";
    await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "write a file" }] });
    expect(editor.permissionRequests).toHaveLength(1);
    const req = editor.permissionRequests[0];
    expect(req.toolCall).toMatchObject({ title: "echo hi > made-by-raffia.txt", kind: "execute" });
    expect(req.options.map((o: any) => o.kind)).toEqual(["allow_once", "reject_once"]);
    expect(existsSync(path.join(project, "made-by-raffia.txt"))).toBe(false);
    const kinds = editor.kinds(s.sessionId);
    expect(kinds).toContain("tool_call");
    expect(kinds).toContain("tool_call_update");
    // the permission prompt points at the announced tool call
    const announced = editor.updates.find((u) => u.update.sessionUpdate === "tool_call");
    expect(req.toolCall.toolCallId).toBe(announced.update.toolCallId);

    editor.permissionAnswer = "allow";
    await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "again" }] });
    expect(editor.permissionRequests).toHaveLength(2);
    // ran in the editor's project folder, not the app's work folder
    expect(existsSync(path.join(project, "made-by-raffia.txt"))).toBe(true);
  });

  it("asks the agent's questions (ask_user) as permission prompts with the choices", async () => {
    let calls = 0;
    let toolOutput = "";
    stream = async function* (messages) {
      calls += 1;
      if (calls % 2 === 1) {
        yield {
          type: "tool_call",
          name: "ask_user",
          args: { questions: [{ question: "Which format?", options: [{ label: "Excel" }, { label: "PDF", description: "print-ready" }] }] },
        };
        yield { type: "done", text: "" };
      } else {
        const last = messages[messages.length - 1] as { role: string; content: string };
        toolOutput = String(last.content);
        yield { type: "done", text: "ok" };
      }
    };
    await editor.call("initialize", { protocolVersion: 1 });
    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });

    editor.permissionAnswer = "o1";
    await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "make a report" }] });
    expect(editor.permissionRequests).toHaveLength(1);
    const req = editor.permissionRequests[0];
    expect(req.toolCall.title).toBe("Which format?");
    expect(req.toolCall.content[0].content.text).toBe("1. Excel\n2. PDF — print-ready");
    expect(req.options.map((o: any) => o.name)).toEqual(["Excel", "PDF", "Skip"]);
    expect(toolOutput).toBe("The user's answers:\n- Which format? → PDF");

    editor.permissionAnswer = "skip";
    await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "again" }] });
    expect(toolOutput).toMatch(/skipped/);
  });

  it("session/cancel stops the turn", async () => {
    stream = async function* (_m, _t, _model, signal) {
      yield { type: "text", text: "thinking…" };
      await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
      yield { type: "done", text: "" };
    };
    await editor.call("initialize", { protocolVersion: 1 });
    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });
    const pending = editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "long" }] });
    await new Promise((r) => setTimeout(r, 150));
    editor.notify("session/cancel", { sessionId: s.sessionId });
    expect((await pending).stopReason).toBe("cancelled");
  });

  it("explains what to do when Raffia has no model yet", async () => {
    for (const p of store.listProviderRows()) store.deleteProviderRow(p.id);
    await editor.call("initialize", { protocolVersion: 1 });
    const s = await editor.call("session/new", { cwd: project, mcpServers: [] });
    expect(s.configOptions.find((o: any) => o.id === "model")).toBeUndefined();
    const r = await editor.call("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "Hi" }] });
    expect(r.stopReason).toBe("end_turn");
    expect(editor.text(s.sessionId)).toMatch(/Settings → Models/);
  });

  it("reports an unreachable Raffia as a clear error", async () => {
    server.close();
    await editor.call("initialize", { protocolVersion: 1 });
    await expect(editor.call("session/new", { cwd: project, mcpServers: [] })).rejects.toThrow(/Raffia Agent app is running/);
  });

  it("/api/chat rejects a project folder that does not exist", async () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept-Language": "en" },
      body: JSON.stringify({ message: "x", model: "m1", workspaceDir: path.join(project, "nope") }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Project folder not found/);
  });
});
