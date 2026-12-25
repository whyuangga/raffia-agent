import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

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

describe("Kanvas polish UI", () => {
  it("keeps .kv-inspect and .kv-mood-bar free of left-edge flexbox center clipping", () => {
    const css = readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    const inspectBlock = /\.kv-inspect\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(inspectBlock).toContain("box-sizing: border-box");
    expect(inspectBlock).not.toContain("justify-content: center");

    const nameBlock = /^\.kv-inspect-name\s*\{([^}]*)\}/m.exec(css)?.[1] ?? "";
    expect(nameBlock).toContain("min-width: 72px");

    const placeBlock = /\.kv-inspect\.hint\.kv-place-hint\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(placeBlock).toContain("display: flex");

    const moodBlock = /\.kv-mood-bar\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(moodBlock).toContain("box-sizing: border-box");
  });

  it("renders KanvasMoodBar with website reference action in Indonesian and English", async () => {
    storage();
    const { setLangPref, i18nReady, t } = await import("../src/i18n");
    await i18nReady();
    const { KanvasMoodBar } = await import("../src/components/KanvasSheetLayer");

    const noop = () => {};
    const props = {
      name: "Inspirasi",
      busy: false,
      onPictures: noop,
      onUrl: async () => {},
      onColor: noop,
      onLabel: noop,
      onNote: noop,
      onRename: noop,
      onDelete: noop,
      onAsk: noop,
    };

    setLangPref("id");
    const idHtml = renderToStaticMarkup(createElement(KanvasMoodBar, props));
    expect(idHtml).toContain("Link web");
    expect(idHtml).toContain("Ambil referensi tampilan, warna, dan font dari link website");
    expect(t("Seluruh proyek")).toBe("Seluruh proyek");
    expect(t("Teks ini diisi kode/variabel — ubah lewat Minta AI.")).toContain("kode/variabel");

    setLangPref("en");
    const enHtml = renderToStaticMarkup(createElement(KanvasMoodBar, props));
    expect(enHtml).toContain("Web link");
    expect(enHtml).toContain("Fetch visual reference, colours, and fonts from a website link");
    expect(t("Seluruh proyek")).toBe("Whole project");
    expect(t("Teks ini diisi kode/variabel — ubah lewat Minta AI.")).toBe(
      "This text comes from code/variables — change it via Ask AI."
    );
  });
});
