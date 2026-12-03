import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import {
  createProvider,
  listProviders,
  maskKey,
  normalizeBaseUrl,
  resolveProvider,
  testProviderEndpoint,
  updateProvider,
  ProviderInputError,
} from "../src/providers.js";
import { createServer } from "../src/server.js";
import type { StreamChatFn } from "../src/llm.js";

describe("Settings → Models providers", () => {
  let store: RaffiaStore;
  const prev = { key: process.env.LLM_API_KEY, base: process.env.LLM_BASE_URL };

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    delete process.env.LLM_API_KEY;
    delete process.env.LLM_BASE_URL;
  });

  afterEach(() => {
    store.close();
    if (prev.key !== undefined) process.env.LLM_API_KEY = prev.key;
    if (prev.base !== undefined) process.env.LLM_BASE_URL = prev.base;
  });

  it("masks keys and normalizes pasted endpoints", () => {
    expect(maskKey("sk-or-v1-abcdef123456")).toBe("sk-…3456");
    expect(maskKey("short")).toBe("••••");
    expect(maskKey("")).toBe("");
    expect(normalizeBaseUrl("https://api.example.com/v1/chat/completions/")).toBe("https://api.example.com/v1");
  });

  it("creates, lists (without secrets), updates and resolves a custom provider", () => {
    const p = createProvider(store, {
      name: "omni-route",
      baseUrl: "http://192.168.1.10:8080/v1/",
      apiKey: "sk-secret-value-9999",
      models: ["qwen3-coder", "qwen3-coder", " llama-4 "],
    });
    expect(p.baseUrl).toBe("http://192.168.1.10:8080/v1");
    expect(p.models).toEqual(["qwen3-coder", "llama-4"]);
    expect(p.hasApiKey).toBe(true);
    expect(JSON.stringify(listProviders(store))).not.toContain("sk-secret-value-9999");

    // undefined apiKey keeps the stored key
    const renamed = updateProvider(store, p.id, { name: "Omni" });
    expect(renamed?.hasApiKey).toBe(true);
    expect(resolveProvider(store, p.id)).toMatchObject({ apiKey: "sk-secret-value-9999", baseUrl: "http://192.168.1.10:8080/v1" });

    updateProvider(store, p.id, { enabled: false });
    expect(() => resolveProvider(store, p.id)).toThrow(/nonaktif/);
    expect(() => createProvider(store, { name: "x", baseUrl: "ftp://nope" })).toThrow(ProviderInputError);
  });

  it("falls back to .env and explains when nothing is configured", () => {
    expect(() => resolveProvider(store, "")).toThrow(/Settings → Models/);
    process.env.LLM_API_KEY = "sk-env-key-1234";
    expect(resolveProvider(store, undefined).id).toBe("env");
    expect(listProviders(store)[0]).toMatchObject({ id: "env", readOnly: true, hasApiKey: true });
  });

  it("tests an endpoint via GET /models", async () => {
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://llm.test/v1/models");
      const auth = (init?.headers as Record<string, string>).Authorization;
      if (auth !== "Bearer good") return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
      return new Response(JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }] }), { status: 200 });
    }) as typeof fetch;
    const ok = await testProviderEndpoint("https://llm.test/v1", "good", fakeFetch);
    expect(ok).toMatchObject({ ok: true, models: ["a-model", "b-model"] });
    const bad = await testProviderEndpoint("https://llm.test/v1", "nope", fakeFetch);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/API key ditolak/);
  });

  it("routes chat to the selected provider endpoint", async () => {
    const p = createProvider(store, { name: "Local", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3"] });
    let seen: { baseUrl: string; apiKey: string } | undefined;
    const mockStream: StreamChatFn = async function* (_m, _t, _model, _s, endpoint) {
      seen = endpoint;
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    const server = createServer({ store, streamFn: mockStream, plugins: null }).listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hai", model: "llama3", providerId: p.id }),
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(seen).toEqual({ baseUrl: "http://127.0.0.1:11434/v1", apiKey: "" });

      const list = await (await fetch(`${base}/api/providers`)).json();
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe("Local");
    } finally {
      server.close();
    }
  });
});
