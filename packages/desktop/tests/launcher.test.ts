import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAUNCHER_SHORTCUT,
  defaultConfig,
  loadConfig,
  normalizeConfig,
  saveConfig,
  toElectronAccelerator,
} from "../src/config";

describe("Quick Launcher shortcut & config (#8, #19)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-launcher-test-"));
  const docs = path.join(tmp, "Documents");

  it("converts web Mod+/Ctrl+ combos into Electron accelerators cleanly", () => {
    expect(toElectronAccelerator("Mod+Shift+Space")).toBe("CommandOrControl+Shift+Space");
    expect(toElectronAccelerator("Ctrl+Alt+K")).toBe("CommandOrControl+Alt+K");
    expect(toElectronAccelerator("Alt+Space")).toBe("Alt+Space");
    expect(toElectronAccelerator("")).toBe("");
    expect(toElectronAccelerator("   ")).toBe("");
  });

  it("persists custom launcherShortcut in desktop.json and falls back to default", () => {
    const def = defaultConfig(docs);
    expect(def.launcherShortcut ?? DEFAULT_LAUNCHER_SHORTCUT).toBe(DEFAULT_LAUNCHER_SHORTCUT);

    const file = path.join(tmp, "desktop.json");
    const custom = normalizeConfig({ ...def, launcherShortcut: "Mod+Alt+Space" }, docs);
    expect(custom.launcherShortcut).toBe("CommandOrControl+Alt+Space");

    saveConfig(file, custom);
    expect(loadConfig(file, docs).launcherShortcut).toBe("CommandOrControl+Alt+Space");

    // Empty string disables global shortcut intentionally when unbound by user
    const disabled = normalizeConfig({ ...def, launcherShortcut: "" }, docs);
    expect(disabled.launcherShortcut).toBe("");
  });

  it("wires PRELOAD (preload.js) and raffia:launcher:start-task IPC in Electron main & preload (#19)", () => {
    const srcDir = path.resolve(__dirname, "../src");
    const appSrc = fs.readFileSync(path.join(srcDir, "app.ts"), "utf8");
    const preloadSrc = fs.readFileSync(path.join(srcDir, "preload.ts"), "utf8");

    expect(appSrc).not.toContain("preload.cjs");
    expect(appSrc).toContain("preload: PRELOAD");
    expect(appSrc).toContain('ipcMain.handle("raffia:launcher:start-task"');
    expect(preloadSrc).toContain('ipcRenderer.invoke("raffia:launcher:start-task"');
  });
});
