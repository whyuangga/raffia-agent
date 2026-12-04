import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentLoopSettings, ChatEvent, ChatMessage, WebSettings } from "@raffia/shared";
import { LIMIT_PROMPT, runAgent } from "../src/agent.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { externalTools } from "../src/external_tools.js";
import { toOpenAIMessages, type StreamChatFn } from "../src/llm.js";
import { renderToolResult } from "../src/plugins.js";
import {
  DEFAULT_SETTINGS,
  getSettings,
  loadSettings,
  modelSupportsVision,
  normalizeAgent,
  normalizeWeb,
  publicSettings,
  resetSettings,
  updateSettings,
} from "../src/settings.js";
import { headTail, matchesExtraBlock } from "../src/shell.js";
import { runTool } from "../src/tools.js";
import {
  activeCooldown,
  applyCooldowns,
  clearCooldowns,
  clearSearchCache,
  coolDown,
  formatSearch,
  EXA_API,
  hostBlocked,
  KEENABLE_API,
  KEENABLE_PUBLIC,
  keyPaused,
  PARALLEL_MCP,
  parallelKeyPaused,
  parallelLocation,
  parseDdgHtml,
  parseDdgLite,
  parseParallelMarkdown,
  parseParallelToolResult,
  providerOrder,
  readJsonRpc,
  refreshQuotas,
  regionCountry,
  searchStatus,
  setSearchStatusStore,
  unwrapDdgHref,
  webSearch,
} from "../src/web_search.js";

const agentSettings = (p: Partial<AgentLoopSettings> = {}): AgentLoopSettings => ({ ...DEFAULT_SETTINGS.agent, ...p });
const web = (p: Partial<WebSettings> = {}): WebSettings => ({ ...DEFAULT_SETTINGS.web, ...p });

afterEach(() => {
  resetSettings();
  clearSearchCache();
});

describe("settings", () => {
  it("normalizes and clamps untrusted input", () => {
    const w = normalizeWeb({
      searchProvider: "bing" as never,
      maxResults: 999,
      region: "ID-ID",
      blockedDomains: ["https://www.Pinterest.com/x", "  ", "spam.net"] as never,
      searxngUrl: "javascript:alert(1)",
      fetchTimeoutMs: 1,
    });
    expect(w.searchProvider).toBe("duckduckgo");
    expect(w.maxResults).toBe(20);
    expect(w.region).toBe("id-id");
    expect(w.blockedDomains).toEqual(["pinterest.com", "spam.net"]);
    expect(w.searxngUrl).toBe("");
    expect(w.fetchTimeoutMs).toBe(2000);

    const a = normalizeAgent({ maxSteps: 0, temperature: 9, maxTokens: null, toolTimeoutMs: 0, vision: "maybe" as never });
    expect(a.maxSteps).toBe(1);
    expect(a.temperature).toBe(2);
    expect(a.maxTokens).toBeNull();
    expect(a.toolTimeoutMs).toBe(0);
    expect(a.vision).toBe("auto");
  });

  it("persists to the store, masks API keys and clears them with null", () => {
    const store: RaffiaStore = createRaffiaDb(":memory:");
    try {
      updateSettings(store, { web: { searchProvider: "brave", braveApiKey: "BSA-secret-123456" }, agent: { maxSteps: 7 } });
      const pub = publicSettings();
      expect(pub.web.hasBraveKey).toBe(true);
      expect(JSON.stringify(pub)).not.toContain("secret-123456");
      expect(pub.web.braveKeyHint).toMatch(/3456$/);
      expect(pub.defaults.agent.maxSteps).toBe(20);

      resetSettings();
      expect(getSettings().agent.maxSteps).toBe(20);
      loadSettings(store);
      expect(getSettings().agent.maxSteps).toBe(7);
      expect(getSettings().web.searchProvider).toBe("brave");
      expect(publicSettings().web.hasBraveKey).toBe(true);

      updateSettings(store, { web: { braveApiKey: null } });
      expect(publicSettings().web.hasBraveKey).toBe(false);

      updateSettings(store, { web: { keenableApiKey: "keen_abcdef123456", exaApiKey: "exa-secret-987654" } });
      resetSettings();
      loadSettings(store);
      const w2 = publicSettings().web;
      expect(w2.hasKeenableKey).toBe(true);
      expect(w2.keenableKeyHint).toMatch(/3456$/);
      expect(w2.hasExaKey).toBe(true);
      expect(w2.exaKeyHint).toMatch(/7654$/);
      expect(JSON.stringify(w2)).not.toContain("secret-987654");
      updateSettings(store, { web: { keenableApiKey: null, exaApiKey: "" } });
      expect(publicSettings().web.hasKeenableKey).toBe(false);
      expect(publicSettings().web.hasExaKey).toBe(false);
    } finally {
      store.close();
    }
  });

  it("detects vision models (auto / custom patterns / never)", () => {
    const s = agentSettings();
    for (const m of ["gpt-4o-mini", "anthropic/claude-sonnet-4", "gemini-2.5-flash", "qwen2.5-vl-7b-instruct", "meta-llama/llama-4-scout"]) {
      expect(modelSupportsVision(m, s), m).toBe(true);
    }
    for (const m of ["deepseek-chat", "gpt-3.5-turbo", "llama-3.1-8b-instruct", "qwen2.5-coder-32b"]) {
      expect(modelSupportsVision(m, s), m).toBe(false);
    }
    expect(modelSupportsVision("my-vlm-large", agentSettings({ visionModels: ["my-vlm-*"] }))).toBe(true);
    expect(modelSupportsVision("gpt-4o", agentSettings({ vision: "never" }))).toBe(false);
    expect(modelSupportsVision("deepseek-chat", agentSettings({ vision: "always" }))).toBe(true);
  });
});

describe("web_search", () => {
  const DDG_HTML = `
    <div class="result results_links results_links_deep web-result result--ad">
      <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad=1">Iklan</a></div>
    <div class="result results_links results_links_deep web-result ">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc">Example <b>A</b> &amp; co</a></h2>
      <a class="result__snippet" href="#">Snippet <b>satu</b> &#x27;quoted&#x27;</a>
    </div>
    <div class="result results_links web-result ">
      <a class="result__a" href="https://www.pinterest.com/pin/1">Pinterest</a>
      <div class="result__snippet">spam</div>
    </div>
    <div class="result results_links web-result ">
      <a class="result__a" href="https://example.com/a?x=1#frag">Duplikat</a>
    </div>
    <div class="result results_links web-result ">
      <a class="result__a" href="https://raffia.dev/docs">Raffia docs</a>
      <div class="result__snippet">Dokumentasi</div>
    </div>`;

  it("parses DuckDuckGo html + lite layouts", () => {
    const r = parseDdgHtml(DDG_HTML);
    expect(r[0]).toEqual({ title: "Example A & co", url: "https://example.com/a?x=1", snippet: "Snippet satu 'quoted'" });
    expect(r.some((x) => x.title === "Iklan")).toBe(false);
    expect(unwrapDdgHref("/l/?uddg=https%3A%2F%2Fa.b%2F")).toBe("https://a.b/");

    const lite = parseDdgLite(`<table><tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.org%2F" class='result-link'>X Org</a></td></tr>
      <tr><td class='result-snippet'>Situs <b>X</b></td></tr></table>`);
    expect(lite).toEqual([{ title: "X Org", url: "https://x.org/", snippet: "Situs X" }]);
  });

  it("blocks domains incl. subdomains", () => {
    expect(hostBlocked("https://www.pinterest.com/x", ["pinterest.com"])).toBe(true);
    expect(hostBlocked("https://notpinterest.com/", ["pinterest.com"])).toBe(false);
  });

  it("filters blocked + duplicate results and respects maxResults", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return new Response(DDG_HTML, { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const r = await webSearch("raffia", { maxResults: 5 }, { fetchImpl, settings: web({ blockedDomains: ["pinterest.com"] }) });
    expect(r.provider).toBe("duckduckgo");
    expect(r.results.map((x) => x.url)).toEqual(["https://example.com/a?x=1", "https://raffia.dev/docs"]);
    expect(calls[0]).toContain("duckduckgo.com");
    expect(formatSearch(r)).toContain("via DuckDuckGo");
  });

  it("falls back to the next configured provider and reports failures", async () => {
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("api.search.brave.com")) return new Response("{}", { status: 429 });
      if (u.includes("duckduckgo.com")) return new Response(DDG_HTML, { headers: { "content-type": "text/html" } });
      if (u.includes("api.tavily.com")) {
        expect(JSON.parse(String(init?.body)).query).toBe("q");
        return Response.json({ results: [] });
      }
      throw new Error("unexpected " + u);
    }) as typeof fetch;
    const r = await webSearch("q", {}, {
      fetchImpl,
      settings: web({ searchProvider: "brave" }),
      secrets: { braveApiKey: "k", tavilyApiKey: "" },
      searxngUrl: "",
    });
    expect(r.provider).toBe("duckduckgo");
    expect(r.tried[0].provider).toBe("brave");
    expect(r.tried[0].error).toMatch(/429|kuota|limit/i);
    expect(formatSearch(r)).toContain("setelah Brave Search gagal");

    expect(providerOrder(web({ searchProvider: "tavily", fallback: false }), { braveApiKey: "", tavilyApiKey: "t" }, "")).toEqual([
      "tavily",
    ]);
    expect(providerOrder(web({ searchProvider: "searxng" }), { braveApiKey: "b", tavilyApiKey: "" }, "http://s")).toEqual([
      "searxng",
      "duckduckgo",
      "parallel",
      "keenable",
      "brave",
    ]);
    // Free ones first, Tavily (free plan) before Brave (needs a card)
    expect(providerOrder(web({ searchProvider: "brave" }), { braveApiKey: "b", tavilyApiKey: "t" }, "")).toEqual([
      "brave",
      "duckduckgo",
      "parallel",
      "tavily",
      "keenable",
    ]);
    // Keenable is always there (keyless); Exa only with a key, after Keenable and before Brave
    expect(
      providerOrder(web({ searchProvider: "duckduckgo" }), { braveApiKey: "b", tavilyApiKey: "t", exaApiKey: "e" }, "http://s")
    ).toEqual(["duckduckgo", "parallel", "searxng", "tavily", "keenable", "exa", "brave"]);
  });

  it("cools a failing provider down, skips it next time and clears it on success", async () => {
    let ddgCalls = 0;
    let captcha = true;
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("duckduckgo.com")) {
        ddgCalls++;
        return captcha
          ? new Response("<form id=challenge-form>bots use DuckDuckGo</form>", { status: 202 })
          : new Response(DDG_HTML, { headers: { "content-type": "text/html" } });
      }
      if (u.includes("api.tavily.com")) return Response.json({ results: [{ title: "T", url: "https://t.id/", content: "isi" }] });
      throw new Error("unexpected " + u);
    }) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "t" }, searxngUrl: "" };
    // Parallel is configured without a key, so keep it out of this test.
    coolDown("parallel", "other", "test");

    const r1 = await webSearch("satu", {}, deps);
    expect(r1.provider).toBe("tavily");
    expect(r1.tried.map((t) => t.provider)).toEqual(["duckduckgo", "tavily"]);
    const c = activeCooldown("duckduckgo");
    expect(c?.reason).toMatch(/captcha/);
    expect(c!.until - Date.now()).toBeGreaterThan(9 * 60_000); // captcha → 10 min

    const r2 = await webSearch("dua", {}, deps);
    expect(r2.tried.map((t) => t.provider)).toEqual(["tavily"]);
    expect(ddgCalls).toBe(1);
    expect(formatSearch(r2)).toContain("(DuckDuckGo, Parallel sedang dijeda)");

    // Explicit provider (Settings → Tes) ignores the cooldown; success clears it.
    captcha = false;
    const r3 = await webSearch("tiga", { provider: "duckduckgo" }, deps);
    expect(r3.provider).toBe("duckduckgo");
    expect(activeCooldown("duckduckgo")).toBeNull();

    // Everything cooling down: still tried, in the planned order.
    expect(applyCooldowns(["duckduckgo", "tavily"], Date.now()).order).toEqual(["duckduckgo", "tavily"]);
  });

  it("counts monthly usage per provider and keeps Brave's remaining quota", async () => {
    const db = createRaffiaDb(":memory:");
    setSearchStatusStore(db);
    const fetchImpl = (async () =>
      Response.json(
        { web: { results: [{ title: "B", url: "https://b.id/", description: "d" }] } },
        { headers: { "x-ratelimit-remaining": "1, 1499" } }
      )) as typeof fetch;
    await webSearch("q", { provider: "brave" }, { fetchImpl, settings: web(), secrets: { braveApiKey: "k", tavilyApiKey: "" } });
    const brave = searchStatus().providers.find((p) => p.provider === "brave")!;
    expect(brave.usage.ok).toBe(1);
    expect(brave.remaining).toBe(1499);
    setSearchStatusStore(db); // reload from the store
    expect(searchStatus().providers.find((p) => p.provider === "brave")!.usage.ok).toBe(1);
    setSearchStatusStore(null);
  });

  it("reads Tavily's real quota from GET /usage (cached), and counts Parallel searches made with the key", async () => {
    const db = createRaffiaDb(":memory:");
    setSearchStatusStore(db);
    let usageCalls = 0;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u === "https://api.tavily.com/usage") {
        usageCalls++;
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tk");
        return Response.json({ key: { usage: 150, limit: null }, account: { current_plan: "Researcher", plan_usage: 150, plan_limit: 1000 } });
      }
      if (u.includes("api.tavily.com/search")) return Response.json({ results: [{ title: "T", url: "https://t.id/", content: "isi" }] });
      if (u.includes("api.parallel.ai")) return Response.json({ results: [{ url: "https://p.id/", title: "P", excerpts: ["x"] }] });
      throw new Error("unexpected " + u);
    }) as typeof fetch;
    await refreshQuotas({ fetchImpl, tavilyApiKey: "tk" });
    await refreshQuotas({ fetchImpl, tavilyApiKey: "tk" }); // cached
    expect(usageCalls).toBe(1);
    let tav = searchStatus().providers.find((p) => p.provider === "tavily")!;
    expect(tav.remaining).toBe(850);
    expect(tav.limit).toBe(1000);
    expect(tav.quotaAt).toBeGreaterThan(0);

    const secrets = { braveApiKey: "", tavilyApiKey: "tk", parallelApiKey: "pk" };
    await webSearch("q1", { provider: "tavily" }, { fetchImpl, settings: web(), secrets });
    tav = searchStatus().providers.find((p) => p.provider === "tavily")!;
    expect(tav.remaining).toBe(849); // 1 credit per basic search until the next refresh
    await refreshQuotas({ fetchImpl, tavilyApiKey: "tk", force: true });
    expect(usageCalls).toBe(2);

    await webSearch("q2", { provider: "parallel" }, { fetchImpl, settings: web(), secrets });
    await webSearch("q3", { provider: "parallel" }, { fetchImpl, settings: web(), secrets });
    const par = searchStatus().providers.find((p) => p.provider === "parallel")!;
    expect(par.usage.ok).toBe(2);
    expect(par.usage.keyed).toBe(2);
    setSearchStatusStore(null);
  });

  it("Parallel with a key calls the Search API (fast mode, location, time range)", async () => {
    let body: Record<string, any> = {};
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.parallel.ai/v1/search");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("pk");
      body = JSON.parse(String(init?.body));
      return Response.json({
        search_id: "s1",
        results: [{ url: "https://p.id/a", title: "Judul <b>A</b>", publish_date: null, excerpts: ["Section Title: X\nContent:\n**isi** satu", "dua"] }],
      });
    }) as typeof fetch;
    const r = await webSearch("harga beras", { provider: "parallel", timeRange: "week" }, {
      fetchImpl,
      settings: web({ region: "id-id" }),
      secrets: { braveApiKey: "", tavilyApiKey: "", parallelApiKey: "pk" },
    });
    expect(body.mode).toBe("fast");
    expect(body.search_queries).toEqual(["harga beras"]);
    expect(body.objective).toContain("harga beras");
    expect(body.objective).not.toBe("harga beras");
    expect(body.advanced_settings.location).toBe("id");
    expect(body.advanced_settings.source_policy.after_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.results).toEqual([{ title: "Judul A", url: "https://p.id/a", snippet: "X isi satu … dua" }]);
    expect(parallelLocation("uk-en")).toBe("gb");
    expect(parallelLocation("wt-wt")).toBeUndefined();
  });

  it("Parallel falls back to the free MCP when the API key's credit is used up, and pauses the key", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push(u.includes("api.parallel.ai") ? "api" : "mcp");
      if (u.includes("api.parallel.ai")) return new Response('{"error":"insufficient credits"}', { status: 402 });
      const msg = JSON.parse(String(init?.body));
      const payload = { results: [{ url: "https://gratis.id/", title: "Gratis", excerpts: ["mcp"] }] };
      return Response.json({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
    }) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "", parallelApiKey: "pk" } };
    const r1 = await webSearch("satu", { provider: "parallel" }, deps);
    expect(r1.provider).toBe("parallel");
    expect(r1.results[0].url).toBe("https://gratis.id/");
    expect(activeCooldown("parallel")).toBeNull();
    const paused = parallelKeyPaused();
    expect(paused?.reason).toMatch(/Kredit/);
    expect(paused!.until - Date.now()).toBeGreaterThan(5 * 60 * 60_000);
    await webSearch("dua", { provider: "parallel" }, deps);
    expect(calls).toEqual(["api", "mcp", "mcp"]); // key skipped while paused
    clearCooldowns("parallel");
    expect(parallelKeyPaused()).toBeNull();
  });

  it("Parallel without a key calls the free Search MCP statelessly", async () => {
    const ids: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe(PARALLEL_MCP);
      const h = init?.headers as Record<string, string>;
      expect(h.Accept).toContain("text/event-stream");
      expect(h.Authorization).toBeUndefined();
      expect(h["Mcp-Session-Id"]).toBeUndefined();
      const msg = JSON.parse(String(init?.body));
      expect(msg.method).toBe("tools/call");
      expect(msg.params.name).toBe("web_search");
      ids.push(msg.params.arguments.session_id);
      const payload = { search_id: "x", results: [{ url: "https://r.dev/", title: "Raffia", publish_date: null, excerpts: ["Agent AI pribadi"] }] };
      return Response.json({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } });
    }) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } };
    const r = await webSearch("raffia agent", { provider: "parallel" }, deps);
    await webSearch("raffia lagi", { provider: "parallel" }, deps);
    expect(r.provider).toBe("parallel");
    expect(r.results).toEqual([{ title: "Raffia", url: "https://r.dev/", snippet: "Agent AI pribadi" }]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it("Parallel MCP falls back to a full session (SSE, re-init on expiry) when the server asks", async () => {
    const seen: { method: string; session: string | null }[] = [];
    let expireOnce = true;
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      const h = init?.headers as Record<string, string>;
      const msg = JSON.parse(String(init?.body));
      const session = h["Mcp-Session-Id"] ?? null;
      seen.push({ method: msg.method, session });
      if (msg.method === "initialize") {
        return Response.json(
          { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "parallel" } } },
          { headers: { "mcp-session-id": `sess-${seen.length}` } }
        );
      }
      if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (!session) return new Response("Bad Request: No valid session ID provided", { status: 400 });
      if (expireOnce) {
        expireOnce = false;
        return new Response("session not found", { status: 404 });
      }
      const payload = { results: [{ url: "https://r.dev/", title: "Raffia", excerpts: ["ok"] }] };
      const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } })}\n\n`;
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const r = await webSearch("raffia agent", { provider: "parallel" }, { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } });
    expect(r.provider).toBe("parallel");
    expect(r.results[0].url).toBe("https://r.dev/");
    expect(seen.map((x) => x.method)).toEqual([
      "tools/call",
      "initialize",
      "notifications/initialized",
      "tools/call",
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(seen[3].session).toBe("sess-2");
    expect(seen[6].session).toBe("sess-5");
  });

  it("Parallel MCP: rate limit cools down, tool errors surface, text listings still parse", async () => {
    const fetchImpl = (async () => new Response("slow down", { status: 429 })) as typeof fetch;
    const r = await webSearch("x", { provider: "parallel" }, { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } });
    expect(r.provider).toBeNull();
    expect(r.tried[0].error).toMatch(/membatasi/);
    expect(activeCooldown("parallel")).not.toBeNull();

    expect(readJsonRpc('data: {"jsonrpc":"2.0","id":7,"result":{"ok":1}}\n\n', "text/event-stream", 7)).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: { ok: 1 },
    });
    expect(parseParallelToolResult({ structuredContent: { results: [{ url: "https://s.id/", title: "S", excerpts: ["e"] }] } })).toEqual([
      { title: "S", url: "https://s.id/", snippet: "e" },
    ]);
    const md = parseParallelMarkdown(
      "## Results\n1. [Berita Satu](https://satu.id/a)\n   Isi **berita** satu.\n\nTitle: Dua\nURL: https://dua.id/\nPublished: 2026-12-01\nExcerpt dua."
    );
    expect(md).toEqual([
      { title: "Berita Satu", url: "https://satu.id/a", snippet: "Isi berita satu." },
      { title: "Dua", url: "https://dua.id/", snippet: "Excerpt dua." },
    ]);
  });

  it("Keenable without a key uses the free public endpoint with an app name", async () => {
    let body: Record<string, any> = {};
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe(KEENABLE_PUBLIC);
      const h = init?.headers as Record<string, string>;
      expect(h["X-Keenable-Title"]).toBe("Raffia Agent");
      expect(h["X-API-Key"]).toBeUndefined();
      body = JSON.parse(String(init?.body));
      return Response.json({
        query: body.query,
        mode: "pro",
        results: [
          { title: "Harga <b>beras</b>", url: "https://k.id/a", description: "", snippet: "naik  lagi" },
          { title: "Tanpa cuplikan", url: "https://k.id/b" },
        ],
      });
    }) as typeof fetch;
    const r = await webSearch("harga beras", { provider: "keenable", timeRange: "week", maxResults: 5 }, {
      fetchImpl,
      settings: web(),
      secrets: { braveApiKey: "", tavilyApiKey: "" },
    });
    expect(body).toEqual({ query: "harga beras", max_results: 5, snippet_max_length: 400, published_after: "7d" });
    expect(r.provider).toBe("keenable");
    expect(r.results).toEqual([
      { title: "Harga beras", url: "https://k.id/a", snippet: "naik lagi" },
      { title: "Tanpa cuplikan", url: "https://k.id/b", snippet: "" },
    ]);
  });

  it("Keenable with a key reads the remaining allowance, and falls back to the public route when the credit is used up", async () => {
    const db = createRaffiaDb(":memory:");
    setSearchStatusStore(db);
    const calls: string[] = [];
    let credit = true;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const h = init?.headers as Record<string, string>;
      if (u === KEENABLE_API) {
        calls.push("key");
        expect(h["X-API-Key"]).toBe("keen_k");
        if (!credit) return Response.json({ error: { code: "insufficient_credits", message: "No credits" } }, { status: 402 });
        return Response.json({
          results: [{ title: "K", url: "https://k.id/", snippet: "s" }],
          usage: { sku: "search.pro", credits: 1, paid: false, credits_remaining: 99120 },
        });
      }
      calls.push("public");
      expect(u).toBe(KEENABLE_PUBLIC);
      return Response.json({ results: [{ title: "P", url: "https://p.id/", snippet: "s" }] });
    }) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "", keenableApiKey: "keen_k" } };
    updateSettings(null, { web: { keenableApiKey: "keen_k" } }); // searchStatus() reads the saved keys
    await webSearch("satu", { provider: "keenable" }, deps);
    let st = searchStatus().providers.find((p) => p.provider === "keenable")!;
    expect(st.configured).toBe(true);
    expect(st.remaining).toBe(99120);
    expect(st.usage.keyed).toBe(1);

    credit = false;
    const r = await webSearch("dua", { provider: "keenable" }, deps);
    expect(r.results[0].url).toBe("https://p.id/");
    expect(activeCooldown("keenable")).toBeNull();
    expect(keyPaused("keenable")?.reason).toMatch(/Kredit Keenable/);
    expect(keyPaused("keenable")!.until - Date.now()).toBeGreaterThan(5 * 60 * 60_000);
    await webSearch("tiga", { provider: "keenable" }, deps);
    expect(calls).toEqual(["key", "key", "public", "public"]); // key skipped while paused
    st = searchStatus().providers.find((p) => p.provider === "keenable")!;
    expect(st.usage.ok).toBe(3);
    expect(st.usage.keyed).toBe(1);
    expect(st.keyPaused?.reason).toMatch(/Kredit/);
    expect(keyPaused("parallel")).toBeNull(); // pauses are per provider
    clearCooldowns("keenable");
    expect(keyPaused("keenable")).toBeNull();
    setSearchStatusStore(null);
  });

  it("Keenable's free route: a 429 pauses it for Retry-After, other errors carry the API message", async () => {
    let status = 429;
    const fetchImpl = (async () =>
      status === 429
        ? new Response("{}", { status: 429, headers: { "retry-after": "120" } })
        : Response.json({ error: { code: "invalid_parameter", message: "query is too long" } }, { status: 400 })) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } };
    const r = await webSearch("x", { provider: "keenable" }, deps);
    expect(r.provider).toBeNull();
    expect(r.tried[0].error).toMatch(/Keenable \(gratis\) sedang membatasi/);
    const left = activeCooldown("keenable")!.until - Date.now();
    expect(left).toBeGreaterThan(100_000);
    expect(left).toBeLessThanOrEqual(120_000);
    status = 400;
    const r2 = await webSearch("y", { provider: "keenable" }, deps);
    expect(r2.tried[0].error).toBe("Keenable HTTP 400: query is too long");
  });

  it("Keenable: a site the free pool doesn't serve is not a rate limit; key pauses follow Retry-After; the allowance hides without a key", async () => {
    clearCooldowns();
    const site = (async () =>
      Response.json({ error: { code: "public_domain_requires_api_key", message: "This site needs an API key" } }, { status: 429 })) as typeof fetch;
    const r = await webSearch("site:x.com berita", { provider: "keenable" }, { fetchImpl: site, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } });
    expect(r.tried[0].error).toBe("Keenable butuh API key untuk mencari di situs ini.");
    expect(activeCooldown("keenable")).toBeNull();

    const db = createRaffiaDb(":memory:");
    setSearchStatusStore(db);
    const fetchImpl = (async (url: string | URL) =>
      String(url) === KEENABLE_API
        ? new Response("{}", { status: 429, headers: { "retry-after": "90" } })
        : Response.json({ results: [{ title: "P", url: "https://p.id/" }] })) as typeof fetch;
    await webSearch("q", { provider: "keenable" }, { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "", keenableApiKey: "keen_k" } });
    const left = keyPaused("keenable")!.until - Date.now();
    expect(left).toBeGreaterThan(80_000);
    expect(left).toBeLessThanOrEqual(90_000);

    db.setSetting("web_search_status", JSON.stringify({ quota: { keenable: { remaining: 500, limit: null, at: 1, source: "header" } } }));
    setSearchStatusStore(db);
    expect(searchStatus().providers.find((p) => p.provider === "keenable")!.remaining).toBeNull(); // no key saved
    updateSettings(null, { web: { keenableApiKey: "keen_k" } });
    expect(searchStatus().providers.find((p) => p.provider === "keenable")!.remaining).toBe(500);
    setSearchStatusStore(null);
    expect(regionCountry("xa-ar")).toBeUndefined();
    expect(regionCountry("xl-es")).toBeUndefined();
  });

  it("Exa: needs a key, searches in lite mode and adds up the reported cost", async () => {
    const db = createRaffiaDb(":memory:");
    setSearchStatusStore(db);
    let body: Record<string, any> = {};
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe(EXA_API);
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("exa_k");
      body = JSON.parse(String(init?.body));
      return Response.json({
        requestId: "r1",
        results: [
          { id: "1", title: "Exa <i>satu</i>", url: "https://e.id/1", highlights: ["**Penting** satu", "dua"] },
          { id: "2", title: null, url: "https://e.id/2", text: "teks penuh" },
        ],
        costDollars: { total: 0.004 },
      });
    }) as typeof fetch;

    const none = await webSearch("q", { provider: "exa" }, { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "" } });
    expect(none.tried[0].error).toMatch(/belum diisi/);
    expect(activeCooldown("exa")).toBeNull(); // a missing key is a setting, not an outage
    expect(searchStatus().providers.find((p) => p.provider === "exa")!.configured).toBe(false);

    const secrets = { braveApiKey: "", tavilyApiKey: "", exaApiKey: "exa_k" };
    updateSettings(null, { web: { exaApiKey: "exa_k" } }); // searchStatus() reads the saved keys
    const r = await webSearch("berita AI", { provider: "exa", timeRange: "day", maxResults: 15 }, {
      fetchImpl,
      settings: web({ region: "id-id", safeSearch: "strict" }),
      secrets,
    });
    expect(body.type).toBe("lite");
    expect(body.numResults).toBe(10);
    expect(body.userLocation).toBe("ID");
    expect(body.moderation).toBe(true);
    expect(body.contents).toEqual({ highlights: { maxCharacters: 500 } });
    expect(Date.now() - Date.parse(body.startPublishedDate)).toBeLessThan(86_400_000 + 60_000);
    expect(r.results).toEqual([
      { title: "Exa satu", url: "https://e.id/1", snippet: "Penting satu … dua" },
      { title: "https://e.id/2", url: "https://e.id/2", snippet: "teks penuh" },
    ]);
    await webSearch("lagi", { provider: "exa" }, { fetchImpl, settings: web({ region: "wt-wt" }), secrets });
    expect(body.userLocation).toBeUndefined();
    expect(body.moderation).toBeUndefined();
    const st = searchStatus().providers.find((p) => p.provider === "exa")!;
    expect(st.configured).toBe(true);
    expect(st.usage.ok).toBe(2);
    expect(st.usage.costUsd).toBeCloseTo(0.008, 6);
    setSearchStatusStore(null);
    expect(regionCountry("uk-en")).toBe("gb");
    expect(regionCountry("wt-wt")).toBeUndefined();
  });

  it("Exa: used-up credit pauses it for hours, a rejected key for 30 minutes", async () => {
    let status = 402;
    const fetchImpl = (async () => Response.json({ error: "Insufficient credits", tag: "NO_MORE_CREDITS" }, { status })) as typeof fetch;
    const deps = { fetchImpl, settings: web(), secrets: { braveApiKey: "", tavilyApiKey: "", exaApiKey: "exa_k" } };
    const r = await webSearch("q", { provider: "exa" }, deps);
    expect(r.tried[0].error).toBe("Kredit Exa habis.");
    expect(activeCooldown("exa")!.until - Date.now()).toBeGreaterThan(5 * 60 * 60_000);
    clearCooldowns("exa");
    status = 401;
    const r2 = await webSearch("q2", { provider: "exa" }, deps);
    expect(r2.tried[0].error).toBe("API key Exa ditolak.");
    const left = activeCooldown("exa")!.until - Date.now();
    expect(left).toBeGreaterThan(29 * 60_000);
    expect(left).toBeLessThanOrEqual(30 * 60_000);
  });

  it("parses SearXNG json", async () => {
    const fetchImpl = (async (url: string | URL) => {
      expect(String(url)).toMatch(/^http:\/\/searx\.lan\/search\?.*format=json/);
      return Response.json({ results: [{ title: "Hasil", url: "https://hasil.id/", content: "isi <b>x</b>" }] });
    }) as typeof fetch;
    const r = await webSearch("x", { provider: "searxng" }, { fetchImpl, settings: web(), searxngUrl: "http://searx.lan" });
    expect(r.results).toEqual([{ title: "Hasil", url: "https://hasil.id/", snippet: "isi x" }]);
  });
});

describe("shell settings", () => {
  it("keeps head + tail of long output and matches extra block patterns", () => {
    const out = headTail("A".repeat(5000) + "ERROR at end", 1000);
    expect(out.length).toBeLessThan(1200);
    expect(out.startsWith("AAA")).toBe(true);
    expect(out.endsWith("ERROR at end")).toBe(true);
    expect(matchesExtraBlock("git push origin main", ["\\bgit\\s+push\\b"])).toBeTruthy();
    expect(matchesExtraBlock("npm publish --tag x", ["npm publish"])).toBeTruthy();
    expect(matchesExtraBlock("git status", ["\\bgit\\s+push\\b", "(unclosed"])).toBeNull();
  });

  it("applies timeout, extra blocks and confirmEach", async () => {
    updateSettings(null, { shell: { timeoutMs: 5000, blockedPatterns: ["\\bgit\\s+push\\b"] } });
    const blocked = await runTool("shell", { command: "git push origin main" }, { trusted: true });
    expect(blocked.output).toMatch(/ditolak|terblokir/i);

    const t0 = Date.now();
    const slow = await runTool("shell", { command: "sleep 30" }, { trusted: true });
    expect(Date.now() - t0).toBeLessThan(9000);
    expect(slow.output).toMatch(/batas waktu|timeout/i);

    updateSettings(null, { shell: { confirmEach: true } });
    const asked: string[] = [];
    const denied = await runTool(
      "shell",
      { command: "echo hi" },
      {
        trusted: true,
        confirm: async (_t, _a, args) => {
          asked.push(String(args.command));
          return false;
        },
      }
    );
    expect(asked).toEqual(["echo hi"]);
    expect(denied.output).toMatch(/tolak|batal/i);
  }, 20_000);
});

describe("agent loop settings", () => {
  let disposers: (() => void)[] = [];
  beforeEach(() => {
    disposers = [];
  });
  afterEach(() => disposers.forEach((d) => d()));

  const slowTool = (name: string, safe: boolean, log: string[], ms = 150) =>
    externalTools.register({
      name,
      description: name,
      parameters: { type: "object", properties: {} },
      owner: "test",
      isConcurrencySafe: () => safe,
      run: async (args) => {
        log.push(`start ${name}${args.n ?? ""}`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`end ${name}${args.n ?? ""}`);
        return { output: `${name}${args.n ?? ""} ok` };
      },
    });

  it("runs concurrency-safe calls in parallel, keeps unsafe ones serial and matches results by callId", async () => {
    const log: string[] = [];
    disposers.push(slowTool("t_read", true, log), slowTool("t_write", false, log, 20));
    let turn = 0;
    let secondTurnMessages: unknown[] = [];
    const stream: StreamChatFn = async function* (messages) {
      turn++;
      if (turn === 1) {
        for (const n of [1, 2, 3]) yield { type: "tool_call", name: "t_read", args: { n } };
        yield { type: "tool_call", name: "t_write", args: {} };
        yield { type: "done", text: "" };
      } else {
        secondTurnMessages = messages;
        yield { type: "text", text: "selesai" };
        yield { type: "done", text: "selesai" };
      }
    };
    const events: ChatEvent[] = [];
    const t0 = Date.now();
    const out = await runAgent({
      messages: [{ role: "user", content: "go" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      settings: agentSettings({ maxParallel: 4 }),
      onEvent: (e) => events.push(e),
    });
    expect(out).toBe("selesai");
    expect(Date.now() - t0).toBeLessThan(400); // 3×150ms in parallel, not 450ms+
    expect(log.slice(0, 3)).toEqual(["start t_read1", "start t_read2", "start t_read3"]);
    expect(log.indexOf("start t_write")).toBeGreaterThan(log.indexOf("end t_read3"));

    const calls = events.filter((e) => e.type === "tool_call") as Extract<ChatEvent, { type: "tool_call" }>[];
    const results = events.filter((e) => e.type === "tool_result") as Extract<ChatEvent, { type: "tool_result" }>[];
    expect(calls).toHaveLength(4);
    for (const r of results) {
      const c = calls.find((x) => x.callId === r.callId)!;
      expect(r.output).toBe(`${c.name}${(c.args as { n?: number }).n ?? ""} ok`);
    }
    // History sent back to the model keeps the model's call order.
    const toolMsgs = (secondTurnMessages as { role: string; content: string }[]).filter((m) => m.role === "tool");
    expect(toolMsgs.map((m) => m.content)).toEqual(["t_read1 ok", "t_read2 ok", "t_read3 ok", "t_write ok"]);
  });

  it("runs everything serially when parallel tools are off", async () => {
    const log: string[] = [];
    disposers.push(slowTool("t_read", true, log, 30));
    let turn = 0;
    const stream: StreamChatFn = async function* () {
      if (++turn === 1) {
        yield { type: "tool_call", name: "t_read", args: { n: 1 } };
        yield { type: "tool_call", name: "t_read", args: { n: 2 } };
      } else yield { type: "text", text: "ok" };
      yield { type: "done", text: "" };
    };
    await runAgent({
      messages: [{ role: "user", content: "go" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      settings: agentSettings({ parallelTools: false }),
      onEvent: () => undefined,
    });
    expect(log).toEqual(["start t_read1", "end t_read1", "start t_read2", "end t_read2"]);
  });

  it("summarizes without tools when the step limit is hit (or stops)", async () => {
    disposers.push(slowTool("t_read", true, [], 1));
    const seen: { tools: number; last: string }[] = [];
    const stream: StreamChatFn = async function* (messages, tools) {
      seen.push({ tools: tools.length, last: String((messages[messages.length - 1] as { content?: unknown }).content ?? "") });
      if (tools.length) {
        yield { type: "tool_call", name: "t_read", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Ringkasan akhir" };
        yield { type: "done", text: "Ringkasan akhir" };
      }
    };
    const out = await runAgent({
      messages: [{ role: "user", content: "loop" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      settings: agentSettings({ maxSteps: 2, onLimit: "summarize" }),
      onEvent: () => undefined,
    });
    expect(out).toBe("Ringkasan akhir");
    expect(seen).toHaveLength(3);
    expect(seen[2]).toEqual({ tools: 0, last: LIMIT_PROMPT(2) });

    const stopped = await runAgent({
      messages: [{ role: "user", content: "loop" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      settings: agentSettings({ maxSteps: 1, onLimit: "stop" }),
      onEvent: () => undefined,
    });
    expect(stopped).toMatch(/batas 1 langkah/);
  });

  it("aborts a tool after the per-tool timeout and passes sampling options", async () => {
    let aborted = false;
    disposers.push(
      externalTools.register({
        name: "t_hang",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: (_a, ctx) =>
          new Promise((resolve) => {
            ctx.signal?.addEventListener("abort", () => {
              aborted = true;
              resolve({ output: "aborted" });
            });
          }),
      })
    );
    let turn = 0;
    const sampling: unknown[] = [];
    const stream: StreamChatFn = async function* (_m, _t, _model, _s, _e, opts) {
      sampling.push(opts);
      if (++turn === 1) yield { type: "tool_call", name: "t_hang", args: {} };
      else yield { type: "text", text: "ok" };
      yield { type: "done", text: "" };
    };
    const events: ChatEvent[] = [];
    // The setting clamps to ≥5s; bypass the normalizer to keep the test fast.
    await runAgent({
      messages: [{ role: "user", content: "x" }],
      model: "m",
      trusted: true,
      streamFn: stream,
      settings: agentSettings({ toolTimeoutMs: 80, temperature: 0.3, maxTokens: 512 }),
      onEvent: (e) => events.push(e),
    });
    const r = events.find((e) => e.type === "tool_result") as Extract<ChatEvent, { type: "tool_result" }>;
    expect(r.output).toMatch(/batas waktu/);
    expect(aborted).toBe(true);
    expect(sampling[0]).toEqual({ temperature: 0.3, maxTokens: 512 });
  });
});

describe("tool images → vision models", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  it("renderToolResult extracts image blocks from DSH content", () => {
    const r = renderToolResult(
      { name: "x", execute: () => null, output: { render: () => [{ type: "text", text: "lihat" }, { type: "image", data: PNG, mimeType: "image/png" }, { type: "image", data: "x", mimeType: "image/tiff" }] } },
      {},
      null
    );
    expect(r.output).toContain("lihat");
    expect(r.images).toEqual([{ data: PNG, mimeType: "image/png" }]);
  });

  it("toOpenAIMessages attaches only the newest images, and none for text models", () => {
    const img = { data: PNG, mimeType: "image/png" as const };
    const msgs: ChatMessage[] = [
      { role: "user", content: "foto" },
      { role: "assistant", content: "", toolCall: { name: "browser", args: {} }, toolCallId: "a" },
      { role: "tool", content: "", toolResult: "shot 1", toolCallId: "a", images: [img] },
      { role: "assistant", content: "", toolCall: { name: "browser", args: {} }, toolCallId: "b" },
      { role: "tool", content: "", toolResult: "shot 2", toolCallId: "b", images: [img] },
    ];
    const withVision = toOpenAIMessages(msgs, { vision: true, maxImages: 1 }) as { role: string; content: unknown }[];
    const imageMsgs = withVision.filter((m) => Array.isArray(m.content));
    expect(imageMsgs).toHaveLength(1);
    const parts = imageMsgs[0].content as { type: string; image_url?: { url: string } }[];
    expect(parts.some((p) => p.type === "image_url" && p.image_url!.url.startsWith("data:image/png;base64,"))).toBe(true);
    // the image message follows the newest tool message
    expect(withVision.indexOf(imageMsgs[0])).toBe(withVision.length - 1);

    const textOnly = toOpenAIMessages(msgs, { vision: false }) as { content: unknown }[];
    expect(textOnly.some((m) => Array.isArray(m.content))).toBe(false);
  });
});
