import { DEFAULT_SHORTCUTS, type ShortcutActionId, type ShortcutMap } from "@raffia/shared";

const STORAGE_KEY = "raffia.shortcuts";
export const SHORTCUTS_CHANGED_EVENT = "raffia:shortcuts-changed";

export function loadShortcuts(): ShortcutMap {
  const out: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  if (typeof localStorage === "undefined") return out;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Partial<ShortcutMap>;
    if (parsed && typeof parsed === "object") {
      for (const k of Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionId[]) {
        if (typeof parsed[k] === "string") out[k] = parsed[k]!;
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export function saveShortcuts(next: ShortcutMap): void {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SHORTCUTS_CHANGED_EVENT));
  }
}

function normKey(key: string, code = ""): string {
  if (key === " " || code === "Space") return "Space";
  if (key === "Escape") return "Esc";
  if (key === "Control" || key === "Meta" || key === "Alt" || key === "Shift") return "";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function eventToCombo(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): string | null {
  const k = normKey(e.key, e.code);
  if (!k) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;
  parts.push(k);
  return parts.join("+");
}

export function matchShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: string
): boolean {
  if (!combo) return false;
  const got = eventToCombo(e);
  if (!got) return false;
  return got.toLowerCase() === combo.trim().toLowerCase();
}

/** True on `keyup` when any key or required modifier of `combo` has been released (#8 push-to-talk). */
export function shortcutReleased(
  e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: string
): boolean {
  const trimmed = combo.trim();
  if (!trimmed) return true;
  const parts = trimmed.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return true;
  const mainKey = parts[parts.length - 1]!.toLowerCase();
  const mods = new Set(parts.slice(0, -1).map((m) => m.toLowerCase()));
  const releasedKey = normKey(e.key, e.code).toLowerCase();
  if (releasedKey && releasedKey === mainKey) return true;
  if (mods.has("ctrl") && !(e.ctrlKey || e.metaKey)) return true;
  if (mods.has("alt") && !e.altKey) return true;
  if (mods.has("shift") && !e.shiftKey) return true;
  return false;
}
