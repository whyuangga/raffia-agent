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
}

export const DEFAULT_PORT = 8787;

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

/**
 * The app was called "Rune" before it became Raffia Agent. On the first start after the update, move the old
 * data folder (chats, providers, plugins, skills, desktop.json, window storage) to the new one and rename
 * rune.db → raffia.db inside it. Never overwrites anything that already exists in the new folder.
 * Returns what was moved (empty when there was nothing to do).
 */
export function migrateLegacyUserData(oldDir: string, newDir: string): string[] {
  const moved: string[] = [];
  const move = (from: string, to: string) => {
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    try {
      fs.renameSync(from, to);
    } catch {
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
    moved.push(path.basename(to));
  };
  if (path.resolve(oldDir) !== path.resolve(newDir) && fs.existsSync(oldDir) && !fs.existsSync(path.join(newDir, "desktop.json"))) {
    if (!fs.existsSync(newDir)) {
      fs.mkdirSync(path.dirname(newDir), { recursive: true });
      move(oldDir, newDir);
    } else {
      // Electron may already have created the new folder (cache, crash reports); move entry by entry.
      for (const name of fs.readdirSync(oldDir)) move(path.join(oldDir, name), path.join(newDir, name));
      try {
        if (fs.readdirSync(oldDir).length === 0) fs.rmdirSync(oldDir);
      } catch {
        /* leave it */
      }
    }
  }
  const db = path.join(newDir, "rune.db");
  if (fs.existsSync(db) && !fs.existsSync(path.join(newDir, "raffia.db"))) {
    for (const s of ["-wal", "-shm", "-journal"]) move(db + s, path.join(newDir, "raffia.db" + s));
    move(db, path.join(newDir, "raffia.db"));
  }
  return moved;
}

/**
 * Before the rename the default work folder was Documents\Rune. When the saved workspace is still exactly that
 * default, rename the folder to Documents\Raffia and point the setting at it. A custom folder is never touched,
 * and nothing happens when Documents\Raffia already exists or the folder is in use (rename fails → keep the old one).
 * Returns true when cfg.workspace changed (caller saves desktop.json).
 */
export function migrateLegacyWorkspace(cfg: DesktopConfig, documentsDir: string): boolean {
  const oldDir = path.join(documentsDir, "Rune");
  const newDir = path.join(documentsDir, "Raffia");
  if (path.resolve(cfg.workspace).toLowerCase() !== path.resolve(oldDir).toLowerCase()) return false;
  if (fs.existsSync(newDir)) return false;
  if (fs.existsSync(oldDir)) {
    try {
      fs.renameSync(oldDir, newDir);
    } catch {
      return false;
    }
  }
  cfg.workspace = newDir;
  return true;
}
