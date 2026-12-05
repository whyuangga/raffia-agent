import { isThinkingLevel, type ThinkingLevel } from "@raffia/shared";

/** Thinking level per model, on this device: { "<provider id>:<model>": level }; "auto" is not stored. */
const STORAGE_KEY = "raffia.thinking";
/** Old entries beyond this are dropped (models one no longer uses) */
const MAX_ENTRIES = 50;

/** The same model on two providers can take different levels, so the provider is part of the key. */
export const thinkingKey = (providerId: string, model: string) => `${providerId || "env"}:${model.trim()}`;

export function loadThinking(): Record<string, ThinkingLevel> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, ThinkingLevel> = {};
    for (const [k, v] of Object.entries(raw)) if (isThinkingLevel(v) && v !== "auto") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** Sets one model's level ("auto" removes it) and saves; the newest choice goes last, the oldest are dropped. */
export function withThinking(map: Record<string, ThinkingLevel>, key: string, level: ThinkingLevel): Record<string, ThinkingLevel> {
  const next = { ...map };
  delete next[key];
  if (level !== "auto") next[key] = level;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete next[k];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* private mode: kept in memory */
  }
  return next;
}
