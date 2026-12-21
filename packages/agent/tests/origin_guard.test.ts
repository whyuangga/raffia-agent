/** Requests from other websites are refused when there is no access token; programs Raffia starts don't get its secrets. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http, { type Server } from "node:http";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import { crossSiteReason, isLoopbackHost } from "../src/origin_guard.js";
import { childEnv } from "../src/child_env.js";
import { terminalEnv } from "../src/terminals.js";
import { typedLines } from "../src/terminal_tool.js";
import { runShell } from "../src/shell.js";
import { resetSettings } from "../src/settings.js";

const saved = { token: process.env.RAFFIA_AUTH_TOKEN, host: process.env.RAFFIA_HOST, extra: process.env.RAFFIA_ALLOWED_ORIGINS };
const disposers: (() => void)[] = [];

beforeEach(() => {
  delete process.env.RAFFIA_AUTH_TOKEN;
  delete process.env.RAFFIA_HOST;
  delete process.env.RAFFIA_ALLOWED_ORIGINS;
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  for (const [k, v] of [
    ["RAFFIA_AUTH_TOKEN", saved.token],
    ["RAFFIA_HOST", saved.host],
    ["RAFFIA_ALLOWED_ORIGINS", saved.extra],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const local = { bindHost: "127.0.0.1" };

describe("crossSiteReason", () => {
  it("lets Raffia's own screens, the apps and local dev servers through", () => {
    expect(crossSiteReason({ host: "127.0.0.1:8787" }, local)).toBeNull();
    expect(crossSiteReason({ host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787" }, local)).toBeNull();
    expect(crossSiteReason({ host: "localhost:8787", origin: "http://localhost:5173" }, local)).toBeNull();
    expect(crossSiteReason({ host: "[::1]:8787", origin: "http://[::1]:5173" }, local)).toBeNull();
    expect(crossSiteReason({ host: "192.168.1.5:8787", origin: "capacitor://localhost" }, { bindHost: "0.0.0.0" })).toBeNull();
    expect(crossSiteReason({ host: "192.168.1.5:8787", origin: "https://localhost" }, { bindHost: "0.0.0.0" })).toBeNull();
    // LAN without token: the page from the same address
    expect(crossSiteReason({ host: "192.168.1.5:8787", origin: "http://192.168.1.5:8787" }, { bindHost: "0.0.0.0" })).toBeNull();
    expect(crossSiteReason({ host: "127.0.0.1:1", origin: "https://my.tool" }, { ...local, extraOrigins: ["https://my.tool"] })).toBeNull();
    // opening a link is fine (the page can't read the answer)
    expect(crossSiteReason({ host: "127.0.0.1:1", secFetchSite: "cross-site", secFetchMode: "navigate" }, local)).toBeNull();
  });

  it("refuses other websites, sandboxed pages and DNS rebinding", () => {
    expect(crossSiteReason({ host: "127.0.0.1:8787", origin: "https://evil.example" }, local)).toBe("origin");
    expect(crossSiteReason({ host: "127.0.0.1:8787", origin: "null" }, local)).toBe("origin");
    expect(crossSiteReason({ host: "127.0.0.1:8787", origin: "not a url" }, local)).toBe("origin");
    expect(crossSiteReason({ host: "127.0.0.1:8787", secFetchSite: "cross-site", secFetchMode: "no-cors" }, local)).toBe("site");
    expect(crossSiteReason({ host: "evil.example:8787", origin: "http://evil.example:8787" }, local)).toBe("host");
    expect(crossSiteReason({ host: "evil.example:8787" }, local)).toBe("host");
    expect(crossSiteReason({ host: "localhost.evil.example" }, local)).toBe("host");
  });

  it("knows local names", () => {
    for (const h of ["localhost", "app.localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) expect(isLoopbackHost(h)).toBe(true);
    for (const h of ["192.168.1.2", "example.com", "127.0.0.1.evil.com", "0.0.0.0"]) expect(isLoopbackHost(h)).toBe(false);
  });
});

async function start() {
  const store = createRaffiaDb(":memory:");
  const server: Server = createServer({ store, plugins: null, mcp: null, scheduler: null, terminals: null }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  disposers.push(() => server.close());
  return port;
}

function get(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/config", headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("the API without an access token", () => {
  it("answers Raffia's own pages and refuses other websites", async () => {
    const port = await start();
    expect(await get(port, {})).toBe(200);
    expect(await get(port, { Origin: `http://127.0.0.1:${port}` })).toBe(200);
    expect(await get(port, { Origin: "http://localhost:5173" })).toBe(200);
    expect(await get(port, { Origin: "https://evil.example" })).toBe(403);
    expect(await get(port, { "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "no-cors" })).toBe(403);
    expect(await get(port, { Host: "evil.example" })).toBe(403);
  });

  it("with a token the token decides (phone app over the LAN)", async () => {
    process.env.RAFFIA_AUTH_TOKEN = "tok-123";
    const port = await start();
    expect(await get(port, { Origin: "https://evil.example" })).toBe(401);
    expect(await get(port, { Origin: "https://evil.example", Authorization: "Bearer tok-123" })).toBe(200);
  });
});

describe("programs Raffia starts", () => {
  it("don't get Raffia's settings, token or port", () => {
    const env = childEnv({ PATH: "/bin", RAFFIA_AUTH_TOKEN: "x", raffia_db_path: "y", ELECTRON_RUN_AS_NODE: "1", PORT: "8787", HOME: "/h" }, 8787);
    expect(env).toEqual({ PATH: "/bin", HOME: "/h" });
    expect(childEnv({ PORT: "3000" }, 8787)).toEqual({ PORT: "3000" });
    expect(terminalEnv({ RAFFIA_X: "1", A: "b" })).toEqual({ A: "b", RAFFIA_TERMINAL: "1" });
  });

  it.skipIf(process.platform === "win32")("the shell tool runs without them", async () => {
    process.env.RAFFIA_SECRET_TEST = "rahasia";
    try {
      const r = await runShell('echo "[${RAFFIA_SECRET_TEST:-none}]"', { mode: "danger-full-access" });
      expect(r.output).toContain("[none]");
    } finally {
      delete process.env.RAFFIA_SECRET_TEST;
    }
  });
});

describe("terminal tool input", () => {
  it("checks every typed line on its own", () => {
    expect(typedLines("ls\r")).toEqual(["ls"]);
    expect(typedLines("ls\rrm -rf ~\r")).toEqual(["ls", "rm -rf ~"]);
    expect(typedLines("a\nb\r\nc")).toEqual(["a", "b", "c"]);
    // keys only: nothing typed
    expect(typedLines("\x1b[B\r")).toEqual([]);
    expect(typedLines("\x03")).toEqual([]);
    // an arrow key in front doesn't hide the command
    expect(typedLines("\x1bOArm -rf ~\r")).toEqual(["rm -rf ~"]);
  });
});
