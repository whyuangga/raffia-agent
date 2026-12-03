import { execFile } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import type { UpdateInfo } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";

/**
 * "New version available" for the desktop app: compares the installed version (RAFFIA_APP_VERSION, set by
 * the Electron shell) with the latest GitHub Release. The repo may be private, so the request can carry a
 * token: the one saved in Settings, else RAFFIA_GITHUB_TOKEN / GITHUB_TOKEN / GH_TOKEN, else `gh auth token`.
 * Without a token a private repo answers 404, which is reported as such (no crash, no nagging).
 *
 * The desktop shell installs updates itself (electron-updater, packages/desktop/src/updater.ts). It reads the
 * repo, the resolved token and the "install automatically" switch from `desktopFeed()` over an internal
 * route that only it can call (RAFFIA_DESKTOP_KEY, a random key per launch).
 */

const STORE_KEY = "update";
export const DEFAULT_REPO = "whyuangga/raffia-agent";
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

interface UpdateConfig {
  repo: string;
  token: string;
  autoCheck: boolean;
  autoInstall: boolean;
}

/** Key the desktop shell uses for the internal feed route; taken out of the environment so shells never see it. */
const DESKTOP_KEY = (process.env.RAFFIA_DESKTOP_KEY ?? "").trim();
delete process.env.RAFFIA_DESKTOP_KEY;

export function desktopKeyMatches(v: string | undefined): boolean {
  if (DESKTOP_KEY.length < 16 || typeof v !== "string") return false;
  const a = Buffer.from(v);
  const b = Buffer.from(DESKTOP_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface Cache {
  latest: string | null;
  url: string | null;
  downloadUrl: string | null;
  notes: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  error: string | null;
}

let store: RaffiaStore | null = null;
let cfg: UpdateConfig = { repo: DEFAULT_REPO, token: "", autoCheck: true, autoInstall: true };
let cache: Cache = { latest: null, url: null, downloadUrl: null, notes: null, publishedAt: null, checkedAt: null, error: null };
let inflight: Promise<UpdateInfo> | null = null;

export function setUpdateStore(s: RaffiaStore | null): void {
  store = s;
  cfg = { repo: (process.env.RAFFIA_UPDATE_REPO ?? "").trim() || DEFAULT_REPO, token: "", autoCheck: true, autoInstall: true };
  cache = { latest: null, url: null, downloadUrl: null, notes: null, publishedAt: null, checkedAt: null, error: null };
  try {
    const raw = JSON.parse(s?.getSetting(STORE_KEY) ?? "{}") as Partial<UpdateConfig & { cache: Cache }>;
    if (typeof raw.repo === "string" && validRepo(raw.repo)) cfg.repo = raw.repo;
    if (typeof raw.token === "string") cfg.token = raw.token;
    if (typeof raw.autoCheck === "boolean") cfg.autoCheck = raw.autoCheck;
    if (typeof raw.autoInstall === "boolean") cfg.autoInstall = raw.autoInstall;
    if (raw.cache && typeof raw.cache === "object") cache = { ...cache, ...raw.cache };
  } catch {
    /* ignore */
  }
}

function save(): void {
  store?.setSetting(STORE_KEY, JSON.stringify({ ...cfg, cache }));
}

const validRepo = (r: string) => /^[\w.-]+\/[\w.-]+$/.test(r);

export function setUpdateConfig(p: { repo?: string; token?: string | null; autoCheck?: boolean; autoInstall?: boolean }): void {
  if (p.repo !== undefined) {
    const r = p.repo.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (r && !validRepo(r)) throw new Error("Repo harus berformat pemilik/nama, mis. whyuangga/raffia-agent.");
    cfg.repo = r || DEFAULT_REPO;
  }
  if (p.token !== undefined) cfg.token = (p.token ?? "").trim();
  if (p.autoCheck !== undefined) cfg.autoCheck = p.autoCheck;
  if (p.autoInstall !== undefined) cfg.autoInstall = p.autoInstall;
  cache.checkedAt = null;
  save();
}

export function currentVersion(): string | null {
  const v = (process.env.RAFFIA_APP_VERSION ?? "").trim();
  return v || null;
}

/** -1 / 0 / 1 for dotted numeric versions ("v0.1.12" style; pre-release tags sort before the release). */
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

let ghTokenCache: { token: string; at: number } | null = null;
function ghCliToken(): Promise<string> {
  if (ghTokenCache && Date.now() - ghTokenCache.at < 30 * 60_000) return Promise.resolve(ghTokenCache.token);
  return new Promise((resolve) => {
    execFile("gh", ["auth", "token"], { timeout: 4000, windowsHide: true }, (err, stdout) => {
      const token = err ? "" : String(stdout).trim();
      ghTokenCache = { token, at: Date.now() };
      resolve(token);
    });
  });
}

async function resolveToken(): Promise<{ token: string; source: string }> {
  if (cfg.token) return { token: cfg.token, source: "settings" };
  for (const k of ["RAFFIA_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]) {
    const v = (process.env[k] ?? "").trim();
    if (v) return { token: v, source: k };
  }
  const gh = await ghCliToken();
  return gh ? { token: gh, source: "gh" } : { token: "", source: "" };
}

/** What the desktop shell needs to install updates itself (internal route only: it carries the token). */
export async function desktopFeed(): Promise<{ repo: string; token: string; autoInstall: boolean }> {
  const { token } = await resolveToken();
  return { repo: cfg.repo, token, autoInstall: cfg.autoInstall };
}

/** How the desktop app was installed (set by the shell): picks the matching installer download. */
type PackageType = "nsis" | "appimage" | "deb" | "";
function packageType(): PackageType {
  const v = (process.env.RAFFIA_PACKAGE_TYPE ?? "").trim().toLowerCase();
  if (v === "nsis" || v === "appimage" || v === "deb") return v;
  return process.platform === "win32" ? "nsis" : process.platform === "linux" ? "appimage" : "";
}

/** The installer asset for this install: .exe on Windows, .AppImage / .deb on Linux (matching how it was installed). */
export function pickInstaller(assets: { name?: string; browser_download_url?: string }[], type: PackageType = packageType()) {
  const ext = (re: RegExp) => assets.find((a) => re.test(a.name ?? ""));
  const want = type === "deb" ? /\.deb$/i : type === "appimage" ? /\.AppImage$/i : /\.exe$/i;
  return ext(want) ?? ext(/\.exe$/i) ?? ext(/\.(AppImage|deb|dmg)$/i);
}

export function updateInfo(): UpdateInfo {
  const current = currentVersion();
  // Desktop: refresh in the background when the cached answer is old
  if (current && cfg.autoCheck && !inflight && (!cache.checkedAt || Date.now() - cache.checkedAt > CHECK_EVERY_MS)) {
    void checkForUpdate().catch(() => undefined);
  }
  return {
    current,
    latest: cache.latest,
    available: Boolean(current && cache.latest && compareVersions(cache.latest, current) > 0),
    url: cache.url,
    downloadUrl: cache.downloadUrl,
    notes: cache.notes,
    publishedAt: cache.publishedAt,
    checkedAt: cache.checkedAt,
    error: cache.error,
    hasToken: Boolean(cfg.token),
    autoCheck: cfg.autoCheck,
    autoInstall: cfg.autoInstall,
    repo: cfg.repo,
  };
}

export function checkForUpdate(opts: { force?: boolean; fetchImpl?: typeof fetch } = {}): Promise<UpdateInfo> {
  if (inflight) return inflight;
  if (!opts.force && cache.checkedAt && Date.now() - cache.checkedAt < CHECK_EVERY_MS) return Promise.resolve(updateInfo());
  inflight = (async () => {
    const f = opts.fetchImpl ?? fetch;
    try {
      const { token } = await resolveToken();
      const res = await f(`https://api.github.com/repos/${cfg.repo}/releases/latest`, {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "raffia-agent",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) {
        throw new Error(
          token
            ? `Belum ada rilis di ${cfg.repo}, atau token tidak punya akses ke repo itu.`
            : `${cfg.repo} tidak ditemukan. Kalau repo-nya privat, isi GitHub token (read-only) atau login dengan gh auth login.`
        );
      }
      if (res.status === 401) throw new Error("GitHub token tidak valid atau kedaluwarsa.");
      if (res.status === 403 || res.status === 429) throw new Error("Batas permintaan GitHub tercapai; coba lagi nanti.");
      if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
      const r = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string | null;
        published_at?: string | null;
        assets?: { name?: string; browser_download_url?: string }[];
      };
      const assets = r.assets ?? [];
      const exe = pickInstaller(assets);
      cache = {
        latest: (r.tag_name ?? "").replace(/^v/i, "") || null,
        url: r.html_url ?? null,
        downloadUrl: exe?.browser_download_url ?? null,
        notes: (r.body ?? "").trim().slice(0, 2000) || null,
        publishedAt: r.published_at ?? null,
        checkedAt: Date.now(),
        error: null,
      };
    } catch (e) {
      const err = e as Error;
      cache = { ...cache, checkedAt: Date.now(), error: err?.name === "TimeoutError" ? "GitHub tidak menjawab (timeout)." : (err?.message ?? String(e)) };
    } finally {
      inflight = null;
    }
    save();
    return updateInfo();
  })();
  return inflight;
}
