/**
 * Local LLM server discovery & tool-capability detection (#25):
 * finds running Ollama, LM Studio, llama.cpp / LocalAI, Jan, and vLLM servers on this PC or on the home LAN,
 * lists their installed models immediately, and flags models that cannot call tools.
 */
import os from "node:os";
import { LOCAL_SERVER_PROBES, modelSupportsTools, type LocalServerInfo, type LocalServerProbe } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { normalizeBaseUrl } from "./providers.js";

const NO_TOOLS_SETTING = "local_no_tools";

export function readKnownNoTools(store: RaffiaStore): string[] {
  try {
    const raw = store.getSetting(NO_TOOLS_SETTING);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  } catch {
    return [];
  }
}

export function rememberNoTools(store: RaffiaStore, noTools: string[], toolCapable: string[] = []): void {
  if (!noTools.length && !toolCapable.length) return;
  const capableSet = new Set(toolCapable.map((m) => m.toLowerCase()));
  const next = new Set(readKnownNoTools(store).filter((m) => !capableSet.has(m.toLowerCase())));
  for (const m of noTools) {
    const t = m.trim();
    if (t) next.add(t);
  }
  store.setSetting(NO_TOOLS_SETTING, JSON.stringify([...next].slice(0, 500)));
}

/** Loopback, private LAN IPv4 (RFC1918), Tailscale CGNAT (100.64/10), or `.local` / `.ts.net` names — never cloud metadata or public IPs. */
export function isSafeLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return false;
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|lan|home|ts\.net)$/i.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Parses user input like `192.168.1.50`, `192.168.1.50:11434`, or `http://macbook.local:1234/v1` */
export function parseHostTarget(raw: string): { host: string; port?: number } | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `http://${s}`;
    const u = new URL(withProto);
    if (!isSafeLocalHost(u.hostname)) return null;
    const port = u.port ? Number(u.port) : undefined;
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) return null;
    return { host: u.hostname, ...(port ? { port } : {}) };
  } catch {
    return null;
  }
}

async function fetchJson(url: string, fetchImpl: typeof fetch, timeoutMs: number, init?: RequestInit): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractModels(data: unknown): string[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const out: string[] = [];
  if (Array.isArray(obj.data)) {
    for (const item of obj.data) {
      const id = item && typeof item === "object" ? (item as { id?: unknown }).id : undefined;
      if (typeof id === "string" && id.trim() && !out.includes(id.trim())) out.push(id.trim());
    }
  }
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      if (typeof item === "string" && item.trim() && !out.includes(item.trim())) out.push(item.trim());
      else if (item && typeof item === "object") {
        const name = (item as { model?: unknown; name?: unknown; id?: unknown }).model ?? (item as { name?: unknown }).name ?? (item as { id?: unknown }).id;
        if (typeof name === "string" && name.trim() && !out.includes(name.trim())) out.push(name.trim());
      }
    }
  }
  return out.slice(0, 200);
}

/** Queries Ollama `/api/show` (when available) for exact `capabilities: ["completion", "tools", ...]` */
async function probeOllamaToolSupport(
  origin: string,
  models: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ noTools: string[]; capable: string[] }> {
  const noTools: string[] = [];
  const capable: string[] = [];
  await Promise.all(
    models.slice(0, 12).map(async (model) => {
      const info = await fetchJson(`${origin}/api/show`, fetchImpl, timeoutMs, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      if (!info || typeof info !== "object") return;
      const caps = (info as { capabilities?: unknown }).capabilities;
      if (Array.isArray(caps) && caps.every((c) => typeof c === "string")) {
        if (caps.includes("tools")) capable.push(model);
        else noTools.push(model);
      }
    })
  );
  return { noTools, capable };
}

async function probeOne(
  host: string,
  probe: LocalServerProbe,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<LocalServerInfo | null> {
  const origin = `http://${host}:${probe.port}`;
  const baseUrl = `${origin}${probe.basePath}`;
  let models: string[] = [];
  let isOllama = probe.id === "ollama";

  if (isOllama) {
    const tags = await fetchJson(`${origin}/api/tags`, fetchImpl, timeoutMs);
    if (tags) {
      models = extractModels(tags);
    } else {
      const v1 = await fetchJson(`${baseUrl}/models`, fetchImpl, timeoutMs);
      if (!v1) return null;
      models = extractModels(v1);
      isOllama = false;
    }
  } else {
    const v1 = await fetchJson(`${baseUrl}/models`, fetchImpl, timeoutMs);
    if (v1) {
      models = extractModels(v1);
    } else if (probe.id === "custom") {
      // Custom host:port may be an Ollama instance running on a non-default port
      const tags = await fetchJson(`${origin}/api/tags`, fetchImpl, timeoutMs);
      if (!tags) return null;
      models = extractModels(tags);
      isOllama = true;
    } else {
      return null;
    }
  }

  let explicitNoTools: string[] = [];
  let explicitCapable: string[] = [];
  if (isOllama && models.length > 0) {
    const r = await probeOllamaToolSupport(origin, models, fetchImpl, Math.min(timeoutMs, 600));
    explicitNoTools = r.noTools;
    explicitCapable = r.capable;
  }
  const capableSet = new Set(explicitCapable.map((m) => m.toLowerCase()));
  const noTools = models.filter((m) => !capableSet.has(m.toLowerCase()) && !modelSupportsTools(m, explicitNoTools));

  const label = host === "127.0.0.1" || host === "localhost" ? probe.name : `${probe.name} (${host})`;
  return {
    id: `${probe.id}-${host}-${probe.port}`,
    name: label,
    kind: probe.id,
    host,
    port: probe.port,
    baseUrl,
    models,
    noTools,
  };
}

/** Private /24 peers on the first active LAN IPv4 interface (for optional "Scan home network"). */
function lanCandidateHosts(): string[] {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list ?? []) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (!addr.netmask.startsWith("255.255.255.")) continue;
      const m = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(addr.address);
      if (!m || !isSafeLocalHost(addr.address)) continue;
      const prefix = m[1]!;
      const self = Number(m[2]);
      const hosts: string[] = [];
      for (let i = 1; i <= 254; i++) {
        if (i !== self) hosts.push(`${prefix}.${i}`);
      }
      return hosts;
    }
  }
  return [];
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++]!;
      results.push(await fn(cur));
    }
  });
  await Promise.all(workers);
  return results;
}

export interface DiscoverLocalOptions {
  store?: RaffiaStore;
  fetchImpl?: typeof fetch;
  /** Optional LAN host (`192.168.1.50` or `192.168.1.50:11434`) */
  host?: string;
  /** Scan /24 LAN neighbours on Ollama (:11434) & LM Studio (:1234) */
  scanLan?: boolean;
  timeoutMs?: number;
}

export async function discoverLocalServers(opts: DiscoverLocalOptions = {}): Promise<LocalServerInfo[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 850;
  const existingUrls = new Set(
    (opts.store?.listProviderRows() ?? []).map((r) => normalizeBaseUrl(r.base_url).toLowerCase())
  );

  const tasks: { host: string; probe: LocalServerProbe; timeout: number }[] = [];
  if (opts.host?.trim()) {
    const parsed = parseHostTarget(opts.host);
    if (!parsed) return [];
    const probes = parsed.port
      ? [
          LOCAL_SERVER_PROBES.find((p) => p.port === parsed.port) ?? {
            id: "custom",
            name: `Server lokal`,
            port: parsed.port,
            basePath: "/v1",
          },
        ]
      : LOCAL_SERVER_PROBES;
    for (const probe of probes) tasks.push({ host: parsed.host, probe, timeout: timeoutMs });
  } else {
    for (const probe of LOCAL_SERVER_PROBES) {
      tasks.push({ host: "127.0.0.1", probe, timeout: timeoutMs });
    }
    if (opts.scanLan) {
      const lanProbes = LOCAL_SERVER_PROBES.filter((p) => p.id === "ollama" || p.id === "lmstudio");
      for (const h of lanCandidateHosts()) {
        for (const probe of lanProbes) tasks.push({ host: h, probe, timeout: 420 });
      }
    }
  }

  const found = (await mapLimit(tasks, 32, (t) => probeOne(t.host, t.probe, fetchImpl, t.timeout))).filter(
    (x): x is LocalServerInfo => x !== null
  );

  const allNoTools: string[] = [];
  const allCapable: string[] = [];
  for (const srv of found) {
    allNoTools.push(...srv.noTools);
    for (const m of srv.models) if (!srv.noTools.includes(m)) allCapable.push(m);
    const norm = normalizeBaseUrl(srv.baseUrl).toLowerCase();
    // Also match 127.0.0.1 <-> localhost
    const alt = norm.includes("127.0.0.1") ? norm.replace("127.0.0.1", "localhost") : norm.replace("localhost", "127.0.0.1");
    if (existingUrls.has(norm) || existingUrls.has(alt)) srv.alreadyAdded = true;
  }
  if (opts.store) rememberNoTools(opts.store, allNoTools, allCapable);
  return found;
}
