import { afterEach, describe, expect, it } from "vitest";
import {
  buildAddresses,
  detectTailscale,
  isLoopbackBind,
  isTailscaleRange,
  lanRank,
  networkInfo,
  parseTailscaleStatus,
  tailscaleCandidates,
  type ExecFn,
  type Iface,
} from "../src/network.js";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";

const v4 = (name: string, address: string): Iface => ({ name, address, family: "IPv4", internal: false });

const STATUS_RUNNING = JSON.stringify({
  Version: "1.80.0",
  BackendState: "Running",
  TailscaleIPs: ["100.101.2.3", "fd7a:115c:a1e0::1"],
  Self: { HostName: "my-pc", DNSName: "my-pc.tail1234.ts.net.", TailscaleIPs: ["100.101.2.3", "fd7a:115c:a1e0::1"], Online: true },
  CurrentTailnet: { Name: "me@gmail.com", MagicDNSSuffix: "tail1234.ts.net", MagicDNSEnabled: true },
});

/** exec stub: answers for the given binaries, ENOENT for every other one */
function fakeExec(answers: Record<string, { stdout?: string; code?: number | string }>): { exec: ExecFn; calls: string[] } {
  const calls: string[] = [];
  const exec: ExecFn = async (file, args) => {
    calls.push([file, ...args].join(" "));
    const a = answers[file];
    if (!a) return { stdout: "", stderr: "", code: "ENOENT" };
    return { stdout: a.stdout ?? "", stderr: "", code: a.code ?? 0 };
  };
  return { exec, calls };
}

describe("phone access / Tailscale detection", () => {
  it("recognises the Tailscale range and ranks home networks first", () => {
    expect(isTailscaleRange("100.64.0.1")).toBe(true);
    expect(isTailscaleRange("100.127.255.254")).toBe(true);
    expect(isTailscaleRange("100.63.0.1")).toBe(false);
    expect(isTailscaleRange("100.128.0.1")).toBe(false);
    expect(isTailscaleRange("192.168.1.2")).toBe(false);
    expect(isTailscaleRange("not-an-ip")).toBe(false);
    expect(lanRank("192.168.1.5")).toBeLessThan(lanRank("10.0.0.5"));
    expect(lanRank("10.0.0.5")).toBeLessThan(lanRank("172.20.0.5"));
    expect(lanRank("169.254.10.1")).toBe(9);
  });

  it("parses `tailscale status --json`", () => {
    expect(parseTailscaleStatus(STATUS_RUNNING)).toEqual({
      state: "Running",
      ip: "100.101.2.3",
      dnsName: "my-pc.tail1234.ts.net",
      magicDns: true,
    });
    expect(parseTailscaleStatus('{"BackendState":"NeedsLogin","Self":{}}')).toMatchObject({ state: "NeedsLogin", ip: undefined });
    expect(parseTailscaleStatus("failed to connect to local Tailscale daemon")).toBeNull();
    expect(parseTailscaleStatus('{"hello":1}')).toBeNull();
  });

  it("finds the Windows CLI outside PATH and reports a running tailnet", async () => {
    const winBin = "C:\\Program Files\\Tailscale\\tailscale.exe";
    const { exec, calls } = fakeExec({ [winBin]: { stdout: STATUS_RUNNING } });
    const ts = await detectTailscale({
      exec,
      exists: (p) => p === winBin,
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      ifaces: [v4("Wi-Fi", "192.168.1.5"), v4("Tailscale", "100.101.2.3")],
    });
    expect(ts).toEqual({ installed: true, running: true, state: "Running", ip: "100.101.2.3", dnsName: "my-pc.tail1234.ts.net" });
    expect(calls[0]).toBe("tailscale.exe status --json --peers=false");
    expect(calls.at(-1)).toContain(winBin);
    expect(tailscaleCandidates("win32", { ProgramFiles: "D:\\Apps" })).toContain("D:\\Apps\\Tailscale\\tailscale.exe");
  });

  it("installed but stopped / logged out → not running, no address", async () => {
    const stopped = fakeExec({ tailscale: { stdout: '{"BackendState":"Stopped","Self":{"DNSName":"my-pc.ts.net.","TailscaleIPs":["100.101.2.3"]}}', code: 1 } });
    const ts = await detectTailscale({ exec: stopped.exec, exists: () => false, platform: "linux", env: {}, ifaces: [v4("wlan0", "192.168.1.5")] });
    expect(ts).toEqual({ installed: true, running: false, state: "Stopped", ip: undefined, dnsName: undefined });

    const daemonDown = fakeExec({ tailscale: { stdout: "", code: 1 } });
    expect(await detectTailscale({ exec: daemonDown.exec, exists: () => false, platform: "linux", env: {}, ifaces: [] })).toEqual({
      installed: true,
      running: false,
      state: "NoState",
    });
  });

  it("without the CLI: a Tailscale adapter counts, a bare CGNAT 100.x address (ISP/hotspot) does not", async () => {
    const none = fakeExec({});
    const withAdapter = await detectTailscale({ exec: none.exec, exists: () => false, platform: "linux", env: {}, ifaces: [v4("tailscale0", "100.90.1.2")] });
    expect(withAdapter).toEqual({ installed: true, running: true, ip: "100.90.1.2" });

    const hotspot = await detectTailscale({ exec: none.exec, exists: () => false, platform: "linux", env: {}, ifaces: [v4("wlan0", "100.72.5.9")] });
    expect(hotspot).toEqual({ installed: false, running: false });
  });

  it("lists addresses best first: Tailscale IP, MagicDNS, then Wi-Fi/LAN", () => {
    const ifaces = [v4("vEthernet (WSL)", "172.22.48.1"), v4("Ethernet", "10.0.0.7"), v4("Wi-Fi", "192.168.1.5"), v4("Tailscale", "100.101.2.3"), v4("x", "169.254.3.3")];
    const list = buildAddresses(8787, ifaces, { installed: true, running: true, ip: "100.101.2.3", dnsName: "my-pc.tail1234.ts.net" });
    expect(list.map((a) => `${a.kind} ${a.url}`)).toEqual([
      "tailscale http://100.101.2.3:8787",
      "tailscale-dns http://my-pc.tail1234.ts.net:8787",
      "lan http://192.168.1.5:8787",
      "lan http://10.0.0.7:8787",
      "lan http://172.22.48.1:8787",
    ]);
    expect(list[2].iface).toBe("Wi-Fi");
    // Tailscale not connected: its address is useless to the phone
    const off = buildAddresses(3000, ifaces, { installed: true, running: false });
    expect(off.map((a) => a.kind)).toEqual(["lan", "lan", "lan"]);
  });

  it("knows when the server is only reachable from this PC", async () => {
    expect(isLoopbackBind("127.0.0.1")).toBe(true);
    expect(isLoopbackBind("localhost")).toBe(true);
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
    const { exec } = fakeExec({});
    const info = await networkInfo({ port: 8787, bind: "127.0.0.1", authRequired: false }, { exec, exists: () => false, ifaces: [v4("Wi-Fi", "192.168.1.5")] });
    expect(info).toMatchObject({ port: 8787, reachable: false, authRequired: false, tailscale: { installed: false } });
    expect(info.addresses[0].url).toBe("http://192.168.1.5:8787");
  });
});

describe("GET /api/network", () => {
  const prev = process.env.RAFFIA_AUTH_TOKEN;
  afterEach(() => {
    if (prev === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
    else process.env.RAFFIA_AUTH_TOKEN = prev;
  });

  it("is behind the Access Token and returns the addresses", async () => {
    process.env.RAFFIA_AUTH_TOKEN = "phone-token";
    const server = createServer({ store: createRaffiaDb(":memory:"), plugins: null, mcp: null, scheduler: null }).listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      expect((await fetch(`${base}/api/network`)).status).toBe(401);
      const res = await fetch(`${base}/api/network`, { headers: { Authorization: "Bearer phone-token" } });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.authRequired).toBe(true);
      expect(Array.isArray(body.addresses)).toBe(true);
      expect(typeof body.tailscale.installed).toBe("boolean");
    } finally {
      server.close();
    }
  });
});
