import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { DesktopUpdateState } from "@raffia/shared";
import { classifyError, DesktopUpdater, detectSupport, feedOptions, packageTypeOf, WAIT_POLL_MS, type UpdateFeed, type UpdaterLike } from "../src/updater";
import { desktopExecQuote, linuxAutostartEntry, linuxAutostartFile } from "../src/config";

/** Stand-in for electron-updater's autoUpdater: records calls, events are emitted by the test. */
class FakeUpdater extends EventEmitter implements UpdaterLike {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = true;
  allowDowngrade = true;
  logger: unknown = null;
  feeds: Record<string, unknown>[] = [];
  checks = 0;
  installs: [boolean | undefined, boolean | undefined][] = [];
  /** What checkForUpdates does: emit events, or throw */
  onCheck: (u: FakeUpdater) => void = (u) => {
    u.emit("checking-for-update");
    u.emit("update-not-available", { version: "0.1.40" });
  };
  setFeedURL(o: Record<string, unknown>) {
    this.feeds.push(o);
  }
  async checkForUpdates() {
    this.checks++;
    this.onCheck(this);
    return null;
  }
  quitAndInstall(a?: boolean, b?: boolean) {
    this.installs.push([a, b]);
  }
}

function setup(o: { feed?: UpdateFeed | null; unsupported?: DesktopUpdaterOptionsUnsupported; busy?: () => Promise<boolean | null> } = {}) {
  const fake = new FakeUpdater();
  let feed: UpdateFeed | null = o.feed === undefined ? { repo: "whyuangga/raffia-agent", token: "", autoInstall: true } : o.feed;
  const states: DesktopUpdateState[] = [];
  const order: string[] = [];
  const load = vi.fn(() => fake);
  const u = new DesktopUpdater({
    current: "0.1.40",
    unsupported: o.unsupported ?? null,
    load,
    feed: async () => feed,
    onState: (s) => states.push(s),
    ...(o.busy ? { busy: o.busy } : {}),
    beforeInstall: async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push("beforeInstall");
    },
    now: () => 1_000,
  });
  const origInstall = fake.quitAndInstall.bind(fake);
  fake.quitAndInstall = (a, b) => {
    order.push("quitAndInstall");
    origInstall(a, b);
  };
  return { u, fake, states, order, load, setFeed: (f: UpdateFeed | null) => (feed = f) };
}
type DesktopUpdaterOptionsUnsupported = "dev" | "deb" | "platform";

describe("updater: support + feed", () => {
  it("only installed Windows and AppImage builds update themselves", () => {
    expect(detectSupport({ packaged: false, platform: "win32" })).toBe("dev");
    expect(detectSupport({ packaged: true, platform: "win32" })).toBeNull();
    expect(detectSupport({ packaged: true, platform: "linux", appImage: "/home/a/Raffia-Agent-0.1.40.AppImage" })).toBeNull();
    expect(detectSupport({ packaged: true, platform: "linux" })).toBe("deb");
    expect(detectSupport({ packaged: true, platform: "darwin" })).toBe("platform");
    expect(packageTypeOf("win32")).toBe("nsis");
    expect(packageTypeOf("linux", "/x.AppImage")).toBe("appimage");
    expect(packageTypeOf("linux")).toBe("deb");
    expect(packageTypeOf("darwin")).toBe("");
  });

  it("feed options: public repo without token, private repo with the given token (not env)", () => {
    expect(feedOptions({ repo: "whyuangga/raffia-agent", token: "", autoInstall: true })).toEqual({
      provider: "github",
      owner: "whyuangga",
      repo: "raffia-agent",
    });
    const priv = feedOptions({ repo: "whyuangga/raffia-agent", token: "github_pat_x", autoInstall: true });
    expect(priv).toMatchObject({ provider: "github", owner: "whyuangga", repo: "raffia-agent", token: "github_pat_x" });
    // private:true would make electron-updater prefer GH_TOKEN / GITHUB_TOKEN over the token from Settings
    expect(priv.private).toBe(false);
  });

  it("classifies errors for the Settings message", () => {
    expect(classifyError(new Error("HttpError: 401 Unauthorized")).code).toBe("auth");
    expect(classifyError(new Error('Bad credentials "method: GET url: https://api.github.com/repos/x/y/releases"')).code).toBe("auth");
    expect(classifyError(new Error("HttpError: 404 \n Cannot find latest.yml in the latest release artifacts")).code).toBe("not-found");
    expect(classifyError(new Error("No published versions on GitHub")).code).toBe("not-found");
    expect(classifyError(new Error("net::ERR_INTERNET_DISCONNECTED")).code).toBe("network");
    expect(classifyError(new Error("getaddrinfo ENOTFOUND api.github.com")).code).toBe("network");
    expect(classifyError(new Error("sha512 checksum mismatch")).code).toBe("other");
    // Not auth problems
    expect(classifyError(new Error("Unexpected token < in JSON at position 0")).code).toBe("other");
    expect(classifyError(new Error("HttpError: 403 Forbidden: API rate limit exceeded for 1.2.3.4")).code).toBe("other");
  });
});

describe("updater: lifecycle", () => {
  it("unsupported installs never load electron-updater", async () => {
    const { u, load, fake } = setup({ unsupported: "deb" });
    expect(u.get()).toMatchObject({ stage: "unsupported", unsupported: "deb", current: "0.1.40" });
    await u.check();
    await u.refresh();
    u.start(1, 1);
    expect(load).not.toHaveBeenCalled();
    expect(fake.checks).toBe(0);
    expect(await u.restart()).toBe(false);
  });

  it("configures electron-updater once and sets the feed from Settings", async () => {
    const { u, fake, states } = setup({ feed: { repo: "whyuangga/raffia-agent", token: "tok", autoInstall: true } });
    await u.check();
    expect(fake.autoDownload).toBe(true);
    expect(fake.autoInstallOnAppQuit).toBe(true);
    expect(fake.allowPrerelease).toBe(false);
    expect(fake.allowDowngrade).toBe(false);
    expect(fake.feeds).toEqual([{ provider: "github", owner: "whyuangga", repo: "raffia-agent", private: false, token: "tok" }]);
    expect(u.get()).toMatchObject({ stage: "latest", checkedAt: 1_000, error: null });
    expect(states.map((s) => s.stage)).toContain("checking");
    // Same feed again: not set twice
    await u.check();
    expect(fake.feeds).toHaveLength(1);
    expect(fake.checks).toBe(2);
  });

  it("downloads, reports progress, then offers the restart", async () => {
    const { u, fake, order } = setup();
    fake.onCheck = (f) => {
      f.emit("checking-for-update");
      f.emit("update-available", { version: "0.1.45" });
      f.emit("download-progress", { percent: 41.6 });
      f.emit("download-progress", { percent: 250 });
    };
    await u.check();
    expect(u.get()).toMatchObject({ stage: "downloading", version: "0.1.45", percent: 100 });
    fake.emit("update-downloaded", { version: "0.1.45" });
    expect(u.get()).toMatchObject({ stage: "ready", version: "0.1.45", percent: 100 });

    // A later failing check does not hide the downloaded version
    fake.emit("error", new Error("getaddrinfo ENOTFOUND api.github.com"));
    expect(u.get().stage).toBe("ready");
    // Nor does a check while ready (it only re-reads the feed)
    await u.check();
    expect(fake.checks).toBe(1);

    expect(await u.restart()).toBe(true);
    // The server is stopped (awaited) before the installer runs; silent install, start again afterwards
    expect(order).toEqual(["beforeInstall", "quitAndInstall"]);
    expect(fake.installs).toEqual([[true, true]]);
    // Double click: installs once
    expect(await u.restart()).toBe(false);
  });

  it("errors are classified and checking can recover", async () => {
    const { u, fake } = setup();
    fake.onCheck = () => {
      throw new Error("HttpError: 404 Not Found");
    };
    await u.check();
    expect(u.get()).toMatchObject({ stage: "error", error: "not-found" });
    fake.onCheck = (f) => f.emit("update-not-available", {});
    await u.check();
    expect(u.get()).toMatchObject({ stage: "latest", error: null, errorDetail: null });
  });

  it("switching auto-install off stops checking; a downloaded version stays offered", async () => {
    const { u, fake, setFeed } = setup();
    setFeed({ repo: "whyuangga/raffia-agent", token: "", autoInstall: false });
    await u.check();
    expect(u.get().stage).toBe("off");
    expect(fake.checks).toBe(0);

    // Back on → refresh checks right away
    setFeed({ repo: "whyuangga/raffia-agent", token: "", autoInstall: true });
    await u.refresh();
    expect(fake.checks).toBe(1);
    expect(u.get().stage).toBe("latest");

    fake.emit("update-downloaded", { version: "0.1.46" });
    setFeed({ repo: "whyuangga/raffia-agent", token: "", autoInstall: false });
    await u.refresh();
    expect(u.get()).toMatchObject({ stage: "ready", version: "0.1.46" });
    // …but it no longer installs by itself on quit
    expect(fake.autoInstallOnAppQuit).toBe(false);
  });

  it("a new token from Settings replaces the feed; no server = no check", async () => {
    const { u, fake, setFeed } = setup();
    await u.check();
    setFeed({ repo: "whyuangga/raffia-agent", token: "new", autoInstall: true });
    await u.refresh();
    expect(fake.feeds.at(-1)).toMatchObject({ token: "new" });
    setFeed(null);
    const before = fake.checks;
    await u.check();
    expect(fake.checks).toBe(before);
  });

  it("concurrent checks share one request; timers start once and stop", async () => {
    vi.useFakeTimers();
    try {
      const { u, fake } = setup();
      await Promise.all([u.check(), u.check(), u.check()]);
      expect(fake.checks).toBe(1);
      u.start(1_000, 10_000);
      u.start(1_000, 10_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fake.checks).toBe(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fake.checks).toBe(3);
      u.stop();
      await vi.advanceTimersByTimeAsync(50_000);
      expect(fake.checks).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("updater: AppImage restart", () => {
  function appImageSetup() {
    const fake = new FakeUpdater();
    const calls: string[] = [];
    const renamed: string[] = [];
    const u = new DesktopUpdater({
      current: "0.1.40",
      unsupported: null,
      load: () => fake,
      feed: async () => ({ repo: "whyuangga/raffia-agent", token: "", autoInstall: true }),
      onState: () => undefined,
      relaunch: (file) => calls.push(`relaunch:${file ?? "same"}`),
      onAppImageRenamed: (f) => renamed.push(f),
    });
    fake.quitAndInstall = (a, b) => {
      calls.push(`install:${a}:${b}`);
      // electron-updater renames a versioned AppImage while installing
      fake.emit("appimage-filename-updated", "/home/a/Apps/Raffia-Agent-0.1.45.AppImage");
    };
    return { u, fake, calls, renamed };
  }

  it("installs without starting the new copy, then relaunches the renamed file after exit", async () => {
    const { u, fake, calls, renamed } = appImageSetup();
    await u.check();
    fake.emit("update-downloaded", { version: "0.1.45" });
    expect(await u.restart()).toBe(true);
    // isForceRunAfter=false: starting it right away would race the single-instance lock
    expect(calls).toEqual(["install:true:false", "relaunch:/home/a/Apps/Raffia-Agent-0.1.45.AppImage"]);
    expect(renamed).toEqual(["/home/a/Apps/Raffia-Agent-0.1.45.AppImage"]);
  });

  it("a rename on quit (Later) is reported too, so autostart can follow", async () => {
    const { u, fake, renamed } = appImageSetup();
    await u.check();
    fake.emit("appimage-filename-updated", "/x/Raffia-Agent-0.1.46.AppImage");
    fake.emit("appimage-filename-updated", 42);
    expect(renamed).toEqual(["/x/Raffia-Agent-0.1.46.AppImage"]);
  });
});

describe("linux autostart", () => {
  it("writes a .desktop entry that starts Raffia hidden in the tray", () => {
    expect(linuxAutostartFile("/home/a", {})).toBe("/home/a/.config/autostart/raffia-agent.desktop");
    expect(linuxAutostartFile("/home/a", { XDG_CONFIG_HOME: "/x/cfg" })).toBe("/x/cfg/autostart/raffia-agent.desktop");
    expect(linuxAutostartFile("/home/a", { XDG_CONFIG_HOME: "relative" })).toBe("/home/a/.config/autostart/raffia-agent.desktop");
    const e = linuxAutostartEntry("/home/a/Apps/Raffia Agent.AppImage");
    expect(e).toContain("[Desktop Entry]");
    expect(e).toContain('Exec="/home/a/Apps/Raffia Agent.AppImage" --hidden\n');
    expect(linuxAutostartEntry("/home/a/Raffia.AppImage", ["--no-sandbox"])).toContain('Exec="/home/a/Raffia.AppImage" --hidden --no-sandbox\n');
    expect(desktopExecQuote('/a/"b"$c')).toBe('"/a/\\"b\\"\\$c"');
  });
});

describe("updater: wait for the agent before restarting", () => {
  async function readyWith(busy: () => Promise<boolean | null>) {
    const r = setup({ busy });
    await r.u.check();
    r.fake.emit("update-downloaded", { version: "0.1.45" });
    return r;
  }

  it("installs right away when no agent is working (or the server does not answer)", async () => {
    const a = await readyWith(async () => false);
    expect(await a.u.restart()).toBe(true);
    expect(a.fake.installs).toHaveLength(1);
    expect(a.u.get().waiting).toBeFalsy();

    const b = await readyWith(async () => null);
    expect(await b.u.restart()).toBe(true);
    expect(b.fake.installs).toHaveLength(1);

    const c = await readyWith(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await c.u.restart()).toBe(true);
    expect(c.fake.installs).toHaveLength(1);
  });

  it("waits while busy, then installs after two quiet checks in a row", async () => {
    vi.useFakeTimers();
    try {
      const answers = [true, true, false, true, false, false];
      const busy = vi.fn(async () => answers.shift() ?? false);
      const { u, fake, states } = await readyWith(busy);
      expect(await u.restart()).toBe(true);
      expect(u.get()).toMatchObject({ stage: "ready", waiting: true });
      expect(states.at(-1)?.waiting).toBe(true);
      expect(fake.installs).toHaveLength(0);
      // A second click while waiting changes nothing
      expect(await u.restart()).toBe(true);
      expect(busy).toHaveBeenCalledTimes(1);

      // busy, quiet, busy (a queued message started): the quiet count starts over
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 3);
      expect(fake.installs).toHaveLength(0);
      expect(u.get().waiting).toBe(true);
      // quiet, quiet → install
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
      expect(fake.installs).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS + 10);
      expect(fake.installs).toEqual([[true, true]]);
      // The window learns that the installer is starting (not "cancelled")
      expect(u.get()).toMatchObject({ waiting: false, installing: true });
      // No more polling afterwards
      const calls = busy.mock.calls.length;
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 5);
      expect(busy.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancel stops waiting; the update stays ready and can be started again", async () => {
    vi.useFakeTimers();
    try {
      let working = true;
      const { u, fake } = await readyWith(async () => working);
      await u.restart();
      expect(u.get().waiting).toBe(true);
      expect(u.cancelWait()).toBe(true);
      expect(u.cancelWait()).toBe(false);
      expect(u.get()).toMatchObject({ stage: "ready", waiting: false });
      working = false;
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 5);
      expect(fake.installs).toHaveLength(0);
      // Restart now again: nobody works any more → installs
      const again = u.restart();
      await vi.advanceTimersByTimeAsync(10);
      expect(await again).toBe(true);
      expect(fake.installs).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a cancel while a check is on its way ignores its answer", async () => {
    vi.useFakeTimers();
    try {
      let release: (v: boolean) => void = () => undefined;
      let first = true;
      const { u, fake } = await readyWith(() => {
        if (first) {
          first = false;
          return Promise.resolve(true);
        }
        return new Promise<boolean>((r) => (release = r));
      });
      await u.restart();
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS);
      u.cancelWait();
      release(false);
      await vi.advanceTimersByTimeAsync(WAIT_POLL_MS * 5);
      expect(fake.installs).toHaveLength(0);
      expect(u.get().waiting).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
