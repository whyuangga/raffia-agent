/**
 * Kanvas stage 6b: open an existing website / React project from the work folder for visual editing.
 *  - finds projects (package.json with Vite / Next.js / React, or a plain index.html);
 *  - runs `npm install` once (asked first, per the access mode) and `npm run dev` in the background;
 *  - Vite projects get a temporary config in <project>/.raffia/ that adds preview-only markers (file:line on every
 *    JSX tag); the project's own files are not changed;
 *  - the board shows the dev server through a small local proxy that adds the Kanvas picker script to its pages and
 *    passes hot reload through;
 *  - plain HTML needs no server (the workspace preview shows it).
 * Clear reasons for the usual problems: no Node.js, missing packages, a needed .env, a port in use, a crash.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { KanvasDevProject, KanvasDevStatus } from "@raffia/shared";
import { addMarkers } from "./kanvas_dev_markers.js";
import { DEV_CLIENT_JS } from "./kanvas_dev_client.js";
import { killTree, resolveShell, spawnInShell, which } from "./shells.js";
import { getSettings } from "./settings.js";

const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "desain", "vendor", "target"]);
const START_TIMEOUT = 120_000;
const INSTALL_TIMEOUT = 15 * 60_000;
const IDLE_STOP = 10 * 60_000;
const MAX_RUNNING = 2;
const LOG_MAX = 16_000;

export class DevError extends Error {
  constructor(public code: "project" | "node" | "busy") {
    super(code);
  }
}

interface Pkg {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const rel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join("/") || ".";

/** What a folder is (null = not something the Kanvas can open) */
export async function inspectDevProject(root: string, dir: string): Promise<KanvasDevProject | null> {
  const abs = path.resolve(root, dir);
  let pkg: Pkg | null = null;
  try {
    pkg = JSON.parse(await readFile(path.join(abs, "package.json"), "utf8")) as Pkg;
  } catch {
    pkg = null;
  }
  const name = path.basename(abs) || "project";
  if (!pkg) {
    if (!existsSync(path.join(abs, "index.html"))) return null;
    return { dir: rel(root, abs), name, kind: "static", label: "HTML", needsInstall: false, tailwind: false, script: null };
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const dev = pkg.scripts?.dev ?? pkg.scripts?.start ?? null;
  const kind = deps.next ? "next" : deps.vite ? "vite" : null;
  if (!kind || !dev) return null;
  const react = !!deps.react;
  return {
    dir: rel(root, abs),
    name: (typeof pkg.name === "string" && pkg.name.trim()) || name,
    kind,
    label: kind === "next" ? "Next.js" : react ? "React + Vite" : deps.vue ? "Vue + Vite" : deps.svelte ? "Svelte + Vite" : "Vite",
    needsInstall: !existsSync(path.join(abs, "node_modules")),
    tailwind: !!(deps.tailwindcss || deps["@tailwindcss/vite"]),
    script: pkg.scripts?.dev ? "dev" : "start",
  };
}

/** Projects in the work folder (the folder itself, and two levels down) */
export async function findDevProjects(root: string): Promise<KanvasDevProject[]> {
  const out: KanvasDevProject[] = [];
  const walk = async (dir: string, depth: number) => {
    if (out.length >= 40) return;
    const p = await inspectDevProject(root, dir);
    if (p && !(p.kind === "static" && dir === root)) {
      out.push(p);
      if (p.kind !== "static") return;
    }
    if (depth <= 0) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name.startsWith("_") || SKIP.has(e.name)) continue;
      await walk(path.join(dir, e.name), depth - 1);
    }
  };
  await walk(root, 2);
  return out;
}

/** A project folder inside the work folder (no ../, no link leading out) */
export async function devDir(root: string, dir: string): Promise<string> {
  if (typeof dir !== "string" || !dir || dir.includes("\0")) throw new DevError("project");
  const abs = path.resolve(root, dir);
  const realRoot = await realpath(root).catch(() => root);
  const real = await realpath(abs).catch(() => null);
  if (!real || (real !== realRoot && !real.startsWith(realRoot + path.sep))) throw new DevError("project");
  if (!(await stat(real).catch(() => null))?.isDirectory()) throw new DevError("project");
  return abs;
}

/** Why the dev server stopped, from its output */
export function classifyLog(log: string): KanvasDevStatus["problem"] {
  if (/EADDRINUSE|address already in use/i.test(log)) return "port";
  if (/\.env\b|environment variable|missing (required )?env|process\.env\.[A-Z0-9_]+ (is )?(undefined|not set|required)|env var/i.test(log)) return "env";
  if (/Cannot find module|ERR_MODULE_NOT_FOUND|Cannot find package|command not found|is not recognized as an internal|not found: (vite|next)|sh: \d*:? ?(vite|next)/i.test(log)) return "deps";
  return "crash";
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0):(\d{2,5})/;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect({ host: "127.0.0.1", port });
    c.once("connect", () => (c.destroy(), resolve(true)));
    c.once("error", () => resolve(false));
    c.setTimeout(800, () => (c.destroy(), resolve(false)));
  });
}

/** <project>/.raffia/: the Vite config that adds the markers (wraps the project's own config) */
export async function writeViteShim(abs: string, port: number): Promise<string> {
  const dir = path.join(abs, ".raffia");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, ".gitignore"), "*\n", "utf8");
  const own = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs", "vite.config.cts"].find((f) => existsSync(path.join(abs, f)));
  const markers = `import path from "node:path";
export ${addMarkers.toString()}
export function raffiaMarkers() {
  return {
    name: "raffia-markers",
    enforce: "pre",
    apply: "serve",
    transform(code, id) {
      const file = id.split("?")[0];
      if (!/\\.(jsx|tsx)$/.test(file) || file.includes("/node_modules/")) return null;
      const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
      if (rel.startsWith("..")) return null;
      return { code: addMarkers(code, rel), map: null };
    },
  };
}
`;
  await writeFile(path.join(dir, "markers.mjs"), markers, "utf8");
  const config = `// Made by Raffia for the Kanvas preview only. Safe to delete; your own config is used as is.
import { mergeConfig } from "vite";
import { raffiaMarkers } from "./markers.mjs";
${own ? `import own from "../${own}";` : "const own = {};"}
export default async (env) => {
  const base = (typeof own === "function" ? await own(env) : await own) ?? {};
  const cfg = mergeConfig(base, { server: { host: "127.0.0.1", port: ${port}, strictPort: false, open: false } });
  // First of all: React Fast Refresh adds lines on top of the file before the JSX is turned into code
  cfg.plugins = [raffiaMarkers(), ...(cfg.plugins ?? [])];
  return cfg;
};
`;
  await writeFile(path.join(dir, "vite.config.mjs"), config, "utf8");
  return ".raffia/vite.config.mjs";
}

/** <project>/.raffia/: the Next.js preload + JSX marker loader (adds data-raffia-src without touching project files) */
export async function writeNextShim(abs: string): Promise<string> {
  const dir = path.join(abs, ".raffia");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, ".gitignore"), "*\n", "utf8");
  const gitExclude = path.join(abs, ".git", "info", "exclude");
  try {
    const cur = await readFile(gitExclude, "utf8");
    if (!cur.split(/\r?\n/).some((l) => l.trim() === ".raffia" || l.trim() === ".raffia/")) {
      await writeFile(gitExclude, `${cur.replace(/\s*$/, "")}\n.raffia/\n`, "utf8");
    }
  } catch {
    // No local .git/info/exclude here (e.g. monorepo subfolder or non-git project); .raffia/.gitignore handles it.
  }
  const loader = `// Made by Raffia for the Kanvas preview only. Safe to delete.
const path = require("node:path");
${addMarkers.toString()}
module.exports = function raffiaJsxLoader(source) {
  try {
    const file = (this && this.resourcePath) ? String(this.resourcePath).split("?")[0] : "";
    if (!file || !/\\.(jsx|tsx)$/.test(file) || /[\\\\/](node_modules|\\.next)[\\\\/]/.test(file)) return source;
    const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
    if (!rel || rel.startsWith("..")) return source;
    return addMarkers(source, rel);
  } catch {
    return source;
  }
};
`;
  await writeFile(path.join(dir, "raffia-jsx-loader.cjs"), loader, "utf8");
  const hook = `// Made by Raffia for the Kanvas preview only. Safe to delete; your own Next.js config is used as is.
const Module = require("node:module");
const path = require("node:path");
const loaderPath = path.join(__dirname, "raffia-jsx-loader.cjs");
const patchedConfigs = new WeakSet();
const hookedModules = new WeakSet();

function patchNextConfig(cfg) {
  try {
    if (!cfg || typeof cfg !== "object" || patchedConfigs.has(cfg)) return cfg;
    const outCfg = Object.isExtensible(cfg) ? cfg : Object.assign({}, cfg);
    patchedConfigs.add(cfg);
    patchedConfigs.add(outCfg);
    const prevWebpack = outCfg.webpack;
    outCfg.webpack = function raffiaWebpack(config, ctx) {
      const out = typeof prevWebpack === "function" ? (prevWebpack(config, ctx) || config) : config;
      try {
        out.module = out.module || {};
        out.module.rules = [
          {
            test: /\\.(jsx|tsx)$/,
            enforce: "pre",
            exclude: /[\\\\/](node_modules|\\.next)[\\\\/]/,
            use: [{ loader: loaderPath }],
          },
          ...(out.module.rules || []),
        ];
      } catch {}
      return out;
    };
    const isTurbopack = Boolean(
      outCfg.turbopack ||
      (outCfg.experimental && outCfg.experimental.turbo) ||
      process.env.TURBOPACK ||
      (Array.isArray(process.argv) && process.argv.some((a) => a === "--turbo" || a === "--turbopack"))
    );
    if (isTurbopack) {
      const rule = { loaders: [loaderPath] };
      if (outCfg.turbopack && typeof outCfg.turbopack === "object") {
        outCfg.turbopack = Object.assign({}, outCfg.turbopack, {
          rules: Object.assign({ "*.tsx": rule, "*.jsx": rule }, outCfg.turbopack.rules || {}),
        });
      } else if (outCfg.experimental && outCfg.experimental.turbo && typeof outCfg.experimental.turbo === "object") {
        outCfg.experimental = Object.assign({}, outCfg.experimental, {
          turbo: Object.assign({}, outCfg.experimental.turbo, {
            rules: Object.assign({ "*.tsx": rule, "*.jsx": rule }, outCfg.experimental.turbo.rules || {}),
          }),
        });
      } else {
        outCfg.turbopack = { rules: { "*.tsx": rule, "*.jsx": rule } };
      }
    }
    return outCfg;
  } catch {
    return cfg;
  }
}

function patchJsxRuntime(mod) {
  if (!mod || typeof mod !== "object" || mod.__raffiaJsxPatched || typeof mod.jsxDEV !== "function") return mod;
  try {
    const orig = mod.jsxDEV;
    const wrapped = function raffiaJsxDEV(type, props, key, isStatic, source, self) {
      try {
        if (props && typeof props === "object" && !props["data-raffia-src"] && source && source.fileName && typeof type === "string") {
          const rel = path.relative(process.cwd(), String(source.fileName)).split(path.sep).join("/");
          if (rel && !rel.startsWith("..") && !rel.includes("node_modules/")) {
            props = Object.assign({}, props, { "data-raffia-src": rel + ":" + (source.lineNumber || 1) + ":" + (source.columnNumber || 1) });
          }
        }
      } catch {}
      return orig.call(this, type, props, key, isStatic, source, self);
    };
    const next = Object.assign({}, mod, { jsxDEV: wrapped });
    Object.defineProperty(next, "__raffiaJsxPatched", { value: true, enumerable: false });
    return next;
  } catch {
    return mod;
  }
}

const origLoad = Module._load;
Module._load = function raffiaLoad(request, parent, isMain) {
  const loaded = origLoad.apply(this, arguments);
  try {
    const req = String(request || "");
    if ((req.endsWith("server/config") || req.endsWith("server/config.js") || req === "next/dist/server/config") && loaded && (typeof loaded === "object" || typeof loaded === "function") && !hookedModules.has(loaded)) {
      const wrapFn = (fn) => async function (...args) {
        const res = await fn.apply(this, args);
        return patchNextConfig(res);
      };
      if (typeof loaded === "function") {
        const wrapped = wrapFn(loaded);
        hookedModules.add(loaded);
        hookedModules.add(wrapped);
        return wrapped;
      }
      if (Object.isExtensible(loaded)) {
        if (typeof loaded.default === "function") loaded.default = wrapFn(loaded.default);
        if (typeof loaded.loadConfig === "function") loaded.loadConfig = wrapFn(loaded.loadConfig);
      }
      hookedModules.add(loaded);
    } else if (req === "react/jsx-dev-runtime" || req.endsWith("/jsx-dev-runtime") || req.endsWith("/jsx-dev-runtime.js")) {
      return patchJsxRuntime(loaded);
    }
  } catch {}
  return loaded;
};
`;
  await writeFile(path.join(dir, "next-hook.cjs"), hook, "utf8");
  return ".raffia/next-hook.cjs";
}

/** The dev command: npm's own script, with the port (and for Vite / Next.js the .raffia shim) when the script allows it */
export function devCommand(p: KanvasDevProject, script: string, port: number, shim: string | null): { command: string; markers: boolean } {
  const run = p.script === "start" ? "npm run start" : "npm run dev";
  if (p.kind === "vite" && /^\s*vite(\s+(dev|serve))?(\s|$)/.test(script) && !/--config|\s-c\s/.test(script) && shim) {
    return { command: `${run} -- --config ${shim} --port ${port}`, markers: true };
  }
  if (p.kind === "next") {
    const markers = !!shim;
    if (/(?:^|\s)next\s+dev(\s|$)/.test(script) && !/(\s-p\s|--port)/.test(script)) return { command: `${run} -- -p ${port}`, markers };
    return { command: run, markers };
  }
  return { command: run, markers: false };
}

// Dev servers run in their own process group: stop them when Raffia stops (registered once, on first use)
const live = new Set<DevServers>();
let hooked = false;
function hookExit() {
  if (hooked) return;
  hooked = true;
  process.once("exit", () => live.forEach((d) => d.stopAll()));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(sig, () => {
      live.forEach((d) => d.stopAll());
      // then the usual end for that signal
      process.kill(process.pid, sig);
    });
  }
}

interface Running {
  status: KanvasDevStatus;
  child: ChildProcess | null;
  proxy: http.Server | null;
  log: string;
  seen: number;
  abs: string;
}

export class DevServers {
  private runs = new Map<string, Running>();
  private timer: NodeJS.Timeout;

  constructor(private root: string) {
    this.timer = setInterval(() => this.reap(), 60_000);
    this.timer.unref();
  }

  status(dir: string): KanvasDevStatus | null {
    const r = this.runs.get(dir);
    if (!r) return null;
    r.seen = Date.now();
    return { ...r.status, log: r.log.slice(-4000) };
  }

  /** Starts (or returns) the project's server; `install` runs npm install first when node_modules is missing */
  async start(p: KanvasDevProject, opts: { install: boolean }): Promise<KanvasDevStatus> {
    const have = this.runs.get(p.dir);
    if (have && have.status.state !== "error" && have.status.state !== "stopped") return this.status(p.dir)!;
    const abs = await devDir(this.root, p.dir);
    if (p.kind === "static") {
      const status: KanvasDevStatus = { dir: p.dir, state: "running", url: null, markers: false, kind: "static" };
      this.runs.set(p.dir, { status, child: null, proxy: null, log: "", seen: Date.now(), abs });
      return status;
    }
    if (!which("npm") || !which("node")) throw new DevError("node");
    live.add(this);
    hookExit();
    // Weak PCs: at most two at a time (the oldest stops)
    const busy = [...this.runs.entries()].filter(([, r]) => r.child);
    if (busy.length >= MAX_RUNNING) this.stop(busy.sort((a, b) => a[1].seen - b[1].seen)[0]![0]);
    const run: Running = { status: { dir: p.dir, state: "starting", url: null, markers: false, kind: p.kind }, child: null, proxy: null, log: "", seen: Date.now(), abs };
    this.runs.set(p.dir, run);
    void this.boot(p, run, opts.install && p.needsInstall).catch((e: Error) => this.fail(run, "crash", e.message));
    return this.status(p.dir)!;
  }

  private append(run: Running, chunk: string) {
    run.log = (run.log + chunk.replace(ANSI, "")).slice(-LOG_MAX);
  }

  private fail(run: Running, problem: KanvasDevStatus["problem"], extra?: string) {
    if (extra) this.append(run, `\n${extra}\n`);
    run.status = { ...run.status, state: "error", problem };
    if (run.child) killTree(run.child);
    run.child = null;
    run.proxy?.close();
    run.proxy = null;
  }

  private spawn(run: Running, command: string, env: Record<string, string> = {}): ChildProcess {
    const sh = resolveShell(getSettings().shell);
    const child = spawnInShell(sh, command, {
      cwd: run.abs,
      detached: process.platform !== "win32",
      windowsHide: true,
      env: { ...process.env, BROWSER: "none", FORCE_COLOR: "0", NO_COLOR: "1", ...env },
    });
    child.stdout?.on("data", (d: Buffer) => this.append(run, d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => this.append(run, d.toString("utf8")));
    run.child = child;
    return child;
  }

  private async boot(p: KanvasDevProject, run: Running, install: boolean) {
    if (install) {
      run.status = { ...run.status, state: "installing" };
      this.append(run, "$ npm install\n");
      const child = this.spawn(run, "npm install --no-audit --no-fund");
      const code = await new Promise<number | null>((resolve) => {
        const t = setTimeout(() => (killTree(child), resolve(-1)), INSTALL_TIMEOUT);
        child.once("exit", (c) => (clearTimeout(t), resolve(c)));
        child.once("error", () => (clearTimeout(t), resolve(-1)));
      });
      run.child = null;
      if (this.runs.get(p.dir) !== run || run.status.state === "stopped") return;
      if (code !== 0) return this.fail(run, "install");
    }
    run.status = { ...run.status, state: "starting" };
    const port = await freePort();
    const pkg = JSON.parse(await readFile(path.join(run.abs, "package.json"), "utf8")) as Pkg;
    const script = pkg.scripts?.[p.script ?? "dev"] ?? "";
    const shim =
      p.kind === "vite"
        ? await writeViteShim(run.abs, port).catch(() => null)
        : p.kind === "next"
          ? await writeNextShim(run.abs).catch(() => null)
          : null;
    const { command, markers } = devCommand(p, script, port, shim);
    const extraEnv: Record<string, string> = { PORT: String(port) };
    if (p.kind === "next" && shim) {
      const hookAbs = path.join(run.abs, shim).replace(/\\/g, "/");
      const reqOpt = hookAbs.includes(" ") ? `--require "${hookAbs}"` : `--require ${hookAbs}`;
      extraEnv.NODE_OPTIONS = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${reqOpt}` : reqOpt;
    }
    this.append(run, `$ ${command}\n`);
    const child = this.spawn(run, command, extraEnv);
    let exited = false;
    child.once("exit", (code) => {
      exited = true;
      if (run.child !== child) return;
      run.child = null;
      if (run.status.state === "stopped") return;
      this.fail(run, classifyLog(run.log), code !== null ? `(exit ${code})` : undefined);
    });
    // Ready when the output shows its address (or the port answers)
    const started = Date.now();
    let target = 0;
    while (!exited && Date.now() - started < START_TIMEOUT) {
      if (this.runs.get(p.dir) !== run || run.status.state === "stopped") return;
      const m = URL_RE.exec(run.log);
      const guess = m ? Number(m[1]) : port;
      if (await portOpen(guess)) {
        target = guess;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (exited || run.status.state !== "starting") return;
    if (!target) return this.fail(run, "timeout");
    const proxy = await startProxy(target);
    if (run.status.state !== "starting") return void proxy.server.close();
    run.proxy = proxy.server;
    run.status = { ...run.status, state: "running", url: `http://127.0.0.1:${proxy.port}/`, devPort: target, markers };
  }

  stop(dir: string): boolean {
    const r = this.runs.get(dir);
    if (!r) return false;
    r.status = { ...r.status, state: "stopped" };
    if (r.child) killTree(r.child);
    r.child = null;
    r.proxy?.close();
    r.proxy = null;
    this.runs.delete(dir);
    return true;
  }

  stopAll() {
    for (const dir of [...this.runs.keys()]) this.stop(dir);
    live.delete(this);
  }

  /** Nobody looked for 10 minutes (Kanvas closed): stop, so a weak PC is not kept busy */
  private reap() {
    const now = Date.now();
    for (const [dir, r] of this.runs) if (now - r.seen > IDLE_STOP) this.stop(dir);
  }
}

// ---------------------------------------------------------------- preview proxy

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection"]);

/** Local proxy in front of a dev server: adds the picker script to pages, lets the board embed them, passes hot reload */
export function startProxy(target: number): Promise<{ server: http.Server; port: number }> {
  const hostHeader = `localhost:${target}`;
  const fixHeaders = (h: http.IncomingHttpHeaders) => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(h)) if (v !== undefined && !HOP.has(k)) out[k] = v;
    out.host = hostHeader;
    if (out.origin) out.origin = `http://${hostHeader}`;
    if (typeof out.referer === "string") out.referer = out.referer.replace(/^https?:\/\/[^/]+/, `http://${hostHeader}`);
    delete out["accept-encoding"];
    return out;
  };
  const server = http.createServer((req, res) => {
    const up = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers: fixHeaders(req.headers) }, (pres) => {
      const headers: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(pres.headers)) if (v !== undefined && !HOP.has(k) && k !== "x-frame-options" && k !== "content-security-policy") headers[k] = v;
      if (typeof headers.location === "string") headers.location = headers.location.replace(/^https?:\/\/(localhost|127\.0\.0\.1):\d+/, "");
      const html = /text\/html/i.test(String(pres.headers["content-type"] ?? "")) && !pres.headers["content-encoding"];
      if (!html) {
        res.writeHead(pres.statusCode ?? 502, headers);
        pres.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      pres.on("data", (c: Buffer) => chunks.push(c));
      pres.on("end", () => {
        let body = Buffer.concat(chunks).toString("utf8");
        const tag = `<script data-raffia-kanvas>${DEV_CLIENT_JS}</script>`;
        body = /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (m) => m + tag) : tag + body;
        delete headers["content-length"];
        delete headers.etag;
        res.writeHead(pres.statusCode ?? 200, { ...headers, "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
        res.end(body);
      });
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("Dev server not reachable");
    });
    req.pipe(up);
  });
  // Hot reload (WebSocket): the raw connection is passed through
  server.on("upgrade", (req, socket, head) => {
    const up = net.connect({ host: "127.0.0.1", port: target }, () => {
      const h = fixHeaders(req.headers);
      h.connection = "Upgrade";
      h.upgrade = String(req.headers.upgrade ?? "websocket");
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(h).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : [`${k}: ${v}`]))];
      up.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    const end = () => (up.destroy(), socket.destroy());
    up.on("error", end);
    socket.on("error", end);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as net.AddressInfo).port }));
  });
}
