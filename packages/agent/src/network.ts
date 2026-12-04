/**
 * Phone access: which addresses of this PC a phone can use, and whether Tailscale is installed / connected.
 *
 * Tailscale is detected with its own CLI (`tailscale status --json`, which also gives the MagicDNS name);
 * when the CLI is missing or silent, a 100.64.0.0/10 address on an adapter named like Tailscale counts too.
 * A bare 100.x address on another adapter is NOT treated as Tailscale: Indonesian ISPs and phone hotspots
 * hand out the same carrier-grade NAT range.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NetworkAddress, NetworkInfo, TailscaleInfo } from "@raffia/shared";

export interface Iface {
  name: string;
  address: string;
  family: string | number;
  internal: boolean;
}

export type ExecResult = { stdout: string; stderr: string; code: number | string | null };
export type ExecFn = (file: string, args: string[]) => Promise<ExecResult>;

function octets(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

/** 100.64.0.0/10: the range Tailscale assigns (shared with carrier-grade NAT). */
export function isTailscaleRange(ip: string): boolean {
  const o = octets(ip);
  return Boolean(o && o[0] === 100 && o[1] >= 64 && o[1] <= 127);
}

/** Home/office network ranges: 192.168/16, 10/8, 172.16/12. */
export function lanRank(ip: string): number {
  const o = octets(ip);
  if (!o) return 9;
  if (o[0] === 192 && o[1] === 168) return 0;
  if (o[0] === 10) return 1;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return 2;
  if (o[0] === 169 && o[1] === 254) return 9; // link-local: no DHCP, useless for a phone
  if (isTailscaleRange(ip)) return 4; // CGNAT address on a non-Tailscale adapter (hotspot/ISP)
  return 3;
}

const TS_IFACE = /tailscale|^utun/i;

export interface ParsedStatus {
  state?: string;
  ip?: string;
  dnsName?: string;
  magicDns: boolean;
}

/** Reads the parts of `tailscale status --json` Raffia needs; null when it is not that JSON. */
export function parseTailscaleStatus(raw: string): ParsedStatus | null {
  const start = raw.indexOf("{");
  if (start < 0) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw.slice(start)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || !("BackendState" in j || "Self" in j)) return null;
  const self = (j.Self && typeof j.Self === "object" ? j.Self : {}) as Record<string, unknown>;
  const ips = [
    ...(Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : []),
    ...(Array.isArray(j.TailscaleIPs) ? j.TailscaleIPs : []),
  ].filter((x): x is string => typeof x === "string");
  const ip = ips.find((x) => octets(x) !== null);
  const dns = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "").trim() : "";
  const tailnet = (j.CurrentTailnet && typeof j.CurrentTailnet === "object" ? j.CurrentTailnet : {}) as Record<string, unknown>;
  return {
    state: typeof j.BackendState === "string" ? j.BackendState : undefined,
    ip,
    dnsName: dns || undefined,
    magicDns: tailnet.MagicDNSEnabled !== false,
  };
}

/** Where the Tailscale CLI usually lives (PATH first; GUI-started apps on Windows often lack it in PATH). */
export function tailscaleCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const list: string[] = [];
  if (env.RAFFIA_TAILSCALE_BIN?.trim()) list.push(env.RAFFIA_TAILSCALE_BIN.trim());
  if (platform === "win32") {
    list.push("tailscale.exe");
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], "C:\\Program Files"]) {
      if (base) list.push(path.win32.join(base, "Tailscale", "tailscale.exe"));
    }
  } else if (platform === "darwin") {
    list.push("tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale");
  } else {
    list.push("tailscale", "/usr/bin/tailscale", "/usr/sbin/tailscale", "/usr/local/bin/tailscale", "/snap/bin/tailscale");
  }
  return [...new Set(list)];
}

const defaultExec: ExecFn = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 4000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException).code ?? (err as { status?: number }).status ?? 1) : 0;
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: code as number | string | null });
    });
  });

export interface DetectOptions {
  exec?: ExecFn;
  exists?: (p: string) => boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  ifaces?: Iface[];
}

export function listIfaces(): Iface[] {
  const out: Iface[] = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const e of entries ?? []) out.push({ name, address: e.address, family: e.family, internal: e.internal });
  }
  return out;
}

const isV4 = (i: Iface) => (i.family === "IPv4" || i.family === 4) && !i.internal;

export async function detectTailscale(opts: DetectOptions = {}): Promise<TailscaleInfo> {
  const exec = opts.exec ?? defaultExec;
  const exists = opts.exists ?? existsSync;
  const platform = opts.platform ?? process.platform;
  const ifaces = opts.ifaces ?? listIfaces();
  const adapter = ifaces.find((i) => isV4(i) && TS_IFACE.test(i.name) && isTailscaleRange(i.address));

  let cliFound = false;
  let parsed: ParsedStatus | null = null;
  for (const bin of tailscaleCandidates(platform, opts.env)) {
    // Absolute paths that do not exist: skip without spawning
    if ((bin.includes("/") || bin.includes("\\")) && !exists(bin)) continue;
    const r = await exec(bin, ["status", "--json", "--peers=false"]);
    if (r.code === "ENOENT") continue;
    cliFound = true;
    parsed = parseTailscaleStatus(r.stdout);
    break;
  }

  if (parsed) {
    const running = parsed.state === "Running";
    return {
      installed: true,
      running,
      state: parsed.state,
      ip: running ? (parsed.ip ?? adapter?.address) : undefined,
      dnsName: running && parsed.magicDns ? parsed.dnsName : undefined,
    };
  }
  if (adapter) return { installed: true, running: true, ip: adapter.address };
  // CLI present but the daemon did not answer (service stopped / app closed)
  if (cliFound) return { installed: true, running: false, state: "NoState" };
  return { installed: false, running: false };
}

/** Addresses a phone can use, best first: Tailscale IP, MagicDNS name, then Wi-Fi/LAN. */
export function buildAddresses(port: number, ifaces: Iface[], ts: TailscaleInfo): NetworkAddress[] {
  const out: NetworkAddress[] = [];
  const seen = new Set<string>();
  const add = (a: Omit<NetworkAddress, "url">) => {
    if (seen.has(a.host)) return;
    seen.add(a.host);
    out.push({ ...a, url: `http://${a.host}:${port}` });
  };
  const v4 = ifaces.filter(isV4);
  if (ts.running && ts.ip) {
    add({ kind: "tailscale", host: ts.ip, iface: v4.find((i) => i.address === ts.ip)?.name ?? "Tailscale" });
  }
  if (ts.running && ts.dnsName) add({ kind: "tailscale-dns", host: ts.dnsName });
  const lan = v4
    .filter((i) => !(TS_IFACE.test(i.name) && isTailscaleRange(i.address)) && i.address !== ts.ip && lanRank(i.address) < 9)
    .sort((a, b) => lanRank(a.address) - lanRank(b.address));
  for (const i of lan) add({ kind: "lan", host: i.address, iface: i.name });
  return out;
}

export function isLoopbackBind(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h.startsWith("127.");
}

let cache: { at: number; ts: TailscaleInfo } | null = null;
const CACHE_MS = 15_000;

export async function networkInfo(args: { port: number; bind: string; authRequired: boolean; refresh?: boolean }, opts: DetectOptions = {}): Promise<NetworkInfo> {
  const ifaces = opts.ifaces ?? listIfaces();
  if (args.refresh || !cache || Date.now() - cache.at > CACHE_MS || opts.exec) {
    const ts = await detectTailscale({ ...opts, ifaces });
    if (!opts.exec) cache = { at: Date.now(), ts };
    return assemble(args, ifaces, ts);
  }
  return assemble(args, ifaces, cache.ts);
}

function assemble(args: { port: number; bind: string; authRequired: boolean }, ifaces: Iface[], ts: TailscaleInfo): NetworkInfo {
  return {
    port: args.port,
    bind: args.bind,
    reachable: !isLoopbackBind(args.bind),
    authRequired: args.authRequired,
    addresses: buildAddresses(args.port, ifaces, ts),
    tailscale: ts,
  };
}
