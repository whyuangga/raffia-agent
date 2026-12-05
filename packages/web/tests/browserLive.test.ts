/** Browser plugin in the UI: "Selalu izinkan di <situs>" on the approval bar and the live picture in the right panel. */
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

const prompt = { id: "c1", tool: "browser", action: "click", args: { ref: 4 }, reason: "Izinkan agent klik di browser kamu?" };

describe("approval bar: Selalu izinkan di <situs>", () => {
  it("shows the site button only when the tool offers it, in both languages", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: ApprovalBar } = await import("../src/components/ApprovalBar");
    const bar = (p: Record<string, unknown>) =>
      renderToStaticMarkup(createElement(ApprovalBar, { prompt: p as never, autoApproved: null, streaming: true, onAnswer: () => {}, onCancelAuto: () => {} }));
    setLangPref("id");
    expect(bar(prompt)).not.toContain("approval-site");
    const html = bar({ ...prompt, remember: "chatgpt.com" });
    expect(html).toContain("Selalu izinkan di chatgpt.com");
    expect(html).toContain("Setujui semua");
    setLangPref("en");
    expect(bar({ ...prompt, remember: "chatgpt.com" })).toContain("Always allow on chatgpt.com");
  });
});

describe("Tonton langsung", () => {
  it("shows the page picture with its caption, and Stop only while the agent works", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    setLangPref("id");
    const { LiveBrowser } = await import("../src/components/RightPanel");
    const view = { data: "QUJD", mimeType: "image/jpeg", caption: "di chatgpt.com · klik “Kirim”", url: "https://chatgpt.com/", at: 1, conversationId: "s1" };
    const live = renderToStaticMarkup(createElement(LiveBrowser, { view, live: true, onStop: () => {} }));
    expect(live).toContain('src="data:image/jpeg;base64,QUJD"');
    expect(live).toContain("di chatgpt.com · klik “Kirim”");
    expect(live).toContain("Langsung · browser agent");
    expect(live).toContain("Hentikan");
    const done = renderToStaticMarkup(createElement(LiveBrowser, { view, live: false, onStop: () => {} }));
    expect(done).toContain("Terakhir di browser");
    expect(done).not.toContain("live-stop");
    setLangPref("en");
    expect(renderToStaticMarkup(createElement(LiveBrowser, { view, live: true }))).toContain("Live · agent&#x27;s browser");
  });
});
