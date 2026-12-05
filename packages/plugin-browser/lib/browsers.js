/**
 * Which Chromium browser Raffia drives: Chrome, Edge, Brave or Helium (a light, privacy-first Chromium with a
 * built-in ad blocker). "auto" takes the first one installed. Each browser gets its own Raffia profile folder so
 * logins never mix.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
export const BROWSER_KINDS = ["auto", "chrome", "edge", "brave", "helium"];
export const BROWSER_LABEL = {
    chrome: "Chrome",
    edge: "Edge",
    brave: "Brave",
    helium: "Helium",
};
export function normalizeKind(v) {
    const s = String(v ?? "").trim().toLowerCase();
    return BROWSER_KINDS.includes(s) ? s : "auto";
}
/** Raffia's own profile folder for a browser (Chrome keeps the original ~/.raffia-chrome-profile). */
export function profileDirFor(kind, home = os.homedir()) {
    return path.join(home, `.raffia-${kind}-profile`);
}
/** Guess the browser from its executable path (for "auto" and custom paths). Chromium counts as Chrome. */
export function kindOfExecutable(p) {
    const s = p.toLowerCase().replace(/\\/g, "/");
    if (s.includes("helium"))
        return "helium";
    if (s.includes("edge"))
        return "edge";
    if (s.includes("brave"))
        return "brave";
    return "chrome";
}
const hostEnv = () => ({ platform: process.platform, env: process.env, home: os.homedir() });
/** Install locations to try, per browser, in order of preference. */
export function candidatesFor(kind, e = hostEnv()) {
    const { platform, env, home } = e;
    if (platform === "win32") {
        const join = path.win32.join;
        const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
        const rel = {
            chrome: ["Google\\Chrome\\Application\\chrome.exe", "Chromium\\Application\\chrome.exe"],
            edge: ["Microsoft\\Edge\\Application\\msedge.exe"],
            brave: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
            // Helium's installer: %PROGRAMFILES%\imput\Helium (all users) or %LOCALAPPDATA%\imput\Helium (per user)
            helium: ["imput\\Helium\\Application\\chrome.exe"],
        };
        return roots.flatMap((r) => rel[kind].map((p) => join(r, p)));
    }
    if (platform === "darwin") {
        const apps = {
            chrome: ["Google Chrome", "Chromium", "Google Chrome Canary"],
            edge: ["Microsoft Edge"],
            brave: ["Brave Browser"],
            helium: ["Helium"],
        };
        return apps[kind].flatMap((app) => [
            `/Applications/${app}.app/Contents/MacOS/${app}`,
            path.posix.join(home, `Applications/${app}.app/Contents/MacOS/${app}`),
        ]);
    }
    const names = {
        chrome: ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"],
        edge: ["microsoft-edge", "microsoft-edge-stable"],
        brave: ["brave-browser", "brave"],
        helium: ["helium", "helium-browser"],
    };
    const dirs = (env.PATH ?? "/usr/bin:/usr/local/bin").split(":").filter(Boolean);
    const extra = {
        chrome: ["/snap/bin/chromium", "/var/lib/flatpak/exports/bin/com.google.Chrome", "/var/lib/flatpak/exports/bin/org.chromium.Chromium"],
        edge: ["/var/lib/flatpak/exports/bin/com.microsoft.Edge"],
        brave: ["/snap/bin/brave", "/var/lib/flatpak/exports/bin/com.brave.Browser"],
        helium: [
            "/opt/helium/helium-wrapper",
            "/var/lib/flatpak/exports/bin/net.imput.helium",
            path.posix.join(home, ".local/share/flatpak/exports/bin/net.imput.helium"),
            path.posix.join(home, "Applications/helium.AppImage"),
            path.posix.join(home, "Applications/Helium.AppImage"),
        ],
    };
    return [...names[kind].flatMap((n) => dirs.map((d) => path.posix.join(d, n))), ...extra[kind]];
}
/** Search order for "auto": the old default trio first, Helium last (it is opt-in). */
const AUTO_ORDER = ["chrome", "edge", "brave", "helium"];
/**
 * Absolute path of the browser to start, or null. A custom path (`preferred`) always wins; CHROME_BIN counts for
 * "auto" and "chrome".
 */
export function findBrowser(kind = "auto", preferred, exists = existsSync, e = hostEnv()) {
    const list = [];
    if (preferred)
        list.push(preferred);
    if ((kind === "auto" || kind === "chrome") && e.env.CHROME_BIN)
        list.push(e.env.CHROME_BIN);
    for (const k of kind === "auto" ? AUTO_ORDER : [kind])
        list.push(...candidatesFor(k, e));
    return list.find((p) => exists(p)) ?? null;
}
