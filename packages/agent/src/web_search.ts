/**
 * web_search: keyword → titles, URLs and snippets.
 * Providers: DuckDuckGo (free, no key, default), Brave Search API, Tavily, SearXNG.
 * The preferred provider runs first; with `fallback` the other configured ones follow.
 */
import type { ToolResult, WebSearchProvider, WebSearchResponse, WebSearchResult, WebSettings } from "@rune/shared";
import type { ToolContext } from "./tools.js";
import { getSearxngUrl, getSecrets, getSettings } from "./settings.js";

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
  secrets?: { braveApiKey: string; tavilyApiKey: string };
  searxngUrl?: string;
}

export const PROVIDER_LABEL: Record<WebSearchProvider, string> = {
  duckduckgo: "DuckDuckGo",
  brave: "Brave Search",
  tavily: "Tavily",
  searxng: "SearXNG",
};

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

class ProviderError extends Error {}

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
      throw new ProviderError("DuckDuckGo membatasi permintaan (captcha/rate limit). Coba lagi sebentar lagi atau pakai provider lain.");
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
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Brave ditolak.");
  if (res.status === 429) throw new ProviderError("Kuota Brave habis / rate limit.");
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
  if (res.status === 401 || res.status === 403) throw new ProviderError("API key Tavily ditolak.");
  if (res.status === 429 || res.status === 432) throw new ProviderError("Kuota Tavily habis / rate limit.");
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
    headers: { Accept: "application/json", "User-Agent": "RuneAgent/0.1" },
    signal: withTimeout(o.signal, 15_000),
  });
  if (res.status === 403) throw new ProviderError("SearXNG menolak format=json — aktifkan `json` di search.formats (settings.yml).");
  if (res.status === 429) throw new ProviderError("SearXNG rate limit.");
  if (!res.ok) throw new ProviderError(`SearXNG HTTP ${res.status}`);
  const j = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return (j.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: stripTags(r.title ?? ""), url: String(r.url), snippet: stripTags(r.content ?? "") }));
}

// ---------- orchestration ----------

/** Providers to try, preferred first; fallback adds the other configured ones (free ones first). */
export function providerOrder(
  s: WebSettings,
  secrets: { braveApiKey: string; tavilyApiKey: string },
  searxngUrl: string,
  only?: WebSearchProvider
): WebSearchProvider[] {
  if (only) return [only];
  const configured = (p: WebSearchProvider) =>
    p === "duckduckgo" ||
    (p === "brave" && Boolean(secrets.braveApiKey)) ||
    (p === "tavily" && Boolean(secrets.tavilyApiKey)) ||
    (p === "searxng" && Boolean(searxngUrl));
  const order: WebSearchProvider[] = [s.searchProvider];
  if (s.fallback) {
    for (const p of ["duckduckgo", "searxng", "brave", "tavily"] as WebSearchProvider[]) {
      if (!order.includes(p) && configured(p)) order.push(p);
    }
  }
  return order;
}

const cache = new Map<string, { at: number; value: WebSearchResponse }>();
const CACHE_MS = 5 * 60_000;

export function clearSearchCache(): void {
  cache.clear();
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
  const order = providerOrder(s, secrets, searx, opts.provider);
  const key = JSON.stringify([q, o.maxResults, o.region, o.safeSearch, o.timeRange, order, s.blockedDomains]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS && !deps.fetchImpl) return hit.value;

  const tried: WebSearchResponse["tried"] = [];
  for (const provider of order) {
    const t0 = Date.now();
    try {
      let results: WebSearchResult[];
      if (provider === "duckduckgo") results = await searchDuckDuckGo(q, o, f);
      else if (provider === "brave") results = await searchBrave(q, o, f, secrets.braveApiKey);
      else if (provider === "tavily") results = await searchTavily(q, o, f, secrets.tavilyApiKey);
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
      const value: WebSearchResponse = { query: q, provider, results: clean, tried };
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
    }
  }
  return { query: q, provider: null, results: [], tried };
}

export function formatSearch(r: WebSearchResponse): string {
  if (!r.provider) {
    return (
      `Pencarian "${r.query}" gagal di semua provider:\n` +
      r.tried.map((t) => `- ${PROVIDER_LABEL[t.provider]}: ${t.error}`).join("\n") +
      "\nAtur provider di Settings → Plugins → Pencarian & ambil web."
    );
  }
  const via = PROVIDER_LABEL[r.provider];
  const failed = r.tried.filter((t) => t.error);
  const note = failed.length ? ` (setelah ${failed.map((t) => PROVIDER_LABEL[t.provider]).join(", ")} gagal)` : "";
  if (!r.results.length) return `Tidak ada hasil untuk "${r.query}" (${via}${note}).`;
  const lines = r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ""}`);
  return `Hasil pencarian "${r.query}" via ${via}${note}:\n\n${lines.join("\n\n")}\n\nGunakan web_fetch (atau browser) untuk membaca halaman yang relevan.`;
}

export async function webSearchTool(args: Record<string, unknown>, ctx: ToolContext, deps: SearchDeps = {}): Promise<ToolResult> {
  const query = String(args.query ?? "").trim();
  if (!query) return { output: "Parameter query wajib diisi." };
  const tr = typeof args.time_range === "string" && ["day", "week", "month", "year"].includes(args.time_range)
    ? (args.time_range as TimeRange)
    : undefined;
  const max = typeof args.max_results === "number" ? args.max_results : undefined;
  const region = typeof args.region === "string" && /^[a-z]{2}-[a-z]{2}$/i.test(args.region) ? args.region.toLowerCase() : undefined;
  try {
    const r = await webSearch(query, { maxResults: max, timeRange: tr, region, signal: ctx.signal }, deps);
    return { output: formatSearch(r) };
  } catch (e) {
    return { output: `Pencarian dibatalkan: ${(e as Error)?.message ?? String(e)}` };
  }
}
