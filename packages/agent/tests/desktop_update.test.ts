import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The agent reads (and then removes) the desktop key when update.ts loads
const KEY = vi.hoisted(() => {
  const k = "k".repeat(16) + "-test-desktop-key";
  process.env.RAFFIA_DESKTOP_KEY = k;
  return k;
});

import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import { desktopKeyMatches, pickInstaller, setUpdateConfig, setUpdateStore, updateInfo } from "../src/update.js";

async function listen(app: ReturnType<typeof createServer>) {
  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const ASSETS = [
  { name: "latest.yml", browser_download_url: "https://x/latest.yml" },
  { name: "latest-linux.yml", browser_download_url: "https://x/latest-linux.yml" },
  { name: "Raffia-Agent-Setup-0.1.50.exe", browser_download_url: "https://x/setup.exe" },
  { name: "Raffia-Agent-Setup-0.1.50.exe.blockmap", browser_download_url: "https://x/setup.exe.blockmap" },
  { name: "Raffia-Agent-0.1.50.AppImage", browser_download_url: "https://x/app.AppImage" },
  { name: "Raffia-Agent-0.1.50.deb", browser_download_url: "https://x/app.deb" },
];

describe("installer download per install type", () => {
  it("picks the asset that matches how Raffia was installed", () => {
    expect(pickInstaller(ASSETS, "nsis")?.name).toBe("Raffia-Agent-Setup-0.1.50.exe");
    expect(pickInstaller(ASSETS, "appimage")?.name).toBe("Raffia-Agent-0.1.50.AppImage");
    expect(pickInstaller(ASSETS, "deb")?.name).toBe("Raffia-Agent-0.1.50.deb");
    // Older releases only had the Windows installer
    expect(pickInstaller(ASSETS.slice(0, 4), "deb")?.name).toBe("Raffia-Agent-Setup-0.1.50.exe");
    expect(pickInstaller([{ name: "notes.txt" }], "nsis")).toBeUndefined();
  });
});

describe("desktop update feed", () => {
  let store: RaffiaStore;
  const prevTokens = { a: process.env.GITHUB_TOKEN, b: process.env.GH_TOKEN, c: process.env.RAFFIA_GITHUB_TOKEN };
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    delete process.env.RAFFIA_GITHUB_TOKEN;
    setUpdateStore(store);
  });
  afterEach(() => {
    if (prevTokens.a !== undefined) process.env.GITHUB_TOKEN = prevTokens.a;
    if (prevTokens.b !== undefined) process.env.GH_TOKEN = prevTokens.b;
    if (prevTokens.c !== undefined) process.env.RAFFIA_GITHUB_TOKEN = prevTokens.c;
    setUpdateStore(null);
    store.close();
  });

  it("the key is taken out of the environment (shells and tools never see it)", () => {
    expect(process.env.RAFFIA_DESKTOP_KEY).toBeUndefined();
    expect(desktopKeyMatches(KEY)).toBe(true);
    expect(desktopKeyMatches(KEY + "x")).toBe(false);
    expect(desktopKeyMatches("")).toBe(false);
    expect(desktopKeyMatches(undefined)).toBe(false);
  });

  it("auto-install defaults on and persists", () => {
    expect(updateInfo().autoInstall).toBe(true);
    setUpdateConfig({ autoInstall: false });
    setUpdateStore(store); // reload from SQLite
    expect(updateInfo().autoInstall).toBe(false);
  });

  it("serves repo + saved token only to the desktop shell", async () => {
    const app = createServer({ store, plugins: null, scheduler: null });
    const { base, close } = await listen(app);
    try {
      const patched = await fetch(`${base}/api/update`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoInstall: false, token: "github_pat_feed", repo: "whyuangga/raffia-agent" }),
      });
      expect(patched.status).toBe(200);
      const info = (await patched.json()) as { autoInstall: boolean; hasToken: boolean };
      expect(info).toMatchObject({ autoInstall: false, hasToken: true });
      // The public update info never carries the token itself
      expect(JSON.stringify(info)).not.toContain("github_pat_feed");

      const anon = await fetch(`${base}/api/desktop/update-feed`);
      expect(anon.status).toBe(404);
      const wrong = await fetch(`${base}/api/desktop/update-feed`, { headers: { "X-Raffia-Desktop-Key": "nope-nope-nope-nope" } });
      expect(wrong.status).toBe(404);

      const ok = await fetch(`${base}/api/desktop/update-feed`, { headers: { "X-Raffia-Desktop-Key": KEY } });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");
      expect(await ok.json()).toEqual({ repo: "whyuangga/raffia-agent", token: "github_pat_feed", autoInstall: false });
    } finally {
      close();
    }
  });
});
