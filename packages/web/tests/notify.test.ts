/** Notifications while Raffia isn't looked at (src/notify.ts): the setting, when they show, the phone plugin. */
import { afterEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({
  native: false,
  shown: [] as unknown[],
  granted: true,
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => plugin.native,
    getPlatform: () => (plugin.native ? "android" : "web"),
    isPluginAvailable: (n: string) => plugin.native && n === "RaffiaNotify",
  },
  registerPlugin: () => ({
    check: async () => ({ granted: plugin.granted }),
    request: async () => ({ granted: plugin.granted }),
    show: async (o: unknown) => {
      plugin.shown.push(o);
      return { granted: plugin.granted };
    },
    takeOpened: async () => ({ sessionId: "s-cold" }),
    addListener: async () => ({ remove: async () => {} }),
  }),
}));

function storage(initial: [string, string][] = []) {
  const store = new Map<string, string>(initial);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  return store;
}

function page(visible: boolean, focused: boolean) {
  vi.stubGlobal("document", { documentElement: {}, visibilityState: visible ? "visible" : "hidden", hasFocus: () => focused });
}

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static made: { title: string; body?: string; n: FakeNotification }[] = [];
  static asked = 0;
  static async requestPermission() {
    FakeNotification.asked++;
    return FakeNotification.permission;
  }
  onclick: (() => void) | null = null;
  closed = false;
  constructor(title: string, o?: NotificationOptions) {
    FakeNotification.made.push({ title, body: o?.body, n: this });
  }
  close() {
    this.closed = true;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  FakeNotification.made = [];
  FakeNotification.permission = "granted";
  plugin.native = false;
  plugin.shown = [];
});

describe("notifications", () => {
  it("on by default; the switch is stored per device", async () => {
    const store = storage();
    const n = await import("../src/notify");
    expect(n.notifyEnabled()).toBe(true);
    n.setNotifyEnabled(false);
    expect(store.get("raffia.notify")).toBe("off");
    n.setNotifyEnabled(true);
    expect(store.has("raffia.notify")).toBe(false);
  });

  it("only shows while Raffia isn't looked at, and a click opens the chat", async () => {
    storage();
    vi.stubGlobal("Notification", FakeNotification);
    const loc = { hash: "" };
    vi.stubGlobal("location", loc);
    vi.stubGlobal("window", { focus: () => {} });
    const n = await import("../src/notify");
    page(true, true);
    n.notify({ title: "Raffia selesai", body: "x", sessionId: "s1" });
    expect(FakeNotification.made).toHaveLength(0);
    page(true, false); // another app in front
    n.notify({ title: "Raffia selesai", body: "y".repeat(400), sessionId: "s1" });
    page(false, false); // minimised / in the tray
    n.notify({ title: "Raffia butuh persetujuanmu", body: "rm -rf build", sessionId: "s2" });
    expect(FakeNotification.made.map((m) => m.title)).toEqual(["Raffia selesai", "Raffia butuh persetujuanmu"]);
    expect(FakeNotification.made[0].body!.length).toBeLessThanOrEqual(180);
    FakeNotification.made[1].n.onclick!();
    expect(loc.hash).toBe("#/s/s2");
    expect(FakeNotification.made[1].n.closed).toBe(true);
  });

  it("nothing when switched off or not allowed", async () => {
    storage([["raffia.notify", "off"]]);
    vi.stubGlobal("Notification", FakeNotification);
    page(false, false);
    const n = await import("../src/notify");
    n.notify({ title: "a", body: "b" });
    n.setNotifyEnabled(true);
    FakeNotification.permission = "denied";
    n.notify({ title: "a", body: "b" });
    expect(FakeNotification.made).toHaveLength(0);
    expect(await n.requestNotifyPermission()).toBe("denied");
    expect(FakeNotification.asked).toBe(0);
  });

  it("phone app: shown by the RaffiaNotify plugin with the chat to open", async () => {
    storage();
    plugin.native = true;
    page(false, false);
    const n = await import("../src/notify");
    expect(await n.notifyPermission()).toBe("granted");
    n.notify({ title: "Raffia selesai", body: "done", sessionId: "s9", channelName: "Chat" });
    await Promise.resolve();
    expect(plugin.shown).toEqual([{ title: "Raffia selesai", body: "done", sessionId: "s9", channelName: "Chat" }]);
  });
});
