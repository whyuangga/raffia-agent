/**
 * In-app updates (electron-updater) for the installed desktop app.
 *
 * - Windows (NSIS installer) and Linux AppImage: a new version downloads in the background; when it is ready
 *   the window shows "New version ready — Restart now / Later". Later = it installs when Raffia quits.
 * - "Restart now" while an agent is working (a chat, a phone or editor session, tests, a scheduled task) does not
 *   cut it off: Raffia waits until every agent is done, then restarts by itself. The wait can be cancelled.
 * - A .deb install would need root to update, a dev build has nothing to update: both report "unsupported"
 *   and the window keeps the plain "new version available · Download" notice from the server.
 * - The release feed is GitHub Releases. The repo may be private, so the token saved in Settings (or the
 *   environment / `gh auth token`, resolved by the agent) goes with every request; switching "install
 *   automatically" off in Settings stops checking and downloading.
 *
 * Electron and electron-updater are injected so the logic is testable without them.
 */
import type { DesktopUpdateError, DesktopUpdateState, DesktopUpdateUnsupported } from "@raffia/shared" with { "resolution-mode": "import" };

/** The part of electron-updater's AppUpdater this module uses. */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  logger: unknown;
  setFeedURL(options: Record<string, unknown>): void;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface UpdateFeed {
  repo: string;
  /** "" = public repo */
  token: string;
  /** Settings → General → Updates → "Install updates automatically" */
  autoInstall: boolean;
}

export interface DesktopUpdaterOptions {
  current: string;
  /** null when in-app updates can't work here (see `detectSupport`) */
  unsupported: DesktopUpdateUnsupported | null;
  /** Loads electron-updater (only called when supported) */
  load: () => UpdaterLike;
  /** Feed settings from the running agent; null while the server is down */
  feed: () => Promise<UpdateFeed | null>;
  onState: (s: DesktopUpdateState) => void;
  /** Is an agent working right now? null / an error = unknown (server down) and counts as not working */
  busy?: () => Promise<boolean | null>;
  /** Runs (and is awaited) before quitAndInstall: stop the server so no process holds the app's files */
  beforeInstall?: () => void | Promise<void>;
  /**
   * Linux AppImage: start the new file once this instance has exited (app.relaunch). Starting it right away
   * (electron-updater's isForceRunAfter) races the single-instance lock: the new copy would see the old one
   * still running, hand over and quit, leaving no Raffia at all.
   */
  relaunch?: (execPath: string | undefined) => void;
  /** Linux AppImage: the update was saved under a new file name (it carries the version); the old file is gone */
  onAppImageRenamed?: (file: string) => void;
  log?: (line: string) => void;
  now?: () => number;
}

export const FIRST_CHECK_MS = 45_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** While waiting for the agent: how often to ask, and how many quiet answers in a row before installing (a queued
 *  message is sent right after a turn ends, so one quiet moment is not enough) */
export const WAIT_POLL_MS = 3_000;
export const WAIT_IDLE_POLLS = 2;

/** Can this install update itself? */
export function detectSupport(o: {
  packaged: boolean;
  platform: NodeJS.Platform;
  /** $APPIMAGE: set by the AppImage runtime to the .AppImage file */
  appImage?: string;
}): DesktopUpdateUnsupported | null {
  if (!o.packaged) return "dev";
  if (o.platform === "win32") return null;
  // Linux: the AppImage replaces its own file; a .deb lives in /opt and needs root
  if (o.platform === "linux") return o.appImage ? null : "deb";
  return "platform";
}

/** How this copy was installed (passed to the agent so its download link matches). */
export function packageTypeOf(platform: NodeJS.Platform, appImage?: string): "nsis" | "appimage" | "deb" | "" {
  if (platform === "win32") return "nsis";
  if (platform === "linux") return appImage ? "appimage" : "deb";
  return "";
}

/** "owner/name" → feed options. A token selects electron-updater's private-repo provider (GitHub API + token). */
export function feedOptions(feed: UpdateFeed): Record<string, unknown> {
  const [owner, repo] = feed.repo.split("/");
  // private:false on purpose: with private:true electron-updater prefers GH_TOKEN/GITHUB_TOKEN from the
  // environment over this token; the agent already resolved the right one (Settings → env → gh).
  return feed.token ? { provider: "github", owner, repo, private: false, token: feed.token } : { provider: "github", owner, repo };
}

export function classifyError(e: unknown): { code: DesktopUpdateError; detail: string } {
  const detail = String((e as Error)?.message ?? e ?? "").slice(0, 400);
  const m = detail.toLowerCase();
  // GitHub answers 403 when the hourly limit is used up: not a token problem
  if (/rate limit/.test(m)) return { code: "other", detail };
  if (/\b(401|403)\b|bad credentials|unauthori[sz]ed|forbidden|requires authentication/.test(m)) return { code: "auth", detail };
  if (/\b404\b|not found|no published versions|cannot find latest|unable to find latest/.test(m)) return { code: "not-found", detail };
  if (/enotfound|econnrefused|econnreset|etimedout|eai_again|network|socket|timeout|err_internet|err_name_not_resolved/.test(m)) {
    return { code: "network", detail };
  }
  return { code: "other", detail };
}

export class DesktopUpdater {
  private state: DesktopUpdateState;
  private updater: UpdaterLike | null = null;
  private feedKey = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private checking: Promise<void> | null = null;
  private installing = false;
  /** Bumped by every start / cancel of a wait, so an answer that comes back late is ignored */
  private waitGen = 0;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** AppImage only: the file the update was written to (when its name changed) */
  private renamedTo: string | undefined;
  private readonly now: () => number;

  constructor(private readonly o: DesktopUpdaterOptions) {
    this.now = o.now ?? Date.now;
    this.state = {
      stage: o.unsupported ? "unsupported" : "idle",
      ...(o.unsupported ? { unsupported: o.unsupported } : {}),
      current: o.current,
      version: null,
      percent: null,
      error: null,
      errorDetail: null,
      checkedAt: null,
    };
  }

  get(): DesktopUpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<DesktopUpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.o.onState(this.get());
  }

  private log(line: string): void {
    this.o.log?.(`[update] ${line}`);
  }

  private ensureUpdater(): UpdaterLike {
    if (this.updater) return this.updater;
    const u = this.o.load();
    u.autoDownload = true;
    u.autoInstallOnAppQuit = true;
    u.allowPrerelease = false;
    u.allowDowngrade = false;
    u.logger = {
      info: (m: unknown) => this.log(String(m)),
      warn: (m: unknown) => this.log(`warn ${String(m)}`),
      error: (m: unknown) => this.log(`error ${String(m)}`),
      debug: () => undefined,
    };
    u.on("checking-for-update", () => {
      if (this.state.stage !== "ready" && this.state.stage !== "downloading") this.set({ stage: "checking", error: null, errorDetail: null });
    });
    u.on("update-available", (info: { version?: string }) => {
      this.set({ stage: "downloading", version: info?.version ?? null, percent: 0, error: null, errorDetail: null });
    });
    u.on("update-not-available", () => {
      if (this.state.stage !== "ready") this.set({ stage: "latest", version: null, percent: null, checkedAt: this.now() });
    });
    u.on("download-progress", (p: { percent?: number }) => {
      if (this.state.stage === "ready") return;
      const percent = Math.max(0, Math.min(100, Math.round(p?.percent ?? 0)));
      if (percent !== this.state.percent || this.state.stage !== "downloading") this.set({ stage: "downloading", percent });
    });
    u.on("update-downloaded", (info: { version?: string }) => {
      this.log(`ready ${info?.version ?? "?"}`);
      this.set({ stage: "ready", version: info?.version ?? this.state.version, percent: 100, checkedAt: this.now(), error: null, errorDetail: null });
    });
    u.on("appimage-filename-updated", (file: unknown) => {
      if (typeof file !== "string" || !file) return;
      this.renamedTo = file;
      this.log(`appimage renamed → ${file}`);
      this.o.onAppImageRenamed?.(file);
    });
    u.on("error", (e: unknown) => {
      // A downloaded update stays installable even if a later check fails
      if (this.state.stage === "ready") return;
      const { code, detail } = classifyError(e);
      this.log(`error (${code}) ${detail}`);
      this.set({ stage: "error", error: code, errorDetail: detail, percent: null, checkedAt: this.now() });
    });
    this.updater = u;
    return u;
  }

  /** Read the settings again (feed / on-off); returns false when updates are off or the server is down. */
  private async applyFeed(): Promise<boolean> {
    const feed = await this.o.feed().catch(() => null);
    if (!feed) return false;
    if (!feed.autoInstall) {
      if (this.updater) this.updater.autoInstallOnAppQuit = false;
      // A version already downloaded stays offered: switching off stops future checks only
      if (this.state.stage !== "ready") this.set({ stage: "off", percent: null, error: null, errorDetail: null });
      return false;
    }
    const u = this.ensureUpdater();
    u.autoInstallOnAppQuit = true;
    const key = `${feed.repo}\n${feed.token}`;
    if (key !== this.feedKey) {
      u.setFeedURL(feedOptions(feed));
      this.feedKey = key;
    }
    if (this.state.stage === "off") this.set({ stage: "idle" });
    return true;
  }

  /** Check now (also downloads when a new version is found). */
  check(): Promise<void> {
    if (this.o.unsupported) return Promise.resolve();
    if (this.checking) return this.checking;
    this.checking = (async () => {
      try {
        if (this.state.stage === "ready" || this.state.stage === "downloading") {
          await this.applyFeed();
          return;
        }
        if (!(await this.applyFeed())) return;
        this.set({ stage: "checking", error: null, errorDetail: null });
        await this.updater!.checkForUpdates();
      } catch (e) {
        if (this.state.stage !== "ready") {
          const { code, detail } = classifyError(e);
          this.set({ stage: "error", error: code, errorDetail: detail, percent: null, checkedAt: this.now() });
        }
      } finally {
        this.checking = null;
      }
    })();
    return this.checking;
  }

  /** Settings changed (on/off, token, repo): apply them, and check when switched (back) on. */
  async refresh(): Promise<void> {
    if (this.o.unsupported) return;
    const wasOff = this.state.stage === "off" || this.state.stage === "error" || this.state.stage === "idle";
    const on = await this.applyFeed();
    if (on && wasOff) await this.check();
  }

  start(firstMs = FIRST_CHECK_MS, everyMs = CHECK_EVERY_MS): void {
    if (this.o.unsupported || this.timer) return;
    this.first = setTimeout(() => void this.check(), firstMs);
    this.timer = setInterval(() => void this.check(), everyMs);
    this.first.unref?.();
    this.timer.unref?.();
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = null;
    this.timer = null;
  }

  private async agentBusy(): Promise<boolean> {
    try {
      return (await this.o.busy?.()) === true;
    } catch {
      return false;
    }
  }

  /**
   * "Restart now": install the downloaded version and start it again. While an agent is working it waits (state
   * `waiting`) and installs once the agent is done. true = installing or waiting.
   */
  async restart(): Promise<boolean> {
    if (this.state.stage !== "ready" || !this.updater || this.installing) return false;
    if (this.state.waiting) return true;
    const gen = ++this.waitGen;
    const busy = await this.agentBusy();
    // A second click meanwhile took over (it waits or installs): nothing more to do here
    if (gen !== this.waitGen || this.installing) return true;
    if (!busy) return this.install();
    this.log("an agent is working: waiting before installing");
    this.set({ waiting: true });
    this.pollWait(gen, 0);
    return true;
  }

  private pollWait(gen: number, quiet: number): void {
    this.waitTimer = setTimeout(async () => {
      if (gen !== this.waitGen) return;
      const busy = await this.agentBusy();
      if (gen !== this.waitGen) return;
      const n = busy ? 0 : quiet + 1;
      if (n < WAIT_IDLE_POLLS) {
        this.pollWait(gen, n);
        return;
      }
      this.waitTimer = null;
      this.log("the agent is done: installing");
      await this.install();
    }, WAIT_POLL_MS);
  }

  /** Stop waiting for the agent (the update stays ready: "Restart now" again, or it installs on quit). */
  cancelWait(): boolean {
    if (!this.state.waiting) return false;
    this.waitGen++;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.log("waiting cancelled");
    this.set({ waiting: false });
    return true;
  }

  private async install(): Promise<boolean> {
    if (this.state.stage !== "ready" || !this.updater || this.installing) return false;
    this.installing = true;
    this.waitGen++;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.set({ waiting: false, installing: true });
    this.log(`install ${this.state.version ?? "?"}`);
    this.stop();
    try {
      await this.o.beforeInstall?.();
    } catch (e) {
      this.log(`beforeInstall failed: ${String((e as Error)?.message ?? e)}`);
    }
    if (this.o.relaunch) {
      // AppImage: replace the file without starting it, then relaunch after this instance is gone
      this.renamedTo = undefined;
      this.updater.quitAndInstall(true, false);
      this.o.relaunch(this.renamedTo);
    } else {
      // Windows: silent install keeps the folder chosen at the first install; the installer starts the new
      // version once this one has exited.
      this.updater.quitAndInstall(true, true);
    }
    return true;
  }
}
