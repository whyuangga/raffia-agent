/**
 * Raffia desktop — Electron shell around the Raffia agent.
 *
 * - Starts the agent server in the background (Electron utility process when packaged, system Node in dev)
 * - Opens it in a normal app window; closing keeps Raffia in the system tray
 * - Tray: open, phone (LAN) access with token, work folder, start with Windows, restart server, logs, quit
 * - In-app updates (updater.ts): download in the background, "Restart now / Later" in the window
 *
 * Everything the agent knows (providers, chats, plugins) lives in its own database under the user data folder.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
  type MenuItemConstructorOptions,
} from "electron";
import { DEFAULT_LAUNCHER_SHORTCUT, findFreePort, lanUrls, linuxAutostartEntry, linuxAutostartFile, loadConfig, newToken, saveConfig, toElectronAccelerator, type DesktopConfig } from "./config.js";
import { DesktopUpdater, detectSupport, packageTypeOf, type UpdateFeed, type UpdaterLike } from "./updater.js";
import type { DesktopBusy, DesktopUpdateState } from "@raffia/shared" with { "resolution-mode": "import" };
import { errorPage, splashPage } from "./pages.js";
import { RaffiaServer } from "./server.js";
import { stopLeftoverAgent } from "./leftover.js";
import { L, resolveLang, setLang } from "./i18n.js";
import { SERVER_STATE_FILE } from "./acp-host.js";
import { acpCommand, appImageSwitches } from "./acp-args.js";
import { perfLogLine, SERVER_SERVICE, summarizePerf, type StartupMarks } from "./perf.js";

const APP_ID = "com.whyuangga.raffia";

if (!app.isPackaged) {
  // Keep dev data apart from the installed app.
  app.setPath("userData", path.join(app.getPath("appData"), "Raffia-dev"));
}

// ---------- paths ----------
const APP_DIR = app.getAppPath();
const STAGED_AGENT = path.join(APP_DIR, "node_modules", "@raffia", "agent", "dist", "index.js");
const STAGED = fs.existsSync(STAGED_AGENT);
const AGENT_ENTRY = STAGED ? STAGED_AGENT : path.resolve(APP_DIR, "..", "agent", "dist", "index.js");
const WEB_DIST = STAGED ? path.join(APP_DIR, "web") : path.resolve(APP_DIR, "..", "web", "dist");
const ICONS = STAGED ? path.join(APP_DIR, "assets") : path.resolve(APP_DIR, "..", "web", "public", "assets");
const SERVER_ENTRY = path.join(__dirname, "server-entry.js");
const PRELOAD = path.join(__dirname, "preload.js");

const USER_DATA = app.getPath("userData");
const CONFIG_FILE = path.join(USER_DATA, "desktop.json");
const LOG_FILE = path.join(USER_DATA, "logs", "server.log");
const UPDATE_LOG = path.join(USER_DATA, "logs", "update.log");
/** Where `Raffia acp` (code editors) finds the running server: { url, token, pid, version } */
const SERVER_STATE = path.join(USER_DATA, SERVER_STATE_FILE);
/** pid + port of the running agent: a leftover of a crashed run is stopped at the next start */
const AGENT_RECORD = path.join(USER_DATA, "agent.json");
/** Per-launch key for the agent's internal update-feed route (the only caller is this process). */
const DESKTOP_KEY = randomBytes(24).toString("hex");
const APPIMAGE = process.env.APPIMAGE || undefined;
const IS_WIN = process.platform === "win32";

let cfg: DesktopConfig = loadConfig(CONFIG_FILE, app.getPath("documents"));
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let origin = ""; // http://127.0.0.1:<port> once the server is up
let activeToken = ""; // token the running server requires ("" = none)
let activePort = 0;
/** Start-up timing (Settings → General → Performance) */
const marks: StartupMarks = {};
/** Old service-worker caches are cleared at start; the app page only loads once that is done */
let storageReady: Promise<void> = Promise.resolve();
const server = new RaffiaServer();
const startHidden = process.argv.includes("--hidden");

function save(): void {
  try {
    saveConfig(CONFIG_FILE, cfg);
  } catch (e) {
    console.error("Gagal menyimpan desktop.json:", e);
  }
}

function icon(kind: "window" | "tray"): Electron.NativeImage {
  const name =
    process.platform === "win32" ? "favicon.ico" : kind === "tray" ? "favicon-32.png" : "favicon-512.png";
  const img = nativeImage.createFromPath(path.join(ICONS, name));
  return img.isEmpty() ? nativeImage.createEmpty() : img;
}

const dark = () => nativeTheme.shouldUseDarkColors;

// ---------- language ----------
/** Tray/dialog language: the app's own choice (localStorage "raffia.lang"), else the Windows language. */
function applyLang(): void {
  if (setLang(resolveLang(cfg.uiLang, app.getLocale()))) {
    buildAppMenu();
    buildTray();
  }
}

/** Read the language chosen in the app window and follow it (called on load and whenever the window loses focus). */
async function syncLangFromWindow(): Promise<void> {
  const wc = win?.webContents;
  if (!wc || wc.isDestroyed() || !isAppUrl(wc.getURL())) return;
  try {
    const stored: unknown = await wc.executeJavaScript('localStorage.getItem("raffia.lang")', false);
    const next = stored === "id" || stored === "en" ? stored : undefined;
    if (next !== cfg.uiLang) {
      if (next) cfg.uiLang = next;
      else delete cfg.uiLang;
      save();
    }
    applyLang();
  } catch {
    /* page not ready */
  }
}

// ---------- server ----------
function ensureWorkspace(): string {
  try {
    fs.mkdirSync(cfg.workspace, { recursive: true });
    return cfg.workspace;
  } catch {
    const fallback = path.join(app.getPath("documents"), "Raffia");
    fs.mkdirSync(fallback, { recursive: true });
    cfg.workspace = fallback;
    save();
    return fallback;
  }
}

async function startServer(settleMs = 0): Promise<void> {
  const host = cfg.lan ? "0.0.0.0" : "127.0.0.1";
  if (cfg.lan && !cfg.token) {
    cfg.token = newToken();
    save();
  }
  // An agent left running by a crashed earlier run would hold its port and child processes: stop it first
  await stopLeftoverAgent(AGENT_RECORD, { log: (line) => console.log(line) }).catch(() => false);
  const port = await findFreePort(cfg.port, host, 30, settleMs);
  const token = cfg.lan ? cfg.token : "";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    RAFFIA_HOST: host,
    RAFFIA_AUTH_TOKEN: token,
    RAFFIA_WORKSPACE: ensureWorkspace(),
    RAFFIA_DB_PATH: path.join(USER_DATA, "raffia.db"),
    RAFFIA_PLUGINS_DIR: path.join(USER_DATA, "plugins"),
    RAFFIA_SKILLS_DIR: path.join(USER_DATA, "skills"),
    RAFFIA_BACKUP_DIR: path.join(USER_DATA, "backups"),
    RAFFIA_WEB_DIST: WEB_DIST,
    RAFFIA_DESKTOP: "1",
    // The agent stops itself when this app process disappears (crash, killed from the task manager)
    RAFFIA_PARENT_PID: String(process.pid),
    // Installed version, for the "new version available" check (GitHub Releases)
    RAFFIA_APP_VERSION: app.getVersion(),
    // In-app updates: how this copy was installed (download link) + key of the internal feed route
    RAFFIA_PACKAGE_TYPE: packageTypeOf(process.platform, APPIMAGE),
    RAFFIA_DESKTOP_KEY: DESKTOP_KEY,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  await server.start({
    mode: STAGED && app.isPackaged ? "utility" : "node",
    agentEntry: AGENT_ENTRY,
    serverEntry: SERVER_ENTRY,
    env,
    // A .env placed in the data folder is picked up by the agent (dotenv reads the cwd).
    cwd: USER_DATA,
    logFile: LOG_FILE,
    recordFile: AGENT_RECORD,
    port,
    forkUtility: (modulePath, childEnv, cwd) =>
      utilityProcess.fork(modulePath, [], { env: childEnv, cwd, stdio: "pipe", serviceName: SERVER_SERVICE }),
  });
  activePort = port;
  activeToken = token;
  origin = `http://127.0.0.1:${port}`;
  marks.server ??= performance.now();
  writeServerState();
}

/** For `Raffia acp`: the address + token of this app's server (private to the user; removed on quit). */
function writeServerState(): void {
  try {
    const tmp = `${SERVER_STATE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ url: origin, token: activeToken, pid: process.pid, version: app.getVersion() }), { mode: 0o600 });
    fs.renameSync(tmp, SERVER_STATE);
  } catch (e) {
    console.error("Gagal menulis server.json:", e);
  }
}

function clearServerState(): void {
  try {
    const cur = JSON.parse(fs.readFileSync(SERVER_STATE, "utf8")) as { pid?: number };
    if (cur.pid === process.pid) fs.rmSync(SERVER_STATE, { force: true });
  } catch {
    /* already gone */
  }
}

/** Navigate without surfacing ERR_ABORTED when a newer navigation replaces this one. */
function go(url: string): void {
  win?.loadURL(url).catch(() => {});
}

async function bootServer(note?: string, settleMs = 0): Promise<void> {
  go(splashPage(dark(), note));
  try {
    await startServer(settleMs);
  } catch (e) {
    showFailure((e as Error).message);
    buildTray();
    return;
  }
  await storageReady;
  go(`${origin}/`);
  buildTray();
  updater.start();
}

function showFailure(message: string): void {
  if (!win) createWindow(false);
  go(errorPage(dark(), message, server.tail()));
  win?.show();
}

async function restartServer(note = L("Memulai ulang server…", "Restarting the server…")): Promise<void> {
  await server.stop();
  origin = "";
  await bootServer(note, 3000);
}

/** Tray / menu "Restart server": asks first while an agent works. */
async function restartServerAsked(): Promise<void> {
  if (await confirmWhileBusy("restart")) await restartServer();
}

server.onUnexpectedExit = (code) => {
  origin = "";
  buildTray();
  if (quitting) return;
  showFailure(L(`Server Raffia berhenti tiba-tiba (kode ${code ?? "?"}).`, `The Raffia server stopped unexpectedly (code ${code ?? "?"}).`));
};

// ---------- window ----------
function visibleBounds(state: DesktopConfig["window"]): Electron.Rectangle | null {
  if (!state || state.x === undefined || state.y === undefined) return null;
  const rect = { x: state.x, y: state.y, width: state.width, height: state.height };
  const area = screen.getDisplayMatching(rect).workArea;
  const overlapX = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
  const overlapY = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
  return overlapX > 120 && overlapY > 80 ? rect : null;
}

function rememberBounds(): void {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const maximized = win.isMaximized();
  const b = maximized ? cfg.window ?? win.getNormalBounds() : win.getBounds();
  cfg.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized };
  save();
}

function isAppUrl(url: string): boolean {
  return Boolean(origin) && (url === origin || url.startsWith(`${origin}/`));
}
/** A workspace website shown in the right panel: never treated as the app (no own window, no IPC). */
function isPreviewUrl(url: string): boolean {
  return Boolean(origin) && url.startsWith(`${origin}/preview/`);
}

function createWindow(hidden: boolean): BrowserWindow {
  const pos = visibleBounds(cfg.window);
  const w = new BrowserWindow({
    width: cfg.window?.width ?? 1280,
    height: cfg.window?.height ?? 820,
    ...(pos ? { x: pos.x, y: pos.y } : {}),
    minWidth: 380,
    minHeight: 520,
    show: false,
    title: "Raffia",
    icon: icon("window"),
    backgroundColor: dark() ? "#0C0E13" : "#FAF9F6",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      preload: PRELOAD,
    },
  });
  w.once("ready-to-show", () => {
    if (cfg.window?.maximized) w.maximize();
    if (!hidden) w.show();
  });
  // First time the app itself (not the splash page) has loaded: that is "Raffia is open"
  w.webContents.on("did-finish-load", () => {
    if (marks.window !== undefined || !isAppUrl(w.webContents.getURL())) return;
    marks.window = performance.now();
    console.log(perfLogLine(summarizePerf(marks, app.getAppMetrics())));
  });

  // Links to other sites open in the normal browser; the app itself stays in this window.
  w.webContents.setWindowOpenHandler(({ url }) => {
    // A website preview opens in the normal browser: a Raffia window would give it the desktop bridge
    if (isPreviewUrl(url)) {
      void shell.openExternal(url);
      return { action: "deny" };
    }
    if (isAppUrl(url)) return { action: "allow", overrideBrowserWindowOptions: { icon: icon("window"), autoHideMenuBar: true } };
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if ((isAppUrl(url) && !isPreviewUrl(url)) || url.startsWith("data:")) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });

  let saveTimer: NodeJS.Timeout | undefined;
  const queueSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(rememberBounds, 600);
  };
  // Windows shuts down or the user logs off: quit without asking
  w.on("session-end", () => {
    quitting = true;
  });
  w.on("resize", queueSave);
  w.on("move", queueSave);
  w.on("close", (e) => {
    rememberBounds();
    // Closing the window quits Raffia (no tray): ask first while an agent is working
    const mainWindows = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed() && x !== launcherWin);
    if (!quitting && !(cfg.closeToTray && tray) && mainWindows.length === 1) {
      e.preventDefault();
      void quit();
      return;
    }
    if (!quitting && cfg.closeToTray && tray) {
      e.preventDefault();
      w.hide();
      if (!cfg.trayHintShown && Notification.isSupported()) {
        new Notification({
          title: L("Raffia masih jalan", "Raffia is still running"),
          body: L("Raffia tetap aktif di system tray. Klik kanan ikon Raffia → Keluar untuk menutup sepenuhnya.", "Raffia keeps running in the system tray. Right-click the Raffia icon → Quit to close it completely."),
          icon: icon("window"),
        }).show();
        cfg.trayHintShown = true;
        save();
      }
      return;
    }
    if (launcherWin && !launcherWin.isDestroyed()) {
      launcherWin.destroy();
      launcherWin = null;
    }
  });
  w.webContents.on("did-finish-load", () => void syncLangFromWindow());
  w.on("blur", () => void syncLangFromWindow());
  w.on("closed", () => {
    if (win === w) win = null;
  });
  win = w;
  return w;
}

function showWindow(): void {
  if (!win) {
    createWindow(false);
    go(origin ? `${origin}/` : splashPage(dark()));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- #19 Global Quick Launcher window ----------
let launcherWin: BrowserWindow | null = null;
let activeLauncherAccel = "";

function toggleLauncherWindow(): void {
  if (!origin) {
    showWindow();
    return;
  }
  if (launcherWin && !launcherWin.isDestroyed() && launcherWin.isVisible()) {
    launcherWin.hide();
    return;
  }
  const targetUrl = `${origin}/?launcher=1`;
  if (!launcherWin || launcherWin.isDestroyed()) {
    launcherWin = new BrowserWindow({
      width: 580,
      height: 410,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: dark() ? "#111214" : "#f7f7f5",
      icon: icon("window"),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: PRELOAD,
      },
    });
    launcherWin.setMenuBarVisibility(false);
    launcherWin.on("blur", () => {
      if (launcherWin && !launcherWin.isDestroyed() && launcherWin.isVisible()) {
        launcherWin.hide();
      }
    });
    launcherWin.on("closed", () => {
      launcherWin = null;
    });
    void launcherWin.loadURL(targetUrl).then(() => {
      if (launcherWin && !launcherWin.isDestroyed()) {
        launcherWin.center();
        launcherWin.show();
        launcherWin.focus();
      }
    });
    return;
  }
  if (!launcherWin.webContents.getURL().startsWith(targetUrl)) {
    void launcherWin.loadURL(targetUrl);
  }
  launcherWin.center();
  launcherWin.show();
  launcherWin.focus();
}

function registerLauncherShortcut(combo?: string): boolean {
  if (activeLauncherAccel) {
    try {
      globalShortcut.unregister(activeLauncherAccel);
    } catch {
      /* ignore */
    }
    activeLauncherAccel = "";
  }
  const wanted = combo !== undefined ? (combo === "" ? "" : toElectronAccelerator(combo)) : (cfg.launcherShortcut ?? DEFAULT_LAUNCHER_SHORTCUT);
  if (!wanted) return true;
  try {
    const ok = globalShortcut.register(wanted, () => toggleLauncherWindow());
    if (ok) activeLauncherAccel = wanted;
    return ok;
  } catch {
    return false;
  }
}

// ---------- phone / LAN ----------
async function phoneInfo(): Promise<void> {
  if (!cfg.lan) {
    const r = await dialog.showMessageBox({
      type: "info",
      title: L("Akses dari HP", "Phone access"),
      message: L("Akses dari HP sedang mati", "Phone access is off"),
      detail: L("Saat ini Raffia hanya bisa dibuka dari PC ini. Nyalakan agar aplikasi Raffia di HP bisa terhubung lewat Wi-Fi yang sama atau Tailscale.", "Right now Raffia can only be opened from this PC. Turn it on so the Raffia app on your phone can connect over the same Wi-Fi or Tailscale."),
      buttons: [L("Nyalakan", "Turn on"), L("Tutup", "Close")],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response === 0) await setLan(true);
    return;
  }
  const urls = activePort ? lanUrls(activePort) : [];
  const list = urls.length ? urls.join("\n") : L("(PC ini belum terhubung ke jaringan)", "(this PC is not connected to a network)");
  const r = await dialog.showMessageBox({
    type: "info",
    title: L("Akses dari HP", "Phone access"),
    message: L("Hubungkan aplikasi Raffia di HP", "Connect the Raffia app on your phone"),
    detail:
      L(
        `Di HP, buka Raffia → isi Server URL dengan salah satu alamat ini (Wi-Fi yang sama atau Tailscale):\n\n${list}\n\n` +
          `Access Token:\n${cfg.token}\n\nLebih mudah: buka Settings → Akses dari HP, lalu pindai QR code-nya dari aplikasi Raffia di HP.\n\n` +
          `Jangan bagikan token ini — siapa pun yang punya token bisa menjalankan perintah di PC kamu.`,
        `On your phone, open Raffia → set Server URL to one of these addresses (same Wi-Fi or Tailscale):\n\n${list}\n\n` +
          `Access Token:\n${cfg.token}\n\nEasier: open Settings → Phone access and scan its QR code from the Raffia app on your phone.\n\n` +
          `Don't share this token — anyone who has it can run commands on your PC.`
      ),
    buttons: [L("Salin alamat & token", "Copy address & token"), L("Tutup", "Close")],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response === 0) clipboard.writeText(`Server URL: ${urls[0] ?? ""}\nAccess Token: ${cfg.token}`);
}

/** Settings → Phone access: the window reloads after the server restarts, so no extra dialog afterwards. */
async function setLan(on: boolean, fromSettings = false): Promise<boolean> {
  if (on) {
    const r = await dialog.showMessageBox({
      type: "question",
      title: L("Akses dari HP", "Phone access"),
      message: L("Izinkan HP terhubung ke Raffia di PC ini?", "Allow phones to connect to Raffia on this PC?"),
      detail:
        L(
          "Raffia akan bisa dibuka dari perangkat lain di jaringan yang sama (atau Tailscale), dilindungi Access Token.\n\n" +
            (IS_WIN ? "Windows mungkin menampilkan peringatan Firewall — pilih Allow untuk jaringan Private." : "Kalau firewall aktif (mis. ufw), izinkan port Raffia untuk jaringan lokal."),
          "Raffia can then be opened from other devices on the same network (or Tailscale), protected by the Access Token.\n\n" +
            (IS_WIN ? "Windows may show a Firewall warning — choose Allow for Private networks." : "If a firewall is on (e.g. ufw), allow Raffia's port for the local network.")
        ),
      buttons: [L("Nyalakan", "Turn on"), L("Batal", "Cancel")],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response !== 0) {
      buildTray();
      return false;
    }
  }
  if (!(await confirmWhileBusy("restart"))) {
    buildTray();
    return false;
  }
  cfg.lan = on;
  save();
  await restartServer(on ? L("Membuka akses dari HP…", "Opening phone access…") : L("Menutup akses dari HP…", "Closing phone access…"));
  if (on && origin && !fromSettings) await phoneInfo();
  return true;
}

async function resetToken(fromSettings = false): Promise<boolean> {
  const r = await dialog.showMessageBox({
    type: "warning",
    title: L("Ganti Access Token", "Change Access Token"),
    message: L("Buat token baru?", "Create a new token?"),
    detail: L("HP yang sudah terhubung harus memasukkan token baru.", "Phones that are already connected must enter the new token."),
    buttons: [L("Ganti token", "Change token"), L("Batal", "Cancel")],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return false;
  if (cfg.lan && !(await confirmWhileBusy("restart"))) return false;
  cfg.token = newToken();
  save();
  if (cfg.lan) {
    await restartServer(L("Memasang token baru…", "Applying the new token…"));
    if (origin && !fromSettings) await phoneInfo();
  }
  return true;
}

// ---------- work folder ----------
async function chooseWorkspace(): Promise<void> {
  const r = await dialog.showOpenDialog({
    title: L("Pilih folder kerja Raffia", "Choose Raffia's work folder"),
    defaultPath: cfg.workspace,
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return;
  if (!(await confirmWhileBusy("restart"))) return;
  cfg.workspace = r.filePaths[0];
  save();
  await restartServer(L("Pindah folder kerja…", "Switching work folder…"));
}

// ---------- start with Windows / at login ----------
const loginArgs = ["--hidden"];
const AUTOSTART_FILE = linuxAutostartFile();
function startsWithSystem(): boolean {
  if (!app.isPackaged) return false;
  if (process.platform === "linux") return fs.existsSync(AUTOSTART_FILE);
  return app.getLoginItemSettings({ args: loginArgs }).openAtLogin;
}
function setStartsWithSystem(on: boolean): void {
  if (process.platform === "linux") {
    try {
      if (on) {
        fs.mkdirSync(path.dirname(AUTOSTART_FILE), { recursive: true });
        // The AppImage file itself (its mount path changes every run), else the installed binary
        fs.writeFileSync(AUTOSTART_FILE, linuxAutostartEntry(APPIMAGE ?? process.execPath, appImageSwitches(APPIMAGE)));
      } else {
        fs.rmSync(AUTOSTART_FILE, { force: true });
      }
    } catch (e) {
      void dialog.showMessageBox({ type: "error", message: L("Gagal mengatur jalan otomatis.", "Could not change start at login."), detail: String((e as Error)?.message ?? e) });
    }
  } else {
    app.setLoginItemSettings({ openAtLogin: on, args: loginArgs });
  }
  buildTray();
}

/** Linux: keep the autostart entry pointing at the current AppImage (updates save it under a new name). */
function refreshAutostart(file = APPIMAGE): void {
  if (process.platform !== "linux" || !file || !fs.existsSync(AUTOSTART_FILE)) return;
  try {
    const entry = linuxAutostartEntry(file, appImageSwitches(file));
    if (fs.readFileSync(AUTOSTART_FILE, "utf8") !== entry) fs.writeFileSync(AUTOSTART_FILE, entry);
  } catch {
    /* not fatal: the user can switch it off and on again in the tray */
  }
}

// ---------- in-app updates ----------
function updateLog(line: string): void {
  try {
    fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true });
    fs.appendFileSync(UPDATE_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never break updates */
  }
}

/** Repo, GitHub token and the on/off switch, from the running agent (Settings → General → Updates). */
async function updateFeed(): Promise<UpdateFeed | null> {
  if (!origin) return null;
  try {
    const res = await fetch(`${origin}/api/desktop/update-feed`, {
      headers: { "X-Raffia-Desktop-Key": DESKTOP_KEY, ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const f = (await res.json()) as Partial<UpdateFeed>;
    if (typeof f.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(f.repo)) return null;
    return { repo: f.repo, token: typeof f.token === "string" ? f.token : "", autoInstall: f.autoInstall !== false };
  } catch {
    return null;
  }
}

/** Kendali PC's emergency stop: works while another app is in front (the agent may be clicking in it). */
const PC_STOP_SHORTCUT = "Control+Alt+Shift+Backspace";

/** The stop shortcut was pressed: every reply operating an app stops (POST /api/pc/stop). */
async function stopPcControl(): Promise<void> {
  if (!origin) return;
  let stopped = 0;
  try {
    const res = await fetch(`${origin}/api/pc/stop`, {
      method: "POST",
      headers: { "X-Raffia-Desktop-Key": DESKTOP_KEY, ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}) },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) stopped = Number(((await res.json()) as { stopped?: unknown }).stopped) || 0;
  } catch {
    /* server down: nothing is operating the PC anyway */
  }
  if (stopped > 0 && Notification.isSupported()) {
    new Notification({
      title: "Raffia",
      body: L("Kendali PC dihentikan. Agent tidak akan klik atau ketik lagi.", "PC control stopped. The agent won't click or type anymore."),
      icon: icon("window"),
    }).show();
  }
}

/** Is an agent working (chat, phone / editor session, "Check now" tests, a scheduled task)? null = server down. */
async function agentBusy(): Promise<DesktopBusy | null> {
  if (!origin) return null;
  try {
    const res = await fetch(`${origin}/api/desktop/busy`, {
      headers: { "X-Raffia-Desktop-Key": DESKTOP_KEY, ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}) },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const b = (await res.json()) as Partial<DesktopBusy>;
    return { busy: b.busy === true, chats: Number(b.chats) || 0, checks: Number(b.checks) || 0, schedules: Number(b.schedules) || 0 };
  } catch {
    return null;
  }
}

/** "What is still running" for the quit question. */
function busyText(b: DesktopBusy): string {
  const parts: string[] = [];
  if (b.chats) parts.push(L(`${b.chats} sesi chat`, b.chats === 1 ? "1 chat session" : `${b.chats} chat sessions`));
  if (b.checks) parts.push(L("tes proyek (Cek sekarang)", "project tests (Check now)"));
  if (b.schedules) parts.push(L("tugas terjadwal", "a scheduled task"));
  return parts.join(", ");
}

let askingQuit = false;
/** Quit, but ask first while an agent is working so its work is not cut off by accident. */
async function confirmQuit(): Promise<boolean> {
  return confirmWhileBusy("quit");
}

/**
 * Quitting or restarting the server (tray / menu "Restart server", phone access, new token, another work folder)
 * stops whatever the agent is doing: ask first while it works. true = go ahead.
 */
async function confirmWhileBusy(kind: "quit" | "restart"): Promise<boolean> {
  if (askingQuit) return false;
  const b = await agentBusy();
  if (!b?.busy) return true;
  askingQuit = true;
  try {
    const isQuit = kind === "quit";
    const opts: Electron.MessageBoxOptions = {
      type: "warning",
      title: "Raffia",
      message: isQuit
        ? L("Agent masih bekerja. Tetap keluar?", "An agent is still working. Quit anyway?")
        : L("Agent masih bekerja. Tetap mulai ulang server?", "An agent is still working. Restart the server anyway?"),
      detail: isQuit
        ? L(
            `Masih berjalan: ${busyText(b)}. Kalau Raffia ditutup sekarang, pekerjaannya berhenti di tengah jalan.`,
            `Still running: ${busyText(b)}. Quitting now stops this work halfway.`
          )
        : L(
            `Masih berjalan: ${busyText(b)}. Kalau server dimulai ulang sekarang, pekerjaannya berhenti di tengah jalan.`,
            `Still running: ${busyText(b)}. Restarting the server now stops this work halfway.`
          ),
      buttons: isQuit
        ? [L("Tetap keluar", "Quit anyway"), L("Batal", "Cancel")]
        : [L("Tetap mulai ulang", "Restart anyway"), L("Batal", "Cancel")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : null;
    const r = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  } finally {
    askingQuit = false;
  }
}

let readyNotified = "";
let trayUpdateKey = "";
function onUpdateState(s: DesktopUpdateState): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && isAppUrl(w.webContents.getURL())) w.webContents.send("raffia:update:state", s);
  }
  // The tray menu shows the update too: rebuild it when its part changes (ready / waiting for the agent / installing)
  const key = `${s.stage}|${s.version ?? ""}|${s.waiting === true}|${s.installing === true}`;
  if (key !== trayUpdateKey) {
    trayUpdateKey = key;
    buildTray();
  }
  if (s.stage === "ready" && s.version && readyNotified !== s.version) {
    readyNotified = s.version;
    buildTray();
    // The window shows its own banner; tell the user when Raffia only sits in the tray
    if ((!win || !win.isVisible()) && Notification.isSupported()) {
      const n = new Notification({
        title: L(`Raffia ${s.version} siap dipasang`, `Raffia ${s.version} is ready to install`),
        body: L("Buka Raffia lalu pilih Restart sekarang, atau biarkan: dipasang saat Raffia ditutup.", "Open Raffia and choose Restart now, or leave it: it installs when Raffia quits."),
        icon: icon("window"),
      });
      n.on("click", showWindow);
      n.show();
    }
  }
}

const updater = new DesktopUpdater({
  current: app.getVersion(),
  unsupported: detectSupport({ packaged: app.isPackaged, platform: process.platform, appImage: APPIMAGE }),
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  load: () => (require("electron-updater") as { autoUpdater: UpdaterLike }).autoUpdater,
  feed: updateFeed,
  busy: async () => (await agentBusy())?.busy ?? null,
  onState: onUpdateState,
  ...(APPIMAGE
    ? {
        relaunch: (file: string | undefined) => {
          const target = file && fs.existsSync(file) ? file : APPIMAGE!;
          updateLog(`[update] relaunch ${target}`);
          app.relaunch({ execPath: target, args: [] });
        },
        onAppImageRenamed: (file: string) => refreshAutostart(file),
      }
    : {}),
  beforeInstall: async () => {
    quitting = true;
    // The agent runs as a second Raffia process: stop it first so the installer can replace every file
    await Promise.race([server.stop(), new Promise((r) => setTimeout(r, 8000))]);
  },
  log: updateLog,
});

/** IPC from the window: only the Raffia page itself may ask (not a splash/error page or another site). */
function fromApp(e: Electron.IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? "";
  return isAppUrl(url) && !isPreviewUrl(url);
}
ipcMain.handle("raffia:update:get", (e) => (fromApp(e) ? updater.get() : null));
ipcMain.handle("raffia:update:check", async (e) => {
  if (!fromApp(e)) return null;
  await updater.check();
  return updater.get();
});
ipcMain.handle("raffia:update:refresh", async (e) => {
  if (!fromApp(e)) return null;
  await updater.refresh();
  return updater.get();
});
ipcMain.handle("raffia:update:restart", (e) => (fromApp(e) ? updater.restart() : false));
ipcMain.handle("raffia:update:cancel-wait", (e) => (fromApp(e) ? updater.cancelWait() : false));
// Settings → Phone access (QR code): the token only goes to the Raffia page itself
ipcMain.handle("raffia:phone:get", (e) => (fromApp(e) ? { lan: cfg.lan, token: activeToken, port: activePort } : null));
ipcMain.handle("raffia:phone:set-lan", (e, on: unknown) => (fromApp(e) ? setLan(on === true, true) : false));
ipcMain.handle("raffia:phone:reset-token", (e) => (fromApp(e) ? resetToken(true) : false));
// Right panel: open a result file in its own program, or show it in the file manager
/** Programs and scripts are never started from the panel (a click must not run what the agent wrote); they can be shown in the folder. */
const NO_OPEN_EXT = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|mjs|cjs|wsf|wsh|hta|msi|msp|scr|pif|cpl|lnk|reg|jar|sh|bash|zsh|command|appimage|desktop|run|bin|py|pyw|rb|pl|php|app|deb|rpm|apk|dll|so|dylib|url|scf|inf|chm|msc|ws|vb|vbscript|application|appref-ms|gadget|xll|iqy|slk|settingcontent-ms|library-ms|search-ms|diagcab|psd1|ps1xml|mst|sys|drv|ocx|cab|pyz|pyc)$/i;
function workspaceFile(rel: unknown): string | null {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return null;
  const root = path.resolve(ensureWorkspace());
  const abs = path.resolve(root, rel);
  const r = path.relative(root, abs);
  if (!r || r.startsWith("..") || path.isAbsolute(r) || !fs.existsSync(abs)) return null;
  // A symlink may not lead out of the work folder
  const real = path.relative(fs.realpathSync(root), fs.realpathSync(abs));
  return real && !real.startsWith("..") && !path.isAbsolute(real) ? abs : null;
}
/** Only the Raffia page itself, never a frame inside it (website previews run in an iframe) */
function fromAppTop(e: Electron.IpcMainInvokeEvent): boolean {
  return fromApp(e) && e.senderFrame?.parent === null;
}
ipcMain.handle("raffia:file:open", async (e, rel: unknown) => {
  const abs = fromAppTop(e) ? workspaceFile(rel) : null;
  if (!abs || NO_OPEN_EXT.test(abs) || fs.statSync(abs).isDirectory()) return false;
  return (await shell.openPath(abs)) === "";
});
// Sidebar / right panel: the work folder ("" = its root) or a folder inside it, opened in the file manager
// Both answer false instead of failing (folder gone, no file manager), so the app can say it did not work
ipcMain.handle("raffia:folder:open", async (e, rel: unknown) => {
  if (!fromAppTop(e)) return false;
  try {
    const abs = rel === "" ? path.resolve(ensureWorkspace()) : workspaceFile(rel);
    if (!abs || !fs.statSync(abs).isDirectory()) return false;
    return (await shell.openPath(abs)) === "";
  } catch {
    return false;
  }
});
ipcMain.handle("raffia:file:show", (e, rel: unknown) => {
  try {
    const abs = fromAppTop(e) ? workspaceFile(rel) : null;
    if (!abs) return false;
    shell.showItemInFolder(abs);
    return true;
  } catch {
    return false;
  }
});
// A clicked notification (reply done / needs approval) brings the window back, also from the tray
ipcMain.handle("raffia:window:show", (e) => {
  if (!fromAppTop(e)) return false;
  showWindow();
  return true;
});
// Settings → Browser → download folder: the system "choose folder" window (only the path comes back)
ipcMain.handle("raffia:dialog:pick-folder", async (e, defaultPath: unknown) => {
  if (!fromAppTop(e)) return null;
  const start = typeof defaultPath === "string" && defaultPath.trim() && path.isAbsolute(defaultPath.trim()) ? defaultPath.trim() : app.getPath("downloads");
  const opts: Electron.OpenDialogOptions = {
    title: L("Pilih folder unduhan", "Choose the download folder"),
    defaultPath: start,
    properties: ["openDirectory", "createDirectory"],
  };
  const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
// Settings → Editor (ACP): the command code editors run to use Raffia as their agent
// Settings → General → Performance: start-up time + memory of every Raffia process
ipcMain.handle("raffia:perf:get", (e) => (fromApp(e) ? summarizePerf(marks, app.getAppMetrics()) : null));
ipcMain.handle("raffia:acp:info", (e) => (fromApp(e) ? { ...acpCommand(process.execPath, APPIMAGE), platform: process.platform, packaged: app.isPackaged } : null));
ipcMain.handle("raffia:launcher:get-shortcut", (e) => (fromApp(e) ? (cfg.launcherShortcut ?? DEFAULT_LAUNCHER_SHORTCUT) : null));
ipcMain.handle("raffia:launcher:set-shortcut", (e, combo: unknown) => {
  if (!fromAppTop(e) || typeof combo !== "string") return false;
  const trimmed = combo.trim();
  const accel = trimmed === "" ? "" : toElectronAccelerator(trimmed);
  if (trimmed !== "" && !accel) return false;
  const ok = registerLauncherShortcut(accel);
  if (ok) {
    cfg.launcherShortcut = accel;
    save();
    buildTray();
  }
  return ok;
});
ipcMain.handle("raffia:launcher:hide", (e) => {
  if (!fromApp(e)) return false;
  if (launcherWin && !launcherWin.isDestroyed()) launcherWin.hide();
  return true;
});
ipcMain.handle("raffia:launcher:open-conv", (e, convId: unknown) => {
  if (!fromApp(e)) return false;
  if (launcherWin && !launcherWin.isDestroyed()) launcherWin.hide();
  showWindow();
  const id = typeof convId === "string" ? convId.trim() : "";
  if (id && win && !win.isDestroyed()) {
    const js = `window.dispatchEvent(new CustomEvent("raffia:open-conv", { detail: ${JSON.stringify(id)} }))`;
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", () => void win?.webContents.executeJavaScript(js).catch(() => {}));
    } else {
      void win.webContents.executeJavaScript(js).catch(() => {});
    }
  }
  return true;
});
ipcMain.handle("raffia:launcher:start-task", (e, prompt: unknown) => {
  if (!fromApp(e)) return false;
  const text = typeof prompt === "string" ? prompt.trim() : "";
  if (!text) return false;
  if (launcherWin && !launcherWin.isDestroyed()) launcherWin.hide();
  showWindow();
  if (win && !win.isDestroyed()) {
    const js = `window.dispatchEvent(new CustomEvent("raffia:start-task", { detail: ${JSON.stringify(text)} }))`;
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", () => void win?.webContents.executeJavaScript(js).catch(() => {}));
    } else {
      void win.webContents.executeJavaScript(js).catch(() => {});
    }
  }
  return true;
});

// ---------- tray & menu ----------
/** The update in the tray menu: install it, or — while it waits for the agent to finish — that wait with "Cancel". */
function trayUpdateItems(s: DesktopUpdateState): MenuItemConstructorOptions[] {
  if (s.stage !== "ready") return [];
  const v = s.version ?? "";
  if (s.installing) return [{ label: L(`Memasang versi ${v}…`, `Installing version ${v}…`), enabled: false }];
  if (s.waiting) {
    return [
      { label: L(`Menunggu agent selesai, lalu restart (versi ${v})`, `Waiting for the agent to finish, then restarting (version ${v})`), enabled: false },
      { label: L("Batalkan restart", "Cancel the restart"), click: () => void updater.cancelWait() },
    ];
  }
  return [{ label: L(`Restart untuk memasang versi ${v}`, `Restart to install version ${v}`), click: () => void updater.restart() }];
}

function buildTray(): void {
  if (!tray) return;
  const status = origin
    ? cfg.lan
      ? L(`Jalan · port ${activePort} · HP diizinkan`, `Running · port ${activePort} · phones allowed`)
      : L(`Jalan · port ${activePort} · hanya PC ini`, `Running · port ${activePort} · this PC only`)
    : L("Server tidak jalan", "Server is not running");
  const template: MenuItemConstructorOptions[] = [
    { label: `Raffia ${app.getVersion()}`, enabled: false },
    { label: status, enabled: false },
    ...trayUpdateItems(updater.get()),
    { type: "separator" },
    { label: L("Buka Raffia", "Open Raffia"), click: showWindow },
    { label: L("Peluncur cepat…", "Quick launcher…"), click: toggleLauncherWindow },
    { label: L("Buka di browser", "Open in browser"), enabled: Boolean(origin) && !activeToken, click: () => void shell.openExternal(`${origin}/`) },
    { type: "separator" },
    { label: L("Akses dari HP (LAN/Tailscale)", "Phone access (LAN/Tailscale)"), type: "checkbox", checked: cfg.lan, click: (item) => void setLan(item.checked) },
    { label: L("Info koneksi HP…", "Phone connection info…"), click: () => void phoneInfo() },
    { label: L("Ganti Access Token…", "Change Access Token…"), enabled: Boolean(cfg.token), click: () => void resetToken() },
    { type: "separator" },
    {
      label: L("Folder kerja", "Work folder"),
      submenu: [
        { label: cfg.workspace, enabled: false },
        { label: IS_WIN ? L("Buka di Explorer", "Open in Explorer") : L("Buka di file manager", "Open in file manager"), click: () => void shell.openPath(ensureWorkspace()) },
        { label: L("Ganti folder…", "Change folder…"), click: () => void chooseWorkspace() },
      ],
    },
    {
      label: IS_WIN ? L("Jalan otomatis saat Windows nyala", "Start automatically with Windows") : L("Jalan otomatis saat login", "Start automatically at login"),
      type: "checkbox",
      enabled: app.isPackaged,
      checked: startsWithSystem(),
      click: (item) => setStartsWithSystem(item.checked),
    },
    {
      label: L("Tutup jendela = tetap jalan di tray", "Closing the window keeps it in the tray"),
      type: "checkbox",
      checked: cfg.closeToTray,
      click: (item) => {
        cfg.closeToTray = item.checked;
        save();
      },
    },
    { type: "separator" },
    { label: L("Mulai ulang server", "Restart server"), click: () => void restartServerAsked() },
    { label: L("Buka log server", "Open server log"), click: () => void shell.openPath(LOG_FILE) },
    { label: L("Buka folder data", "Open data folder"), click: () => void shell.openPath(USER_DATA) },
    { type: "separator" },
    { label: L("Keluar", "Quit"), click: () => void quit() },
  ];
  tray.setToolTip(`Raffia — ${status}`);
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function buildAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Raffia",
      submenu: [
        { label: L("Info koneksi HP…", "Phone connection info…"), click: () => void phoneInfo() },
        { label: L("Ganti folder kerja…", "Change work folder…"), click: () => void chooseWorkspace() },
        { label: L("Mulai ulang server", "Restart server"), click: () => void restartServerAsked() },
        { label: L("Buka log server", "Open server log"), click: () => void shell.openPath(LOG_FILE) },
        { type: "separator" },
        { label: L("Keluar", "Quit"), accelerator: "CmdOrCtrl+Q", click: () => void quit() },
      ],
    },
    { role: "editMenu", label: "Edit" },
    {
      label: L("Tampilan", "View"),
      submenu: [
        { role: "reload", label: L("Muat ulang", "Reload") },
        { role: "forceReload", label: L("Muat ulang paksa", "Force reload") },
        { role: "toggleDevTools", label: "Developer tools" },
        { type: "separator" },
        { role: "resetZoom", label: L("Ukuran normal", "Actual size") },
        { role: "zoomIn", label: L("Perbesar", "Zoom in") },
        { role: "zoomOut", label: L("Perkecil", "Zoom out") },
        { type: "separator" },
        { role: "togglefullscreen", label: L("Layar penuh", "Full screen") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Tray / menu "Quit", or closing the window when it does not go to the tray: asks first while an agent works. */
async function quit(): Promise<void> {
  if (quitting) return;
  if (!(await confirmQuit())) return;
  quitting = true;
  app.quit();
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second launch shows the window — except a hidden one (login autostart, or a code editor waking Raffia over ACP).
  app.on("second-instance", (_e, argv) => {
    if (!argv.includes("--hidden")) showWindow();
  });
  app.setAppUserModelId(APP_ID);

  app.whenReady().then(async () => {
    // The packaged app always runs the matching UI version; a cached PWA shell would mask updates.
    // Runs alongside the window + server start; the app page waits for it (bootServer).
    storageReady = session.defaultSession.clearStorageData({ storages: ["serviceworkers", "cachestorage"] }).catch(() => {});
    // AppImage moved or updated under a new name: start at login keeps working
    refreshAutostart();

    // The window talks to our own server: attach the LAN token so the UI never has to ask for it.
    session.defaultSession.webRequest.onBeforeSendHeaders((details, cb) => {
      if (activeToken && isAppUrl(details.url)) details.requestHeaders.Authorization = `Bearer ${activeToken}`;
      cb({ requestHeaders: details.requestHeaders });
    });
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
      const ok = ["media", "clipboard-read", "clipboard-sanitized-write", "notifications", "fullscreen"].includes(permission);
      cb(ok && isAppUrl(wc.getURL()));
    });

    setLang(resolveLang(cfg.uiLang, app.getLocale()));
    buildAppMenu();
    tray = new Tray(icon("tray"));
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    buildTray();

    // The system shuts down or logs out (Linux): never hold it up with a question (powerMonitor needs the app ready)
    powerMonitor.on("shutdown", () => {
      quitting = true;
    });

    // Kendali PC (Windows): stop the agent operating apps even while another app is in front
    if (process.platform === "win32" && !globalShortcut.register(PC_STOP_SHORTCUT, () => void stopPcControl())) {
      console.error(`Pintasan ${PC_STOP_SHORTCUT} sudah dipakai aplikasi lain.`);
    }
    registerLauncherShortcut();

    createWindow(startHidden);
    await bootServer();
  });

  app.on("activate", () => showWindow());
  // A quit that didn't come through our own Quit (the OS, a second "quit" from the dock / taskbar menu, Ctrl+Q
  // handlers of other code): ask first while an agent works, like the tray's Quit does
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault();
    void quit();
  });
  app.on("window-all-closed", () => {
    if (!cfg.closeToTray || !tray) void quit();
  });

  let stopped = false;
  app.on("will-quit", (e) => {
    if (stopped) return;
    e.preventDefault();
    updater.stop();
    globalShortcut.unregisterAll();
    clearServerState();
    void server.stop().finally(() => {
      stopped = true;
      tray?.destroy();
      app.quit();
    });
  });
}
