/**
 * Preload of the Raffia window (sandboxed): the only bridge between the page and the main process.
 * It exposes in-app updates, phone access and the editor (ACP) command as `window.raffiaDesktop`; the main process answers only to the Raffia page
 * itself (see the IPC handlers in app.ts).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { DesktopPerf, DesktopUpdateState } from "@raffia/shared" with { "resolution-mode": "import" };

const STATE = "raffia:update:state";

contextBridge.exposeInMainWorld("raffiaDesktop", {
  platform: process.platform,
  update: {
    get: (): Promise<DesktopUpdateState> => ipcRenderer.invoke("raffia:update:get"),
    check: (): Promise<DesktopUpdateState> => ipcRenderer.invoke("raffia:update:check"),
    /** Settings changed (on/off, token, repo) */
    refresh: (): Promise<DesktopUpdateState> => ipcRenderer.invoke("raffia:update:refresh"),
    /** Install the downloaded version and restart */
    restart: (): Promise<boolean> => ipcRenderer.invoke("raffia:update:restart"),
    /** Stop waiting for the agent to finish (after "Restart now" while it was working) */
    cancelWait: (): Promise<boolean> => ipcRenderer.invoke("raffia:update:cancel-wait"),
    onState: (cb: (s: DesktopUpdateState) => void): (() => void) => {
      const h = (_e: IpcRendererEvent, s: DesktopUpdateState) => cb(s);
      ipcRenderer.on(STATE, h);
      return () => ipcRenderer.removeListener(STATE, h);
    },
  },
  /** Settings → Phone access */
  phone: {
    /** LAN/Tailscale access on/off + the Access Token the running server requires ("" = none) */
    get: (): Promise<{ lan: boolean; token: string; port: number } | null> => ipcRenderer.invoke("raffia:phone:get"),
    /** Asks for confirmation, restarts the server (the window reloads); false = cancelled */
    setLan: (on: boolean): Promise<boolean> => ipcRenderer.invoke("raffia:phone:set-lan", on),
    /** New Access Token (asks for confirmation; connected phones must scan again) */
    resetToken: (): Promise<boolean> => ipcRenderer.invoke("raffia:phone:reset-token"),
  },
  /** Right panel: a workspace file (relative path) in its own program / in the file manager; false = not allowed or failed */
  files: {
    open: (rel: string): Promise<boolean> => ipcRenderer.invoke("raffia:file:open", rel),
    show: (rel: string): Promise<boolean> => ipcRenderer.invoke("raffia:file:show", rel),
    /** A folder of the work folder ("" = the work folder itself) in the file manager */
    openFolder: (rel: string): Promise<boolean> => ipcRenderer.invoke("raffia:folder:open", rel),
  },
  /** Settings → Browser → download folder: the system "choose folder" window; null = cancelled */
  dialogs: {
    pickFolder: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke("raffia:dialog:pick-folder", defaultPath),
  },
  /** Settings → General → Performance: start-up time and memory of the app */
  perf: {
    get: (): Promise<DesktopPerf | null> => ipcRenderer.invoke("raffia:perf:get"),
  },
  /** Notifications (reply done / needs approval): clicking one brings the window back, also from the tray */
  window: {
    show: (): Promise<boolean> => ipcRenderer.invoke("raffia:window:show"),
  },
  /** Settings → Editor (ACP) */
  acp: {
    /** The command + args a code editor runs (`Raffia acp`); null outside the Raffia window */
    info: (): Promise<{ command: string; args: string[]; platform: string; packaged: boolean } | null> => ipcRenderer.invoke("raffia:acp:info"),
  },
  /** #19 Quick launcher (Ctrl+Shift+Space from anywhere) */
  launcher: {
    getShortcut: (): Promise<string | null> => ipcRenderer.invoke("raffia:launcher:get-shortcut"),
    setShortcut: (combo: string): Promise<boolean> => ipcRenderer.invoke("raffia:launcher:set-shortcut", combo),
    hide: (): Promise<boolean> => ipcRenderer.invoke("raffia:launcher:hide"),
    openConversation: (convId?: string): Promise<boolean> => ipcRenderer.invoke("raffia:launcher:open-conv", convId ?? ""),
    startTask: (prompt: string): Promise<boolean> => ipcRenderer.invoke("raffia:launcher:start-task", prompt),
  },
});
