/** Parts of the UI loaded on demand (src/lazyChunk.ts): an old open page after an update reloads once instead of breaking. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadChunk, reloadForNewVersion } from "../src/lazyChunk";

function env() {
  const store = new Map<string, string>();
  const reload = vi.fn();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal("window", { location: { reload } });
  return { reload, store };
}

afterEach(() => vi.unstubAllGlobals());

describe("on-demand UI parts", () => {
  it("reloads once for a missing file, not again within 30 s (server down ≠ update)", () => {
    const { reload } = env();
    expect(reloadForNewVersion(1_000_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForNewVersion(1_010_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForNewVersion(1_031_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("passes a loaded part through; a failed one reloads, or falls back / throws when a reload was just tried", async () => {
    const { reload, store } = env();
    await expect(loadChunk(() => Promise.resolve("ok"))()).resolves.toBe("ok");
    expect(reload).not.toHaveBeenCalled();

    // First failure: reload (the promise stays pending, the page goes away)
    let settled = false;
    void loadChunk(() => Promise.reject(new Error("404")))().finally(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    // Just reloaded: fallback, or the error itself
    store.set("raffia.chunkReload", String(Date.now()));
    await expect(loadChunk(() => Promise.reject(new Error("404")), () => "plain")()).resolves.toBe("plain");
    await expect(loadChunk(() => Promise.reject(new Error("404")))()).rejects.toThrow("404");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
