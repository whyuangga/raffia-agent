import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { AccessMode } from "@raffia/shared";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import {
  cleanSchema,
  convertResult,
  McpManager,
  needsApproval,
  normalizeKeyValues,
  parseMcpConfig,
  setMcp,
  slugify,
  stripJsonComments,
  toolCallName,
} from "../src/mcp.js";
import { MCP_CATALOG, registryItem, searchRegistry, _clearRegistryCache } from "../src/mcp_catalog.js";
import { getToolSchemas, isConcurrencySafe, runTool } from "../src/tools.js";
import { createServer } from "../src/server.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Test MCP server (Streamable HTTP, stateless) with optional OAuth
// ---------------------------------------------------------------------------

function makeMcp() {
  const s = new McpServer({ name: "http-fixture", version: "0.9.0" }, { instructions: "Fixture server for Raffia tests." });
  s.registerTool("echo", { description: "Echo text back", inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({
    content: [{ type: "text", text: `echo: ${text}` }],
  }));
  s.registerTool(
    "write_thing",
    { title: "Write a thing", description: "Pretend to change something", inputSchema: { name: z.string() }, annotations: { destructiveHint: true } },
    async ({ name }) => ({ content: [{ type: "text", text: `wrote ${name}` }] })
  );
  s.registerTool("picture", { description: "Return an image", inputSchema: {} }, async () => ({
    content: [
      { type: "text", text: "here" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
  }));
  s.registerTool("fail", { description: "Always fails", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "nope" }], isError: true }));
  return s;
}

interface Fixture {
  base: string;
  close: () => Promise<void>;
  registered: string[];
}

async function startFixture(opts: { oauth?: boolean } = {}): Promise<Fixture> {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  const registered: string[] = [];
  let base = "";
  const TOKEN = "good-token";

  if (opts.oauth) {
    app.get("/.well-known/oauth-protected-resource*", (_req, res) => {
      res.json({ resource: `${base}/mcp`, authorization_servers: [base] });
    });
    app.get("/.well-known/oauth-authorization-server*", (_req, res) => {
      res.json({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    });
    app.post("/register", (req, res) => {
      const id = `client-${registered.length + 1}`;
      registered.push(id);
      res.status(201).json({ ...req.body, client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000) });
    });
    app.get("/authorize", (req, res) => {
      const q = req.query as Record<string, string>;
      if (!registered.includes(q.client_id) || !q.code_challenge || !q.redirect_uri) {
        res.status(400).send("bad request");
        return;
      }
      res.redirect(302, `${q.redirect_uri}?code=CODE123&state=${encodeURIComponent(q.state)}`);
    });
    app.post("/token", (req, res) => {
      const b = req.body as Record<string, string>;
      if (b.grant_type !== "authorization_code" || b.code !== "CODE123" || !b.code_verifier) {
        res.status(400).json({ error: "invalid_grant" });
        return;
      }
      res.json({ access_token: TOKEN, token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-1" });
    });
  }

  app.post("/mcp", async (req, res) => {
    if (opts.oauth && req.headers.authorization !== `Bearer ${TOKEN}`) {
      res
        .status(401)
        .set("WWW-Authenticate", `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`)
        .json({ error: "unauthorized" });
      return;
    }
    const server = makeMcp();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.get("/mcp", (_req, res) => res.status(405).end());
  app.delete("/mcp", (_req, res) => res.status(405).end());

  const srv: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = srv.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  return { base, registered, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

// ---------------------------------------------------------------------------

describe("MCP helpers", () => {
  it("slugifies server names and builds valid tool names", () => {
    expect(slugify("Figma (Desktop)")).toBe("figma-desktop");
    expect(slugify("  Café ✓ Tools ")).toBe("cafe-tools");
    expect(slugify("!!!")).toBe("server");
    expect(toolCallName("framer", "create_page")).toBe("mcp__framer__create_page");
    expect(toolCallName("gh", "repos.create issue")).toBe("mcp__gh__repos_create_issue");
    const long = toolCallName("some-server", "x".repeat(100));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(toolCallName("some-server", "x".repeat(100) + "a")).not.toBe(long);
  });

  it("decides approvals from the server rule, tool override and access mode", () => {
    const modes: AccessMode[] = ["read-only", "workspace-write", "danger-full-access"];
    expect(modes.map((m) => needsApproval("mode", "default", false, m))).toEqual([true, true, false]);
    expect(modes.map((m) => needsApproval("mode", undefined, true, m))).toEqual([false, false, false]);
    expect(modes.map((m) => needsApproval("always", "default", true, m))).toEqual([true, true, true]);
    expect(modes.map((m) => needsApproval("never", "default", false, m))).toEqual([false, false, false]);
    expect(needsApproval("never", "ask", true, "danger-full-access")).toBe(true);
    expect(needsApproval("always", "auto", false, "read-only")).toBe(false);
  });

  it("keeps stored secret values when the browser sends them back empty", () => {
    const prev = [{ name: "Authorization", value: "Bearer abc", secret: true }];
    expect(normalizeKeyValues([{ name: "Authorization", value: "" }], prev, "header")).toEqual(prev);
    expect(normalizeKeyValues([{ name: "Authorization", value: "Bearer new" }], prev, "header")[0].value).toBe("Bearer new");
    expect(normalizeKeyValues([{ name: "X-Mode", value: "fast" }], [], "header")).toEqual([{ name: "X-Mode", value: "fast", secret: false }]);
    expect(normalizeKeyValues([{ name: "API_KEY", value: "k" }], [], "env")[0].secret).toBe(true);
    expect(() => normalizeKeyValues([{ name: "bad name", value: "x" }], [], "env")).toThrow();
    expect(() => normalizeKeyValues([{ name: "X", value: "a\nb" }], [], "header")).toThrow();
  });

  it("converts MCP results (text, images, resources, errors, structured content)", () => {
    const r = convertResult({
      content: [
        { type: "text", text: "hello" },
        { type: "image", data: "AAA", mimeType: "image/png" },
        { type: "resource", resource: { uri: "file:///a.txt", text: "inside" } },
        { type: "resource_link", name: "doc", uri: "https://x.y/doc" },
      ],
    });
    expect(r.output).toContain("hello");
    expect(r.output).toContain("inside");
    expect(r.output).toContain("https://x.y/doc");
    expect(r.images).toEqual([{ mimeType: "image/png", data: "AAA" }]);
    expect(convertResult({ content: [], structuredContent: { n: 1 } }).output).toContain('"n": 1');
    expect(convertResult({ content: [{ type: "text", text: "boom" }], isError: true }, "en").output).toMatch(/returned an error[\s\S]*boom/);
    expect(convertResult({ content: [{ type: "text", text: "x".repeat(50_000) }] }).output.length).toBeLessThan(41_000);
    expect(cleanSchema({ $schema: "x", properties: { a: {} } })).toEqual({ type: "object", properties: { a: {} } });
  });

  it("imports Claude/Cursor, VS Code (JSONC) and OpenCode configs", () => {
    const claude = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          github: { url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer x" } },
          fs: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"], env: { DEBUG: "1" } },
          old: { type: "sse", url: "https://mcp.example.com/sse", disabled: true },
          broken: { foo: 1 },
        },
      })
    );
    expect(claude.inputs.map((i) => [i.name, i.transport])).toEqual([
      ["github", "http"],
      ["fs", "stdio"],
      ["old", "sse"],
    ]);
    expect(claude.inputs[0].headers?.[0]).toMatchObject({ name: "Authorization", secret: true });
    expect(claude.inputs[2].enabled).toBe(false);
    expect(claude.skipped.map((s) => s.name)).toEqual(["broken"]);

    const vscode = parseMcpConfig(`{
      // VS Code mcp.json
      "servers": {
        "framer": { "type": "http", "url": "https://mcp.framer.com/mcp" }, /* trailing comma ok */
      },
    }`);
    expect(vscode.inputs[0]).toMatchObject({ name: "framer", transport: "http", url: "https://mcp.framer.com/mcp" });

    const opencode = parseMcpConfig(JSON.stringify({ mcp: { pw: { type: "local", command: ["npx", "-y", "@playwright/mcp@latest"], environment: { A: "b" } } } }));
    expect(opencode.inputs[0]).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] });
    expect(stripJsonComments('{"u": "https://x//y" // c\n}')).toBe('{"u": "https://x//y" \n}');
    expect(() => parseMcpConfig("not json")).toThrow(/JSON tidak valid/);
  });

  it("maps MCP Registry entries to templates", () => {
    const remote = registryItem({
      name: "ai.smithery/x",
      description: "d",
      version: "1.0.0",
      remotes: [
        { type: "sse", url: "https://old.example.com/sse" },
        { type: "streamable-http", url: "https://x.example.com/mcp", headers: [{ name: "Authorization", value: "Bearer {api_key}", isSecret: true, isRequired: true, description: "Key" }] },
      ],
    });
    expect(remote.template).toMatchObject({ transport: "http", url: "https://x.example.com/mcp", registryName: "ai.smithery/x" });
    expect(remote.template?.fields?.[0]).toMatchObject({ kind: "header", name: "Authorization", template: "Bearer {value}", secret: true, required: true });

    const npm = registryItem({
      name: "io.github.modelcontextprotocol/server-filesystem",
      title: "Filesystem",
      version: "2.4.1",
      packages: [
        {
          registryType: "npm",
          identifier: "@modelcontextprotocol/server-filesystem",
          version: "2.4.1",
          transport: { type: "stdio" },
          packageArguments: [{ type: "positional", isRequired: true, format: "filepath", valueHint: "allowed_directory", description: "Dir" }],
          environmentVariables: [{ name: "API_TOKEN", isRequired: true, isSecret: true, description: "Token" }],
        },
      ],
    });
    expect(npm.runtime).toBe("node");
    expect(npm.template).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem@2.4.1", "{allowed_directory}"] });
    expect(npm.template?.fields?.map((f) => [f.kind, f.key, f.default])).toEqual([
      ["arg", "allowed_directory", "{workspace}"],
      ["env", "e_api_token", undefined],
    ]);
    expect(registryItem({ name: "x/y", packages: [{ registryType: "nuget", identifier: "X" }] }).template).toBeNull();
  });

  it("has a bilingual catalog with valid, unique entries", () => {
    const ids = MCP_CATALOG.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("framer");
    for (const c of MCP_CATALOG) {
      expect(c.description && c.descriptionEn, c.id).toBeTruthy();
      expect(Boolean(c.note) === Boolean(c.noteEn), c.id).toBe(true);
      if (c.transport === "stdio") expect(c.command, c.id).toBeTruthy();
      else expect(() => new URL(c.url!), c.id).not.toThrow();
      for (const f of c.fields ?? []) expect(f.labelEn, `${c.id}.${f.key}`).toBeTruthy();
    }
    expect(MCP_CATALOG.find((c) => c.id === "framer")).toMatchObject({ url: "https://mcp.framer.com/mcp", auth: "oauth", transport: "http" });
  });

  it("searches the MCP Registry through fetch (cached)", async () => {
    _clearRegistryCache();
    let calls = 0;
    let seen = "";
    const fetchImpl = (async (u: URL) => {
      calls++;
      seen = String(u);
      return new Response(
        JSON.stringify({
          servers: [{ server: { name: "com.notion/mcp", title: "Notion", version: "1.0.0", remotes: [{ type: "streamable-http", url: "https://mcp.notion.com/mcp" }] }, _meta: {} }],
          metadata: { nextCursor: "c1" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    const r = await searchRegistry("notion", undefined, fetchImpl);
    await searchRegistry("notion", undefined, fetchImpl);
    expect(calls).toBe(1);
    expect(seen).toContain("search=notion");
    expect(seen).toContain("version=latest");
    expect(r.nextCursor).toBe("c1");
    expect(r.items[0].template?.url).toBe("https://mcp.notion.com/mcp");
    expect(seen.startsWith("https://registry.modelcontextprotocol.io/v0/servers?")).toBe(true);
  });

  it("can search another registry with the same API (RAFFIA_MCP_REGISTRY_URL)", async () => {
    _clearRegistryCache();
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ servers: [], metadata: {} }), { status: 200 });
    }) as typeof fetch;
    process.env.RAFFIA_MCP_REGISTRY_URL = "https://mcp.corp.example/registry";
    try {
      await searchRegistry("db", undefined, fetchImpl);
    } finally {
      delete process.env.RAFFIA_MCP_REGISTRY_URL;
    }
    expect(urls[0]).toMatch(/^https:\/\/mcp\.corp\.example\/registry\/v0\/servers\?search=db/);
  });
});

describe("McpManager with real MCP servers", () => {
  let store: RaffiaStore;
  let mgr: McpManager;
  let fx: Fixture;

  beforeAll(async () => {
    fx = await startFixture();
  });
  afterAll(async () => {
    await fx.close();
  });
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    mgr = new McpManager({ store, workspaceDir: here, defaultRedirectBase: "http://localhost:9999" });
    setMcp(mgr);
  });
  afterEach(async () => {
    setMcp(null);
    await mgr.closeAll();
    store.close();
  });

  it("connects over Streamable HTTP, lists tools and offers them to the model", async () => {
    const r = await mgr.add({ name: "Test Server", url: `${fx.base}/mcp` });
    expect(r.authUrl).toBeUndefined();
    expect(r.server).toMatchObject({ id: "test-server", status: "connected", serverName: "http-fixture", serverVersion: "0.9.0", oauth: false });
    expect(r.server.tools.map((t) => t.callName)).toEqual([
      "mcp__test-server__echo",
      "mcp__test-server__write_thing",
      "mcp__test-server__picture",
      "mcp__test-server__fail",
    ]);
    expect(r.server.tools[0]).toMatchObject({ readOnly: true, enabled: true, approval: "default" });
    expect(r.server.tools[1]).toMatchObject({ destructive: true, title: "Write a thing" });
    expect(r.server.tokens).toBeGreaterThan(0);

    const names = getToolSchemas().map((t) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(["find_mcp_servers", "add_mcp_server", "set_mcp_server", "mcp__test-server__echo"]));
    expect(isConcurrencySafe("mcp__test-server__echo", {})).toBe(true);
    expect(isConcurrencySafe("mcp__test-server__write_thing", {})).toBe(false);
    expect(mgr.prompt()).toContain("Fixture server for Raffia tests.");

    // read-only tool: no approval card even in Read-only mode
    let asked = 0;
    const confirm = async () => {
      asked++;
      return true;
    };
    const echo = await runTool("mcp__test-server__echo", { text: "hi" }, { mode: "read-only", confirm });
    expect(echo.output).toBe("echo: hi");
    expect(asked).toBe(0);

    // a tool that can change something asks in Workspace mode…
    const w = await runTool("mcp__test-server__write_thing", { name: "a" }, { mode: "workspace-write", confirm });
    expect(w.output).toBe("wrote a");
    expect(asked).toBe(1);
    // …is refused when the user declines…
    const denied = await runTool("mcp__test-server__write_thing", { name: "a" }, { mode: "workspace-write", confirm: async () => false });
    expect(denied.output).toMatch(/menolak/);
    // …and runs directly in Full access
    await runTool("mcp__test-server__write_thing", { name: "b" }, { mode: "danger-full-access", confirm });
    expect(asked).toBe(1);

    const pic = await runTool("mcp__test-server__picture", {}, { mode: "danger-full-access" });
    expect(pic.images?.[0]).toEqual({ mimeType: "image/png", data: "iVBORw0KGgo=" });
    expect((await runTool("mcp__test-server__fail", {}, { mode: "danger-full-access" })).output).toMatch(/error[\s\S]*nope/);
  });

  it("applies per-tool switches and approval overrides, and survives a restart from the stored cache", async () => {
    await mgr.add({ name: "srv", url: `${fx.base}/mcp` });
    const u = await mgr.update("srv", { tools: { picture: { enabled: false }, echo: { approval: "ask" } }, approval: "never" });
    expect(u.server.tools.find((t) => t.name === "picture")?.enabled).toBe(false);
    expect(getToolSchemas().map((t) => t.function.name)).not.toContain("mcp__srv__picture");
    expect((await runTool("mcp__srv__picture", {}, { mode: "danger-full-access" })).output).toMatch(/dimatikan/);
    let asked = 0;
    await runTool("mcp__srv__echo", { text: "x" }, { mode: "danger-full-access", confirm: async () => (asked++, true) });
    expect(asked).toBe(1);
    await runTool("mcp__srv__write_thing", { name: "x" }, { mode: "read-only", confirm: async () => (asked++, true) });
    expect(asked).toBe(1); // server rule "never"

    // New manager on the same store: tools are known before connecting, and calling connects lazily.
    await mgr.closeAll();
    const again = new McpManager({ store, workspaceDir: here });
    setMcp(again);
    expect(again.info("srv").status).toBe("idle");
    expect(getToolSchemas().map((t) => t.function.name)).toContain("mcp__srv__echo");
    const r = await runTool("mcp__srv__write_thing", { name: "lazy" }, { mode: "danger-full-access" });
    expect(r.output).toBe("wrote lazy");
    expect(again.info("srv").status).toBe("connected");
    await again.closeAll();
  });

  it("disables, renames ids uniquely, removes, imports and exports", async () => {
    const a = await mgr.add({ name: "dup", url: `${fx.base}/mcp`, enabled: false });
    expect(a.server.status).toBe("disabled");
    const b = mgr.addSync({ name: "dup", url: `${fx.base}/mcp`, headers: [{ name: "Authorization", value: "Bearer secret-1" }], enabled: false });
    expect(b.id).toBe("dup-2");
    const pub = mgr.info("dup-2");
    expect(pub.headers).toEqual([{ name: "Authorization", value: "", secret: true, set: true }]);
    expect(JSON.stringify(mgr.state())).not.toContain("secret-1");
    expect(JSON.stringify(mgr.export())).not.toContain("secret-1");
    expect(JSON.stringify(mgr.export(true))).toContain("secret-1");

    const imp = mgr.import(JSON.stringify({ mcpServers: { dup: { url: "https://a.b/mcp" }, newone: { url: `${fx.base}/mcp`, disabled: true } } }));
    expect(imp.added).toEqual(["newone"]);
    expect(imp.skipped[0]).toMatchObject({ name: "dup" });
    await mgr.remove("dup");
    expect(mgr.ids()).toEqual(["dup-2", "newone"]);
    await expect(mgr.update("nope", {})).rejects.toThrow(/tidak ditemukan/);
    await expect(mgr.add({ name: "x", url: "ftp://nope" })).rejects.toThrow(/URL server tidak valid/);
    await expect(mgr.add({ transport: "stdio", command: "" })).rejects.toThrow(/Command wajib/);
  });

  it("builds servers from catalog templates (required fields, defaults)", () => {
    const gh = MCP_CATALOG.find((c) => c.id === "github")!;
    expect(() => mgr.fromTemplate(gh, {})).toThrow(/Isi dulu/);
    expect(mgr.fromTemplate(gh, { token: "ghp_1" }).headers).toEqual([{ name: "Authorization", value: "Bearer ghp_1", secret: true }]);
    const fs = MCP_CATALOG.find((c) => c.id === "filesystem")!;
    expect(mgr.fromTemplate(fs).args).toEqual(["-y", "@modelcontextprotocol/server-filesystem", here]);
    const hf = MCP_CATALOG.find((c) => c.id === "huggingface")!;
    expect(mgr.fromTemplate(hf).headers).toEqual([]);
    const firebase = MCP_CATALOG.find((c) => c.id === "firebase")!;
    expect(mgr.fromTemplate(firebase)).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "firebase-tools@latest", "mcp"] });
  });

  it("runs a local stdio server with env vars and reports missing commands clearly", async () => {
    const r = await mgr.add({
      name: "local",
      transport: "stdio",
      command: process.execPath,
      args: [path.join(here, "fixtures", "mcp_stdio_server.mjs")],
      env: [{ name: "FIXTURE_VALUE", value: "from-env" }],
    });
    expect(r.server.status).toBe("connected");
    expect(r.server.serverName).toBe("stdio-fixture");
    expect(r.server.stderr).toContain("fixture ready");
    expect((await runTool("mcp__local__add", { a: 2, b: 40 }, { mode: "read-only" })).output).toBe("42");
    expect((await runTool("mcp__local__env", {}, { mode: "danger-full-access" })).output).toBe("from-env");

    // Restart: a local server with a known tool list is not spawned at boot, only on first use.
    await mgr.closeAll();
    const boot = new McpManager({ store, workspaceDir: here });
    setMcp(boot);
    boot.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(boot.info("local").status).toBe("idle");
    expect(getToolSchemas().map((t) => t.function.name)).toContain("mcp__local__add");
    expect((await runTool("mcp__local__add", { a: 1, b: 1 }, { mode: "read-only" })).output).toBe("2");
    expect(boot.info("local").status).toBe("connected");
    await boot.closeAll();
    setMcp(mgr);

    const bad = await mgr.add({ name: "missing", transport: "stdio", command: "definitely-not-a-command-raffia" });
    expect(bad.server.status).toBe("error");
    expect(bad.server.error).toMatch(/tidak ditemukan/);
    expect(getToolSchemas().map((t) => t.function.name).some((n) => n.startsWith("mcp__missing__"))).toBe(false);
  });

  it("reports unreachable servers as errors and hides their tools", async () => {
    const r = await mgr.add({ name: "down", url: "http://127.0.0.1:9/mcp" });
    expect(r.server.status).toBe("error");
    expect(r.server.error).toBeTruthy();
    expect(mgr.prompt()).toContain("unavailable");
  });
});

describe("MCP OAuth sign-in", () => {
  let store: RaffiaStore;
  let mgr: McpManager;
  let fx: Fixture;

  beforeEach(async () => {
    fx = await startFixture({ oauth: true });
    store = createRaffiaDb(":memory:");
    mgr = new McpManager({ store, workspaceDir: here });
  });
  afterEach(async () => {
    await mgr.closeAll();
    store.close();
    await fx.close();
  });

  it("registers again as Raffia when the saved client is still the old \"Rune\" one and has no tokens", async () => {
    await mgr.add({ name: "Secure", url: `${fx.base}/mcp` }, "http://192.168.1.5:8787");
    expect(fx.registered).toHaveLength(1);
    await mgr.closeAll();
    // Simulate a registration made before the rename (no login finished yet).
    const saved = JSON.parse(store.getSetting("mcp")!);
    saved.auth.secure.client.client_name = "Rune";
    store.setSetting("mcp", JSON.stringify(saved));
    mgr = new McpManager({ store, workspaceDir: here });
    const r = await mgr.connect("secure", { redirectBase: "http://192.168.1.5:8787" });
    expect(r.server.status).toBe("needs_auth");
    expect(fx.registered).toHaveLength(2);
    expect(JSON.parse(store.getSetting("mcp")!).auth.secure.client.client_name).toBe("Raffia");
  });

  it("registers the client, returns a login URL, finishes the redirect and connects", async () => {
    const r = await mgr.add({ name: "Secure", url: `${fx.base}/mcp` }, "http://192.168.1.5:8787");
    expect(r.server.status).toBe("needs_auth");
    expect(r.authUrl).toBeTruthy();
    const auth = new URL(r.authUrl!);
    expect(auth.origin + auth.pathname).toBe(`${fx.base}/authorize`);
    expect(auth.searchParams.get("redirect_uri")).toBe("http://192.168.1.5:8787/api/mcp/oauth/callback");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(fx.registered).toHaveLength(1);
    expect(mgr.prompt()).toContain("NOT SIGNED IN");
    expect(mgr.schemas()).toEqual([]);

    // The browser follows the authorize page → redirected to Raffia's callback with code + state.
    const res = await fetch(r.authUrl!, { redirect: "manual" });
    expect(res.status).toBe(302);
    const cb = new URL(res.headers.get("location")!);
    expect(cb.pathname).toBe("/api/mcp/oauth/callback");
    await expect(mgr.finishAuth("wrong-state", "CODE123")).rejects.toThrow(/kedaluwarsa/);
    const name = await mgr.finishAuth(cb.searchParams.get("state")!, cb.searchParams.get("code")!);
    expect(name).toBe("Secure");

    const info = mgr.info("secure");
    expect(info).toMatchObject({ status: "connected", oauth: true });
    expect(info.tools.length).toBe(4);
    expect(JSON.stringify(mgr.state())).not.toContain("good-token");
    expect(store.getSetting("mcp")).toContain("good-token"); // stored server-side only

    // Reconnect reuses the stored token (no new registration, no login).
    const again = await mgr.connect("secure");
    expect(again.authUrl).toBeUndefined();
    expect(again.server.status).toBe("connected");
    expect(fx.registered).toHaveLength(1);

    // Logout forgets the tokens → login needed again.
    await mgr.logout("secure");
    const after = await mgr.connect("secure");
    expect(after.server.status).toBe("needs_auth");
    expect(after.authUrl).toBeTruthy();
  });

  it("serves the OAuth callback without the access token and rejects unknown states", async () => {
    const prevToken = process.env.RAFFIA_AUTH_TOKEN;
    process.env.RAFFIA_AUTH_TOKEN = "lan-token";
    const app = createServer({ store, plugins: null, scheduler: null, mcp: mgr });
    const server = app.listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      expect((await fetch(`${base}/api/mcp`)).status).toBe(401);
      const auth = { Authorization: "Bearer lan-token", "Content-Type": "application/json" };

      const added = await fetch(`${base}/api/mcp`, { method: "POST", headers: auth, body: JSON.stringify({ server: { name: "Secure", url: `${fx.base}/mcp` }, redirectBase: base }) });
      expect(added.status).toBe(201);
      const body = (await added.json()) as { authUrl?: string; server: { status: string } };
      expect(body.server.status).toBe("needs_auth");

      const bad = await fetch(`${base}/api/mcp/oauth/callback?code=x&state=nope`, { headers: { "Accept-Language": "en" } });
      expect(bad.status).toBe(400);
      expect(await bad.text()).toMatch(/Sign-in failed/);

      // Follow the real flow through Raffia's own callback route (no Bearer header, like a browser tab).
      const authorize = await fetch(body.authUrl!, { redirect: "manual" });
      const callback = authorize.headers.get("location")!;
      expect(callback.startsWith(`${base}/api/mcp/oauth/callback`)).toBe(true);
      const done = await fetch(callback);
      expect(done.status).toBe(200);
      expect(await done.text()).toMatch(/Secure sudah terhubung ke Raffia/);

      const list = (await (await fetch(`${base}/api/mcp`, { headers: auth })).json()) as { servers: { status: string; oauth: boolean }[] };
      expect(list.servers[0]).toMatchObject({ status: "connected", oauth: true });

      const cat = (await (await fetch(`${base}/api/mcp/catalog`, { headers: auth })).json()) as { id: string; added: boolean }[];
      expect(cat.find((c) => c.id === "framer")?.added).toBe(false);
      const missing = await fetch(`${base}/api/mcp`, { method: "POST", headers: { ...auth, "Accept-Language": "en" }, body: JSON.stringify({ catalogId: "github" }) });
      expect(missing.status).toBe(400);
      expect(((await missing.json()) as { error: string }).error).toMatch(/^Fill in first/);
    } finally {
      server.close();
      if (prevToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
      else process.env.RAFFIA_AUTH_TOKEN = prevToken;
    }
  });
});
