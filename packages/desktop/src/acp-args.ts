/** Pure helpers of `Raffia acp` (no electron import, so they are testable in plain Node). */

/** `Raffia acp`, `raffia --acp`, `electron . acp` (dev); Chromium switches around it (AppImage `--no-sandbox`) are fine. */
export function isAcpLaunch(argv: string[]): boolean {
  return argv.slice(1).some((a) => a === "acp" || a === "--acp");
}

/**
 * Chromium switches an AppImage needs when started by something other than its own menu entry (electron-builder
 * starts it with `--no-sandbox` too): the setuid sandbox helper cannot work inside the AppImage mount, and newer
 * distros (Ubuntu 24.04+) block the user-namespace sandbox, so Electron would abort at startup.
 */
export function appImageSwitches(appImage: string | undefined): string[] {
  return appImage ? ["--no-sandbox"] : [];
}

/** The command an editor runs for Raffia: the AppImage file itself (its mount point changes every run), else this executable. */
export function acpCommand(execPath: string, appImage: string | undefined): { command: string; args: string[] } {
  return { command: appImage || execPath, args: ["acp", ...appImageSwitches(appImage)] };
}
