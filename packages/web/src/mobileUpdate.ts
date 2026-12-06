import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { useEffect, useState } from "react";
import type { UpdateInfo } from "@raffia/shared";
import { t } from "./i18n";

/**
 * Updates of the Android app (the phone does not need the PC for this): the app asks GitHub Releases itself,
 * compares the release with its own version (baked in at build time) and offers the .apk of the release.
 * "Download & install" downloads the APK with Android's download manager (native RaffiaUpdater plugin,
 * MainActivity) and opens Android's "Install this update?" screen. Android never lets an app outside the
 * Play Store install silently, so the last tap is always the user's. Without the plugin (an old APK) the
 * download opens in the browser instead.
 */

export const UPDATE_REPO = "whyuangga/raffia-agent";
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const STORE_KEY = "raffia.mobileUpdate";

declare const __RAFFIA_APP_VERSION__: string;

let versionOverride: string | null = null;
/** Tests only: pretend to be this build. */
export function setAppVersionForTests(v: string | null): void {
  versionOverride = v;
}

/** Version of this build ("0.1.144"); null in dev builds (no RAFFIA_APP_VERSION). */
export function appVersion(): string | null {
  const v = (versionOverride ?? (typeof __RAFFIA_APP_VERSION__ === "string" ? __RAFFIA_APP_VERSION__ : "")).trim().replace(/^v/i, "");
  return /^\d+\.\d+/.test(v) ? v : null;
}

export function isPhoneApp(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

/** -1 / 0 / 1 for dotted numeric versions (same rules as the agent's update check). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [main, pre] = v.trim().replace(/^v/i, "").split("-", 2);
    return { nums: main.split(".").map((n) => parseInt(n, 10) || 0), pre: pre ?? "" };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

type Asset = { name?: string; browser_download_url?: string };

/** The Android app of a release. */
export function pickApk(assets: Asset[]): Asset | undefined {
  return assets.find((a) => /\.apk$/i.test(a.name ?? "") && /^https:\/\//.test(a.browser_download_url ?? ""));
}

interface Saved {
  autoCheck: boolean;
  /** Download a new version in the background; Android still asks before it installs (off by default) */
  autoInstall: boolean;
  latest: string | null;
  url: string | null;
  downloadUrl: string | null;
  notes: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  error: string | null;
}

const EMPTY: Saved = { autoCheck: true, autoInstall: false, latest: null, url: null, downloadUrl: null, notes: null, publishedAt: null, checkedAt: null, error: null };

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Partial<Saved>;
    return { ...EMPTY, ...raw, autoCheck: raw.autoCheck !== false, autoInstall: raw.autoInstall === true };
  } catch {
    return { ...EMPTY };
  }
}

function save(s: Saved): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* storage full / blocked: the check still works, it just is not remembered */
  }
}

function toInfo(s: Saved): UpdateInfo {
  const current = appVersion();
  return {
    current,
    latest: s.latest,
    available: Boolean(current && s.latest && compareVersions(s.latest, current) > 0),
    url: s.url,
    downloadUrl: s.downloadUrl,
    notes: s.notes,
    publishedAt: s.publishedAt,
    checkedAt: s.checkedAt,
    error: s.error,
    hasToken: false,
    autoCheck: s.autoCheck,
    autoInstall: s.autoInstall,
    repo: UPDATE_REPO,
  };
}

let inflight: Promise<UpdateInfo> | null = null;

/** Ask GitHub for the latest release (always when `force`, else only when the saved answer is older than 6 h). */
export function checkMobileUpdate(opts: { force?: boolean; fetchImpl?: typeof fetch } = {}): Promise<UpdateInfo> {
  if (inflight) return inflight;
  const saved = load();
  if (!opts.force && saved.checkedAt && Date.now() - saved.checkedAt < CHECK_EVERY_MS) return Promise.resolve(toInfo(saved));
  inflight = (async () => {
    const f = opts.fetchImpl ?? fetch;
    let next: Saved;
    try {
      const res = await f(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) throw new Error(t("Belum ada rilis di GitHub."));
      if (res.status === 403 || res.status === 429) throw new Error(t("Batas permintaan GitHub tercapai; coba lagi nanti."));
      if (!res.ok) throw new Error(t("GitHub menjawab HTTP {status}.", { status: res.status }));
      const r = (await res.json()) as { tag_name?: string; html_url?: string; body?: string | null; published_at?: string | null; assets?: Asset[] };
      next = {
        ...saved,
        latest: (r.tag_name ?? "").replace(/^v/i, "") || null,
        url: r.html_url ?? null,
        downloadUrl: pickApk(r.assets ?? [])?.browser_download_url ?? null,
        notes: (r.body ?? "").trim().slice(0, 2000) || null,
        publishedAt: r.published_at ?? null,
        checkedAt: Date.now(),
        error: null,
      };
    } catch (e) {
      const err = e as Error;
      const msg =
        err?.name === "TimeoutError" || err?.name === "AbortError"
          ? t("GitHub tidak menjawab. Periksa koneksi internet, lalu coba lagi.")
          : err instanceof TypeError
            ? t("Tidak bisa terhubung ke GitHub. Periksa koneksi internet, lalu coba lagi.")
            : err?.message || String(e);
      next = { ...saved, checkedAt: Date.now(), error: msg };
    } finally {
      inflight = null;
    }
    save(next);
    return toInfo(next);
  })();
  return inflight;
}

/** The saved answer; checks GitHub in the background-friendly way (at most every 6 h) when auto-check is on. */
export function mobileUpdateInfo(check = false): Promise<UpdateInfo> {
  const saved = load();
  if (check || saved.autoCheck) return checkMobileUpdate({ force: check });
  return Promise.resolve(toInfo(saved));
}

export function setMobileUpdateConfig(p: { autoCheck?: boolean; autoInstall?: boolean }): Promise<UpdateInfo> {
  const s = load();
  if (p.autoCheck !== undefined) s.autoCheck = p.autoCheck;
  if (p.autoInstall !== undefined) s.autoInstall = p.autoInstall;
  save(s);
  return Promise.resolve(toInfo(s));
}

// ---------- Download + install (native plugin) ----------

interface RaffiaUpdaterPlugin {
  /** Downloads the APK (Android download manager) and resolves once it is complete. */
  download(o: { url: string; fileName: string; title: string }): Promise<{ path: string }>;
  /** Opens Android's install screen for the downloaded APK. `needsPermission`: "install unknown apps" is off (its settings page was opened). */
  install(o: { path: string }): Promise<{ started: boolean; needsPermission?: boolean }>;
  cancel(): Promise<void>;
  addListener(event: "progress", fn: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

let updater: RaffiaUpdaterPlugin | null = null;
/** Registered on first use (only the phone app downloads updates). */
function Updater(): RaffiaUpdaterPlugin {
  updater ??= registerPlugin<RaffiaUpdaterPlugin>("RaffiaUpdater");
  return updater;
}

function hasUpdater(): boolean {
  return isPhoneApp() && Capacitor.isPluginAvailable("RaffiaUpdater");
}

export type MobileDownloadStage = "idle" | "downloading" | "ready" | "error";
export interface MobileDownload {
  stage: MobileDownloadStage;
  version: string | null;
  percent: number;
  /** Downloaded APK (stage "ready"): "Install" opens Android's install screen again */
  path: string | null;
  error: string | null;
}

let dl: MobileDownload = { stage: "idle", version: null, percent: 0, path: null, error: null };
const subs = new Set<(d: MobileDownload) => void>();
function setDl(p: Partial<MobileDownload>): void {
  dl = { ...dl, ...p };
  for (const fn of subs) fn(dl);
}

export function mobileDownload(): MobileDownload {
  return dl;
}

export function useMobileDownload(): MobileDownload {
  const [s, setS] = useState(dl);
  useEffect(() => {
    subs.add(setS);
    setS(dl);
    return () => {
      subs.delete(setS);
    };
  }, []);
  return s;
}

function openInBrowser(url: string): void {
  // A real link click: the phone app hands it to the system browser
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** "downloaded": a background download finished; the banner's Install button does the rest */
export type InstallResult = "started" | "permission" | "browser" | "busy" | "cancelled" | "error" | "downloaded";

/** Opens Android's install screen for the downloaded APK. */
export async function installDownloaded(): Promise<InstallResult> {
  if (!dl.path || !hasUpdater()) return "error";
  try {
    const r = await Updater().install({ path: dl.path });
    if (r.needsPermission) return "permission";
    return r.started ? "started" : "error";
  } catch (e) {
    // The native message is English and technical: keep it for the console, show plain words
    console.warn("RaffiaUpdater.install", e);
    setDl({ error: t("Android tidak bisa membuka layar pasang. Unduh ulang update-nya, lalu coba lagi.") });
    return "error";
  }
}

/**
 * "Download & install": the APK of `info` via the download manager, then Android's install screen.
 * `install: false` (automatic updates) stops after the download.
 */
export async function downloadAndInstall(info: Pick<UpdateInfo, "latest" | "downloadUrl" | "url">, opts: { install?: boolean } = {}): Promise<InstallResult> {
  const install = opts.install !== false;
  const url = info.downloadUrl;
  if (!url) {
    if (info.url) openInBrowser(info.url);
    return "browser";
  }
  if (!hasUpdater()) {
    openInBrowser(url);
    return "browser";
  }
  if (dl.stage === "downloading") return "busy";
  if (dl.stage === "ready" && dl.path && dl.version === info.latest) return install ? installDownloaded() : "downloaded";
  const version = info.latest ?? "";
  setDl({ stage: "downloading", version, percent: 0, path: null, error: null });
  let off: PluginListenerHandle | null = null;
  try {
    off = await Updater().addListener("progress", (e) => setDl({ percent: Math.max(0, Math.min(100, Math.round(e.percent))) }));
    const { path } = await Updater().download({
      url,
      fileName: `Raffia-Agent-${version || "update"}.apk`,
      title: t("Raffia Agent {version}", { version }),
    });
    setDl({ stage: "ready", percent: 100, path });
  } catch (e) {
    if (mobileDownload().stage !== "downloading") return "cancelled"; // stopped from the banner / Settings
    console.warn("RaffiaUpdater.download", e);
    setDl({ stage: "error", error: t("Gagal mengunduh update. Periksa koneksi internet, lalu coba lagi.") });
    return "error";
  } finally {
    void off?.remove();
  }
  return install ? installDownloaded() : "downloaded";
}

/** Versions already fetched automatically (a failed or cancelled one is not retried until the app restarts) */
const autoTried = new Set<string>();

/**
 * "Install updates automatically" on the phone: downloads a new version in the background once. It never opens
 * Android's install screen by itself; the banner offers Install (Android always asks the user anyway).
 * Returns null when there is nothing to do.
 */
export function autoDownloadUpdate(info: UpdateInfo): Promise<InstallResult> | null {
  if (!info.autoInstall || !info.available || !info.latest || !info.downloadUrl || !hasUpdater()) return null;
  if (dl.stage !== "idle" || autoTried.has(info.latest)) return null;
  autoTried.add(info.latest);
  return downloadAndInstall(info, { install: false });
}

/** Stops a running download (the banner's X / Settings). */
export async function cancelDownload(): Promise<void> {
  if (dl.stage !== "downloading") return;
  setDl({ stage: "idle", percent: 0, path: null, error: null });
  try {
    await Updater().cancel();
  } catch {
    /* already done */
  }
}

/** Toast text for a download/install result (null: nothing to say). */
export function installMessage(r: InstallResult, version: string | null): string | null {
  switch (r) {
    case "started":
      return t("Tekan Pasang di layar Android untuk memasang versi {version}.", { version: version ?? "" });
    case "permission":
      return t("Izinkan Raffia memasang aplikasi (Instal aplikasi tidak dikenal), lalu kembali dan tekan Pasang.");
    case "browser":
      return t("Unduhan dibuka di browser. Setelah selesai, buka file APK-nya untuk memasang.");
    case "busy":
      return t("Update sedang diunduh…");
    case "cancelled":
    case "downloaded":
      return null;
    case "error":
      return dl.error ?? t("Gagal memasang update");
  }
}
