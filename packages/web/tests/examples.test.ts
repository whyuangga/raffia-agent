/** Example tasks under the Home composer (src/examples.ts, Home.tsx ExampleTasks). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

function storage(initial: [string, string][] = []) {
  const store = new Map<string, string>(initial);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("example tasks on Home", () => {
  it("are shown by default as cards with a bilingual title and prompt", async () => {
    storage();
    const { setLangPref } = await import("../src/i18n");
    const ex = await import("../src/examples");
    const { ExampleTasks } = await import("../src/components/Home");
    expect(ex.EXAMPLE_TASKS.length).toBeGreaterThanOrEqual(4);
    setLangPref("id");
    const html = renderToStaticMarkup(createElement(ExampleTasks, { onPick: () => {} }));
    expect(html.match(/class="home-example"/g)).toHaveLength(ex.EXAMPLE_TASKS.length);
    expect(html).toContain("Buat file Excel pengeluaran");
    expect(html).toContain("Coba contoh");
    setLangPref("en");
    expect(renderToStaticMarkup(createElement(ExampleTasks, { onPick: () => {} }))).toContain("Make an expenses spreadsheet");
  });

  it("step aside while the user types their own text, so a click never overwrites it", async () => {
    storage();
    const { setLangPref } = await import("../src/i18n");
    const { ExampleTasks } = await import("../src/components/Home");
    setLangPref("id");
    const render = (current: string) => renderToStaticMarkup(createElement(ExampleTasks, { onPick: () => {}, current }));
    expect(render("   ")).toContain("home-example");
    expect(render("tolong rapikan laporanku")).toBe("");
    // an example that was just picked can still be swapped for another one
    expect(render("Lihat isi folder kerja, lalu jelaskan singkat apa saja file di dalamnya dan gunanya.")).toContain("home-example");
  });

  it("can be hidden; the choice is remembered (and can be undone)", async () => {
    const store = storage();
    const ex = await import("../src/examples");
    const { ExampleTasks } = await import("../src/components/Home");
    ex.setExamplesHidden(true);
    expect(store.get("raffia.examples")).toBe("hidden");
    expect(renderToStaticMarkup(createElement(ExampleTasks, { onPick: () => {} }))).toBe("");
    vi.resetModules();
    const again = await import("../src/examples");
    expect(again.examplesHidden()).toBe(true);
    again.setExamplesHidden(false);
    expect(store.has("raffia.examples")).toBe(false);
  });
});
