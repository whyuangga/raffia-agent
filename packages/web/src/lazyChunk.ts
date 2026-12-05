/**
 * Parts of the UI that are loaded on demand (Settings, markdown, the English texts) live in their own files
 * with a content hash in the name. After Raffia updates, a page that stayed open still asks for the old names,
 * which no longer exist: then reload the page once (the new version comes with it) instead of breaking.
 */
const KEY = "raffia.chunkReload";
const GUARD_MS = 30_000;

/** Reload once for a missing chunk; false when that was just tried (the server is down, not an update). */
export function reloadForNewVersion(now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (now - last < GUARD_MS) return false;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** import() that reloads the page once when the file is gone; otherwise `fallback` (or the error). */
export function loadChunk<T>(load: () => Promise<T>, fallback?: () => T): () => Promise<T> {
  return () =>
    load().catch((e: unknown) => {
      if (reloadForNewVersion()) return new Promise<T>(() => {});
      if (fallback) return fallback();
      throw e;
    });
}
