import { randomUUID } from "node:crypto";
import { contextWindowsFromList, learnContextWindows } from "./context_windows.js";
import type {
  ProviderInfo,
  ProviderInput,
  ProviderKeyInfo,
  ProviderKeyInput,
  ProviderKeyMode,
  ProviderStatus,
  ProviderTestResult,
} from "@raffia/shared";
import { MAX_PROVIDER_KEYS, modelSupportsTools } from "@raffia/shared";
import { config } from "./config.js";
import type { ProviderRow, RaffiaStore } from "./db.js";
import { readKnownNoTools } from "./local_models.js";

/** Synthetic, read-only provider backed by LLM_API_KEY / LLM_BASE_URL in .env */
export const ENV_PROVIDER_ID = "env";

/** One API key of a provider (id "main" = the main key) */
export interface ApiKeyRef {
  id: string;
  label: string;
  key: string;
}

export interface ResolvedProvider {
  id: string;
  name: string;
  baseUrl: string;
  /** The first key (kept for callers that need a single key) */
  apiKey: string;
  /** Every key of the provider, main key first (one entry when there are no extra keys) */
  keys: ApiKeyRef[];
  keyMode: ProviderKeyMode;
}

/** The endpoint of a resolved provider for a model call (the keys rotate on the same model, see key_pool.ts) */
export function endpointOf(r: ResolvedProvider): { baseUrl: string; apiKey: string; keys?: ApiKeyRef[]; keyMode?: ProviderKeyMode; poolId?: string } {
  return { baseUrl: r.baseUrl, apiKey: r.apiKey, ...(r.keys.length > 1 ? { keys: r.keys, keyMode: r.keyMode, poolId: r.id } : {}) };
}

export const MAIN_KEY_ID = "main";

interface StoredKey {
  id: string;
  label: string;
  key: string;
}

function parseExtraKeys(json: string | null | undefined): StoredKey[] {
  try {
    const v = JSON.parse(json || "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((k): k is StoredKey => Boolean(k) && typeof k.id === "string" && typeof k.key === "string" && k.key.trim().length > 0)
      .map((k) => ({ id: k.id, label: typeof k.label === "string" ? k.label : "", key: k.key }));
  } catch {
    return [];
  }
}

const keyMode = (v: unknown): ProviderKeyMode => (v === "round" ? "round" : "order");
const cleanLabel = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 40) : "");

/** Main key + extra keys with their shown names ("Key 1", "Key 2", … when unnamed) */
export function providerKeys(r: Pick<ProviderRow, "api_key" | "extra_keys" | "key_label">): ApiKeyRef[] {
  const out: ApiKeyRef[] = [];
  if (r.api_key.trim()) out.push({ id: MAIN_KEY_ID, label: cleanLabel(r.key_label) || "Key 1", key: r.api_key.trim() });
  parseExtraKeys(r.extra_keys).forEach((k, i) => out.push({ id: k.id, label: k.label || `Key ${i + 2}`, key: k.key.trim() }));
  return out;
}

/** New extra-key list from a save: kept keys by id, new keys added, at most MAX_PROVIDER_KEYS - 1 */
function mergeExtraKeys(saved: StoredKey[], input: ProviderKeyInput[], mainKey = ""): StoredKey[] {
  const out: StoredKey[] = [];
  const main = mainKey.trim();
  for (const k of input) {
    if (!k || typeof k !== "object") continue;
    const key = typeof k.key === "string" ? k.key.trim() : "";
    const old = typeof k.id === "string" ? saved.find((s) => s.id === k.id) : undefined;
    if (!key && !old) continue;
    const chosen = key || old!.key;
    if ((main && chosen === main) || out.some((o) => o.key === chosen)) continue;
    out.push({ id: old?.id ?? randomUUID(), label: cleanLabel(k.label ?? old?.label), key: chosen });
    if (out.length >= MAX_PROVIDER_KEYS - 1) break;
  }
  return out;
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

function rowToInfo(r: ProviderRow, knownNoTools?: readonly string[]): ProviderInfo {
  const extra: ProviderKeyInfo[] = parseExtraKeys(r.extra_keys).map((k) => ({ id: k.id, label: k.label, hint: maskKey(k.key) }));
  const models = parseModels(r.models);
  const noTools = models.filter((m) => !modelSupportsTools(m, knownNoTools));
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    baseUrl: r.base_url,
    hasApiKey: Boolean(r.api_key),
    apiKeyHint: maskKey(r.api_key),
    apiKeyLabel: cleanLabel(r.key_label),
    extraKeys: extra,
    keyMode: keyMode(r.key_mode),
    models,
    ...(noTools.length ? { noTools } : {}),
    enabled: Boolean(r.enabled),
    readOnly: false,
    status: (r.status as ProviderStatus) || "unknown",
    statusMessage: r.status_message ?? undefined,
    checkedAt: r.checked_at ?? undefined,
  };
}

function envProviderInfo(): ProviderInfo | null {
  if (!config.llmApiKey && !process.env.LLM_BASE_URL) return null;
  const models = config.llmModel ? [config.llmModel] : [];
  const noTools = models.filter((m) => !modelSupportsTools(m));
  return {
    id: ENV_PROVIDER_ID,
    name: "Environment (.env)",
    kind: "env",
    baseUrl: config.llmBaseUrl,
    hasApiKey: Boolean(config.llmApiKey),
    apiKeyHint: maskKey(config.llmApiKey),
    models,
    ...(noTools.length ? { noTools } : {}),
    enabled: true,
    readOnly: true,
    status: config.llmApiKey ? "ok" : "unknown",
  };
}

export function listProviders(store: RaffiaStore): ProviderInfo[] {
  const env = envProviderInfo();
  const known = readKnownNoTools(store);
  const rows = store.listProviderRows().map((r) => rowToInfo(r, known));
  return env ? [env, ...rows] : rows;
}

export function getProviderInfo(store: RaffiaStore, id: string): ProviderInfo | undefined {
  if (id === ENV_PROVIDER_ID) return envProviderInfo() ?? undefined;
  const row = store.getProviderRow(id);
  return row ? rowToInfo(row, readKnownNoTools(store)) : undefined;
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
    extra_keys: JSON.stringify(Array.isArray(input.extraKeys) ? mergeExtraKeys([], input.extraKeys, input.apiKey ?? "") : []),
    key_mode: keyMode(input.keyMode),
    key_label: cleanLabel(input.apiKeyLabel),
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
  if (Array.isArray(input.extraKeys))
    patch.extra_keys = JSON.stringify(mergeExtraKeys(parseExtraKeys(existing.extra_keys), input.extraKeys, patch.api_key ?? existing.api_key));
  if (input.keyMode !== undefined) patch.key_mode = keyMode(input.keyMode);
  if (input.apiKeyLabel !== undefined) patch.key_label = cleanLabel(input.apiKeyLabel);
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
    const key = { id: MAIN_KEY_ID, label: "Key 1", key: config.llmApiKey };
    return { id: ENV_PROVIDER_ID, name: ".env", baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, keys: [key], keyMode: "order" };
  }
  const row = store.getProviderRow(id);
  if (!row) throw new Error("Provider tidak ditemukan. Pilih ulang model di composer.");
  if (!row.enabled) throw new Error(`Provider "${row.name}" sedang nonaktif. Aktifkan di Settings → Models.`);
  const keys = providerKeys(row);
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    apiKey: keys[0]?.key ?? "",
    keys: keys.length ? keys : [{ id: MAIN_KEY_ID, label: "Key 1", key: "" }],
    keyMode: keyMode(row.key_mode),
  };
}

/** The saved key with this id (main or extra) of a provider row; undefined when unknown */
export function providerKeyById(row: ProviderRow, keyId: string): string | undefined {
  return providerKeys(row).find((k) => k.id === keyId)?.key;
}

/** Adds one extra key (chat tool); returns the new key's shown name */
export function addProviderKey(store: RaffiaStore, id: string, key: string, label?: string): string {
  const row = store.getProviderRow(id);
  if (!row) throw new ProviderInputError("Provider tidak ditemukan");
  const k = key.trim();
  if (!k) throw new ProviderInputError("API key kosong.");
  // No main key yet: this one becomes the main key
  if (!row.api_key.trim()) {
    store.updateProviderRow(id, { api_key: k, key_label: cleanLabel(label), status: "unknown", status_message: null });
    return cleanLabel(label) || "Key 1";
  }
  const saved = parseExtraKeys(row.extra_keys);
  if (row.api_key.trim() === k || saved.some((s) => s.key.trim() === k)) throw new ProviderInputError("Key ini sudah tersimpan di provider tersebut.");
  if (saved.length >= MAX_PROVIDER_KEYS - 1) throw new ProviderInputError(`Paling banyak ${MAX_PROVIDER_KEYS} key per provider.`);
  const next = [...saved, { id: randomUUID(), label: cleanLabel(label), key: k }];
  store.updateProviderRow(id, { extra_keys: JSON.stringify(next) });
  return cleanLabel(label) || `Key ${next.length + 1}`;
}

/** Removes a key by id or shown name (the main key: the next key moves up). Returns the removed key's name. */
export function removeProviderKey(store: RaffiaStore, id: string, which: string): string | undefined {
  const row = store.getProviderRow(id);
  if (!row) throw new ProviderInputError("Provider tidak ditemukan");
  const want = which.trim().toLowerCase();
  const hit = providerKeys(row).find((k) => k.id.toLowerCase() === want || k.label.toLowerCase() === want);
  if (!hit) return undefined;
  const saved = parseExtraKeys(row.extra_keys);
  if (hit.id === MAIN_KEY_ID) {
    const [first, ...rest] = saved;
    store.updateProviderRow(id, { api_key: first?.key ?? "", key_label: first?.label ?? "", extra_keys: JSON.stringify(rest), status: "unknown", status_message: null });
  } else {
    store.updateProviderRow(id, { extra_keys: JSON.stringify(saved.filter((k) => k.id !== hit.id)) });
  }
  return hit.label;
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
      // The list often says how big each model's context window is (OpenRouter, vLLM, Gemini…): remembered
      learnContextWindows(contextWindowsFromList(j));
      models = cleanModels(
        list.map((m: unknown) =>
          typeof m === "string" ? m : (m as { id?: string; name?: string })?.id ?? (m as { name?: string })?.name
        )
      ).map((m) => m.replace(/^models\//, ""));
    } catch {
      /* endpoint answered but not with a model list — still reachable */
    }
    models.sort((a, b) => a.localeCompare(b));
    const noTools = models.filter((m) => !modelSupportsTools(m));
    return { ok: true, latencyMs, models, ...(noTools.length ? { noTools } : {}) };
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
