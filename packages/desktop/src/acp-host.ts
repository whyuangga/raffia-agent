/**
 * `Raffia acp`: the editor (Zed, JetBrains, …) started Raffia as its ACP agent.
 *
 * No window and no tray here. This process runs the agent's ACP bridge as plain Node (ELECTRON_RUN_AS_NODE)
 * on the editor's stdin/stdout, and the bridge talks to the Raffia app running in the tray — starting it
 * when it is not running yet. It stays alive as long as the bridge (an AppImage stays mounted meanwhile).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { loadConfig } from "./config.js";
import { resolveLang } from "./i18n.js";
import { appImageSwitches } from "./acp-args.js";

export const SERVER_STATE_FILE = "server.json";

export function runAcpHost(): void {
  if (!app.isPackaged) app.setPath("userData", path.join(app.getPath("appData"), "Raffia-dev"));
  app.disableHardwareAcceleration();
  // No windows ever open here; keep running until the bridge ends
  app.on("window-all-closed", () => {});

  const userData = app.getPath("userData");
  const appDir = app.getAppPath();
  const staged = path.join(appDir, "node_modules", "@raffia", "agent", "dist", "acp", "main.js");
  const agentAcp = fs.existsSync(staged) ? staged : path.resolve(appDir, "..", "agent", "dist", "acp", "main.js");
  const cfg = loadConfig(path.join(userData, "desktop.json"), app.getPath("documents"));
  const lang = resolveLang(cfg.uiLang, Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG || "");
  // Start the normal app hidden in the tray when it is not running
  const appImage = process.env.APPIMAGE || undefined;
  const launch = app.isPackaged
    ? [appImage || process.execPath, "--hidden", ...appImageSwitches(appImage)]
    : [process.execPath, appDir, "--hidden"];

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    RAFFIA_AGENT_ACP: agentAcp,
    RAFFIA_DESKTOP_STATE: path.join(userData, SERVER_STATE_FILE),
    RAFFIA_ACP_STATE: path.join(userData, "acp.json"),
    RAFFIA_LAUNCH: JSON.stringify(launch),
    RAFFIA_LANG: lang,
    RAFFIA_APP_VERSION: app.getVersion(),
  };
  const child = spawn(process.execPath, [path.join(__dirname, "acp-entry.js")], { stdio: "inherit", env, windowsHide: true });
  child.on("error", (e) => {
    process.stderr.write(`Raffia ACP: ${e.message}\n`);
    app.exit(1);
  });
  child.on("exit", (code) => app.exit(code ?? 0));
  const stop = () => child.kill();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
