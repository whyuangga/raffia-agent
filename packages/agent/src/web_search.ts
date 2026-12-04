/**
 * web_search: keyword → titles, URLs and snippets.
 * Providers: DuckDuckGo (free, no key, default), Parallel (free without a key via its MCP server,
 * paid Search API with a key), Keenable (free without a key via its public pool, 100k free requests a month
 * with a key), Tavily, Exa (free monthly credit, key needed), Brave Search API, SearXNG.
 * The preferred provider runs first; with `fallback` the other configured ones follow.
 * A provider that just failed (captcha, quota, rejected key…) cools down and moves to the back of
 * the line, so the next searches don't waste time on it.
 */
import { randomUUID } from "node:crypto";
import type {
  ToolResult,
  UiLang,
  WebSearchCooldown,
  WebSearchProvider,
  WebSearchResponse,
  WebSearchResult,
  WebSearchStatus,
  WebSettings,
} from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { errMsg, localize, pick } from "./i18n.js";
import type { ToolContext } from "./tools.js";
import { getSearxngUrl, getSecrets, getSettings, WEB_SEARCH_PROVIDERS } from "./settings.js";

export type TimeRange = "day" | "week" | "month" | "year";

export interface SearchOptions {
  maxResults: number;
  region: string;
  safeSearch: WebSettings["safeSearch"];
  timeRange?: TimeRange;
  signal?: AbortSignal;
}

export interface SearchDeps {
  fetchImpl?: typeof fetch;
  settings?: WebSettings;
  secrets?: SearchSecrets;
  searxngUrl?: string;
}

export interface SearchSecrets {
  braveApiKey: string;
  tavilyApiKey: string;
  parallelApiKey?: string;
  keenableApiKey?: string;
  exaApiKey?: string;
}

export const PROVIDER_LABEL: Record<WebSearchProvider, string> = {
  duckduckgo: "DuckDuckGo",
  parallel: "Parallel",
  keenable: "Keenable",
  brave: "Brave Search",
  tavily: "Tavily",
  exa: "Exa",
  searxng: "SearXNG",
};

/** What one provider call reports back besides the hits (filled in by the provider function). */
interface CallMeta {
  /** The search went through the API key (Parallel / Keenable; both also have a keyless route) */
  keyed?: boolean;
  /** Cost the provider reported for this call, in USD (Exa `costDollars.total`) */
  costUsd?: number;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** limit = captcha / rate limit / quota; auth = key rejected; other = anything else. */
type FailKind = "limit" | "auth" | "other";

class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: FailKind = "other",
    /** Overrides the default pause for this failure (e.g. credit used up → hours, Retry-After → seconds) */
    readonly cooldownMs?: number
  ) {
    super(message);
  }
}

/** Short reason from a JSON error body ({error:{message}}, {error:"…"}, {message:"…"}), for logs and the status card. */
async function errorDetail(res: Response): Promise<string> {
  try {
    const j = JSON.parse((await res.text()).slice(0, 4000)) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message);
    return typeof m === "string" && m.trim() ? `: ${m.trim().slice(0, 200)}` : "";
  } catch {
    return "";
  }
}

/** Retry-After (seconds) → pause length, clamped to 1 minute … 1 hour. */
function retryAfterMs(h: Headers): number | undefined {
  const v = Number(h.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? Math.min(60 * 60_000, Math.max(60_000, v * 1000)) : undefined;
}

/** DuckDuckGo pseudo-regions that are not countries: no region, Arabia, Latin America, Catalonia. */
const NON_COUNTRY_REGIONS = new Set(["wt", "xa", "xl", "ct"]);

/** Raffia regions are DuckDuckGo style ("id-id", "uk-en", "wt-wt"); returns the ISO country code, if any. */
export function regionCountry(region: string): string | undefined {
  const c = region.split("-")[0]?.toLowerCase();
  if (!c || NON_COUNTRY_REGIONS.has(c) || !/^[a-z]{2}$/.test(c)) return undefined;
  return c === "uk" ? "gb" : c;
}

// ---------- helpers ----------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return ENTITIES[k] ?? m;
  });
}

export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** DuckDuckGo wraps links as //duckduckgo.com/l/?uddg=<encoded>; unwrap and drop ad links. */
export function unwrapDdgHref(href: string): string | null {
  let h = decodeEntities(href.trim());
  if (h.startsWith("//")) h = `https:${h}`;
  try {
    const u = new URL(h, "https://duckduckgo.com");
    if (u.hostname.endsWith("duckduckgo.com")) {
      if (u.pathname.startsWith("/y.js")) return null; // ad
      const target = u.searchParams.get("uddg");
      if (!target) return null;
      return target;
    }
    return u.href;
  } catch {
    return null;
  }
}

export function hostBlocked(url: string, blocked: string[]): boolean {
  if (!blocked.length) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return blocked.some((b) => host === b || host.endsWith(`.${b}`));
  } catch {
    return true;
  }
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, t]) : t;
}

// ---------- DuckDuckGo ----------

/** Parse html.duckduckgo.com/html results. */
export function parseDdgHtml(html: string): WebSearchResult[] {
  const out: WebSearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const block of blocks) {
    if (/result--ad\b/.test(block.slice(0, 200))) continue;
    const a = block.match(/<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const href = a[0].match(/href="([^"]+)"/i)?.[1];
    const url = href ? unwrapDdgHref(href) : null;
    if (!url) continue;
    const snip = block.match(/class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i);
    out.push({ title: stripTags(a[1]), url, snippet: snip ? stripTags(snip[1]) : "" });
  }
  return out;
}

/** Parse lite.duckduckgo.com/lite results (fallback layout). */
export function parseDdgLite(html: string): WebSearchResult[] {
  const links = [...html.matchAll(/<a\b[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi)];
  const snippets = [...html.matchAll(/<td\b[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi)];
  const out: WebSearchResult[] = [];
  links.forEach((m, i) => {
    const href = m[0].match(/href=['"]([^'"]+)['"]/i)?.[1];
    const url = href ? unwrapDdgHref(href) : null;
    if (url) out.push({ title: stripTags(m[1]), url, snippet: snippets[i] ? stripTags(snippets[i][1]) : "" });
  });
  return out;
}

const DDG_SAFE = { off: "-2", moderate: "-1", strict: "1" } as const;
const DDG_DF: Record<TimeRange, string> = { day: "d", week: "w", month: "m", year: "y" };

async function searchDuckDuckGo(q: string, o: SearchOptions, f: typeof fetch): Promise<WebSearchResult[]> {
  const params = new URLSearchParams({ q, kl: o.region || "wt-wt", kp: DDG_SAFE[o.safeSearch] });
  if (o.timeRange) params.set("df", DDG_DF[o.timeRange]);
  const headers = {
    "User-Agent": BROWSER_UA,
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "text/html",
    "Accept-Language": o.region?.startsWith("id") ? "id-ID,id;q=0.9,en;q=0.8" : "en-US,en;q=0.9",
  };
  const tryOne = async (url: string, parse: (h: string) => WebSearchResult[]) => {
    const res = await f(url, { method: "POST", headers, body: params.toString(), signal: withTimeout(o.signal, 12_000) });
    const html = await res.text();
    if (res.status === 202 || /anomaly-modal|challenge-form|bots use DuckDuckGo/i.test(html)) {
      throw new ProviderError(
        "DuckDuckGo membatasi permintaan (captcha/rate limit). Coba lagi sebentar lagi atau pakai provider lain.",
        "limit"
      );
    }
    if (!res.ok) throw new ProviderError(`DuckDuckGo HTTP ${res.status}`);
    return { results: parse(html), noResults: /No\s+(more\s+)?results|Tidak ada hasil|no-results/i.test(html) };
  };
  const first = await tryOne("https://html.duckduckgo.com/html/", parseDdgHtml);
  if (first.results.length || first.noResults) return first.results;
  // Layout changed or empty page: try the lite endpoint once.
  return (await tryOne("https://lite.duckduckgo.com/lite/", parseDdgLite)).results;
}

// ---------- Brave ----------

const BRAVE_FRESH: Record<TimeRange, string> = { day: "pd", week: "pw", month: "pm", year: "py" };

async function searchBrave(q: string, o: SearchOptions, f: typeof fetch, key: string): Promise<WebSearchResult[]> {
  if (!key) throw new ProviderError("API key Brave belum diisi.");
  const build = (withCountry: boolean) => {
    const p = new URLSearchParams({ q, count: String(Math.min(20, o.maxResults)), safesearch: o.safeSearch });
    const country = o.region.split("-")[0];
    if (withCountry && country && country !== "wt") p.set("country", country.toUpperCase());
    if (o.timeRange) p.set("freshness", BRAVE_FRESH[o.timeRange]);
    return `https://api.search.brave.com/res/v1/web/search?${p}`;
  };
  const headers = { Accept: "application/json", "X-Subscription-Token": key };
  let res = await f(build(true), { headers, signal: withTimeout(o.signal, 12_000) });
  if (res.status === 422) res = await f(build(false), { headers, signal: withTimeout(o.signal, 12_000) });
  noteQuotaHeaders("brave", res.headers);
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Brave ditolak.", "auth");
  if (res.status === 429) throw new ProviderError("Kuota Brave habis / rate limit.", "limit");
  if (!res.ok) throw new ProviderError(`Brave HTTP ${res.status}`);
  const j = (await res.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
  return (j.web?.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: stripTags(r.title ?? ""), url: String(r.url), snippet: stripTags(r.description ?? "") }));
}

// ---------- Tavily ----------

async function searchTavily(q: string, o: SearchOptions, f: typeof fetch, key: string): Promise<WebSearchResult[]> {
  if (!key) throw new ProviderError("API key Tavily belum diisi.");
  const res = await f("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query: q,
      max_results: Math.min(20, o.maxResults),
      search_depth: "basic",
      include_answer: false,
      ...(o.timeRange ? { time_range: o.timeRange } : {}),
    }),
    signal: withTimeout(o.signal, 20_000),
  });
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Tavily ditolak.", "auth");
  if (res.status === 429 || res.status === 432 || res.status === 433) {
    throw new ProviderError("Kuota Tavily habis / rate limit.", "limit");
  }
  if (!res.ok) throw new ProviderError(`Tavily HTTP ${res.status}`);
  const j = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return (j.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: stripTags(r.title ?? ""), url: String(r.url), snippet: stripTags(r.content ?? "") }));
}

// ---------- SearXNG ----------

const SEARX_SAFE = { off: "0", moderate: "1", strict: "2" } as const;

async function searchSearxng(q: string, o: SearchOptions, f: typeof fetch, base: string): Promise<WebSearchResult[]> {
  if (!base) throw new ProviderError("URL SearXNG belum diisi.");
  const p = new URLSearchParams({ q, format: "json", safesearch: SEARX_SAFE[o.safeSearch], pageno: "1" });
  const [country, lang] = o.region.split("-");
  if (country && country !== "wt" && lang) p.set("language", `${lang}-${country.toUpperCase()}`);
  if (o.timeRange) p.set("time_range", o.timeRange);
  const res = await f(`${base.replace(/\/+$/, "")}/search?${p}`, {
    headers: { Accept: "application/json", "User-Agent": "RaffiaAgent/0.1" },
    signal: withTimeout(o.signal, 15_000),
  });
  if (res.status === 403) throw new ProviderError("SearXNG menolak format=json — aktifkan `json` di search.formats (settings.yml).");
  if (res.status === 429) throw new ProviderError("SearXNG rate limit.", "limit");
  if (!res.ok) throw new ProviderError(`SearXNG HTTP ${res.status}`);
  const j = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return (j.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: stripTags(r.title ?? ""), url: String(r.url), snippet: stripTags(r.content ?? "") }));
}

// ---------- Parallel ----------
// With a key: the Search API (POST /v1/search, mode "fast", $1 per 1,000 requests; prepaid credits — signup credit without a card, +$5/month with one).
// Without a key: Parallel's public MCP server, whose web_search tool is free at lower rate limits.

const PARALLEL_API = "https://api.parallel.ai/v1/search";
/** Parallel's free, keyless Search MCP (Streamable HTTP; accepts a stateless tools/call). */
export const PARALLEL_MCP = "https://search.parallel.ai/mcp";
/** Random per-process id Parallel uses only to rate-limit the free tier fairly. Never persisted. */
const PARALLEL_SESSION_ID = randomUUID().replace(/-/g, "");
const PARALLEL_LOCATIONS = new Set(
  "ar au at be br ca cl cn dk fi fr de gr hk in id it jp my mx nl nz no ph pl pt ru sa za kr es se ch tw tr gb us".split(" ")
);
const RANGE_DAYS: Record<TimeRange, number> = { day: 1, week: 7, month: 31, year: 366 };
const RANGE_WORDS: Record<TimeRange, string> = { day: "the past day", week: "the past week", month: "the past month", year: "the past year" };

/** Parallel wants a goal-style objective next to short keyword queries. */
export function parallelObjective(q: string, timeRange?: TimeRange): string {
  return `Find current, relevant web pages about: ${q}` + (timeRange ? `. Prefer pages published in ${RANGE_WORDS[timeRange]}.` : "");
}

/** Raffia regions are DuckDuckGo style ("id-id", "uk-en"); Parallel takes an ISO country code. */
export function parallelLocation(region: string): string | undefined {
  const c = region.split("-")[0]?.toLowerCase();
  const code = c === "uk" ? "gb" : c;
  return code && PARALLEL_LOCATIONS.has(code) ? code : undefined;
}

interface ParallelHit {
  url?: string;
  title?: string | null;
  excerpts?: string[] | string | null;
  excerpt?: string | null;
  content?: string | null;
  snippet?: string | null;
}

function parallelSnippet(r: ParallelHit): string {
  const ex = Array.isArray(r.excerpts) ? r.excerpts.join(" … ") : r.excerpts || r.excerpt || r.snippet || r.content || "";
  return stripMarkdown(String(ex)).slice(0, 600);
}

function stripMarkdown(s: string): string {
  return s
    .replace(/^(Section Title|Content):\s*/gim, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mapParallelHits(list: unknown): WebSearchResult[] {
  if (!Array.isArray(list)) return [];
  return (list as ParallelHit[])
    .filter((r) => r && typeof r.url === "string")
    .map((r) => ({ title: stripTags(String(r.title ?? "")), url: String(r.url), snippet: parallelSnippet(r) }));
}

/** Pull search hits out of an MCP tool result: structuredContent, JSON text, or a markdown listing. */
export function parseParallelToolResult(result: unknown): WebSearchResult[] {
  const r = (result ?? {}) as { structuredContent?: { results?: unknown }; content?: { type?: string; text?: string }[] };
  const structured = mapParallelHits(r.structuredContent?.results);
  if (structured.length) return structured;
  const texts = (r.content ?? []).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text as string);
  for (const t of texts) {
    try {
      const j = JSON.parse(t) as { results?: unknown } | unknown[];
      const hits = mapParallelHits(Array.isArray(j) ? j : (j as { results?: unknown }).results);
      if (hits.length) return hits;
    } catch {
      /* not JSON */
    }
  }
  return parseParallelMarkdown(texts.join("\n\n"));
}

/** Fallback for a plain-text listing: "[Title](url)" or "Title: …" / "URL: …" blocks, excerpt lines after. */
export function parseParallelMarkdown(text: string): WebSearchResult[] {
  const out: WebSearchResult[] = [];
  let cur: WebSearchResult | null = null;
  let pendingTitle = "";
  const push = () => {
    if (cur) out.push({ ...cur, snippet: stripMarkdown(cur.snippet).slice(0, 600) });
    cur = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const link = line.match(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
    const urlLine = line.match(/^(?:[-*\d.\s]*)(?:\*\*)?(?:url|link|source)(?:\*\*)?\s*:\s*(?:\*\*)?\s*<?(https?:\/\/\S+?)>?$/i);
    const titleLine = line.match(/^(?:[-*\d.\s]*)(?:\*\*)?title(?:\*\*)?\s*:\s*(.+)$/i);
    if (link && !/^(?:excerpt|content)/i.test(line)) {
      push();
      cur = { title: stripMarkdown(link[1]), url: link[2], snippet: "" };
    } else if (urlLine) {
      push();
      cur = { title: pendingTitle, url: urlLine[1], snippet: "" };
      pendingTitle = "";
    } else if (titleLine) {
      if (cur && !cur.title) cur.title = stripMarkdown(titleLine[1]);
      else {
        push();
        pendingTitle = stripMarkdown(titleLine[1]);
      }
    } else if (cur) {
      if (!/^(?:published|publish_date|date)\s*:/i.test(line)) cur.snippet += ` ${line}`;
    }
  }
  push();
  return out;
}

/** Read a JSON-RPC response from a JSON body or an SSE stream (Streamable HTTP transport). */
export function readJsonRpc(body: string, contentType: string, id: number): { result?: unknown; error?: { message?: string } } | null {
  if (!contentType.includes("text/event-stream")) return body.trim() ? (JSON.parse(body) as { result?: unknown }) : null;
  let found: { id?: number; result?: unknown; error?: { message?: string } } | null = null;
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data) as { id?: number; result?: unknown; error?: { message?: string } };
      if (msg.id === id) found = msg;
    } catch {
      /* keep-alive or partial */
    }
  }
  return found;
}

let mcpSession: { id: string | null; version: string; at: number } | null = null;
/** The server answers plain tools/call without a handshake; switch to a full MCP session only if it asks for one. */
let mcpStateful = false;
const MCP_SESSION_MS = 10 * 60_000;
const MCP_VERSION = "2025-06-18";

async function mcpPost(
  f: typeof fetch,
  body: Record<string, unknown>,
  session: { id: string | null; version: string } | null,
  signal: AbortSignal
): Promise<{ msg: { result?: unknown; error?: { message?: string } } | null; sessionId: string | null; status: number }> {
  const res = await f(PARALLEL_MCP, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "RaffiaAgent/0.1",
      ...(session ? { "MCP-Protocol-Version": session.version } : {}),
      ...(session?.id ? { "Mcp-Session-Id": session.id } : {}),
    },
    body: JSON.stringify(body),
    signal,
  });
  const sessionId = res.headers.get("mcp-session-id") ?? session?.id ?? null;
  if (res.status === 429) throw new ProviderError("Parallel (gratis) sedang membatasi permintaan. Isi API key untuk batas lebih tinggi.", "limit");
  if (res.status === 202) return { msg: null, sessionId, status: 202 };
  const text = await res.text();
  if (!res.ok) return { msg: null, sessionId, status: res.status };
  const id = typeof body.id === "number" ? body.id : -1;
  return { msg: id < 0 ? null : readJsonRpc(text, res.headers.get("content-type") ?? "", id), sessionId, status: res.status };
}

async function mcpSessionFor(f: typeof fetch, signal: AbortSignal): Promise<{ id: string | null; version: string }> {
  if (mcpSession && Date.now() - mcpSession.at < MCP_SESSION_MS) return mcpSession;
  const init = await mcpPost(
    f,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: { name: "raffia-agent", version: "0.1" } },
    },
    null,
    signal
  );
  if (init.status >= 400) throw new ProviderError(`Parallel MCP HTTP ${init.status}`);
  if (init.msg?.error) throw new ProviderError(`Parallel MCP: ${init.msg.error.message ?? "initialize gagal"}`);
  const version = String((init.msg?.result as { protocolVersion?: string } | undefined)?.protocolVersion ?? MCP_VERSION);
  const session = { id: init.sessionId, version };
  await mcpPost(f, { jsonrpc: "2.0", method: "notifications/initialized" }, session, signal);
  mcpSession = { ...session, at: Date.now() };
  return session;
}

type McpToolResult = { isError?: boolean; content?: { type?: string; text?: string }[]; structuredContent?: unknown };

/** Call one tool on Parallel's free Search MCP (stateless first, full MCP session if the server asks for one). */
export async function callParallelMcp(
  tool: string,
  args: Record<string, unknown>,
  f: typeof fetch,
  signal: AbortSignal
): Promise<McpToolResult> {
  const call = { ...args, session_id: PARALLEL_SESSION_ID };
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = mcpStateful ? await mcpSessionFor(f, signal) : null;
    const r = await mcpPost(f, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: call } }, session, signal);
    if ((r.status === 404 || r.status === 400) && attempt < 2) {
      if (!mcpStateful) mcpStateful = true; // server wants a handshake
      else if (session?.id) mcpSession = null; // session expired: start a new one
      else break;
      continue;
    }
    if (r.status === 401 || r.status === 403) throw new ProviderError(`Parallel MCP menolak akses (HTTP ${r.status}).`, "auth");
    if (r.status >= 400) throw new ProviderError(`Parallel MCP HTTP ${r.status}`, "other");
    if (r.msg?.error) {
      const m = r.msg.error.message ?? "error";
      throw new ProviderError(`Parallel: ${m}`, /rate|limit|quota|too many/i.test(m) ? "limit" : "other");
    }
    if (session) mcpSession = { ...session, at: Date.now() };
    const result = r.msg?.result as McpToolResult | undefined;
    if (!result) throw new ProviderError("Parallel tidak mengirim hasil.");
    if (result.isError) {
      const msg = (result.content ?? []).map((c) => c.text ?? "").join(" ").trim().slice(0, 300) || "tool error";
      throw new ProviderError(`Parallel: ${msg}`, /rate|limit|quota|too many/i.test(msg) ? "limit" : "other");
    }
    return result;
  }
  throw new ProviderError("Parallel MCP tidak bisa dihubungi (HTTP 400/404).");
}

async function searchParallelMcp(q: string, o: SearchOptions, f: typeof fetch): Promise<WebSearchResult[]> {
  const signal = withTimeout(o.signal, 25_000);
  const result = await callParallelMcp("web_search", { objective: parallelObjective(q, o.timeRange), search_queries: [q] }, f, signal);
  return parseParallelToolResult(result);
}

export interface ParallelPage {
  url: string;
  title: string;
  content: string;
}

/** Read one page through Parallel's free MCP `web_fetch` (handles JS-heavy sites, bot walls and PDFs). */
export async function fetchViaParallel(url: string, f: typeof fetch, signal?: AbortSignal, timeoutMs = 45_000): Promise<ParallelPage> {
  const result = await callParallelMcp(
    "web_fetch",
    { urls: [url], objective: "Full page content" },
    f,
    withTimeout(signal, timeoutMs)
  );
  type Row = { url?: string; title?: string | null; full_content?: string | null; content?: string | null; excerpts?: string[] | null };
  type Err = { url?: string; error_type?: string; http_status_code?: number; content?: string };
  type Payload = { results?: Row[]; errors?: Err[] };
  let data: Payload | null = null;
  if (result.structuredContent && typeof result.structuredContent === "object") data = result.structuredContent as Payload;
  if (!data) {
    const text = (result.content ?? []).map((c) => c.text ?? "").join("\n").trim();
    try {
      data = JSON.parse(text) as Payload;
    } catch {
      if (text) return { url, title: "", content: text }; // plain text / markdown answer
    }
  }
  const row = data?.results?.find((r) => r.url === url) ?? data?.results?.[0];
  const body = row ? (row.full_content || row.content || (row.excerpts ?? []).join("\n\n") || "").trim() : "";
  if (row && body) return { url: row.url || url, title: (row.title ?? "").trim(), content: body };
  const err = data?.errors?.[0];
  throw new ProviderError(
    err ? `Parallel tidak bisa membaca halaman (${err.error_type ?? "error"}${err.http_status_code ? ` ${err.http_status_code}` : ""}).` : "Parallel tidak mengembalikan isi halaman."
  );
}

async function searchParallelApi(q: string, o: SearchOptions, f: typeof fetch, key: string): Promise<WebSearchResult[]> {
  const advanced: Record<string, unknown> = { max_results: Math.min(20, o.maxResults) };
  const loc = parallelLocation(o.region);
  if (loc) advanced.location = loc;
  if (o.timeRange) {
    const d = new Date(Date.now() - RANGE_DAYS[o.timeRange] * 86_400_000);
    advanced.source_policy = { after_date: d.toISOString().slice(0, 10) };
  }
  const res = await f(PARALLEL_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key },
    body: JSON.stringify({ mode: "fast", objective: parallelObjective(q, o.timeRange), search_queries: [q], advanced_settings: advanced }),
    signal: withTimeout(o.signal, 20_000),
  });
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Parallel ditolak.", "auth");
  if (res.status === 402) throw new ProviderError("Kredit Parallel API habis.", "limit");
  if (res.status === 429) throw new ProviderError("Parallel rate limit.", "limit");
  if (!res.ok) throw new ProviderError(`Parallel HTTP ${res.status}`);
  const j = (await res.json()) as { results?: unknown };
  return mapParallelHits(j.results);
}

// ---------- key + keyless providers (Parallel, Keenable) ----------
// When the API key can't be used (credit used up, rate limit, bad key) the provider keeps working on its free
// keyless route, and the key is skipped for a while.

type KeyedProvider = "parallel" | "keenable";
const keyPauses = new Map<KeyedProvider, { until: number; reason: string }>();
const KEY_PAUSE_MS = { credit: 6 * 60 * 60_000, limit: 10 * 60_000, auth: 30 * 60_000 };

export function keyPaused(p: KeyedProvider, now = Date.now()): { until: number; reason: string } | null {
  const k = keyPauses.get(p);
  if (k && k.until <= now) keyPauses.delete(p);
  return keyPauses.get(p) ?? null;
}

export function parallelKeyPaused(now = Date.now()): { until: number; reason: string } | null {
  return keyPaused("parallel", now);
}

/** Try the keyed route first (unless its key is paused), else / then the keyless one. */
async function keyedOrFree(
  p: KeyedProvider,
  key: string,
  meta: CallMeta,
  keyed: () => Promise<WebSearchResult[]>,
  free: () => Promise<WebSearchResult[]>
): Promise<WebSearchResult[]> {
  if (key && !keyPaused(p)) {
    try {
      const hits = await keyed();
      keyPauses.delete(p);
      meta.keyed = true;
      return hits;
    } catch (e) {
      if (!(e instanceof ProviderError) || e.kind === "other") throw e;
      const credit = /saldo|kredit/i.test(e.message);
      const ms = credit ? KEY_PAUSE_MS.credit : (e.cooldownMs ?? KEY_PAUSE_MS[e.kind]);
      keyPauses.set(p, { until: Date.now() + ms, reason: e.message });
      // fall through to the free keyless route
    }
  }
  return free();
}

function searchParallel(q: string, o: SearchOptions, f: typeof fetch, key: string, meta: CallMeta): Promise<WebSearchResult[]> {
  return keyedOrFree(
    "parallel",
    key,
    meta,
    () => searchParallelApi(q, o, f, key),
    () => searchParallelMcp(q, o, f)
  );
}

// ---------- Keenable ----------
// Own index, built for agents. Without a key: POST /v1/search/public (shared per-IP limit, free, needs an
// X-Keenable-Title app name). With a key: POST /v1/search, 100,000 free requests a month, then $4 per 1,000
// from a prepaid balance (no card needed for the allowance). Keyed responses carry `usage.credits_remaining`.

export const KEENABLE_API = "https://api.keenable.ai/v1/search";
export const KEENABLE_PUBLIC = "https://api.keenable.ai/v1/search/public";
const KEENABLE_RANGE: Record<TimeRange, string> = { day: "1d", week: "7d", month: "30d", year: "365d" };

async function searchKeenableRoute(q: string, o: SearchOptions, f: typeof fetch, key: string): Promise<WebSearchResult[]> {
  const body: Record<string, unknown> = { query: q, max_results: Math.min(20, o.maxResults), snippet_max_length: 400 };
  if (o.timeRange) body.published_after = KEENABLE_RANGE[o.timeRange];
  const res = await f(key ? KEENABLE_API : KEENABLE_PUBLIC, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(key ? { "X-API-Key": key } : { "X-Keenable-Title": "Raffia Agent" }),
    },
    body: JSON.stringify(body),
    signal: withTimeout(o.signal, 20_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(key ? "API key Keenable ditolak." : `Keenable menolak akses (HTTP ${res.status}).`, "auth");
  }
  if (res.status === 402) throw new ProviderError("Kredit Keenable habis.", "limit");
  if (res.status === 429) {
    const body = await res.text().catch(() => "");
    // A `site:` the keyless pool doesn't serve: not a rate limit, so no pause (other searches still work).
    if (/public_domain_requires_api_key/.test(body)) {
      throw new ProviderError("Keenable butuh API key untuk mencari di situs ini.", "other", 0);
    }
    throw new ProviderError(
      key ? "Keenable rate limit." : "Keenable (gratis) sedang membatasi permintaan. Isi API key untuk batas lebih tinggi.",
      "limit",
      retryAfterMs(res.headers)
    );
  }
  if (!res.ok) throw new ProviderError(`Keenable HTTP ${res.status}${await errorDetail(res)}`);
  const j = (await res.json()) as {
    results?: { title?: string; url?: string; snippet?: string | null; description?: string | null }[];
    usage?: { credits_remaining?: number };
  };
  const left = j.usage?.credits_remaining;
  if (key && typeof left === "number" && Number.isFinite(left)) {
    quota.keenable = { remaining: Math.max(0, Math.floor(left)), limit: null, at: Date.now(), source: "header" };
  }
  return (j.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: stripTags(r.title ?? ""), url: String(r.url), snippet: stripTags(r.snippet || r.description || "") }));
}

function searchKeenable(q: string, o: SearchOptions, f: typeof fetch, key: string, meta: CallMeta): Promise<WebSearchResult[]> {
  return keyedOrFree(
    "keenable",
    key,
    meta,
    () => searchKeenableRoute(q, o, f, key),
    () => searchKeenableRoute(q, o, f, "")
  );
}

// ---------- Exa ----------
// Key needed. Free plan: $10 of credit a month without a card; type "lite" costs $4 per 1,000 searches
// (up to 10 results, page excerpts from Exa's cache). 402 = credit used up → pause for hours, not minutes.

export const EXA_API = "https://api.exa.ai/search";
const RANGE_MS: Record<TimeRange, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 31 * 86_400_000, year: 366 * 86_400_000 };

async function searchExa(q: string, o: SearchOptions, f: typeof fetch, key: string, meta: CallMeta): Promise<WebSearchResult[]> {
  if (!key) throw new ProviderError("API key Exa belum diisi.");
  const body: Record<string, unknown> = {
    query: q,
    type: "lite",
    numResults: Math.min(10, o.maxResults), // more than 10 costs extra on lite
    contents: { highlights: { maxCharacters: 500 } },
  };
  const country = regionCountry(o.region);
  if (country) body.userLocation = country.toUpperCase();
  if (o.timeRange) body.startPublishedDate = new Date(Date.now() - RANGE_MS[o.timeRange]).toISOString();
  if (o.safeSearch === "strict") body.moderation = true;
  const res = await f(EXA_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-api-key": key },
    body: JSON.stringify(body),
    signal: withTimeout(o.signal, 20_000),
  });
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Exa ditolak.", "auth");
  if (res.status === 402) throw new ProviderError("Kredit Exa habis.", "limit", KEY_PAUSE_MS.credit);
  if (res.status === 429) throw new ProviderError("Exa rate limit.", "limit", retryAfterMs(res.headers));
  if (!res.ok) throw new ProviderError(`Exa HTTP ${res.status}${await errorDetail(res)}`);
  const j = (await res.json()) as {
    results?: { title?: string | null; url?: string; highlights?: string[] | null; text?: string | null; summary?: string | null }[];
    costDollars?: { total?: number };
  };
  const cost = j.costDollars?.total;
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) meta.costUsd = cost;
  return (j.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: stripTags(r.title ?? ""),
      url: String(r.url),
      snippet: stripMarkdown((r.highlights ?? []).join(" … ") || r.summary || r.text || "").slice(0, 600),
    }));
}

// ---------- cooldown + usage ----------

const COOLDOWN_MS: Record<FailKind, number> = { limit: 10 * 60_000, auth: 30 * 60_000, other: 60_000 };

const cooldowns = new Map<WebSearchProvider, WebSearchCooldown>();
const lastErrors = new Map<WebSearchProvider, string>();
type Usage = { month: string; ok: number; failed: number; keyed?: number; costUsd?: number };
type Quota = { remaining: number; limit: number | null; at: number; source: "header" | "api" };
let usage: Partial<Record<WebSearchProvider, Usage>> = {};
let quota: Partial<Record<WebSearchProvider, Quota>> = {};
let statusStore: RaffiaStore | null = null;
const STATUS_KEY = "web_search_status";

const monthNow = () => new Date().toISOString().slice(0, 7);

/** Load / persist monthly usage counters (call once with the server store). */
export function setSearchStatusStore(store: RaffiaStore | null): void {
  statusStore = store;
  usage = {};
  quota = {};
  if (!store) return;
  try {
    const raw = JSON.parse(store.getSetting(STATUS_KEY) ?? "{}") as { usage?: typeof usage; quota?: typeof quota };
    usage = raw.usage ?? {};
    quota = raw.quota ?? {};
  } catch {
    /* corrupt: start fresh */
  }
}

function saveStatus(): void {
  statusStore?.setSetting(STATUS_KEY, JSON.stringify({ usage, quota }));
}

function countUse(p: WebSearchProvider, ok: boolean, meta: CallMeta = {}): void {
  const m = monthNow();
  const u: Usage = usage[p]?.month === m ? usage[p]! : { month: m, ok: 0, failed: 0 };
  if (ok) u.ok++;
  else u.failed++;
  if (ok && meta.keyed) u.keyed = (u.keyed ?? 0) + 1;
  if (meta.costUsd) u.costUsd = Math.round(((u.costUsd ?? 0) + meta.costUsd) * 1e6) / 1e6;
  const q = quota[p];
  if (ok && q && q.source === "api") q.remaining = Math.max(0, q.remaining - 1); // Tavily basic search = 1 credit
  usage[p] = u;
  saveStatus();
}

/** Brave sends "X-RateLimit-Remaining: <per second>, <per month>" (and the same shape for -Limit). */
function noteQuotaHeaders(p: WebSearchProvider, h: Headers): void {
  const last = (v: string | null) => (v ? Number(v.split(",").pop()?.trim()) : NaN);
  const rem = last(h.get("x-ratelimit-remaining"));
  if (!Number.isFinite(rem)) return;
  const lim = last(h.get("x-ratelimit-limit"));
  quota[p] = { remaining: rem, limit: Number.isFinite(lim) ? lim : null, at: Date.now(), source: "header" };
}

const QUOTA_TTL_MS = 5 * 60_000;

/**
 * Ask providers that have a usage endpoint for the real quota (Tavily: GET /usage).
 * Cached for 5 minutes unless forced; failures keep the previous figure.
 */
export async function refreshQuotas(opts: { force?: boolean; fetchImpl?: typeof fetch; tavilyApiKey?: string } = {}): Promise<void> {
  const key = opts.tavilyApiKey ?? getSecrets().tavilyApiKey;
  if (!key) return;
  const q = quota.tavily;
  if (!opts.force && q?.source === "api" && Date.now() - q.at < QUOTA_TTL_MS) return;
  try {
    const res = await (opts.fetchImpl ?? fetch)("https://api.tavily.com/usage", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return;
    const j = (await res.json()) as {
      key?: { usage?: number | null; limit?: number | null };
      account?: { plan_usage?: number | null; plan_limit?: number | null };
    };
    const pick =
      typeof j.key?.limit === "number" && typeof j.key.usage === "number"
        ? { used: j.key.usage, limit: j.key.limit }
        : typeof j.account?.plan_limit === "number" && typeof j.account.plan_usage === "number"
          ? { used: j.account.plan_usage, limit: j.account.plan_limit }
          : null;
    if (!pick) return;
    quota.tavily = { remaining: Math.max(0, pick.limit - pick.used), limit: pick.limit, at: Date.now(), source: "api" };
    saveStatus();
  } catch {
    /* offline / blocked: keep the last figure */
  }
}

export function coolDown(p: WebSearchProvider, kind: FailKind, reason: string, now = Date.now(), ms?: number): WebSearchCooldown {
  const c = { provider: p, until: now + (ms ?? COOLDOWN_MS[kind]), reason };
  cooldowns.set(p, c);
  return c;
}

export function activeCooldown(p: WebSearchProvider, now = Date.now()): WebSearchCooldown | null {
  const c = cooldowns.get(p);
  if (!c) return null;
  if (c.until <= now) {
    cooldowns.delete(p);
    return null;
  }
  return c;
}

/** Forget cooldowns (all, or one provider) — e.g. after the user changed a key. */
export function clearCooldowns(p?: WebSearchProvider): void {
  if (!p) keyPauses.clear();
  else if (p === "parallel" || p === "keenable") keyPauses.delete(p);
  if (p) {
    cooldowns.delete(p);
    lastErrors.delete(p);
  } else {
    cooldowns.clear();
    lastErrors.clear();
  }
}

function isConfigured(p: WebSearchProvider, secrets: SearchSecrets, searxngUrl: string): boolean {
  return (
    p === "duckduckgo" ||
    p === "parallel" ||
    p === "keenable" ||
    (p === "brave" && Boolean(secrets.braveApiKey)) ||
    (p === "tavily" && Boolean(secrets.tavilyApiKey)) ||
    (p === "exa" && Boolean(secrets.exaApiKey)) ||
    (p === "searxng" && Boolean(searxngUrl))
  );
}

export function searchStatus(): WebSearchStatus {
  const secrets = getSecrets();
  const searx = getSearxngUrl();
  const m = monthNow();
  return {
    providers: WEB_SEARCH_PROVIDERS.map((p) => {
      // Keenable's allowance belongs to the key: hide it once the key is removed.
      const q = p === "keenable" && !secrets.keenableApiKey ? undefined : quota[p];
      return {
        provider: p,
        configured: isConfigured(p, secrets, searx),
        cooldown: activeCooldown(p),
        usage: usage[p]?.month === m ? { ...usage[p]! } : { month: m, ok: 0, failed: 0 },
        remaining: q?.remaining ?? null,
        limit: q?.limit ?? null,
        quotaAt: q?.at ?? null,
        lastError: lastErrors.get(p) ?? null,
        ...(p === "parallel" ? { keyPaused: secrets.parallelApiKey ? keyPaused("parallel") : null } : {}),
        ...(p === "keenable" ? { keyPaused: secrets.keenableApiKey ? keyPaused("keenable") : null } : {}),
      };
    }),
  };
}

// ---------- orchestration ----------

/**
 * Fallback order: free ones first, then the ones with a monthly quota. Keenable works keyless, so it is always
 * part of the chain; Exa (monthly credit) and Brave (needs a card) come last.
 */
export const FALLBACK_ORDER: WebSearchProvider[] = ["duckduckgo", "parallel", "searxng", "tavily", "keenable", "exa", "brave"];

/** Providers to try, preferred first; fallback adds the other configured ones (free ones first). */
export function providerOrder(s: WebSettings, secrets: SearchSecrets, searxngUrl: string, only?: WebSearchProvider): WebSearchProvider[] {
  if (only) return [only];
  const order: WebSearchProvider[] = [s.searchProvider];
  if (s.fallback) {
    for (const p of FALLBACK_ORDER) {
      if (!order.includes(p) && isConfigured(p, secrets, searxngUrl)) order.push(p);
    }
  }
  return order;
}

/** Providers that failed recently go to the back of the line (still tried as a last resort). */
export function applyCooldowns(order: WebSearchProvider[], now = Date.now()): { order: WebSearchProvider[]; cooling: WebSearchCooldown[] } {
  const cooling = order.map((p) => activeCooldown(p, now)).filter((c): c is WebSearchCooldown => Boolean(c));
  if (!cooling.length || order.length < 2) return { order, cooling };
  const hot = new Set(cooling.map((c) => c.provider));
  return { order: [...order.filter((p) => !hot.has(p)), ...order.filter((p) => hot.has(p))], cooling };
}

const cache = new Map<string, { at: number; value: WebSearchResponse }>();
const CACHE_MS = 5 * 60_000;

export function clearSearchCache(): void {
  cache.clear();
  clearCooldowns();
  mcpSession = null;
  mcpStateful = false;
}

export async function webSearch(
  query: string,
  opts: Partial<Omit<SearchOptions, "signal">> & { signal?: AbortSignal; provider?: WebSearchProvider } = {},
  deps: SearchDeps = {}
): Promise<WebSearchResponse> {
  const q = query.trim().slice(0, 400);
  const s = deps.settings ?? getSettings().web;
  const secrets = deps.secrets ?? getSecrets();
  const searx = deps.searxngUrl ?? getSearxngUrl();
  const f = deps.fetchImpl ?? fetch;
  const o: SearchOptions = {
    maxResults: Math.max(1, Math.min(20, Math.round(opts.maxResults ?? s.maxResults))),
    region: opts.region ?? s.region,
    safeSearch: opts.safeSearch ?? s.safeSearch,
    timeRange: opts.timeRange,
    signal: opts.signal,
  };
  const planned = providerOrder(s, secrets, searx, opts.provider);
  // An explicit provider (Settings → Tes) ignores cooldowns.
  const { order, cooling } = opts.provider ? { order: planned, cooling: [] } : applyCooldowns(planned);
  const key = JSON.stringify([q, o.maxResults, o.region, o.safeSearch, o.timeRange, planned, s.blockedDomains]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS && !deps.fetchImpl) return hit.value;

  const tried: WebSearchResponse["tried"] = [];
  for (const provider of order) {
    const t0 = Date.now();
    const meta: CallMeta = {};
    try {
      let results: WebSearchResult[];
      if (provider === "duckduckgo") results = await searchDuckDuckGo(q, o, f);
      else if (provider === "parallel") results = await searchParallel(q, o, f, secrets.parallelApiKey ?? "", meta);
      else if (provider === "keenable") results = await searchKeenable(q, o, f, secrets.keenableApiKey ?? "", meta);
      else if (provider === "brave") results = await searchBrave(q, o, f, secrets.braveApiKey);
      else if (provider === "tavily") results = await searchTavily(q, o, f, secrets.tavilyApiKey);
      else if (provider === "exa") results = await searchExa(q, o, f, secrets.exaApiKey ?? "", meta);
      else results = await searchSearxng(q, o, f, searx);
      const seen = new Set<string>();
      const clean = results
        .filter((r) => {
          if (!/^https?:\/\//i.test(r.url) || hostBlocked(r.url, s.blockedDomains)) return false;
          const k = r.url.replace(/[#?].*$/, "").replace(/\/$/, "");
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, o.maxResults)
        .map((r) => ({ ...r, title: r.title || r.url, snippet: r.snippet.slice(0, 400) }));
      tried.push({ provider, ms: Date.now() - t0 });
      cooldowns.delete(provider); // success: drop the provider's pause (a paused Parallel / Keenable key stays paused)
      lastErrors.delete(provider);
      countUse(provider, true, meta);
      const still = cooling.filter((c) => c.provider !== provider);
      const value: WebSearchResponse = { query: q, provider, results: clean, tried, ...(still.length ? { coolingDown: still } : {}) };
      cache.set(key, { at: Date.now(), value });
      if (cache.size > 100) cache.delete(cache.keys().next().value as string);
      return value;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      const msg =
        e instanceof ProviderError
          ? e.message
          : (e as Error)?.name === "TimeoutError"
            ? "timeout"
            : (e as Error)?.message === "fetch failed"
              ? `tidak bisa terhubung${(e as { cause?: { code?: string } }).cause?.code ? ` (${(e as { cause?: { code?: string } }).cause!.code})` : ""}`
              : ((e as Error)?.message ?? String(e));
      tried.push({ provider, error: msg, ms: Date.now() - t0 });
      const kind: FailKind = e instanceof ProviderError ? e.kind : "other";
      // A missing key / URL is a setting, not an outage: no cooldown for it.
      if (!/belum diisi/.test(msg)) coolDown(provider, kind, msg, Date.now(), e instanceof ProviderError ? e.cooldownMs : undefined);
      lastErrors.set(provider, msg);
      countUse(provider, false, meta);
    }
  }
  return { query: q, provider: null, results: [], tried };
}

export function formatSearch(r: WebSearchResponse, lang?: UiLang): string {
  const L = (id: string, en: string) => pick(lang, id, en);
  const err = (t: string | undefined) => (lang && lang !== "id" && t ? localize(t, lang) : t);
  if (!r.provider) {
    return (
      L(`Pencarian "${r.query}" gagal di semua provider:`, `The search for "${r.query}" failed on every provider:`) +
      "\n" +
      r.tried.map((t) => `- ${PROVIDER_LABEL[t.provider]}: ${err(t.error)}`).join("\n") +
      "\n" +
      L("Atur provider di Settings → Plugins → Pencarian & ambil web.", "Set up providers in Settings → Plugins → Web search & fetch.")
    );
  }
  const via = PROVIDER_LABEL[r.provider];
  const failed = r.tried.filter((t) => t.error);
  const skipped = (r.coolingDown ?? []).filter((c) => !r.tried.some((t) => t.provider === c.provider));
  const parts = [
    failed.length ? L(`setelah ${failed.map((t) => PROVIDER_LABEL[t.provider]).join(", ")} gagal`, `after ${failed.map((t) => PROVIDER_LABEL[t.provider]).join(", ")} failed`) : "",
    skipped.length ? L(`${skipped.map((c) => PROVIDER_LABEL[c.provider]).join(", ")} sedang dijeda`, `${skipped.map((c) => PROVIDER_LABEL[c.provider]).join(", ")} paused`) : "",
  ].filter(Boolean);
  const note = parts.length ? ` (${parts.join("; ")})` : "";
  if (!r.results.length) return L(`Tidak ada hasil untuk "${r.query}" (${via}${note}).`, `No results for "${r.query}" (${via}${note}).`);
  const lines = r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ""}`);
  return (
    L(`Hasil pencarian "${r.query}" via ${via}${note}:`, `Search results for "${r.query}" via ${via}${note}:`) +
    `\n\n${lines.join("\n\n")}\n\n` +
    L("Gunakan web_fetch (atau browser) untuk membaca halaman yang relevan.", "Use web_fetch (or the browser) to read the relevant pages.")
  );
}

export async function webSearchTool(args: Record<string, unknown>, ctx: ToolContext, deps: SearchDeps = {}): Promise<ToolResult> {
  const query = String(args.query ?? "").trim();
  if (!query) return { output: pick(ctx.lang, "Parameter query wajib diisi.", "The query parameter is required.") };
  const tr = typeof args.time_range === "string" && ["day", "week", "month", "year"].includes(args.time_range)
    ? (args.time_range as TimeRange)
    : undefined;
  const max = typeof args.max_results === "number" ? args.max_results : undefined;
  const region = typeof args.region === "string" && /^[a-z]{2}-[a-z]{2}$/i.test(args.region) ? args.region.toLowerCase() : undefined;
  try {
    const r = await webSearch(query, { maxResults: max, timeRange: tr, region, signal: ctx.signal }, deps);
    return { output: formatSearch(r, ctx.lang) };
  } catch (e) {
    return { output: pick(ctx.lang, `Pencarian dibatalkan: ${errMsg(e, ctx.lang)}`, `Search cancelled: ${errMsg(e, ctx.lang)}`) };
  }
}
