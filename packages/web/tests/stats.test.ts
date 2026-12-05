/** The row under the chat box (components/SessionStats.tsx, format.ts formatTokens). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("session stats row", () => {
  it("formats token counts compactly", async () => {
    storage();
    const { formatTokens } = await import("../src/format");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1234)).toBe("1.2K");
    expect(formatTokens(12_400)).toBe("12K");
    expect(formatTokens(226_000)).toBe("226K");
    expect(formatTokens(999_700)).toBe("1M");
    expect(formatTokens(1_250_000)).toBe("1.3M");
  });

  it("shows turns, steps, speed, tokens and the cache share", async () => {
    storage();
    const { i18nReady, setLangPref } = await import("../src/i18n");
    const { default: SessionStats } = await import("../src/components/SessionStats");
    const usage = { input: 200_000, output: 26_000, cached: 136_000, cacheBase: 200_000, calls: 14, tps: 120 };
    setLangPref("en");
    await i18nReady();
    expect(text(renderToStaticMarkup(createElement(SessionStats, { turns: 3, steps: 11, usage })))).toBe(
      "3 messages · 11 steps · 120 tok/s 226K tokens · Cache hit 68%"
    );
    setLangPref("id");
    expect(text(renderToStaticMarkup(createElement(SessionStats, { turns: 1, steps: 0, usage })))).toBe(
      "1 pesan · 0 langkah · 120 tok/s 226K token · Cache 68%"
    );
  });

  it("hides what the session doesn't have: no cache info, estimates marked, empty session shows nothing", async () => {
    storage();
    const { i18nReady, setLangPref } = await import("../src/i18n");
    const { default: SessionStats, cacheHitPct } = await import("../src/components/SessionStats");
    setLangPref("en");
    await i18nReady();
    const html = renderToStaticMarkup(
      createElement(SessionStats, { turns: 2, steps: 1, usage: { input: 900, output: 100, cached: 0, cacheBase: 0, calls: 2, estimated: true } })
    );
    expect(text(html)).toBe("2 messages · 1 step ~1K tokens");
    expect(html).not.toContain("Cache");
    expect(renderToStaticMarkup(createElement(SessionStats, { turns: 0, steps: 0 }))).toBe("");
    expect(cacheHitPct(undefined)).toBeNull();
    expect(cacheHitPct({ input: 10, output: 0, cached: 0, cacheBase: 10, calls: 1 })).toBe(0);
  });
});
