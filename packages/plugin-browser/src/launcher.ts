/**
 * Find and start a desktop Chromium browser with remote debugging enabled.
 *
 * Chrome 136+ refuses --remote-debugging-port on the *default* profile, so Raffia
 * always uses a dedicated profile directory (same default as scripts/launch-chrome.*).
 * Log in to your sites once in that window; the session is kept for next time.
 */
import { spawn } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PROFILE_DIR = path.join(os.homedir(), ".raffia-chrome-profile");
/** Profile folder used before the app was renamed from Rune to Raffia Agent (keeps your logged-in sites). */
export const LEGACY_PROFILE_DIR = path.join(os.homedir(), ".rune-chrome-profile");

/** Move the old ~/.rune-chrome-profile to the new default once (only when the new one does not exist yet). */
export function migrateLegacyProfile(target = DEFAULT_PROFILE_DIR, legacy = LEGACY_PROFILE_DIR): boolean {
  if (target !== DEFAULT_PROFILE_DIR && legacy === LEGACY_PROFILE_DIR) return false;
  if (existsSync(target) || !existsSync(legacy)) return false;
  try {
    renameSync(legacy, target);
    return true;
  } catch {
    return false; // in use by a running browser → start with a fresh profile instead
  }
}

function candidates(): string[] {
  const env = process.env;
  if (process.platform === "darwin") {
    const apps = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium", "Google Chrome Canary"];
    return apps.flatMap((app) => [
      `/Applications/${app}.app/Contents/MacOS/${app}`,
      path.join(os.homedir(), `Applications/${app}.app/Contents/MacOS/${app}`),
    ]);
  }
  if (process.platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean) as string[];
    const rel = [
      "Google\\Chrome\\Application\\chrome.exe",
      "Microsoft\\Edge\\Application\\msedge.exe",
      "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "Chromium\\Application\\chrome.exe",
    ];
    return roots.flatMap((r) => rel.map((p) => path.join(r, p)));
  }
  const names = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "microsoft-edge-stable",
    "brave-browser",
    "brave",
  ];
  const dirs = (env.PATH ?? "/usr/bin:/usr/local/bin").split(path.delimiter);
  return [
    ...names.flatMap((n) => dirs.map((d) => path.join(d, n))),
    "/snap/bin/chromium",
    "/var/lib/flatpak/exports/bin/com.google.Chrome",
  ];
}

/** Absolute path of an installed Chromium-based browser, or null. */
export function findBrowser(preferred?: string): string | null {
  const list = [preferred, process.env.CHROME_BIN, ...candidates()].filter(Boolean) as string[];
  return list.find((p) => existsSync(p)) ?? null;
}

/** Port (and host) from a CDP URL like http://127.0.0.1:9222 */
export function cdpPort(cdpUrl: string): { host: string; port: number } {
  const u = new URL(cdpUrl);
  return { host: u.hostname, port: Number(u.port || (u.protocol === "https:" ? 443 : 80)) };
}

export function isLocalHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/** GET <cdpUrl>/json/version — resolves to the browser's "Browser" string, or null. */
export async function probeCdp(cdpUrl: string, timeoutMs = 1500): Promise<string | null> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(new URL("/json/version", cdpUrl), { signal: ac.signal });
    if (!res.ok) return null;
    const j = (await res.json()) as { Browser?: string };
    return j.Browser ?? "Chromium";
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export interface LaunchOptions {
  cdpUrl: string;
  browserPath?: string;
  userDataDir?: string;
  url?: string;
  /** How long to wait for the CDP endpoint to come up */
  timeoutMs?: number;
}

/** Start the browser detached (it keeps running after Raffia exits) and wait until CDP answers. */
export async function launchBrowser(opts: LaunchOptions): Promise<{ executable: string; version: string }> {
  const { host, port } = cdpPort(opts.cdpUrl);
  if (!isLocalHost(host)) {
    throw new Error(`Hanya bisa membuka browser di mesin ini; cdpUrl menunjuk ke ${host}.`);
  }
  const executable = findBrowser(opts.browserPath);
  if (!executable) {
    throw new Error(
      "Chrome/Edge/Brave/Chromium tidak ditemukan. Isi browserPath di konfigurasi plugin atau set CHROME_BIN."
    );
  }
  const profile = opts.userDataDir || DEFAULT_PROFILE_DIR;
  migrateLegacyProfile(profile);
  await mkdir(profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(opts.url ? [opts.url] : []),
  ];
  const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", () => undefined);
  child.unref();

  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    const version = await probeCdp(opts.cdpUrl, 1000);
    if (version) return { executable, version };
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(
    `Browser dijalankan (${path.basename(executable)}) tapi port ${port} tidak menjawab. ` +
      "Mungkin browser yang sama sudah terbuka tanpa remote debugging — tutup dulu, lalu coba lagi."
  );
}
