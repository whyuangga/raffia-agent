/**
 * Find and start a desktop Chromium browser with remote debugging enabled.
 *
 * Chrome 136+ refuses --remote-debugging-port on the *default* profile, so Raffia
 * always uses a dedicated profile directory (same default as scripts/launch-chrome.*).
 * Log in to your sites once in that window; the session is kept for next time.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BROWSER_LABEL, findBrowser, kindOfExecutable, profileDirFor, type BrowserKind, type ConcreteBrowser } from "./browsers.js";

export { findBrowser } from "./browsers.js";

export const DEFAULT_PROFILE_DIR = path.join(os.homedir(), ".raffia-chrome-profile");

/**
 * Flags so pages keep working while the browser window is minimized or behind other windows
 * (no timer throttling, no renderer backgrounding).
 */
export const KEEP_ACTIVE_FLAGS = [
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
];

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
  /** Which browser to start (default auto) */
  browser?: BrowserKind;
  browserPath?: string;
  /** Profile folder; default Raffia's own folder for that browser */
  userDataDir?: string;
  /** Keep pages running while the window is minimized (default true) */
  keepActive?: boolean;
  url?: string;
  /** How long to wait for the CDP endpoint to come up */
  timeoutMs?: number;
}

/** Start the browser detached (it keeps running after Raffia exits) and wait until CDP answers. */
export async function launchBrowser(
  opts: LaunchOptions
): Promise<{ executable: string; version: string; kind: ConcreteBrowser; profile: string }> {
  const { host, port } = cdpPort(opts.cdpUrl);
  if (!isLocalHost(host)) {
    throw new Error(`Hanya bisa membuka browser di mesin ini; cdpUrl menunjuk ke ${host}.`);
  }
  const want = opts.browser ?? "auto";
  const executable = findBrowser(want, opts.browserPath);
  if (!executable) {
    throw new Error(
      want === "auto"
        ? "Chrome/Edge/Brave/Helium tidak ditemukan. Isi lokasi browser di Pengaturan → Plugins → Browser, atau set CHROME_BIN."
        : `${BROWSER_LABEL[want]} tidak ditemukan di komputer ini. Pasang dulu, isi lokasinya di Pengaturan → Plugins → Browser, atau pilih browser lain.`
    );
  }
  const kind = want === "auto" ? kindOfExecutable(executable) : want;
  const profile = opts.userDataDir || profileDirFor(kind);
  await mkdir(profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    ...(opts.keepActive === false ? [] : KEEP_ACTIVE_FLAGS),
    ...(opts.url ? [opts.url] : []),
  ];
  const child = spawn(executable, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", () => undefined);
  child.unref();

  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    const version = await probeCdp(opts.cdpUrl, 1000);
    if (version) return { executable, version, kind, profile };
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(
    `Browser dijalankan (${path.basename(executable)}) tapi port ${port} tidak menjawab. ` +
      "Mungkin browser yang sama sudah terbuka tanpa remote debugging — tutup dulu, lalu coba lagi."
  );
}
