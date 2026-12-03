import { randomUUID } from "node:crypto";
import type {
  ProviderInfo,
  ProviderInput,
  ProviderStatus,
  ProviderTestResult,
} from "@raffia/shared";
import { config } from "./config.js";
import type { ProviderRow, RaffiaStore } from "./db.js";

/** Synthetic, read-only provider backed by LLM_API_KEY / LLM_BASE_URL in .env */
export const ENV_PROVIDER_ID = "env";

export interface ResolvedProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
}

export function maskKey(key: string): string {
  const k = key.trim();
  if (!k) return "";
  if (k.length <= 8) return "••••";
  const dash = k.indexOf("-");
  const prefix = dash > 0 && dash <= 6 ? k.slice(0, dash + 1) : k.slice(0, 3);
  return `${prefix}…${k.slice(-4)}`;
}

export function normalizeBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, "");
  // Users often paste the full chat endpoint — trim it back to the API root.
  url = url.replace(/\/chat\/completions$/, "").replace(/\/models$/, "");
  return url;
}

function validBaseUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function parseModels(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((m): m is string => typeof m === "string") : [];
  } catch {
    return [];
  }
}

function cleanModels(models: unknown): string[] {
  if (!Array.isArray(models)) return [];
  const out: string[] = [];
  for (const m of models) {
    if (typeof m !== "string") continue;
    const t = m.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, 500);
}

function rowToInfo(r: ProviderRow): ProviderInfo {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    baseUrl: r.base_url,
    hasApiKey: Boolean(r.api_key),
    apiKeyHint: maskKey(r.api_key),
    models: parseModels(r.models),
    enabled: Boolean(r.enabled),
    readOnly: false,
    status: (r.status as ProviderStatus) || "unknown",
    statusMessage: r.status_message ?? undefined,
    checkedAt: r.checked_at ?? undefined,
  };
}

function envProviderInfo(): ProviderInfo | null {
  if (!config.llmApiKey && !process.env.LLM_BASE_URL) return null;
  return {
    id: ENV_PROVIDER_ID,
    name: "Environment (.env)",
    kind: "env",
    baseUrl: config.llmBaseUrl,
    hasApiKey: Boolean(config.llmApiKey),
    apiKeyHint: maskKey(config.llmApiKey),
    models: config.llmModel ? [config.llmModel] : [],
    enabled: true,
    readOnly: true,
    status: config.llmApiKey ? "ok" : "unknown",
  };
}

export function listProviders(store: RaffiaStore): ProviderInfo[] {
  const env = envProviderInfo();
  const rows = store.listProviderRows().map(rowToInfo);
  return env ? [env, ...rows] : rows;
}

export function getProviderInfo(store: RaffiaStore, id: string): ProviderInfo | undefined {
  if (id === ENV_PROVIDER_ID) return envProviderInfo() ?? undefined;
  const row = store.getProviderRow(id);
  return row ? rowToInfo(row) : undefined;
}

export class ProviderInputError extends Error {}

export function createProvider(store: RaffiaStore, input: ProviderInput): ProviderInfo {
  const name = (input.name ?? "").trim();
  const baseUrl = normalizeBaseUrl(input.baseUrl ?? "");
  if (!name) throw new ProviderInputError("Nama provider wajib diisi.");
  if (!validBaseUrl(baseUrl)) throw new ProviderInputError("Base URL tidak valid (harus http:// atau https://).");
  const row = store.insertProviderRow({
    id: randomUUID(),
    name: name.slice(0, 80),
    kind: (input.kind ?? "custom").trim() || "custom",
    base_url: baseUrl,
    api_key: (input.apiKey ?? "").trim(),
    models: JSON.stringify(cleanModels(input.models)),
    enabled: input.enabled === false ? 0 : 1,
  });
  return rowToInfo(row);
}

export function updateProvider(store: RaffiaStore, id: string, input: ProviderInput): ProviderInfo | undefined {
  if (id === ENV_PROVIDER_ID) throw new ProviderInputError("Provider .env hanya bisa diubah lewat file .env.");
  const existing = store.getProviderRow(id);
  if (!existing) return undefined;
  const patch: Partial<ProviderRow> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new ProviderInputError("Nama provider wajib diisi.");
    patch.name = name.slice(0, 80);
  }
  if (input.baseUrl !== undefined) {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    if (!validBaseUrl(baseUrl)) throw new ProviderInputError("Base URL tidak valid (harus http:// atau https://).");
    if (baseUrl !== existing.base_url) {
      patch.base_url = baseUrl;
      patch.status = "unknown";
      patch.status_message = null;
    }
  }
  if (input.apiKey !== undefined) {
    patch.api_key = input.apiKey.trim();
    patch.status = "unknown";
    patch.status_message = null;
  }
  if (input.models !== undefined) patch.models = JSON.stringify(cleanModels(input.models));
  if (input.enabled !== undefined) patch.enabled = input.enabled ? 1 : 0;
  if (input.kind !== undefined) patch.kind = input.kind;
  const row = store.updateProviderRow(id, patch);
  return row ? rowToInfo(row) : undefined;
}

export function deleteProvider(store: RaffiaStore, id: string): void {
  if (id === ENV_PROVIDER_ID) throw new ProviderInputError("Provider .env tidak bisa dihapus dari UI.");
  store.deleteProviderRow(id);
}

/** Resolve the endpoint + secret used for a chat request. */
export function resolveProvider(store: RaffiaStore, providerId?: string): ResolvedProvider {
  const id = (providerId ?? "").trim();
  if (!id || id === ENV_PROVIDER_ID) {
    if (!config.llmApiKey) {
      throw new Error(
        "Belum ada provider. Tambahkan provider di Settings → Models, atau isi LLM_API_KEY di file .env."
      );
    }
    return { id: ENV_PROVIDER_ID, name: ".env", baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey };
  }
  const row = store.getProviderRow(id);
  if (!row) throw new Error("Provider tidak ditemukan. Pilih ulang model di composer.");
  if (!row.enabled) throw new Error(`Provider "${row.name}" sedang nonaktif. Aktifkan di Settings → Models.`);
  return { id: row.id, name: row.name, baseUrl: row.base_url, apiKey: row.api_key };
}

/** GET {baseUrl}/models — verifies reachability + key and lists model ids. */
export async function testProviderEndpoint(
  baseUrlRaw: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderTestResult> {
  const baseUrl = normalizeBaseUrl(baseUrlRaw);
  if (!validBaseUrl(baseUrl)) return { ok: false, models: [], error: "Base URL tidak valid." };
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12_000);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
      // Anthropic's OpenAI-compatible /models still expects these headers
      if (baseUrl.includes("anthropic.com")) {
        headers["x-api-key"] = apiKey.trim();
        headers["anthropic-version"] = "2023-06-01";
      }
    }
    const res = await fetchImpl(`${baseUrl}/models`, { headers, signal: ac.signal });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        detail = j?.error?.message ?? j?.error ?? j?.message ?? detail;
      } catch {
        /* not json */
      }
      const hint = res.status === 401 || res.status === 403 ? "API key ditolak" : `HTTP ${res.status}`;
      return { ok: false, latencyMs, models: [], error: `${hint}${detail ? ` — ${String(detail).slice(0, 160)}` : ""}` };
    }
    let models: string[] = [];
    try {
      const j = JSON.parse(text);
      const list = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
      models = cleanModels(
        list.map((m: unknown) =>
          typeof m === "string" ? m : (m as { id?: string; name?: string })?.id ?? (m as { name?: string })?.name
        )
      ).map((m) => m.replace(/^models\//, ""));
    } catch {
      /* endpoint answered but not with a model list — still reachable */
    }
    models.sort((a, b) => a.localeCompare(b));
    return { ok: true, latencyMs, models };
  } catch (e) {
    const err = e as Error;
    const msg = err.name === "AbortError" ? "Timeout (12 detik) — endpoint tidak menjawab." : err.message;
    return { ok: false, models: [], error: `Tidak bisa terhubung: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

export function recordProviderStatus(store: RaffiaStore, id: string, result: ProviderTestResult): void {
  if (id === ENV_PROVIDER_ID) return;
  store.updateProviderRow(id, {
    status: result.ok ? "ok" : "error",
    status_message: result.ok ? `${result.latencyMs ?? 0} ms · ${result.models.length} model` : result.error ?? null,
    checked_at: Date.now(),
  });
}
