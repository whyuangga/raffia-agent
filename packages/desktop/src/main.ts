/**
 * Raffia desktop — Electron shell around the Raffia agent.
 *
 * - Starts the agent server in the background (Electron utility process when packaged, system Node in dev)
 * - Opens it in a normal app window; closing keeps Raffia in the system tray
 * - Tray: open, phone (LAN) access with token, work folder, start with Windows, restart server, logs, quit
 *
 * Everything the agent knows (providers, chats, plugins) lives in its own database under the user data folder.
 */
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
  type MenuItemConstructorOptions,
} from "electron";
import { findFreePort, lanUrls, loadConfig, migrateLegacyUserData, migrateLegacyWorkspace, newToken, saveConfig, type DesktopConfig } from "./config.js";
import { errorPage, splashPage } from "./pages.js";
import { RaffiaServer } from "./server.js";
import { L, resolveLang, setLang } from "./i18n.js";

const APP_ID = "com.whyuangga.raffia";

if (!app.isPackaged) {
  // Keep dev data apart from the installed app.
  app.setPath("userData", path.join(app.getPath("appData"), "Raffia-dev"));
}

// Data from the old "Rune" app (%APPDATA%\Rune, or Rune-dev) moves to the new folder once.
try {
  const moved = migrateLegacyUserData(
    path.join(app.getPath("appData"), app.isPackaged ? "Rune" : "Rune-dev"),
    app.getPath("userData")
  );
  if (moved.length) console.log(`Data Rune lama dipindah: ${moved.join(", ")}`);
} catch (e) {
  console.error("Gagal memindah data Rune lama:", e);
}

// ---------- paths ----------
const APP_DIR = app.getAppPath();
const STAGED_AGENT = path.join(APP_DIR, "node_modules", "@raffia", "agent", "dist", "index.js");
const STAGED = fs.existsSync(STAGED_AGENT);
const AGENT_ENTRY = STAGED ? STAGED_AGENT : path.resolve(APP_DIR, "..", "agent", "dist", "index.js");
const WEB_DIST = STAGED ? path.join(APP_DIR, "web") : path.resolve(APP_DIR, "..", "web", "dist");
const ICONS = STAGED ? path.join(APP_DIR, "assets") : path.resolve(APP_DIR, "..", "web", "public", "assets");
const SERVER_ENTRY = path.join(__dirname, "server-entry.js");

const USER_DATA = app.getPath("userData");
const CONFIG_FILE = path.join(USER_DATA, "desktop.json");
const LOG_FILE = path.join(USER_DATA, "logs", "server.log");

let cfg: DesktopConfig = loadConfig(CONFIG_FILE, app.getPath("documents"));
// The old default work folder Documents\Rune becomes Documents\Raffia (only when it is still the default).
try {
  if (migrateLegacyWorkspace(cfg, app.getPath("documents"))) saveConfig(CONFIG_FILE, cfg);
} catch (e) {
  console.error("Gagal memindah folder kerja Rune lama:", e);
}
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let origin = ""; // http://127.0.0.1:<port> once the server is up
let activeToken = ""; // token the running server requires ("" = none)
let activePort = 0;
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
    RAFFIA_WEB_DIST: WEB_DIST,
    RAFFIA_DESKTOP: "1",
    // Installed version, for the "new version available" check (GitHub Releases)
    RAFFIA_APP_VERSION: app.getVersion(),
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
    forkUtility: (modulePath, childEnv, cwd) =>
      utilityProcess.fork(modulePath, [], { env: childEnv, cwd, stdio: "pipe", serviceName: "Raffia server" }),
  });
  activePort = port;
  activeToken = token;
  origin = `http://127.0.0.1:${port}`;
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
  go(`${origin}/`);
  buildTray();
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
    },
  });
  w.once("ready-to-show", () => {
    if (cfg.window?.maximized) w.maximize();
    if (!hidden) w.show();
  });

  // Links to other sites open in the normal browser; the app itself stays in this window.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow", overrideBrowserWindowOptions: { icon: icon("window"), autoHideMenuBar: true } };
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (isAppUrl(url) || url.startsWith("data:")) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });

  let saveTimer: NodeJS.Timeout | undefined;
  const queueSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(rememberBounds, 600);
  };
  w.on("resize", queueSave);
  w.on("move", queueSave);
  w.on("close", (e) => {
    rememberBounds();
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
          `Access Token:\n${cfg.token}\n\nJangan bagikan token ini — siapa pun yang punya token bisa menjalankan perintah di PC kamu.`,
        `On your phone, open Raffia → set Server URL to one of these addresses (same Wi-Fi or Tailscale):\n\n${list}\n\n` +
          `Access Token:\n${cfg.token}\n\nDon't share this token — anyone who has it can run commands on your PC.`
      ),
    buttons: [L("Salin alamat & token", "Copy address & token"), L("Tutup", "Close")],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response === 0) clipboard.writeText(`Server URL: ${urls[0] ?? ""}\nAccess Token: ${cfg.token}`);
}

async function setLan(on: boolean): Promise<void> {
  if (on) {
    const r = await dialog.showMessageBox({
      type: "question",
      title: L("Akses dari HP", "Phone access"),
      message: L("Izinkan HP terhubung ke Raffia di PC ini?", "Allow phones to connect to Raffia on this PC?"),
      detail:
        L(
          "Raffia akan bisa dibuka dari perangkat lain di jaringan yang sama (atau Tailscale), dilindungi Access Token.\n\n" +
            "Windows mungkin menampilkan peringatan Firewall — pilih Allow untuk jaringan Private.",
          "Raffia can then be opened from other devices on the same network (or Tailscale), protected by the Access Token.\n\n" +
            "Windows may show a Firewall warning — choose Allow for Private networks."
        ),
      buttons: [L("Nyalakan", "Turn on"), L("Batal", "Cancel")],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response !== 0) {
      buildTray();
      return;
    }
  }
  cfg.lan = on;
  save();
  await restartServer(on ? L("Membuka akses dari HP…", "Opening phone access…") : L("Menutup akses dari HP…", "Closing phone access…"));
  if (on && origin) await phoneInfo();
}

async function resetToken(): Promise<void> {
  const r = await dialog.showMessageBox({
    type: "warning",
    title: L("Ganti Access Token", "Change Access Token"),
    message: L("Buat token baru?", "Create a new token?"),
    detail: L("HP yang sudah terhubung harus memasukkan token baru.", "Phones that are already connected must enter the new token."),
    buttons: [L("Ganti token", "Change token"), L("Batal", "Cancel")],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return;
  cfg.token = newToken();
  save();
  if (cfg.lan) {
    await restartServer(L("Memasang token baru…", "Applying the new token…"));
    if (origin) await phoneInfo();
  }
}

// ---------- work folder ----------
async function chooseWorkspace(): Promise<void> {
  const r = await dialog.showOpenDialog({
    title: L("Pilih folder kerja Raffia", "Choose Raffia's work folder"),
    defaultPath: cfg.workspace,
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return;
  cfg.workspace = r.filePaths[0];
  save();
  await restartServer(L("Pindah folder kerja…", "Switching work folder…"));
}

// ---------- start with Windows ----------
const loginArgs = ["--hidden"];
function startsWithSystem(): boolean {
  return app.isPackaged && app.getLoginItemSettings({ args: loginArgs }).openAtLogin;
}
function setStartsWithSystem(on: boolean): void {
  app.setLoginItemSettings({ openAtLogin: on, args: loginArgs });
  buildTray();
}

// ---------- tray & menu ----------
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
    { type: "separator" },
    { label: L("Buka Raffia", "Open Raffia"), click: showWindow },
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
        { label: L("Buka di Explorer", "Open in Explorer"), click: () => void shell.openPath(ensureWorkspace()) },
        { label: L("Ganti folder…", "Change folder…"), click: () => void chooseWorkspace() },
      ],
    },
    {
      label: process.platform === "win32" ? L("Jalan otomatis saat Windows nyala", "Start automatically with Windows") : L("Jalan otomatis saat login", "Start automatically at login"),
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
    { label: L("Mulai ulang server", "Restart server"), click: () => void restartServer() },
    { label: L("Buka log server", "Open server log"), click: () => void shell.openPath(LOG_FILE) },
    { label: L("Buka folder data", "Open data folder"), click: () => void shell.openPath(USER_DATA) },
    { type: "separator" },
    { label: L("Keluar", "Quit"), click: () => quit() },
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
        { label: L("Mulai ulang server", "Restart server"), click: () => void restartServer() },
        { label: L("Buka log server", "Open server log"), click: () => void shell.openPath(LOG_FILE) },
        { type: "separator" },
        { label: L("Keluar", "Quit"), accelerator: "CmdOrCtrl+Q", click: () => quit() },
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

function quit(): void {
  quitting = true;
  app.quit();
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.setAppUserModelId(APP_ID);

  app.whenReady().then(async () => {
    // The packaged app always runs the matching UI version; a cached PWA shell would mask updates.
    await session.defaultSession.clearStorageData({ storages: ["serviceworkers", "cachestorage"] }).catch(() => {});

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

    createWindow(startHidden);
    await bootServer();
  });

  app.on("activate", () => showWindow());
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("window-all-closed", () => {
    if (!cfg.closeToTray || !tray) quit();
  });

  let stopped = false;
  app.on("will-quit", (e) => {
    if (stopped) return;
    e.preventDefault();
    void server.stop().finally(() => {
      stopped = true;
      tray?.destroy();
      app.quit();
    });
  });
}
