/** Updates of the phone app (src/mobileUpdate.ts): own GitHub check, APK download + install. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  on: false,
  plugin: false,
  download: vi.fn(),
  install: vi.fn(),
  cancel: vi.fn(),
  progress: null as null | ((e: { percent: number }) => void),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => native.on,
    getPlatform: () => (native.on ? "android" : "web"),
    isPluginAvailable: (n: string) => native.plugin && n === "RaffiaUpdater",
  },
  registerPlugin: () => ({
    download: (o: unknown) => native.download(o),
    install: (o: unknown) => native.install(o),
    cancel: () => native.cancel(),
    addListener: async (_e: string, fn: (e: { percent: number }) => void) => {
      native.progress = fn;
      return { remove: async () => undefined };
    },
  }),
}));

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  native.on = false;
  native.plugin = false;
  native.download.mockReset();
  native.install.mockReset();
  native.cancel.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const release = {
  tag_name: "v0.1.144",
  html_url: "https://github.com/whyuangga/raffia-agent/releases/tag/v0.1.144",
  body: "Catatan",
  published_at: "2026-12-05T20:00:00Z",
  assets: [
    { name: "Raffia-Agent-Setup-0.1.144.exe", browser_download_url: "https://github.com/whyuangga/raffia-agent/releases/download/v0.1.144/Raffia-Agent-Setup-0.1.144.exe" },
    { name: "Raffia-Agent-0.1.144.apk", browser_download_url: "https://github.com/whyuangga/raffia-agent/releases/download/v0.1.144/Raffia-Agent-0.1.144.apk" },
  ],
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

async function load(version: string | null = "0.1.139") {
  const i18n = await import("../src/i18n");
  i18n.setLangPref("id");
  const m = await import("../src/mobileUpdate");
  m.setAppVersionForTests(version);
  return m;
}

describe("phone app update check", () => {
  it("compares versions and picks the APK of a release", async () => {
    const m = await load();
    expect(m.compareVersions("0.1.144", "0.1.139")).toBe(1);
    expect(m.compareVersions("v0.1.9", "0.1.10")).toBe(-1);
    expect(m.compareVersions("0.1.144", "0.1.144")).toBe(0);
    expect(m.pickApk(release.assets)?.name).toBe("Raffia-Agent-0.1.144.apk");
    expect(m.pickApk([{ name: "x.apk", browser_download_url: "http://evil/x.apk" }])).toBeUndefined();
  });

  it("asks GitHub itself, offers the APK (not the Windows installer) and remembers the answer", async () => {
    const m = await load();
    const f = vi.fn(async () => ok(release));
    const u = await m.checkMobileUpdate({ force: true, fetchImpl: f as unknown as typeof fetch });
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("https://api.github.com/repos/whyuangga/raffia-agent/releases/latest");
    expect(u).toMatchObject({ current: "0.1.139", latest: "0.1.144", available: true, error: null });
    expect(u.downloadUrl).toMatch(/Raffia-Agent-0\.1\.144\.apk$/);
    // Within 6 hours the saved answer is used
    const again = await m.checkMobileUpdate({ fetchImpl: f as unknown as typeof fetch });
    expect(f).toHaveBeenCalledTimes(1);
    expect(again.latest).toBe("0.1.144");
    expect(JSON.parse(store.get("raffia.mobileUpdate")!).latest).toBe("0.1.144");
  });

  it("is up to date on the latest version, and unknown in dev builds", async () => {
    let m = await load("0.1.144");
    expect((await m.checkMobileUpdate({ force: true, fetchImpl: (async () => ok(release)) as unknown as typeof fetch })).available).toBe(false);
    vi.resetModules();
    m = await load(null);
    expect((await m.checkMobileUpdate({ force: true, fetchImpl: (async () => ok(release)) as unknown as typeof fetch })).available).toBe(false);
  });

  it("explains failures in plain words instead of a JSON error", async () => {
    const m = await load();
    const offline = await m.checkMobileUpdate({
      force: true,
      fetchImpl: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    expect(offline.error).toBe("Tidak bisa terhubung ke GitHub. Periksa koneksi internet, lalu coba lagi.");
    const limited = await m.checkMobileUpdate({ force: true, fetchImpl: (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch });
    expect(limited.error).toBe("Batas permintaan GitHub tercapai; coba lagi nanti.");
    expect(limited.error).not.toMatch(/JSON|doctype/i);
  });

  it("honours the auto-check switch", async () => {
    const m = await load();
    const f = vi.fn(async () => ok(release));
    vi.stubGlobal("fetch", f);
    const off = await m.setMobileUpdateConfig({ autoCheck: false });
    expect(off.autoCheck).toBe(false);
    await m.mobileUpdateInfo();
    expect(f).not.toHaveBeenCalled();
    // "Check now" still works
    expect((await m.mobileUpdateInfo(true)).latest).toBe("0.1.144");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("the phone app's getUpdateInfo goes to GitHub, not to the PC server", async () => {
    native.on = true;
    await load();
    const f = vi.fn(async () => ok(release));
    vi.stubGlobal("fetch", f);
    const { getUpdateInfo } = await import("../src/api");
    const u = await getUpdateInfo(true);
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain("api.github.com");
    expect(u.downloadUrl).toMatch(/\.apk$/);
  });
});

describe("phone app download + install", () => {
  const info = { latest: "0.1.144", downloadUrl: release.assets[1].browser_download_url, url: release.html_url };

  it("downloads with progress, then opens Android's install screen", async () => {
    native.on = true;
    native.plugin = true;
    const m = await load();
    let finish: (v: { path: string }) => void = () => {};
    native.download.mockImplementation(() => new Promise((r) => (finish = r)));
    native.install.mockResolvedValue({ started: true });
    const run = m.downloadAndInstall(info);
    await vi.waitFor(() => expect(native.download).toHaveBeenCalled());
    expect(native.download.mock.calls[0][0]).toMatchObject({ url: info.downloadUrl, fileName: "Raffia-Agent-0.1.144.apk" });
    expect(m.mobileDownload()).toMatchObject({ stage: "downloading", version: "0.1.144" });
    native.progress?.({ percent: 42.4 });
    expect(m.mobileDownload().percent).toBe(42);
    // A second tap while downloading does not start another download
    expect(await m.downloadAndInstall(info)).toBe("busy");
    finish({ path: "/data/updates/Raffia-Agent-0.1.144.apk" });
    expect(await run).toBe("started");
    expect(native.install).toHaveBeenCalledWith({ path: "/data/updates/Raffia-Agent-0.1.144.apk" });
    expect(m.mobileDownload()).toMatchObject({ stage: "ready", percent: 100 });
    expect(m.installMessage("started", "0.1.144")).toBe("Tekan Pasang di layar Android untuk memasang versi 0.1.144.");
    // "Install" again later reuses the downloaded file
    expect(await m.downloadAndInstall(info)).toBe("started");
    expect(native.download).toHaveBeenCalledTimes(1);
  });

  it("asks for the 'install unknown apps' switch when it is off", async () => {
    native.on = true;
    native.plugin = true;
    const m = await load();
    native.download.mockResolvedValue({ path: "/x.apk" });
    native.install.mockResolvedValue({ started: false, needsPermission: true });
    expect(await m.downloadAndInstall(info)).toBe("permission");
    expect(m.installMessage("permission", "0.1.144")).toContain("Instal aplikasi tidak dikenal");
  });

  it("reports a failed download and can be cancelled", async () => {
    native.on = true;
    native.plugin = true;
    const m = await load();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    native.download.mockRejectedValue(new Error("Download failed (1001)"));
    expect(await m.downloadAndInstall(info)).toBe("error");
    expect(m.mobileDownload().stage).toBe("error");
    // Plain words, not the technical native message
    expect(m.installMessage("error", "0.1.144")).toBe("Gagal mengunduh update. Periksa koneksi internet, lalu coba lagi.");

    let fail: (e: Error) => void = () => {};
    native.download.mockImplementation(() => new Promise((_r, j) => (fail = j)));
    native.cancel.mockImplementation(async () => fail(new Error("Download cancelled")));
    const run = m.downloadAndInstall(info);
    await vi.waitFor(() => expect(m.mobileDownload().stage).toBe("downloading"));
    await m.cancelDownload();
    expect(await run).toBe("cancelled");
    expect(m.mobileDownload().stage).toBe("idle");
    expect(m.installMessage("cancelled", null)).toBeNull();
  });

  it("'Install updates automatically' is off by default, remembered, and only downloads in the background", async () => {
    native.on = true;
    native.plugin = true;
    const m = await load();
    vi.stubGlobal("fetch", vi.fn(async () => ok(release)));
    const first = await m.mobileUpdateInfo(true);
    expect(first.autoInstall).toBe(false);
    // Off: nothing is fetched by itself
    expect(m.autoDownloadUpdate(first)).toBeNull();
    const on = await m.setMobileUpdateConfig({ autoInstall: true });
    expect(on.autoInstall).toBe(true);
    expect(JSON.parse(store.get("raffia.mobileUpdate") ?? "{}").autoInstall).toBe(true);

    native.download.mockResolvedValue({ path: "/data/updates/Raffia-Agent-0.1.144.apk" });
    const run = m.autoDownloadUpdate(on);
    expect(run).not.toBeNull();
    // Never opens Android's install screen by itself: the banner offers Install
    expect(await run).toBe("downloaded");
    expect(native.install).not.toHaveBeenCalled();
    expect(m.mobileDownload()).toMatchObject({ stage: "ready", version: "0.1.144" });
    expect(m.installMessage("downloaded", "0.1.144")).toBeNull();
    // Once per version
    expect(m.autoDownloadUpdate(on)).toBeNull();
    expect(native.download).toHaveBeenCalledTimes(1);
    // The banner's Install uses the downloaded file
    native.install.mockResolvedValue({ started: true });
    expect(await m.installDownloaded()).toBe("started");
  });

  it("automatic download skips when there is nothing new, no APK, or a failed try", async () => {
    native.on = true;
    native.plugin = true;
    const m = await load("0.1.144");
    vi.stubGlobal("fetch", vi.fn(async () => ok(release)));
    await m.setMobileUpdateConfig({ autoInstall: true });
    const latest = await m.mobileUpdateInfo(true);
    expect(latest.available).toBe(false);
    expect(m.autoDownloadUpdate(latest)).toBeNull();
    m.setAppVersionForTests("0.1.139");
    const info2 = await m.mobileUpdateInfo(true);
    expect(m.autoDownloadUpdate({ ...info2, downloadUrl: null })).toBeNull();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    native.download.mockRejectedValue(new Error("Download failed (1001)"));
    expect(await m.autoDownloadUpdate(info2)).toBe("error");
    // Not retried in a loop (the hourly check would otherwise download again and again)
    expect(m.autoDownloadUpdate(info2)).toBeNull();
    expect(native.download).toHaveBeenCalledTimes(1);
  });

  it("the update button shows the phone download", async () => {
    const m = await load();
    const { updateKind, default: UpdateButton } = await import("../src/components/UpdateButton");
    const dl = (p: Partial<ReturnType<typeof m.mobileDownload>>) => ({ stage: "idle" as const, version: null, percent: 0, path: null, error: null, ...p });
    expect(updateKind(null, null, dl({ stage: "downloading", version: "0.1.144", percent: 30 }))).toBe("downloading");
    expect(updateKind(null, null, dl({ stage: "ready", version: "0.1.144" }))).toBe("ready");
    const html = renderToStaticMarkup(
      createElement(UpdateButton, { desk: null, phoneDl: dl({ stage: "downloading", version: "0.1.144", percent: 30 }), info: null, onInfo: () => {}, onToast: () => {} })
    );
    expect(html).toContain('style="width:30%"');
    expect(html).toContain("Mengunduh versi 0.1.144… 30%");
    const ready = renderToStaticMarkup(
      createElement(UpdateButton, { desk: null, phoneDl: dl({ stage: "ready", version: "0.1.144" }), info: null, onInfo: () => {}, onToast: () => {} })
    );
    expect(ready).toContain("Versi 0.1.144 sudah diunduh");
    expect(ready).toContain("update-dot");
  });
});
