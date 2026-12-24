/**
 * Bridge to the Raffia desktop app (Electron preload, packages/desktop/src/preload.ts). Absent in a browser,
 * the PWA and the phone app: every helper here then returns null / does nothing.
 */
import { useEffect, useState } from "react";
import type { DesktopPerf, DesktopUpdateState } from "@raffia/shared";
import { locale, t } from "./i18n";

interface RaffiaDesktopBridge {
  platform: string;
  update: {
    get(): Promise<DesktopUpdateState | null>;
    check(): Promise<DesktopUpdateState | null>;
    refresh(): Promise<DesktopUpdateState | null>;
    restart(): Promise<boolean>;
    /** Absent in desktop builds older than "wait for the agent" */
    cancelWait?(): Promise<boolean>;
    onState(cb: (s: DesktopUpdateState) => void): () => void;
  };
  /** Settings → Phone access (absent in desktop builds older than this feature) */
  phone?: {
    get(): Promise<DesktopPhoneState | null>;
    setLan(on: boolean): Promise<boolean>;
    resetToken(): Promise<boolean>;
  };
  /** Settings → Browser → download folder picker (absent in desktop builds older than this feature) */
  dialogs?: {
    pickFolder(defaultPath?: string): Promise<string | null>;
  };
  /** Settings → General → Performance (absent in desktop builds older than this feature) */
  perf?: {
    get(): Promise<DesktopPerf | null>;
  };
  /** Settings → Editor (absent in desktop builds older than this feature) */
  acp?: {
    info(): Promise<DesktopAcpInfo | null>;
  };
  /** Bring the window to the front (a clicked notification; absent in older builds) */
  window?: {
    show(): Promise<boolean>;
  };
  /** Right panel: open a workspace file in its own program / show it in the folder (absent in older builds) */
  files?: {
    open(rel: string): Promise<boolean>;
    show(rel: string): Promise<boolean>;
    /** A folder of the work folder ("" = the work folder itself) in the file manager (absent in older builds) */
    openFolder?(rel: string): Promise<boolean>;
  };
  /** #19 Global Quick Launcher */
  launcher?: {
    getShortcut(): Promise<string | null>;
    setShortcut(combo: string): Promise<boolean>;
    hide(): Promise<boolean>;
    openConversation(convId?: string): Promise<boolean>;
    startTask?(prompt: string): Promise<boolean>;
  };
}

/** The command a code editor runs to use Raffia as its ACP agent (`Raffia acp`). */
export interface DesktopAcpInfo {
  command: string;
  args: string[];
  platform: string;
  packaged: boolean;
}

export interface DesktopPhoneState {
  /** Phones may connect (server listens on every network) */
  lan: boolean;
  /** Access Token the running server requires ("" while phone access is off) */
  token: string;
  port: number;
}

declare global {
  interface Window {
    raffiaDesktop?: RaffiaDesktopBridge;
  }
}

export function desktopBridge(): RaffiaDesktopBridge | null {
  return typeof window !== "undefined" && window.raffiaDesktop?.update ? window.raffiaDesktop : null;
}

/** In-app update state of the desktop app; null outside it. */
export function useDesktopUpdate(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const d = desktopBridge();
    if (!d) return;
    let alive = true;
    d.update
      .get()
      .then((s) => alive && s && setState(s))
      .catch(() => undefined);
    const off = d.update.onState((s) => alive && setState(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}

/** The desktop app downloads and installs updates itself (so the plain "Download" notice is not needed). */
export function selfUpdating(s: DesktopUpdateState | null): boolean {
  return Boolean(s && s.stage !== "unsupported" && s.stage !== "off" && s.stage !== "error");
}

export const desktopUpdate = {
  check: () => desktopBridge()?.update.check().catch(() => null) ?? Promise.resolve(null),
  refresh: () => desktopBridge()?.update.refresh().catch(() => null) ?? Promise.resolve(null),
  restart: () => desktopBridge()?.update.restart().catch(() => false) ?? Promise.resolve(false),
  cancelWait: () => desktopBridge()?.update.cancelWait?.().catch(() => false) ?? Promise.resolve(false),
};

/** Phone-access controls of the desktop app; null outside it. */
export function desktopPhone(): NonNullable<RaffiaDesktopBridge["phone"]> | null {
  return desktopBridge()?.phone ?? null;
}

/** `Raffia acp` command of the desktop app; null outside it. */
export function desktopAcp(): NonNullable<RaffiaDesktopBridge["acp"]> | null {
  return desktopBridge()?.acp ?? null;
}

/** Start-up time + memory of the desktop app; null outside it (or in older builds). */
export function desktopPerf(): Promise<DesktopPerf | null> {
  return desktopBridge()?.perf?.get().catch(() => null) ?? Promise.resolve(null);
}

const seconds = (ms: number) => (ms / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** The three lines of Settings → General → Performance */
export function perfRows(p: DesktopPerf): { open: string; memory: string; parts: string } {
  return {
    open:
      p.openMs === null
        ? t("Masih membuka…")
        : p.serverMs === null
          ? t("{s} dtk", { s: seconds(p.openMs) })
          : t("{s} dtk (server siap {server} dtk)", { s: seconds(p.openMs), server: seconds(p.serverMs) }),
    memory: `${p.memoryMb.toLocaleString(locale())} MB`,
    parts: t("Aplikasi {app} · Jendela {window} · Server {server} · Lainnya {other} MB", p.parts),
  };
}
