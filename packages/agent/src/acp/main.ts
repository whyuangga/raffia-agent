/**
 * Entry of `raffia acp`: the editor starts this process and speaks ACP on stdin/stdout.
 *
 * Where the running Raffia server is (first match):
 * 1. RAFFIA_URL (+ RAFFIA_AUTH_TOKEN): any server, e.g. on another PC
 * 2. RAFFIA_DESKTOP_STATE: the file the desktop app writes once its server is up ({ url, token })
 * 3. http://127.0.0.1:$PORT + RAFFIA_AUTH_TOKEN; without PORT the first reachable of 8787 (desktop app) and
 *    3000 (`npm run dev` / `npm start` from a clone)
 *
 * When the server is not reachable and RAFFIA_LAUNCH is set (desktop: the app's own command), the app is
 * started in the tray and the bridge waits for it.
 *
 * stdout carries the protocol only: everything else is written to stderr.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseUiLang } from "@raffia/shared";
import { RaffiaAcpAgent, type AcpPrefs, type PrefsStore } from "./bridge.js";
import { RaffiaApi, type RaffiaEndpoint } from "./client.js";
import { JsonRpcConnection } from "./rpc.js";

export interface RunAcpOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  env?: NodeJS.ProcessEnv;
}

const DEFAULT_PORT = 8787;
/** Port of the server started from a clone of the repo (`npm run dev` / `npm start`) */
const SOURCE_PORT = 3000;
const LAUNCH_WAIT_MS = 60_000;

/** Where the Raffia server is right now (re-read on every request: the desktop app may restart it on another port). */
export function resolveEndpoint(env: NodeJS.ProcessEnv): RaffiaEndpoint {
  return explicitEndpoint(env) ?? localEndpoint(env, Number(env.PORT) || DEFAULT_PORT);
}

function localEndpoint(env: NodeJS.ProcessEnv, port: number): RaffiaEndpoint {
  return { url: `http://127.0.0.1:${port}`, token: env.RAFFIA_AUTH_TOKEN?.trim() ?? "" };
}

/** RAFFIA_URL, or the running desktop app's state file */
function explicitEndpoint(env: NodeJS.ProcessEnv): RaffiaEndpoint | null {
  const url = env.RAFFIA_URL?.trim();
  if (url) return { url: url.replace(/\/+$/, ""), token: env.RAFFIA_AUTH_TOKEN?.trim() ?? "" };
  const stateFile = env.RAFFIA_DESKTOP_STATE?.trim();
  if (stateFile) {
    try {
      const j = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { url?: unknown; token?: unknown };
      if (typeof j.url === "string" && /^https?:\/\//.test(j.url)) {
        return { url: j.url.replace(/\/+$/, ""), token: typeof j.token === "string" ? j.token : "" };
      }
    } catch {
      /* the app is not running (yet) */
    }
  }
  return null;
}

/**
 * Like resolveEndpoint, but without an explicit address or PORT it also finds a server started from a clone
 * (port 3000). The desktop app (RAFFIA_DESKTOP_STATE) never does this: it starts its own server instead.
 */
export async function locateEndpoint(env: NodeJS.ProcessEnv, isUp: (ep: RaffiaEndpoint) => Promise<boolean> = reachable): Promise<RaffiaEndpoint> {
  const fixed = explicitEndpoint(env);
  if (fixed) return fixed;
  if (Number(env.PORT) || env.RAFFIA_DESKTOP_STATE?.trim()) return resolveEndpoint(env);
  for (const port of [DEFAULT_PORT, SOURCE_PORT]) {
    const ep = localEndpoint(env, port);
    if (await isUp(ep)) return ep;
  }
  return localEndpoint(env, DEFAULT_PORT);
}

export function filePrefs(file: string | undefined): PrefsStore {
  let mem: AcpPrefs = {};
  return {
    load() {
      if (!file) return { ...mem };
      try {
        const j = JSON.parse(fs.readFileSync(file, "utf8")) as AcpPrefs;
        return j && typeof j === "object" ? j : {};
      } catch {
        return {};
      }
    },
    save(p) {
      mem = { ...p };
      if (!file) return;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(p, null, 2));
      } catch {
        /* preferences are a convenience */
      }
    },
  };
}

async function reachable(ep: RaffiaEndpoint): Promise<boolean> {
  try {
    const res = await fetch(`${ep.url}/api/health`, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Desktop: start the Raffia app (hidden in the tray), then wait for its server. A new launch is tried only after
 * the previous one had its full wait (the app may have been quit from the tray during a long editor session). */
function serverStarter(env: NodeJS.ProcessEnv, log: (m: string) => void): () => Promise<void> {
  let launchedAt = 0;
  return async () => {
    if (await reachable(resolveEndpoint(env))) return;
    let cmd: string[] = [];
    try {
      cmd = JSON.parse(env.RAFFIA_LAUNCH ?? "[]") as string[];
    } catch {
      cmd = [];
    }
    if (!Array.isArray(cmd) || !cmd.length || typeof cmd[0] !== "string") return;
    if (!launchedAt || Date.now() - launchedAt > LAUNCH_WAIT_MS) {
      launchedAt = Date.now();
      log(`ACP: starting Raffia (${cmd[0]})…`);
      const childEnv = { ...env };
      // The app itself must start as an app, not as Node
      delete childEnv.ELECTRON_RUN_AS_NODE;
      for (const k of ["RAFFIA_AGENT_ACP", "RAFFIA_DESKTOP_STATE", "RAFFIA_ACP_STATE", "RAFFIA_LAUNCH"]) delete childEnv[k];
      try {
        spawn(cmd[0], cmd.slice(1), { detached: true, stdio: "ignore", env: childEnv, windowsHide: false }).unref();
      } catch (e) {
        log(`ACP: could not start Raffia: ${(e as Error).message}`);
        return;
      }
    }
    const until = Date.now() + LAUNCH_WAIT_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      if (await reachable(resolveEndpoint(env))) return;
    }
  };
}

export async function runAcp(opts: RunAcpOptions = {}): Promise<void> {
  const env = opts.env ?? process.env;
  const input = (opts.input ?? process.stdin) as NodeJS.ReadableStream & import("node:stream").Readable;
  const output = (opts.output ?? process.stdout) as NodeJS.WritableStream & import("node:stream").Writable;
  const log = (m: string) => process.stderr.write(`${m}\n`);
  if (!opts.output) {
    // Stray console output would corrupt the protocol stream
    console.log = console.info = console.debug = (...a: unknown[]) => log(a.map(String).join(" "));
  }
  const lang = parseUiLang(env.RAFFIA_LANG) ?? parseUiLang(env.LANG?.slice(0, 2)) ?? "id";
  const api = new RaffiaApi(() => locateEndpoint(env), lang);
  let agent: RaffiaAcpAgent | null = null;
  const conn = new JsonRpcConnection(input, output, {
    onRequest: (method, params) => agent!.handle(method, params),
    onNotification: (method, params) => agent?.notification(method, params),
  });
  agent = new RaffiaAcpAgent(conn, api, {
    version: env.RAFFIA_APP_VERSION?.trim() || "0.0.0",
    lang,
    prefs: filePrefs(env.RAFFIA_ACP_STATE?.trim() || undefined),
    ensureServer: serverStarter(env, log),
    log,
  });
  await conn.closed;
  agent.shutdown();
}
