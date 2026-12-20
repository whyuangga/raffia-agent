#!/usr/bin/env node
/**
 * Assemble packages/desktop/app — the folder electron-builder turns into the installer:
 *
 *   app/package.json        app manifest (deps = packed workspace packages)
 *   app/dist/               Electron main process (this package, compiled)
 *   app/web/                built web UI
 *   app/assets/             icons (bronze)
 *   app/node_modules/       production install of @raffia/agent (+ shared, dsh-browser) and the main
 *                           process's own dependencies (electron-updater)
 *
 * Native modules (better-sqlite3) are installed without scripts here; electron-builder rebuilds them
 * for the bundled Electron version.
 *
 * Run after `npm run build` at the repo root.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desk = path.resolve(here, "..");
const root = path.resolve(desk, "../..");
const out = path.join(desk, "app");
const vendor = path.join(out, "vendor");

// better-sqlite3 version used inside the desktop app (must support the bundled Electron).
const BETTER_SQLITE3 = "^13.2.0";

// RAFFIA_APP_VERSION (set by CI: <major>.<minor>.<run number>) overrides the repo version.
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const appVersion = (process.env.RAFFIA_APP_VERSION || rootPkg.version).trim().replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(appVersion)) {
  console.error(`✗ versi aplikasi tidak valid: "${appVersion}" (contoh: 0.1.7)`);
  process.exit(1);
}

const need = [
  ["packages/shared/dist/index.js", "@raffia/shared"],
  ["packages/plugin-browser/lib/index.js", "@raffia/dsh-browser"],
  ["packages/agent/dist/index.js", "@raffia/agent"],
  ["packages/web/dist/index.html", "@raffia/web"],
  ["packages/desktop/dist/main.js", "@raffia/desktop"],
];
for (const [file, pkg] of need) {
  if (!fs.existsSync(path.join(root, file))) {
    console.error(`✗ ${file} belum ada — build ${pkg} dulu (npm run build di root repo).`);
    process.exit(1);
  }
}

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(vendor, { recursive: true });

// 1) Pack the workspace packages exactly like they would be published.
const packed = {};
for (const dir of ["packages/shared", "packages/plugin-browser", "packages/agent"]) {
  const info = JSON.parse(run(`npm pack --json --pack-destination "${vendor}"`, path.join(root, dir)))[0];
  packed[info.name] = `file:vendor/${info.filename}`;
  console.log(`• packed ${info.name}@${info.version} (${info.entryCount} files)`);
}

// 2) App manifest. The main process's runtime dependencies (electron-updater) come from this package.
const deskPkg = JSON.parse(fs.readFileSync(path.join(desk, "package.json"), "utf8"));
const appPkg = {
  name: "raffia-desktop",
  productName: "Raffia Agent",
  version: appVersion,
  description: "Raffia Agent — personal AI agent",
  // An e-mail is required for the Linux .deb maintainer field
  author: { name: "whyuangga", email: "whyuangga@users.noreply.github.com" },
  homepage: "https://github.com/whyuangga/raffia-agent",
  private: true,
  main: "dist/main.js",
  // Linux: Electron uses this as the window's app_id / WM_CLASS, so the running window groups with the
  // menu entry (electron-builder installs it as raffia.desktop, after linux.executableName).
  desktopName: "raffia.desktop",
  dependencies: { ...(deskPkg.dependencies ?? {}), ...packed },
  overrides: { "better-sqlite3": BETTER_SQLITE3 },
};
fs.writeFileSync(path.join(out, "package.json"), `${JSON.stringify(appPkg, null, 2)}\n`);

// 3) Production install (copies, no symlinks; native builds happen in electron-builder).
//    vendor/ stays so `npm ls` keeps resolving; electron-builder.yml leaves it out of the app.
console.log("• npm install (production)…");
run("npm install --omit=dev --install-links --ignore-scripts --no-audit --no-fund", out);

// 3b) Built-in terminal (node-pty, optional): Windows ships prebuilt binaries; elsewhere it is compiled here
//     (N-API, so any Node headers work in Electron too). When that fails the terminal runs in simple mode.
const pty = path.join(out, "node_modules/node-pty");
if (fs.existsSync(pty) && !fs.existsSync(path.join(pty, "prebuilds", `${process.platform}-${process.arch}`))) {
  try {
    console.log("• node-pty: build for this platform…");
    run("npx --yes node-gyp rebuild --release", pty);
    console.log("• node-pty: built");
  } catch {
    console.warn("! node-pty could not be built: the built-in terminal will use simple mode on this platform");
  }
}

// 4) Main process, web UI, icons.
fs.cpSync(path.join(desk, "dist"), path.join(out, "dist"), { recursive: true });
fs.cpSync(path.join(root, "packages/web/dist"), path.join(out, "web"), { recursive: true });
fs.mkdirSync(path.join(out, "assets"), { recursive: true });
for (const f of ["favicon.ico", "favicon-16.png", "favicon-32.png", "favicon-256.png", "favicon-512.png"]) {
  const src = path.join(root, "packages/web/public/assets", f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, "assets", f));
}

const agent = path.join(out, "node_modules/@raffia/agent/dist/index.js");
const builtin = path.join(out, "node_modules/@raffia/dsh-browser/cordis.patch.yml");
const updaterLib = path.join(out, "node_modules/electron-updater/out/main.js");
const preload = path.join(out, "dist/preload.js");
// `Raffia acp` (code editors): host + entry of the main process, ACP bridge of the agent
const acpEntry = path.join(out, "dist/acp-entry.js");
const acpBridge = path.join(out, "node_modules/@raffia/agent/dist/acp/main.js");
for (const f of [agent, builtin, updaterLib, preload, acpEntry, acpBridge]) {
  if (!fs.existsSync(f)) {
    console.error(`✗ hasil staging tidak lengkap: ${path.relative(desk, f)}`);
    process.exit(1);
  }
}
console.log(`✓ staged Raffia ${appVersion} → ${path.relative(root, out)}`);
