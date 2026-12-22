/**
 * Several API keys of one provider, used on the SAME model (never a switch to another model).
 *
 * "order": the first key that is not resting; the next one only when a key hits its limit or is refused.
 * "round": the keys take turns call by call (spreading the use evenly), still skipping resting keys.
 * A key that hit its limit (429) rests for a minute (or the provider's Retry-After); a refused key (401/402/403)
 * rests for ten minutes. All in memory: a restart starts fresh.
 */
import type { ProviderKeyMode } from "@raffia/shared";

export interface PoolKey {
  id: string;
  label: string;
  key: string;
}

const LIMIT_REST_MS = 60_000;
const REFUSED_REST_MS = 10 * 60_000;
const MAX_REST_MS = 15 * 60_000;

const restingUntil = new Map<string, number>();
const turn = new Map<string, number>();

const slot = (pool: string, key: string) => `${pool}|${key}`;

/** The keys in the order to try them for one call. */
export function keyOrder(pool: string, keys: PoolKey[], mode: ProviderKeyMode | undefined, now = Date.now()): PoolKey[] {
  if (keys.length <= 1) return keys;
  let start = 0;
  if (mode === "round") {
    const n = turn.get(pool) ?? 0;
    turn.set(pool, n + 1);
    start = n % keys.length;
  }
  const rotated = [...keys.slice(start), ...keys.slice(0, start)];
  const ready = rotated.filter((k) => (restingUntil.get(slot(pool, k.key)) ?? 0) <= now);
  // Every key resting: the one that is free soonest first
  const resting = rotated
    .filter((k) => (restingUntil.get(slot(pool, k.key)) ?? 0) > now)
    .sort((a, b) => (restingUntil.get(slot(pool, a.key)) ?? 0) - (restingUntil.get(slot(pool, b.key)) ?? 0));
  return [...ready, ...resting];
}

/** HTTP status of an SDK / fetch error */
export function errorStatus(e: unknown): number | undefined {
  const s = (e as { status?: unknown })?.status;
  return typeof s === "number" ? s : undefined;
}

/** A failure another key of the same provider may not have: limit reached, key refused, no credit left */
export function keyProblem(e: unknown): boolean {
  const status = errorStatus(e);
  if (status === 429 || status === 401 || status === 402 || status === 403) return true;
  return /rate.?limit|quota|insufficient.?(balance|credit|funds)|invalid.?api.?key|incorrect api key/i.test(String((e as Error)?.message ?? ""));
}

function retryAfterMs(e: unknown): number | undefined {
  const headers = (e as { headers?: unknown })?.headers;
  let raw: unknown;
  if (headers && typeof (headers as Headers).get === "function") raw = (headers as Headers).get("retry-after");
  else if (headers && typeof headers === "object") raw = (headers as Record<string, unknown>)["retry-after"];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_REST_MS, n * 1000) : undefined;
}

/** The key failed with a key problem: it rests for a while. */
export function restKey(pool: string, key: string, e: unknown, now = Date.now()): void {
  const status = errorStatus(e);
  const ms = status === 429 || status === undefined ? retryAfterMs(e) ?? LIMIT_REST_MS : REFUSED_REST_MS;
  restingUntil.set(slot(pool, key), now + ms);
}

/** Tests */
export function resetKeyPool(): void {
  restingUntil.clear();
  turn.clear();
}
