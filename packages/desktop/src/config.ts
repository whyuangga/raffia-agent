/** Desktop-only settings (window, tray, LAN access). Agent settings stay in the agent's own database. */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface DesktopConfig {
  /** Preferred port; the next free one is used when it is taken. */
  port: number;
  /** Listen on all interfaces (phone over Wi-Fi/Tailscale). Off = this PC only. */
  lan: boolean;
  /** Bearer token required while LAN access is on. */
  token: string;
  /** Folder the agent works in (shell cwd, Workspace-mode boundary). */
  workspace: string;
  /** Closing the window keeps Raffia running in the system tray. */
  closeToTray: boolean;
  trayHintShown: boolean;
  window?: WindowState;
  /** Language picked in the app (Settings → General); absent = Auto (follow Windows). Used for the tray and dialogs. */
  uiLang?: "id" | "en";
  /** #19 Global shortcut for the Quick Launcher ("CommandOrControl+Shift+Space" by default; "" = disabled). */
  launcherShortcut?: string;
}

export const DEFAULT_PORT = 8787;
export const DEFAULT_LAUNCHER_SHORTCUT = "CommandOrControl+Shift+Space";

/** Convert web shortcut notation ("Ctrl+Shift+Space") into an Electron accelerator ("CommandOrControl+Shift+Space"). */
export function toElectronAccelerator(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  const parts = s
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const low = p.toLowerCase();
      if (low === "mod" || low === "ctrl" || low === "control" || low === "cmd" || low === "meta" || low === "cmdorctrl" || low === "commandorcontrol") {
        return "CommandOrControl";
      }
      if (low === "alt" || low === "option") return "Alt";
      if (low === "shift") return "Shift";
      if (low === " ") return "Space";
      if (low.length === 1) return low.toUpperCase();
      return p;
    });
  if (parts.length === 0) return "";
  // Must have at least one non-modifier key
  const mods = new Set(["CommandOrControl", "Alt", "Shift"]);
  if (parts.every((p) => mods.has(p))) return "";
  return parts.join("+");
}

export function defaultConfig(documentsDir: string): DesktopConfig {
  return {
    port: DEFAULT_PORT,
    lan: false,
    token: "",
    workspace: path.join(documentsDir, "Raffia"),
    closeToTray: true,
    trayHintShown: false,
  };
}

function num(v: unknown, min: number, max: number): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined;
}

export function normalizeConfig(raw: unknown, documentsDir: string): DesktopConfig {
  const base = defaultConfig(documentsDir);
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const out: DesktopConfig = {
    port: num(r.port, 1024, 65535) ?? base.port,
    lan: typeof r.lan === "boolean" ? r.lan : base.lan,
    token: typeof r.token === "string" ? r.token.trim() : base.token,
    workspace: typeof r.workspace === "string" && r.workspace.trim() ? r.workspace.trim() : base.workspace,
    closeToTray: typeof r.closeToTray === "boolean" ? r.closeToTray : base.closeToTray,
    trayHintShown: typeof r.trayHintShown === "boolean" ? r.trayHintShown : base.trayHintShown,
  };
  if (r.uiLang === "id" || r.uiLang === "en") out.uiLang = r.uiLang;
  if (typeof r.launcherShortcut === "string") {
    out.launcherShortcut = r.launcherShortcut === "" ? "" : toElectronAccelerator(r.launcherShortcut) || DEFAULT_LAUNCHER_SHORTCUT;
  }
  const w = r.window as Record<string, unknown> | undefined;
  const width = num(w?.width, 320, 10000);
  const height = num(w?.height, 320, 10000);
  if (w && width && height) {
    out.window = {
      width,
      height,
      x: num(w.x, -10000, 10000),
      y: num(w.y, -10000, 10000),
      maximized: w.maximized === true,
    };
  }
  return out;
}

export function loadConfig(file: string, documentsDir: string): DesktopConfig {
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(file, "utf8")), documentsDir);
  } catch {
    return defaultConfig(documentsDir);
  }
}

export function saveConfig(file: string, cfg: DesktopConfig): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, file);
}

export function newToken(): string {
  return crypto.randomBytes(18).toString("base64url");
}

/** http://<ip>:<port> for every external IPv4 address; home Wi-Fi first, Tailscale (100.x) next. */
export function lanUrls(port: number): string[] {
  const ips: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const e of entries ?? []) {
      if (e.family === "IPv4" && !e.internal && !e.address.startsWith("169.254.")) ips.push(e.address);
    }
  }
  const rank = (ip: string) => (/^192\.168\./.test(ip) ? 0 : /^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? 1 : /^100\./.test(ip) ? 2 : 3);
  return [...new Set(ips)].sort((a, b) => rank(a) - rank(b)).map((ip) => `http://${ip}:${port}`);
}

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

/**
 * First free port from `start`. The preferred port is retried for `settleMs` first: right after a restart
 * the old server's connections can hold it for a moment, and a stable port keeps the phone's saved URL valid.
 */
export async function findFreePort(start: number, host: string, tries = 30, settleMs = 0): Promise<number> {
  const until = Date.now() + settleMs;
  while (Date.now() < until) {
    if (await portFree(start, host)) return start;
    await new Promise((r) => setTimeout(r, 200));
  }
  for (let p = start; p < start + tries && p <= 65535; p++) {
    if (await portFree(p, host)) return p;
  }
  throw new Error(`Tidak ada port kosong di ${start}–${start + tries - 1}.`);
}

// ---------- Linux: start at login ----------
// Electron's setLoginItemSettings only works on Windows/macOS; Linux desktops read ~/.config/autostart/*.desktop.

export function linuxAutostartFile(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  // Linux-only path: always POSIX separators
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(home, ".config");
  return path.posix.join(base, "autostart", "raffia-agent.desktop");
}

/** Quote a path for the Exec key of a .desktop file (freedesktop Desktop Entry spec). */
export function desktopExecQuote(p: string): string {
  return `"${p.replace(/(["`$\\])/g, "\\$1")}"`;
}

/** Autostart entry: starts Raffia hidden in the tray. `exec` = the AppImage file, or the installed binary. */
/** `switches`: extra Chromium switches (AppImage: `--no-sandbox`, see acp-args.ts appImageSwitches) */
export function linuxAutostartEntry(exec: string, switches: string[] = []): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Raffia Agent",
    "Comment=Raffia Agent (tray)",
    `Exec=${[desktopExecQuote(exec), "--hidden", ...switches].join(" ")}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}
