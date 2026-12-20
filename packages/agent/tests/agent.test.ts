import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { ChatEvent } from "@raffia/shared";
import { runAgent } from "../src/agent.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";

describe("agent loop & HTTP+SSE server", () => {
  let store: RaffiaStore;

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  it("executes a tool call turn then streams final assistant reply", async () => {
    let callCount = 0;
    const mockStream: StreamChatFn = async function* () {
      callCount++;
      if (callCount === 1) {
        yield { type: "tool_call", name: "shell", args: { command: "echo raffia-loop-ok" } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Hasil: " };
        yield { type: "text", text: "raffia-loop-ok" };
        yield { type: "done", text: "Hasil: raffia-loop-ok" };
      }
    };

    const events: ChatEvent[] = [];
    const final = await runAgent({
      messages: [{ role: "user", content: "Jalankan echo" }],
      model: "custom/test-model",
      trusted: true,
      streamFn: mockStream,
      onEvent: (e) => events.push(e),
    });

    expect(final).toBe("Hasil: raffia-loop-ok");
    expect(events.some((e) => e.type === "tool_call" && e.name === "shell")).toBe(true);
    expect(
      events.some((e) => e.type === "tool_result" && e.output.includes("raffia-loop-ok"))
    ).toBe(true);
  });

  it("rejects POST /api/chat when no model is selected and streams SSE when model is set", async () => {
    const prevModel = process.env.LLM_MODEL;
    delete process.env.LLM_MODEL;

    const mockStream: StreamChatFn = async function* () {
      yield { type: "text", text: "Halo dari Raffia!" };
      yield { type: "done", text: "Halo dari Raffia!" };
    };

    const app = createServer({ store, streamFn: mockStream, plugins: null });
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Missing model returns 400
      const noModelRes = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Halo" }),
      });
      expect(noModelRes.status).toBe(400);

      // 2. Providing model streams SSE and persists to SQLite
      const okRes = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Halo", model: "deepseek/deepseek-chat" }),
      });
      expect(okRes.status).toBe(200);
      const bodyText = await okRes.text();
      expect(bodyText).toContain("Halo dari Raffia!");

      const convs = store.listConversations(null);
      expect(convs).toHaveLength(1);
      const msgs = store.getDisplayMessages(convs[0].id);
      expect(msgs).toHaveLength(2);
      expect(msgs[1].content).toBe("Halo dari Raffia!");
    } finally {
      server.close();
      if (prevModel !== undefined) process.env.LLM_MODEL = prevModel;
    }
  });

  it("exposes /api/health publicly and enforces RAFFIA_AUTH_TOKEN when configured", async () => {
    const prevToken = process.env.RAFFIA_AUTH_TOKEN;
    process.env.RAFFIA_AUTH_TOKEN = "secret-lan-token";

    const app = createServer({ store, plugins: null });
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      // /api/health stays reachable so mobile app can probe authRequired
      const healthRes = await fetch(`${base}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = await healthRes.json();
      // the process id only for this PC (the desktop app finds a leftover agent of a crashed run by it)
      expect(health).toEqual({ ok: true, authRequired: true, version: "0.1.0", pid: process.pid });

      // /api/config without token -> 401
      const unauthRes = await fetch(`${base}/api/config`);
      expect(unauthRes.status).toBe(401);

      // /api/config with valid Bearer token -> 200
      const authRes = await fetch(`${base}/api/config`, {
        headers: { Authorization: "Bearer secret-lan-token" },
      });
      expect(authRes.status).toBe(200);
      const cfg = await authRes.json();
      expect(cfg.authRequired).toBe(true);
    } finally {
      server.close();
      if (prevToken === undefined) {
        delete process.env.RAFFIA_AUTH_TOKEN;
      } else {
        process.env.RAFFIA_AUTH_TOKEN = prevToken;
      }
    }
  });
});
