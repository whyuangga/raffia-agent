/**
 * Notifications while Raffia isn't being looked at (another app, the window minimised or in the tray, the
 * phone app in the background): "Raffia is done", "Raffia needs your approval" and scheduled tasks.
 * Clicking one opens that chat.
 *
 * PC (desktop app / browser / PWA): the web Notification API. Phone app: the RaffiaNotify plugin
 * (android/…/NotifyPlugin.java). The setting (Settings → General, default on) is stored per device.
 */
import { useSyncExternalStore } from "react";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { desktopBridge } from "./desktop";
import { isPhoneApp } from "./mobileUpdate";

interface NotifyPlugin {
  check(): Promise<{ granted: boolean }>;
  request(): Promise<{ granted: boolean }>;
  show(o: { title: string; body: string; sessionId?: string; channelName?: string }): Promise<{ granted: boolean }>;
  takeOpened(): Promise<{ sessionId?: string | null }>;
  addListener(ev: "open", cb: (e: { sessionId: string }) => void): Promise<PluginListenerHandle>;
}

let plugin: NotifyPlugin | null = null;
function phonePlugin(): NotifyPlugin | null {
  if (!isPhoneApp() || !Capacitor.isPluginAvailable("RaffiaNotify")) return null;
  plugin ??= registerPlugin<NotifyPlugin>("RaffiaNotify");
  return plugin;
}

// ---------- Setting (default on) ----------

const KEY = "raffia.notify";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

let enabled = read();

export function notifyEnabled(): boolean {
  return enabled;
}

export function setNotifyEnabled(next: boolean): void {
  enabled = next;
  try {
    if (next) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    /* storage blocked: applies for this session */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useNotifyEnabled(): boolean {
  return useSyncExternalStore(subscribe, notifyEnabled, notifyEnabled);
}

// ---------- Permission ----------

export type NotifyPermission = "granted" | "denied" | "default" | "unsupported";

export async function notifyPermission(): Promise<NotifyPermission> {
  const p = phonePlugin();
  if (p) return (await p.check().catch(() => ({ granted: false }))).granted ? "granted" : "default";
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

/** Asks the system once (later calls return the answer without asking again). */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  const p = phonePlugin();
  if (p) return (await p.request().catch(() => ({ granted: false }))).granted ? "granted" : "denied";
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

// ---------- Showing ----------

/** Nobody is looking at Raffia: another app / tab is in front, or the window is minimised / in the tray. */
export function appUnseen(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState !== "visible" || !document.hasFocus();
}

export interface NotifyOptions {
  title: string;
  body: string;
  /** Chat to open on click */
  sessionId?: string;
  /** One notification per tag (a newer one replaces it) */
  tag?: string;
  /** Show even while Raffia is in front (scheduled tasks); default only when unseen */
  always?: boolean;
  /** Android channel name (shown in the phone's notification settings) */
  channelName?: string;
}

function openChat(sessionId?: string) {
  void desktopBridge()?.window?.show();
  try {
    window.focus();
  } catch {
    /* not allowed */
  }
  if (sessionId) location.hash = `#/s/${sessionId}`;
}

/** Shows a notification when the setting is on, permission was given and (unless `always`) Raffia is unseen. */
export function notify(o: NotifyOptions): void {
  if (!enabled || (!o.always && !appUnseen())) return;
  const body = o.body.length > 180 ? `${o.body.slice(0, 177).trimEnd()}…` : o.body;
  const p = phonePlugin();
  if (p) {
    void p.show({ title: o.title, body, sessionId: o.sessionId, channelName: o.channelName }).catch(() => {});
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(o.title, { body, tag: o.tag, icon: "/favicon.svg" });
    n.onclick = () => {
      openChat(o.sessionId);
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

/** Phone app: a tapped notification opens its chat (also when it started the app). Returns the cleanup. */
export function listenNotificationTaps(): () => void {
  const p = phonePlugin();
  if (!p) return () => {};
  let handle: PluginListenerHandle | null = null;
  let stopped = false;
  void p.addListener("open", (e) => openChat(e.sessionId)).then((h) => {
    if (stopped) void h.remove();
    else handle = h;
  });
  void p
    .takeOpened()
    .then((r) => r.sessionId && openChat(r.sessionId))
    .catch(() => {});
  return () => {
    stopped = true;
    void handle?.remove();
  };
}
