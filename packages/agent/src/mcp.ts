/**
 * MCP client for Raffia: connect to any number of Model Context Protocol servers and offer their tools to the agent.
 *
 * - Transports: Streamable HTTP (current spec, falls back to legacy HTTP+SSE on 404/405), SSE, and stdio (a local command).
 * - OAuth sign-in for remote servers (discovery, dynamic client registration, PKCE, refresh) via the official SDK;
 *   tokens are stored on the Raffia server (settings table) and never sent to the browser.
 * - Each tool is offered to the model as `mcp__<server>__<tool>`; per-tool on/off and approval overrides.
 * - Approvals follow the chat's access mode by default: Full access runs every tool; Read-only and Workspace ask
 *   before tools that are not marked read-only (annotations.readOnlyHint).
 *
 * Config, cached tool lists and OAuth state are one JSON row (`mcp`) in the settings table.
 */
import { randomUUID, createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
// Types only here: the SDK itself is loaded when the first server connects (see loadSdk)
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { OAuthClientProvider, OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type {
  AccessMode,
  McpApproval,
  McpConnectResult,
  McpImportResult,
  McpKeyValue,
  McpServerInfo,
  McpServerInput,
  McpState,
  McpStatus,
  McpTemplate,
  McpToolApproval,
  McpToolInfo,
  McpTransport,
  ToolImage,
  ToolResult,
  UiLang,
} from "@raffia/shared";
import { MCP_APPROVALS, MCP_TOOL_APPROVALS, MCP_TRANSPORTS } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import type { ToolSchema } from "./llm.js";
import { errMsg, pick } from "./i18n.js";

const STORE_KEY = "mcp";

/**
 * The MCP SDK, loaded the first time a server connects: a Raffia without (enabled) MCP servers starts faster and
 * uses less memory.
 */
interface Sdk {
  Client: typeof import("@modelcontextprotocol/sdk/client/index.js").Client;
  StreamableHTTPClientTransport: typeof import("@modelcontextprotocol/sdk/client/streamableHttp.js").StreamableHTTPClientTransport;
  SSEClientTransport: typeof import("@modelcontextprotocol/sdk/client/sse.js").SSEClientTransport;
  StdioClientTransport: typeof import("@modelcontextprotocol/sdk/client/stdio.js").StdioClientTransport;
  UnauthorizedError: typeof import("@modelcontextprotocol/sdk/client/auth.js").UnauthorizedError;
  ListRootsRequestSchema: typeof import("@modelcontextprotocol/sdk/types.js").ListRootsRequestSchema;
  ToolListChangedNotificationSchema: typeof import("@modelcontextprotocol/sdk/types.js").ToolListChangedNotificationSchema;
}
let sdkLoading: Promise<Sdk> | null = null;
let sdk: Sdk | null = null;

function loadSdk(): Promise<Sdk> {
  sdkLoading ??= Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
    import("@modelcontextprotocol/sdk/client/sse.js"),
    import("@modelcontextprotocol/sdk/client/stdio.js"),
    import("@modelcontextprotocol/sdk/client/auth.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]).then(
    ([client, http, sse, stdio, auth, types]) =>
      (sdk = {
        Client: client.Client,
        StreamableHTTPClientTransport: http.StreamableHTTPClientTransport,
        SSEClientTransport: sse.SSEClientTransport,
        StdioClientTransport: stdio.StdioClientTransport,
        UnauthorizedError: auth.UnauthorizedError,
        ListRootsRequestSchema: types.ListRootsRequestSchema,
        ToolListChangedNotificationSchema: types.ToolListChangedNotificationSchema,
      }),
    (e: unknown) => {
      sdkLoading = null;
      throw e;
    }
  );
  return sdkLoading;
}

/** An OAuth "sign in again" error of the SDK (only possible once the SDK is loaded) */
function isUnauthorized(e: unknown): boolean {
  return sdk !== null && e instanceof sdk.UnauthorizedError;
}
/** Longest tool output handed to the model */
const MAX_OUTPUT_CHARS = 40_000;
const MAX_IMAGES = 4;
const STATE_TTL_MS = 15 * 60_000;
const OAUTH_CALLBACK_PATH = "/api/mcp/oauth/callback";

export class McpError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Stored shape
// ---------------------------------------------------------------------------

interface CachedTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive: boolean;
}

interface StoredServer {
  id: string;
  name: string;
  transport: McpTransport;
  url: string;
  command: string;
  args: string[];
  cwd: string;
  headers: McpKeyValue[];
  env: McpKeyValue[];
  enabled: boolean;
  approval: McpApproval;
  tools: Record<string, { enabled?: boolean; approval?: McpToolApproval }>;
  catalogId?: string;
  registryName?: string;
  description?: string;
  homepage?: string;
  createdAt: number;
  /** Last tool list, so the model sees the tools before the server has (re)connected */
  toolCache?: CachedTool[];
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
}

interface StoredAuth {
  client?: OAuthClientInformationMixed;
  /** Redirect URL the client was registered with */
  clientRedirect?: string;
  tokens?: OAuthTokens;
  verifier?: string;
  /** Redirect URL of the authorization in progress */
  pendingRedirect?: string;
  discovery?: OAuthDiscoveryState;
  /** Base URL (scheme://host:port) the user last signed in from */
  redirectBase?: string;
}

interface StoredData {
  servers: StoredServer[];
  auth: Record<string, StoredAuth>;
}

interface Conn {
  status: McpStatus;
  error?: string;
  client?: Client;
  transport?: Transport;
  connecting?: Promise<void>;
  connectedAt?: number;
  stderr: string[];
  /** Captured by the OAuth provider: open this page to sign in */
  authUrl?: string;
  /** Transport that started the OAuth flow (finishAuth exchanges the code with it) */
  authTransport?: StreamableHTTPClientTransport | SSEClientTransport;
  /** Streamable HTTP answered 404/405: use the legacy SSE transport */
  sseFallback?: boolean;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** "Figma (Desktop)" → "figma-desktop" */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32)
      .replace(/-+$/g, "") || "server"
  );
}

/** Name the model calls: mcp__<server>__<tool>, only [A-Za-z0-9_-], at most 64 characters. */
export function toolCallName(serverId: string, tool: string): string {
  const clean = tool.replace(/[^A-Za-z0-9_-]/g, "_");
  const full = `mcp__${serverId}__${clean}`;
  if (full.length <= 64) return full;
  const hash = createHash("sha1").update(tool).digest("hex").slice(0, 6);
  const head = `mcp__${serverId}__`;
  const room = Math.max(4, 64 - head.length - 7);
  return `${head}${clean.slice(0, room)}_${hash}`.slice(0, 64);
}

/** Does this call need the user's approval card? */
export function needsApproval(server: McpApproval, tool: McpToolApproval | undefined, readOnly: boolean, mode: AccessMode): boolean {
  if (tool === "ask") return true;
  if (tool === "auto") return false;
  if (server === "always") return true;
  if (server === "never") return false;
  if (mode === "danger-full-access") return false;
  return !readOnly;
}

const SECRET_NAME = /auth|token|key|secret|passw|cookie|credential|session/i;

/** Clean a header / env list; a secret entry sent back empty keeps its stored value. */
export function normalizeKeyValues(v: unknown, prev: McpKeyValue[], kind: "header" | "env"): McpKeyValue[] {
  if (v === undefined) return prev;
  if (!Array.isArray(v)) throw new McpError(kind === "header" ? "headers harus berupa daftar { name, value }." : "env harus berupa daftar { name, value }.");
  const out: McpKeyValue[] = [];
  const nameOk = kind === "header" ? /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/ : /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const raw of v.slice(0, 50)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (!name) continue;
    if (!nameOk.test(name)) throw new McpError(kind === "header" ? `Nama header tidak valid: ${name}` : `Nama variabel tidak valid: ${name}`);
    const secret = typeof r.secret === "boolean" ? r.secret : SECRET_NAME.test(name);
    let value = typeof r.value === "string" ? r.value : "";
    if (/[\r\n]/.test(value)) throw new McpError(`Nilai ${name} tidak boleh berisi baris baru.`);
    if (!value && secret) value = prev.find((p) => p.name === name)?.value ?? "";
    if (!value && !secret) continue;
    if (out.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, value: value.slice(0, 8000), secret });
  }
  return out;
}

const publicKv = (list: McpKeyValue[]): McpKeyValue[] =>
  list.map((kv) => (kv.secret ? { name: kv.name, value: "", secret: true, set: Boolean(kv.value) } : { name: kv.name, value: kv.value, secret: false }));

const estimateTokens = (v: unknown) => Math.ceil(JSON.stringify(v).length / 4);

/** Drop keys some LLM providers reject and make sure the schema is an object. */
export function cleanSchema(schema: unknown): Record<string, unknown> {
  const s = schema && typeof schema === "object" && !Array.isArray(schema) ? { ...(schema as Record<string, unknown>) } : {};
  delete s.$schema;
  if (s.type !== "object") s.type = "object";
  if (!s.properties || typeof s.properties !== "object") s.properties = {};
  return s;
}

/** MCP CallToolResult → Raffia ToolResult (text for the model + images). */
export function convertResult(result: Record<string, unknown>, lang?: UiLang): ToolResult {
  const parts: string[] = [];
  const images: ToolImage[] = [];
  const content = Array.isArray(result.content) ? (result.content as Record<string, unknown>[]) : [];
  for (const c of content) {
    switch (c.type) {
      case "text":
        parts.push(String(c.text ?? ""));
        break;
      case "image":
        if (typeof c.data === "string" && images.length < MAX_IMAGES) images.push({ mimeType: String(c.mimeType ?? "image/png"), data: c.data });
        else parts.push(`[image ${String(c.mimeType ?? "")}]`);
        break;
      case "audio":
        parts.push(`[audio ${String(c.mimeType ?? "")}]`);
        break;
      case "resource_link":
        parts.push(`[resource] ${String(c.name ?? c.title ?? "")} ${String(c.uri ?? "")}`.trim());
        break;
      case "resource": {
        const r = (c.resource ?? {}) as Record<string, unknown>;
        if (typeof r.text === "string") parts.push(`[resource ${String(r.uri ?? "")}]\n${r.text}`);
        else if (typeof r.blob === "string" && /^image\//.test(String(r.mimeType ?? "")) && images.length < MAX_IMAGES) {
          images.push({ mimeType: String(r.mimeType), data: r.blob });
        } else parts.push(`[resource ${String(r.uri ?? "")} ${String(r.mimeType ?? "")}]`);
        break;
      }
      default:
        parts.push(JSON.stringify(c));
    }
  }
  if (!parts.some((p) => p.trim()) && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  let output = parts.join("\n").trim();
  if (result.isError) output = `${pick(lang, "Tool MCP mengembalikan error:", "The MCP tool returned an error:")}\n${output || "(no details)"}`;
  if (!output) output = images.length ? pick(lang, `(${images.length} gambar)`, `(${images.length} image(s))`) : pick(lang, "(tidak ada output)", "(no output)");
  if (output.length > MAX_OUTPUT_CHARS) {
    output = `${output.slice(0, MAX_OUTPUT_CHARS)}\n… ${pick(lang, `[dipotong, ${output.length} karakter total]`, `[truncated, ${output.length} characters total]`)}`;
  }
  return images.length ? { output, images } : { output };
}

/** Strip // and /* *\/ comments (outside strings) and trailing commas, so JSONC configs (VS Code) parse. */
export function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (inStr) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

const kvFromObject = (o: unknown): McpKeyValue[] =>
  o && typeof o === "object" && !Array.isArray(o)
    ? Object.entries(o as Record<string, unknown>)
        .filter(([, v]) => typeof v === "string" || typeof v === "number")
        .map(([name, v]) => ({ name, value: String(v), secret: SECRET_NAME.test(name) }))
    : [];

/**
 * Parse an MCP config from another app: Claude Desktop / Cursor / Windsurf (`mcpServers`),
 * VS Code (`servers`), OpenCode (`mcp`), or a bare `{ name: { … } }` object.
 */
export function parseMcpConfig(text: string): { inputs: (McpServerInput & { name: string })[]; skipped: { name: string; reason: string }[] } {
  let root: unknown;
  try {
    root = JSON.parse(stripJsonComments(text));
  } catch (e) {
    throw new McpError(`JSON tidak valid: ${(e as Error).message}`);
  }
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new McpError("Config harus berupa objek JSON.");
  const r = root as Record<string, unknown>;
  const block = (r.mcpServers ?? r.servers ?? r.mcp_servers ?? r.mcp ?? r) as unknown;
  if (!block || typeof block !== "object" || Array.isArray(block)) throw new McpError("Tidak menemukan daftar server (mcpServers / servers).");
  const inputs: (McpServerInput & { name: string })[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const [name, raw] of Object.entries(block as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      skipped.push({ name, reason: "Bukan definisi server" });
      continue;
    }
    const v = raw as Record<string, unknown>;
    const enabled = v.disabled === true || v.enabled === false ? false : undefined;
    const type = typeof v.type === "string" ? v.type.toLowerCase() : "";
    // OpenCode: { type: "local", command: ["npx", "-y", "x"], environment } | { type: "remote", url, headers }
    if (Array.isArray(v.command) && v.command.length) {
      const [command, ...args] = v.command.map(String);
      inputs.push({ name, transport: "stdio", command, args, env: kvFromObject(v.environment ?? v.env), ...(enabled === false ? { enabled } : {}) });
      continue;
    }
    if (typeof v.command === "string" && v.command.trim()) {
      inputs.push({
        name,
        transport: "stdio",
        command: v.command.trim(),
        args: Array.isArray(v.args) ? v.args.map(String) : [],
        env: kvFromObject(v.env),
        ...(typeof v.cwd === "string" ? { cwd: v.cwd } : {}),
        ...(enabled === false ? { enabled } : {}),
      });
      continue;
    }
    const url = typeof v.url === "string" ? v.url : typeof v.serverUrl === "string" ? v.serverUrl : typeof v.httpUrl === "string" ? v.httpUrl : "";
    if (url) {
      const requestInit = (v.requestInit ?? {}) as Record<string, unknown>;
      inputs.push({
        name,
        transport: type === "sse" ? "sse" : "http",
        url,
        headers: [...kvFromObject(v.headers), ...kvFromObject(requestInit.headers)],
        ...(enabled === false ? { enabled } : {}),
      });
      continue;
    }
    skipped.push({ name, reason: "Tidak ada command atau url" });
  }
  return { inputs, skipped };
}

function friendlyError(e: unknown, rec: StoredServer, lang?: UiLang): string {
  const err = e as NodeJS.ErrnoException & { code?: unknown };
  const msg = errMsg(e, lang);
  if (rec.transport === "stdio" && err?.code === "ENOENT") {
    const hint =
      rec.command === "npx" || rec.command === "node"
        ? pick(lang, " Pasang Node.js (nodejs.org) lalu coba lagi.", " Install Node.js (nodejs.org) and try again.")
        : rec.command === "uvx" || rec.command === "uv"
          ? pick(lang, " Pasang uv (docs.astral.sh/uv) lalu coba lagi.", " Install uv (docs.astral.sh/uv) and try again.")
          : rec.command === "docker"
            ? pick(lang, " Pasang & jalankan Docker Desktop lalu coba lagi.", " Install and start Docker Desktop, then try again.")
            : "";
    return pick(lang, `Perintah "${rec.command}" tidak ditemukan di PC ini.${hint}`, `Command "${rec.command}" was not found on this PC.${hint}`);
  }
  const code = typeof err?.code === "number" ? err.code : Number(/\b(40[0-9]|5\d\d)\b/.exec(msg)?.[1] ?? 0);
  if (code === 401 || code === 403) {
    return pick(lang, `Server menolak akses (HTTP ${code}). Periksa token/API key, atau login ulang.`, `The server refused access (HTTP ${code}). Check the token/API key, or sign in again.`);
  }
  if (/ECONNREFUSED/.test(msg)) return pick(lang, `Tidak bisa terhubung ke ${rec.url} (koneksi ditolak). Apakah servernya sudah jalan?`, `Could not connect to ${rec.url} (connection refused). Is the server running?`);
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return pick(lang, `Alamat ${rec.url} tidak ditemukan. Periksa URL dan koneksi internet.`, `The address ${rec.url} was not found. Check the URL and your internet connection.`);
  if (/timed? ?out|Request timed out/i.test(msg)) return pick(lang, "Server tidak menjawab (timeout).", "The server did not answer (timeout).");
  return msg;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export interface McpManagerOptions {
  store: RaffiaStore;
  workspaceDir: string;
  /** Default base for OAuth redirects when the user hasn't signed in from the UI yet */
  defaultRedirectBase?: string;
  clientVersion?: string;
}

export class McpManager {
  private data: StoredData;
  private conns = new Map<string, Conn>();
  private states = new Map<string, { id: string; at: number }>();
  private index = new Map<string, { serverId: string; tool: CachedTool }>();
  private exitHook = false;

  constructor(private opts: McpManagerOptions) {
    this.data = this.load();
    this.rebuildIndex();
  }

  // ----- persistence -----

  private load(): StoredData {
    try {
      const raw = this.opts.store.getSetting(STORE_KEY);
      if (raw) {
        const d = JSON.parse(raw) as Partial<StoredData>;
        return { servers: Array.isArray(d.servers) ? d.servers : [], auth: d.auth && typeof d.auth === "object" ? d.auth : {} };
      }
    } catch {
      /* corrupt row → start fresh */
    }
    return { servers: [], auth: {} };
  }

  private save(): void {
    this.opts.store.setSetting(STORE_KEY, JSON.stringify(this.data));
  }

  private rec(id: string): StoredServer {
    const r = this.data.servers.find((s) => s.id === id);
    if (!r) throw new McpError("Server MCP tidak ditemukan", 404);
    return r;
  }

  private conn(id: string): Conn {
    let c = this.conns.get(id);
    if (!c) {
      c = { status: "idle", stderr: [] };
      this.conns.set(id, c);
    }
    return c;
  }

  private auth(id: string): StoredAuth {
    return (this.data.auth[id] ??= {});
  }

  // ----- public views -----

  find(nameOrId: string): StoredServer | undefined {
    const q = nameOrId.trim().toLowerCase();
    return this.data.servers.find((s) => s.id === q) ?? this.data.servers.find((s) => s.name.toLowerCase() === q);
  }

  ids(): string[] {
    return this.data.servers.map((s) => s.id);
  }

  info(id: string): McpServerInfo {
    const r = this.rec(id);
    const c = this.conn(id);
    const tools: McpToolInfo[] = (r.toolCache ?? []).map((t) => {
      const cfg = r.tools[t.name] ?? {};
      return {
        name: t.name,
        callName: toolCallName(r.id, t.name),
        ...(t.title ? { title: t.title } : {}),
        description: t.description,
        enabled: cfg.enabled !== false,
        approval: cfg.approval ?? "default",
        readOnly: t.readOnly,
        destructive: t.destructive,
        tokens: estimateTokens(this.schemaFor(r, t)),
      };
    });
    const status: McpStatus = r.enabled ? c.status : "disabled";
    return {
      id: r.id,
      name: r.name,
      transport: r.transport,
      url: r.url,
      command: r.command,
      args: r.args,
      cwd: r.cwd,
      headers: publicKv(r.headers),
      env: publicKv(r.env),
      enabled: r.enabled,
      approval: r.approval,
      ...(r.catalogId ? { catalogId: r.catalogId } : {}),
      ...(r.registryName ? { registryName: r.registryName } : {}),
      ...(r.description ? { description: r.description } : {}),
      ...(r.homepage ? { homepage: r.homepage } : {}),
      createdAt: r.createdAt,
      status,
      ...(c.error && r.enabled ? { error: c.error } : {}),
      ...(c.stderr.length ? { stderr: c.stderr.join("\n").slice(-4000) } : {}),
      ...(r.serverName ? { serverName: r.serverName } : {}),
      ...(r.serverVersion ? { serverVersion: r.serverVersion } : {}),
      oauth: Boolean(this.data.auth[id]?.tokens),
      tools,
      tokens: tools.filter((t) => t.enabled).reduce((n, t) => n + t.tokens, 0),
      ...(c.connectedAt ? { connectedAt: c.connectedAt } : {}),
    };
  }

  state(enabled = true): McpState {
    const servers = this.data.servers.map((s) => this.info(s.id));
    return { enabled, servers, tokens: servers.filter((s) => s.enabled).reduce((n, s) => n + s.tokens, 0) };
  }

  // ----- add / update / remove -----

  private uniqueId(name: string, except?: string): string {
    const base = slugify(name);
    let id = base;
    for (let i = 2; this.data.servers.some((s) => s.id === id && s.id !== except); i++) id = `${base.slice(0, 29)}-${i}`;
    return id;
  }

  private normalize(input: McpServerInput, prev?: StoredServer): Omit<StoredServer, "id" | "createdAt"> {
    const x = (input ?? {}) as Record<string, unknown>;
    const transport = (typeof x.transport === "string" && (MCP_TRANSPORTS as string[]).includes(x.transport) ? x.transport : prev?.transport ?? (x.command ? "stdio" : "http")) as McpTransport;
    const url = typeof x.url === "string" ? x.url.trim() : prev?.url ?? "";
    const command = typeof x.command === "string" ? x.command.trim() : prev?.command ?? "";
    const args = Array.isArray(x.args) ? x.args.filter((a): a is string => typeof a === "string").slice(0, 60).map((a) => a.slice(0, 2000)) : prev?.args ?? [];
    const cwd = typeof x.cwd === "string" ? x.cwd.trim() : prev?.cwd ?? "";
    if (transport === "stdio") {
      if (!command) throw new McpError("Command wajib diisi untuk server lokal (stdio), mis. npx.");
      if (/[\r\n]/.test(command) || args.some((a) => /[\r\n]/.test(a))) throw new McpError("Command dan argumen tidak boleh berisi baris baru.");
    } else {
      let ok = false;
      try {
        const u = new URL(url);
        ok = u.protocol === "http:" || u.protocol === "https:";
      } catch {
        ok = false;
      }
      if (!ok) throw new McpError("URL server tidak valid (harus http:// atau https://).");
    }
    let name = typeof x.name === "string" ? x.name.trim().slice(0, 60) : prev?.name ?? "";
    if (!name) {
      if (transport === "stdio") name = (args.find((a) => !a.startsWith("-")) ?? command).replace(/@[^/]*$/, "").split("/").pop() || command;
      else name = new URL(url).hostname.replace(/^(www|mcp|api)\./, "").split(".")[0] || "server";
    }
    const approval = typeof x.approval === "string" && (MCP_APPROVALS as string[]).includes(x.approval) ? (x.approval as McpApproval) : prev?.approval ?? "mode";
    const tools: StoredServer["tools"] = { ...(prev?.tools ?? {}) };
    if (x.tools && typeof x.tools === "object" && !Array.isArray(x.tools)) {
      for (const [tool, cfgRaw] of Object.entries(x.tools as Record<string, unknown>)) {
        if (!cfgRaw || typeof cfgRaw !== "object") continue;
        const cfg = cfgRaw as Record<string, unknown>;
        const next = { ...(tools[tool] ?? {}) };
        if (typeof cfg.enabled === "boolean") next.enabled = cfg.enabled;
        if (typeof cfg.approval === "string" && (MCP_TOOL_APPROVALS as string[]).includes(cfg.approval)) next.approval = cfg.approval as McpToolApproval;
        if (next.enabled !== false) delete next.enabled;
        if (next.approval === "default") delete next.approval;
        if (Object.keys(next).length) tools[tool] = next;
        else delete tools[tool];
      }
    }
    const str = (k: string, max: number) => (typeof x[k] === "string" ? (x[k] as string).trim().slice(0, max) || undefined : (prev as unknown as Record<string, string | undefined>)?.[k]);
    return {
      name,
      transport,
      url: transport === "stdio" ? "" : url,
      command: transport === "stdio" ? command : "",
      args: transport === "stdio" ? args : [],
      cwd: transport === "stdio" ? cwd : "",
      headers: transport === "stdio" ? [] : normalizeKeyValues(x.headers, prev?.headers ?? [], "header"),
      env: transport === "stdio" ? normalizeKeyValues(x.env, prev?.env ?? [], "env") : [],
      enabled: typeof x.enabled === "boolean" ? x.enabled : prev?.enabled ?? true,
      approval,
      tools,
      catalogId: str("catalogId", 80),
      registryName: str("registryName", 200),
      description: str("description", 500),
      homepage: str("homepage", 500),
    };
  }

  /** Add a server; connects right away when enabled. */
  async add(input: McpServerInput, redirectBase?: string): Promise<McpConnectResult> {
    const n = this.normalize(input);
    const rec: StoredServer = { id: this.uniqueId(n.name), createdAt: Date.now(), ...n };
    for (const k of ["catalogId", "registryName", "description", "homepage"] as const) if (rec[k] === undefined) delete rec[k];
    this.data.servers.push(rec);
    this.save();
    if (!rec.enabled) return { server: this.info(rec.id) };
    return this.connect(rec.id, { redirectBase });
  }

  /** Same as add() but never connects (import, tests). */
  addSync(input: McpServerInput): StoredServer {
    const n = this.normalize(input);
    const rec: StoredServer = { id: this.uniqueId(n.name), createdAt: Date.now(), ...n };
    for (const k of ["catalogId", "registryName", "description", "homepage"] as const) if (rec[k] === undefined) delete rec[k];
    this.data.servers.push(rec);
    this.save();
    this.rebuildIndex();
    return rec;
  }

  async update(id: string, input: McpServerInput, redirectBase?: string): Promise<McpConnectResult> {
    const prev = this.rec(id);
    const n = this.normalize(input, prev);
    const connKey = (s: Pick<StoredServer, "transport" | "url" | "command" | "args" | "cwd" | "headers" | "env">) =>
      JSON.stringify([s.transport, s.url, s.command, s.args, s.cwd, s.headers, s.env]);
    const reconnect = connKey(prev) !== connKey(n);
    if (prev.url !== n.url || prev.transport !== n.transport) delete this.data.auth[id];
    if (reconnect) this.conn(id).sseFallback = false;
    const wasEnabled = prev.enabled;
    Object.assign(prev, n);
    for (const k of ["catalogId", "registryName", "description", "homepage"] as const) if (prev[k] === undefined) delete prev[k];
    this.save();
    this.rebuildIndex();
    if (!prev.enabled) {
      await this.disconnect(id);
      return { server: this.info(id) };
    }
    // Config change or re-enable → connect now (a tool toggle on an idle server stays lazy; a failed one retries)
    if (reconnect || !wasEnabled || this.conn(id).status === "error") return this.connect(id, { redirectBase });
    return { server: this.info(id) };
  }

  async remove(id: string): Promise<void> {
    this.rec(id);
    await this.disconnect(id);
    this.data.servers = this.data.servers.filter((s) => s.id !== id);
    delete this.data.auth[id];
    this.conns.delete(id);
    this.save();
    this.rebuildIndex();
  }

  /** Forget the OAuth sign-in (tokens + client registration). */
  async logout(id: string): Promise<McpServerInfo> {
    this.rec(id);
    delete this.data.auth[id];
    this.save();
    await this.disconnect(id);
    return this.info(id);
  }

  /** Build a server input from a catalog / registry template and the user's values. */
  fromTemplate(t: McpTemplate, values: Record<string, string> = {}, lang?: UiLang): McpServerInput {
    const headers: McpKeyValue[] = [...(t.headers ?? [])];
    const env: McpKeyValue[] = [...(t.env ?? [])];
    const argVals: Record<string, string> = {};
    for (const f of t.fields ?? []) {
      const label = lang === "en" && f.labelEn ? f.labelEn : f.label;
      let v = typeof values[f.key] === "string" ? values[f.key]!.trim() : "";
      if (!v && f.default) v = f.default.replace("{workspace}", this.opts.workspaceDir);
      if (!v) {
        if (f.required) throw new McpError(`Isi dulu: ${label}`);
        continue;
      }
      if (/[\r\n]/.test(v)) throw new McpError(`Nilai ${label} tidak boleh berisi baris baru.`);
      if (f.kind === "arg") argVals[f.key] = v;
      else {
        const value = (f.template ?? "{value}").replace("{value}", v);
        (f.kind === "header" ? headers : env).push({ name: f.name, value, secret: f.secret ?? SECRET_NAME.test(f.name) });
      }
    }
    const fill = (s: string) => s.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k: string) => argVals[k] ?? m);
    const args = (t.args ?? []).map(fill).filter((a) => !/^\{[A-Za-z0-9_]+\}$/.test(a));
    const url = t.url ? fill(t.url) : undefined;
    if (url && /\{[A-Za-z0-9_]+\}/.test(url)) throw new McpError("URL server masih berisi bagian yang belum diisi.");
    return {
      name: t.name,
      transport: t.transport,
      ...(url ? { url } : {}),
      ...(t.command ? { command: t.command, args } : {}),
      headers,
      env,
      ...(t.catalogId ? { catalogId: t.catalogId } : {}),
      ...(t.registryName ? { registryName: t.registryName } : {}),
      ...(t.description ? { description: t.description } : {}),
      ...(t.homepage ? { homepage: t.homepage } : {}),
    };
  }

  /** Import servers from another app's MCP config; servers with a name that exists already are skipped. */
  import(text: string): McpImportResult {
    const { inputs, skipped } = parseMcpConfig(text);
    const added: string[] = [];
    for (const input of inputs) {
      const id = slugify(input.name);
      if (this.data.servers.some((s) => s.id === id || s.name.toLowerCase() === input.name.toLowerCase())) {
        skipped.push({ name: input.name, reason: "Sudah ada server dengan nama ini" });
        continue;
      }
      try {
        added.push(this.addSync(input).id);
      } catch (e) {
        skipped.push({ name: input.name, reason: (e as Error).message });
      }
    }
    for (const id of added) if (this.rec(id).enabled) void this.connect(id).catch(() => undefined);
    return { added, skipped };
  }

  /** `mcpServers` JSON (Claude Desktop / Cursor format). Secret values are left out unless asked for. */
  export(includeSecrets = false): { mcpServers: Record<string, unknown> } {
    const kv = (list: McpKeyValue[]) => Object.fromEntries(list.map((h) => [h.name, h.secret && !includeSecrets ? "<secret>" : h.value]));
    const mcpServers: Record<string, unknown> = {};
    for (const s of this.data.servers) {
      mcpServers[s.id] =
        s.transport === "stdio"
          ? { command: s.command, args: s.args, ...(s.env.length ? { env: kv(s.env) } : {}), ...(s.cwd ? { cwd: s.cwd } : {}), ...(s.enabled ? {} : { disabled: true }) }
          : { type: s.transport, url: s.url, ...(s.headers.length ? { headers: kv(s.headers) } : {}), ...(s.enabled ? {} : { disabled: true }) };
    }
    return { mcpServers };
  }

  // ----- connections -----

  /**
   * Server start. Remote servers connect in the background (cheap, and it shows who needs to sign in).
   * Local (stdio) servers whose tool list is already known stay idle and start on first use, so
   * Raffia doesn't spawn every process (and npx downloads) at boot. New ones connect once to learn their tools.
   */
  start(): void {
    if (!this.exitHook) {
      this.exitHook = true;
      process.once("exit", () => {
        for (const c of this.conns.values()) void c.transport?.close().catch(() => undefined);
      });
    }
    for (const s of this.data.servers) {
      if (!s.enabled) continue;
      if (s.transport === "stdio" && s.toolCache?.length) continue;
      // Already connected or connecting (Settings got to it before the deferred start-up ran): leave it
      const c = this.conns.get(s.id);
      if (c && (c.connecting || c.status === "connected")) continue;
      void this.connect(s.id).catch(() => undefined);
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.data.servers.map((s) => this.disconnect(s.id)));
  }

  /** Re-read the stored servers (after a backup restore): close every connection, then start again. */
  async reload(): Promise<void> {
    await this.closeAll();
    this.conns.clear();
    this.states.clear();
    this.data = this.load();
    this.rebuildIndex();
    this.start();
  }

  async disconnect(id: string): Promise<void> {
    const c = this.conns.get(id);
    if (!c) return;
    const client = c.client;
    const transport = c.transport;
    c.client = undefined;
    c.transport = undefined;
    c.authTransport = undefined;
    c.authUrl = undefined;
    c.status = "idle";
    c.error = undefined;
    c.connectedAt = undefined;
    try {
      if (client) await client.close();
      else if (transport) await transport.close();
    } catch {
      /* already gone */
    }
  }

  private redirectUrl(id: string, redirectBase?: string): string {
    const a = this.auth(id);
    const base = (redirectBase || a.redirectBase || this.opts.defaultRedirectBase || "http://localhost:3000").replace(/\/+$/, "");
    if (redirectBase && a.redirectBase !== base) {
      a.redirectBase = base;
      this.save();
    }
    return `${base}${OAUTH_CALLBACK_PATH}`;
  }

  /** (Re)connect a server. Resolves with an `authUrl` when the user has to sign in first. */
  async connect(id: string, o: { redirectBase?: string } = {}): Promise<McpConnectResult> {
    const rec = this.rec(id);
    const c = this.conn(id);
    if (c.connecting) {
      await c.connecting.catch(() => undefined);
      if (!o.redirectBase || c.status !== "needs_auth") return { server: this.info(id), ...(c.authUrl ? { authUrl: c.authUrl } : {}) };
    }
    if (!rec.enabled) return { server: this.info(id) };
    const run = this.open(rec, c, this.redirectUrl(id, o.redirectBase));
    c.connecting = run;
    try {
      await run;
    } finally {
      if (c.connecting === run) c.connecting = undefined;
    }
    return { server: this.info(id), ...(c.status === "needs_auth" && c.authUrl ? { authUrl: c.authUrl } : {}) };
  }

  private provider(rec: StoredServer, c: Conn, redirect: string): OAuthClientProvider {
    const id = rec.id;
    const auth = () => this.auth(id);
    return {
      get redirectUrl() {
        return redirect;
      },
      get clientMetadata(): OAuthClientMetadata {
        return {
          client_name: "Raffia",
          client_uri: "https://github.com/whyuangga/raffia-agent",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        };
      },
      state: () => {
        const s = randomUUID();
        const now = Date.now();
        for (const [k, v] of this.states) if (now - v.at > STATE_TTL_MS) this.states.delete(k);
        this.states.set(s, { id, at: now });
        return s;
      },
      clientInformation: () => {
        const a = auth();
        return a.client && a.clientRedirect === redirect ? a.client : undefined;
      },
      saveClientInformation: (info) => {
        const a = auth();
        a.client = info;
        a.clientRedirect = redirect;
        this.save();
      },
      tokens: () => auth().tokens,
      saveTokens: (tokens) => {
        auth().tokens = tokens;
        this.save();
      },
      redirectToAuthorization: (url) => {
        c.authUrl = url.toString();
        auth().pendingRedirect = redirect;
        this.save();
      },
      saveCodeVerifier: (v) => {
        auth().verifier = v;
        this.save();
      },
      codeVerifier: () => {
        const v = auth().verifier;
        if (!v) throw new McpError("Sesi login tidak lengkap. Klik Login lagi.");
        return v;
      },
      saveDiscoveryState: (s) => {
        auth().discovery = s;
        this.save();
      },
      discoveryState: () => auth().discovery,
      invalidateCredentials: (scope) => {
        const a = auth();
        if (scope === "all" || scope === "client") {
          delete a.client;
          delete a.clientRedirect;
        }
        if (scope === "all" || scope === "tokens") delete a.tokens;
        if (scope === "all" || scope === "verifier") delete a.verifier;
        if (scope === "all" || scope === "discovery") delete a.discovery;
        this.save();
      },
    };
  }

  private async transportFor(rec: StoredServer, c: Conn, redirect: string, kind: McpTransport): Promise<Transport> {
    const { StdioClientTransport, SSEClientTransport, StreamableHTTPClientTransport } = await loadSdk();
    if (kind === "stdio") {
      const env = Object.fromEntries(rec.env.map((e) => [e.name, e.value]));
      const t = new StdioClientTransport({ command: rec.command, args: rec.args, env, cwd: rec.cwd || this.opts.workspaceDir, stderr: "pipe" });
      t.stderr?.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString("utf8").split(/\r?\n/)) {
          if (!line.trim()) continue;
          c.stderr.push(line.slice(0, 500));
          if (c.stderr.length > 40) c.stderr.shift();
        }
      });
      return t;
    }
    const headers = Object.fromEntries(rec.headers.map((h) => [h.name, h.value]));
    const hasAuthHeader = rec.headers.some((h) => h.name.toLowerCase() === "authorization");
    const authProvider = hasAuthHeader ? undefined : this.provider(rec, c, redirect);
    const url = new URL(rec.url);
    return kind === "sse"
      ? new SSEClientTransport(url, { authProvider, requestInit: { headers } })
      : new StreamableHTTPClientTransport(url, { authProvider, requestInit: { headers } });
  }

  private async open(rec: StoredServer, c: Conn, redirect: string): Promise<void> {
    await this.disconnect(rec.id);
    c.status = "connecting";
    c.error = undefined;
    c.authUrl = undefined;
    c.stderr = [];
    const kinds: McpTransport[] = rec.transport === "http" ? (c.sseFallback ? ["sse"] : ["http", "sse"]) : [rec.transport];
    let lastError: unknown;
    const { Client, ListRootsRequestSchema, ToolListChangedNotificationSchema, StreamableHTTPClientTransport, SSEClientTransport } = await loadSdk();
    for (const kind of kinds) {
      const transport = await this.transportFor(rec, c, redirect, kind);
      const client = new Client({ name: "Raffia", version: this.opts.clientVersion ?? "0.1.0" }, { capabilities: { roots: { listChanged: false } } });
      client.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: [{ uri: pathToFileURL(this.opts.workspaceDir).href, name: "Raffia workspace" }],
      }));
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(rec.id).catch(() => undefined);
      });
      try {
        await client.connect(transport, { timeout: kind === "stdio" ? 120_000 : 30_000 });
      } catch (e) {
        lastError = e;
        await client.close().catch(() => undefined);
        if (c.authUrl || isUnauthorized(e)) {
          c.status = "needs_auth";
          c.error = c.authUrl ? undefined : friendlyError(e, rec);
          if (transport instanceof StreamableHTTPClientTransport || transport instanceof SSEClientTransport) c.authTransport = transport;
          return;
        }
        const code = (e as { code?: unknown }).code;
        const notFound = code === 404 || code === 405 || /\b(404|405)\b/.test(String((e as Error)?.message));
        if (kind === "http" && notFound) continue;
        break;
      }
      if (kind === "sse" && rec.transport === "http") c.sseFallback = true;
      c.client = client;
      c.transport = transport;
      client.onclose = () => {
        if (c.client !== client) return;
        c.client = undefined;
        c.transport = undefined;
        c.connectedAt = undefined;
        if (c.status === "connected") c.status = "idle";
      };
      try {
        await this.loadTools(rec, client);
      } catch (e) {
        await this.disconnect(rec.id);
        c.status = "error";
        c.error = friendlyError(e, rec);
        return;
      }
      c.status = "connected";
      c.connectedAt = Date.now();
      return;
    }
    c.status = "error";
    const tail = c.stderr.slice(-3).join(" · ");
    const msg = friendlyError(lastError, rec);
    c.error = rec.transport === "stdio" && tail && !msg.includes(tail) ? `${msg} — ${tail}`.slice(0, 1200) : msg;
  }

  private async loadTools(rec: StoredServer, client: Client): Promise<void> {
    const version = client.getServerVersion();
    const caps = client.getServerCapabilities();
    const tools: CachedTool[] = [];
    if (caps?.tools) {
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const r = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
        for (const t of r.tools) {
          tools.push({
            name: t.name,
            ...(t.title || t.annotations?.title ? { title: (t.title || t.annotations?.title) as string } : {}),
            description: (t.description ?? "").slice(0, 2000),
            inputSchema: cleanSchema(t.inputSchema),
            readOnly: t.annotations?.readOnlyHint === true,
            destructive: t.annotations?.destructiveHint === true,
          });
        }
        cursor = r.nextCursor;
        if (!cursor) break;
      }
    }
    rec.toolCache = tools;
    if (version?.name) rec.serverName = version.name;
    if (version?.version) rec.serverVersion = version.version;
    const instructions = client.getInstructions();
    if (instructions) rec.instructions = instructions.slice(0, 4000);
    else delete rec.instructions;
    this.save();
    this.rebuildIndex();
  }

  async refreshTools(id: string): Promise<void> {
    const c = this.conn(id);
    if (c.client) await this.loadTools(this.rec(id), c.client);
  }

  /** OAuth redirect target: exchange the code, then connect. Returns the server name. */
  async finishAuth(state: string, code: string): Promise<string> {
    const entry = this.states.get(state);
    if (!entry || Date.now() - entry.at > STATE_TTL_MS) throw new McpError("Sesi login tidak dikenal atau sudah kedaluwarsa. Klik Login lagi di Settings → MCP.");
    this.states.delete(state);
    const rec = this.rec(entry.id);
    const c = this.conn(rec.id);
    const a = this.auth(rec.id);
    let t = c.authTransport;
    if (!t) {
      const redirect = a.pendingRedirect ?? this.redirectUrl(rec.id);
      const kind = rec.transport === "sse" || c.sseFallback ? "sse" : "http";
      t = (await this.transportFor(rec, c, redirect, kind)) as StreamableHTTPClientTransport | SSEClientTransport;
    }
    await t.finishAuth(code);
    c.authTransport = undefined;
    delete a.verifier;
    delete a.pendingRedirect;
    this.save();
    await this.connect(rec.id);
    if (c.status !== "connected") throw new McpError(c.error ?? "Login berhasil, tapi server belum bisa tersambung.");
    return rec.name;
  }

  // ----- tools for the agent -----

  private schemaFor(r: StoredServer, t: CachedTool): ToolSchema {
    const desc = `[MCP ${r.name}] ${t.title && t.title !== t.name ? `${t.title}: ` : ""}${t.description}`.slice(0, 1024);
    return { type: "function", function: { name: toolCallName(r.id, t.name), description: desc, parameters: t.inputSchema } };
  }

  private usable(r: StoredServer): boolean {
    if (!r.enabled || !r.toolCache?.length) return false;
    const st = this.conn(r.id).status;
    return st !== "needs_auth" && st !== "error";
  }

  private rebuildIndex(): void {
    this.index.clear();
    for (const r of this.data.servers) for (const t of r.toolCache ?? []) this.index.set(toolCallName(r.id, t.name), { serverId: r.id, tool: t });
  }

  /** Tool definitions of every usable server's enabled tools. */
  schemas(): ToolSchema[] {
    const out: ToolSchema[] = [];
    for (const r of this.data.servers) {
      if (!this.usable(r)) continue;
      for (const t of r.toolCache ?? []) if (r.tools[t.name]?.enabled !== false) out.push(this.schemaFor(r, t));
    }
    return out;
  }

  has(callName: string): boolean {
    return this.index.has(callName);
  }

  isConcurrencySafe(callName: string): boolean {
    return this.index.get(callName)?.tool.readOnly === true;
  }

  /** System-prompt lines: which MCP servers exist and their instructions. */
  prompt(): string {
    const lines: string[] = [];
    for (const r of this.data.servers) {
      if (!r.enabled) continue;
      const c = this.conn(r.id);
      const n = (r.toolCache ?? []).filter((t) => r.tools[t.name]?.enabled !== false).length;
      let line = `- ${r.name}: tools prefixed mcp__${r.id}__ (${n})`;
      if (c.status === "needs_auth") line += ` — NOT SIGNED IN: ask the user to open Settings → MCP and click Login on "${r.name}".`;
      else if (c.status === "error") line += ` — unavailable right now (${(c.error ?? "error").slice(0, 160)}); the user can retry in Settings → MCP.`;
      lines.push(line);
      if (r.instructions && this.usable(r)) lines.push(`  Instructions from ${r.name}: ${r.instructions.replace(/\s+/g, " ").slice(0, 1200)}`);
    }
    if (!lines.length) return "";
    return ["MCP servers connected to Raffia (external tools; use them when the task needs that service):", ...lines].join("\n");
  }

  /** Run an MCP tool for the agent (approval → ensure connected → call). */
  async call(
    callName: string,
    args: Record<string, unknown>,
    ctx: { mode: AccessMode; signal?: AbortSignal; lang?: UiLang; confirm?: (tool: string, action: string, args: Record<string, unknown>, reason?: string) => Promise<boolean> }
  ): Promise<ToolResult> {
    const L = (id: string, en: string) => pick(ctx.lang, id, en);
    const hit = this.index.get(callName);
    if (!hit) return { output: L(`Tool MCP ${callName} tidak dikenal.`, `Unknown MCP tool ${callName}.`) };
    const rec = this.data.servers.find((s) => s.id === hit.serverId);
    if (!rec) return { output: L(`Tool MCP ${callName} tidak dikenal.`, `Unknown MCP tool ${callName}.`) };
    if (!rec.enabled) return { output: L(`Server MCP ${rec.name} sedang nonaktif (Settings → MCP).`, `The MCP server ${rec.name} is turned off (Settings → MCP).`) };
    const cfg = rec.tools[hit.tool.name] ?? {};
    if (cfg.enabled === false) return { output: L(`Tool ${hit.tool.name} dimatikan di Settings → MCP.`, `The tool ${hit.tool.name} is turned off in Settings → MCP.`) };

    if (needsApproval(rec.approval, cfg.approval, hit.tool.readOnly, ctx.mode)) {
      if (!ctx.confirm) return { output: L("Tool ini butuh persetujuan pengguna, tapi tidak ada yang bisa menyetujui sekarang.", "This tool needs the user's approval, but nobody can approve it right now.") };
      const reason = hit.tool.destructive
        ? `Jalankan tool MCP "${hit.tool.name}" dari ${rec.name}? Tool ini ditandai bisa menghapus atau menimpa data.`
        : `Jalankan tool MCP "${hit.tool.name}" dari ${rec.name}?`;
      const ok = await ctx.confirm(callName, hit.tool.name, args, reason);
      if (!ok) return { output: L("Pengguna menolak menjalankan tool MCP ini.", "The user declined running this MCP tool.") };
    }

    const c = this.conn(rec.id);
    if (!c.client) await this.connect(rec.id);
    if (!c.client) {
      if (c.status === "needs_auth") {
        return { output: L(`Server MCP ${rec.name} butuh login. Minta pengguna membuka Settings → MCP lalu klik Login di ${rec.name}.`, `The MCP server ${rec.name} needs sign-in. Ask the user to open Settings → MCP and click Login on ${rec.name}.`) };
      }
      return { output: L(`Server MCP ${rec.name} tidak tersambung: ${c.error ?? "?"}`, `The MCP server ${rec.name} is not connected: ${c.error ?? "?"}`) };
    }
    try {
      const result = await c.client.callTool({ name: hit.tool.name, arguments: args }, undefined, {
        signal: ctx.signal,
        timeout: 300_000,
        resetTimeoutOnProgress: true,
        onprogress: () => undefined,
      });
      return convertResult(result as Record<string, unknown>, ctx.lang);
    } catch (e) {
      if (ctx.signal?.aborted) return { output: L("Dibatalkan.", "Cancelled.") };
      if (isUnauthorized(e)) {
        c.status = "needs_auth";
        return { output: L(`Login ${rec.name} sudah kedaluwarsa. Minta pengguna login ulang di Settings → MCP.`, `The ${rec.name} sign-in expired. Ask the user to sign in again in Settings → MCP.`) };
      }
      return { output: L(`Tool MCP ${hit.tool.name} (${rec.name}) gagal: ${friendlyError(e, rec, ctx.lang)}`, `MCP tool ${hit.tool.name} (${rec.name}) failed: ${friendlyError(e, rec, ctx.lang)}`) };
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton used by tools.ts / agent.ts (set by the server)
// ---------------------------------------------------------------------------

let current: McpManager | null = null;

export function setMcp(m: McpManager | null): void {
  current = m;
}

export function getMcp(): McpManager | null {
  return current;
}

/** HTML page shown in the browser tab after the OAuth redirect. */
export function oauthResultPage(ok: boolean, message: string, lang: UiLang): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  const title = ok ? pick(lang, "Terhubung", "Connected") : pick(lang, "Login gagal", "Sign-in failed");
  const hint = ok
    ? pick(lang, "Kamu bisa menutup tab ini dan kembali ke Raffia.", "You can close this tab and go back to Raffia.")
    : pick(lang, "Tutup tab ini, lalu coba Login lagi di Raffia → Settings → MCP.", "Close this tab, then try Login again in Raffia → Settings → MCP.");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Raffia · ${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#FAF9F6;color:#1f2328;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:420px;padding:32px;text-align:center}.badge{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;margin:0 auto 16px;font-size:28px;color:#fff;background:${ok ? "#2E9F5B" : "#E03A3E"}}
h1{font-size:20px;margin:0 0 8px}p{color:#57606a;line-height:1.5;margin:6px 0}@media (prefers-color-scheme:dark){body{background:#0C0E13;color:#e6edf3}p{color:#9aa4ae}}</style></head>
<body><main><div class="badge">${ok ? "✓" : "!"}</div><h1>${esc(title)}</h1><p>${esc(message)}</p><p>${esc(hint)}</p></main>
<script>${ok ? "setTimeout(function(){try{window.close()}catch(e){}},1500)" : ""}</script></body></html>`;
}
