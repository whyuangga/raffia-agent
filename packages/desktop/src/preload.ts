/**
 * Preload of the Raffia window (sandboxed): the only bridge between the page and the main process.
 * It exposes in-app updates as `window.raffiaDesktop`; the main process answers only to the Raffia page
 * itself (see the IPC handlers in main.ts).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { DesktopUpdateState } from "@raffia/shared" with { "resolution-mode": "import" };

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
    onState: (cb: (s: DesktopUpdateState) => void): (() => void) => {
      const h = (_e: IpcRendererEvent, s: DesktopUpdateState) => cb(s);
      ipcRenderer.on(STATE, h);
      return () => ipcRenderer.removeListener(STATE, h);
    },
  },
});
