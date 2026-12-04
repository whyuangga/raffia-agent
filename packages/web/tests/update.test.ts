/** Update button in the top bar (components/UpdateButton.tsx). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopUpdateState, UpdateInfo } from "@raffia/shared";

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

const desk = (p: Partial<DesktopUpdateState>): DesktopUpdateState => ({
  stage: "idle",
  current: "0.1.60",
  version: null,
  percent: null,
  error: null,
  errorDetail: null,
  checkedAt: null,
  ...p,
});
const info = (p: Partial<UpdateInfo>): UpdateInfo =>
  ({ current: "0.1.60", latest: null, available: false, url: null, downloadUrl: null, notes: null, publishedAt: null, checkedAt: null, error: null, hasToken: false, autoCheck: true, ...p }) as UpdateInfo;

describe("update button", () => {
  it("knows what it stands for", async () => {
    storage();
    const { updateKind } = await import("../src/components/UpdateButton");
    expect(updateKind(null, null)).toBe("idle");
    expect(updateKind(desk({ stage: "ready", version: "0.1.70" }), null)).toBe("ready");
    expect(updateKind(desk({ stage: "downloading", version: "0.1.70", percent: 40 }), null)).toBe("downloading");
    // Browser / phone: the server says a new version is out
    expect(updateKind(null, info({ available: true, latest: "0.1.70" }))).toBe("available");
    // The desktop app installs it by itself: no plain download link
    expect(updateKind(desk({ stage: "latest" }), info({ available: true, latest: "0.1.70" }))).toBe("idle");
    // ...unless its in-app updates are off or broken
    expect(updateKind(desk({ stage: "unsupported" }), info({ available: true, latest: "0.1.70" }))).toBe("available");
  });

  it("shows a dot for a new version and a bar while downloading", async () => {
    storage();
    const { setLangPref } = await import("../src/i18n");
    const { default: UpdateButton } = await import("../src/components/UpdateButton");
    setLangPref("id");
    const render = (d: DesktopUpdateState | null, i: UpdateInfo | null) =>
      renderToStaticMarkup(createElement(UpdateButton, { desk: d, info: i, onInfo: () => {}, onToast: () => {} }));
    const ready = render(desk({ stage: "ready", version: "0.1.70" }), null);
    expect(ready).toContain("update-dot");
    expect(ready).toContain("Versi 0.1.70 siap");
    const dl = render(desk({ stage: "downloading", version: "0.1.70", percent: 40 }), null);
    expect(dl).toContain('style="width:40%"');
    expect(dl).not.toContain("update-dot");
    const idle = render(null, null);
    expect(idle).toContain("Periksa update");
    expect(idle).not.toContain("update-dot");
  });
});
