/**
 * Backup & restore (Settings → Data).
 *
 * A backup is one gzip'ed JSON file (`*.raffia-backup`) holding every row of the database tables
 * (chats, folders, providers, plugins, settings: built-in tools, MCP servers, memories, schedules, …)
 * plus the Agent Skills folder. It is a logical copy, so a backup made by an older Raffia restores
 * into a newer database (unknown columns are dropped, new ones take their default).
 *
 * Secrets (provider API keys, web-search/Groq keys, the GitHub token, secret MCP headers/env values and
 * MCP sign-ins, key-like plugin options):
 * - downloaded backups leave them out unless asked; with them the file is encrypted (scrypt + AES-256-GCM);
 * - local backups (scheduled / "Backup now" / the safety copy before a restore) sit next to raffia.db on
 *   the same PC and hold the same data as the database itself, keys included;
 * - restoring a backup without keys keeps the keys already on this PC wherever they still match.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, type ScryptOptions } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  BackupConfig,
  BackupDownloadRequest,
  BackupFileInfo,
  BackupFrequency,
  BackupInspectResult,
  BackupKind,
  BackupRestoreResult,
  BackupState,
  BackupSummary,
} from "@raffia/shared";
import { BACKUP_FREQUENCIES, DEVICE_ONLY_UI_KEYS } from "@raffia/shared";
import type { BackupRow, BackupTable, RaffiaStore } from "./db.js";
import { BACKUP_TABLES } from "./db.js";

export const BACKUP_FORMAT = "raffia-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_EXT = ".raffia-backup";

/** Settings rows that belong to this PC: never exported, left alone by a restore. */
export const LOCAL_ONLY_SETTINGS = ["backup"];

const STORE_KEY = "backup";
const DAY_MS = 24 * 60 * 60_000;
const INTERVAL_MS: Record<BackupFrequency, number> = { daily: DAY_MS, weekly: 7 * DAY_MS };
const KEEP_PRE_RESTORE = 5;
const MAX_SKILL_FILE = 5 * 1024 * 1024;
const MAX_SKILL_TOTAL = 50 * 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules", ".cache", "__pycache__", ".venv", ".DS_Store"]);
/** Plugin options that look like credentials */
const SECRET_OPTION = /(api[-_]?key|token|secret|password|passwd|auth|credential|cookie)/i;
const FILE_RE = /^raffia-(auto|manual|pre-restore)-\d{8}-\d{6}(?:-\d+)?\.raffia-backup$/;
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
/** Largest unpacked backup accepted (guards against a gzip bomb) */
const MAX_UNPACKED = 1024 * 1024 * 1024;

export const DEFAULT_BACKUP_CONFIG: BackupConfig = { auto: true, frequency: "daily", keep: 7 };

export class BackupError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// File format
// ---------------------------------------------------------------------------

export interface BackupFile {
  /** Relative path inside the skills folder, always with "/" */
  path: string;
  /** base64 */
  data: string;
}

export interface BackupData {
  tables: Partial<Record<BackupTable, BackupRow[]>>;
  skills: BackupFile[];
  ui?: Record<string, string>;
}

interface EnvelopeMeta {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: number;
  appVersion: string | null;
  kind: BackupKind | "download";
  includesSecrets: boolean;
  summary: BackupSummary;
}

interface Envelope extends EnvelopeMeta {
  encrypted: boolean;
  /** Plain: the data. Encrypted: base64 AES-256-GCM ciphertext of the JSON data */
  data: BackupData | string;
  kdf?: { name: "scrypt"; salt: string; N: number; r: number; p: number };
  iv?: string;
  tag?: string;
}

function scrypt(password: string, salt: Buffer, o: { N: number; r: number; p: number }): Promise<Buffer> {
  const opts: ScryptOptions = { ...o, maxmem: 256 * o.N * o.r + 16 * 1024 * 1024 };
  return new Promise((resolve, reject) => scryptCb(password.normalize("NFC"), salt, 32, opts, (e, k) => (e ? reject(e) : resolve(k))));
}

/** scrypt cost read from a file: bounded, so a crafted backup can't make the server allocate gigabytes. */
function sane(k: { name?: unknown; salt?: unknown; N?: unknown; r?: unknown; p?: unknown }): boolean {
  const int = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
  return (
    k.name === "scrypt" &&
    typeof k.salt === "string" &&
    int(k.N, 2, 1 << 20) &&
    ((k.N as number) & ((k.N as number) - 1)) === 0 &&
    int(k.r, 1, 16) &&
    int(k.p, 1, 4)
  );
}

const aad = (m: Pick<EnvelopeMeta, "format" | "version" | "createdAt">) => Buffer.from(`${m.format}:${m.version}:${m.createdAt}`);

export async function encodeBackup(meta: Omit<EnvelopeMeta, "format" | "version">, data: BackupData, password?: string): Promise<Buffer> {
  const head: EnvelopeMeta = { format: BACKUP_FORMAT, version: BACKUP_VERSION, ...meta };
  let env: Envelope;
  if (password) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = await scrypt(password, salt, SCRYPT);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(aad(head));
    const ct = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
    env = {
      ...head,
      encrypted: true,
      kdf: { name: "scrypt", salt: salt.toString("base64"), ...SCRYPT },
      iv: iv.toString("base64"),
      tag: c.getAuthTag().toString("base64"),
      data: ct.toString("base64"),
    };
  } else {
    env = { ...head, encrypted: false, data };
  }
  return gzipSync(JSON.stringify(env));
}

function readEnvelope(buf: Buffer): Envelope {
  let env: Envelope;
  try {
    env = JSON.parse(gunzipSync(buf, { maxOutputLength: MAX_UNPACKED }).toString("utf8")) as Envelope;
  } catch {
    throw new BackupError("Ini bukan file backup Raffia (atau filenya rusak).");
  }
  if (!env || env.format !== BACKUP_FORMAT || typeof env.version !== "number") {
    throw new BackupError("Ini bukan file backup Raffia (atau filenya rusak).");
  }
  if (env.version > BACKUP_VERSION) {
    throw new BackupError("Backup ini dibuat oleh Raffia versi yang lebih baru. Perbarui Raffia dulu, lalu coba lagi.");
  }
  return env;
}

export function inspectBackup(buf: Buffer): BackupInspectResult {
  const env = readEnvelope(buf);
  return {
    createdAt: env.createdAt,
    appVersion: env.appVersion ?? null,
    kind: env.kind ?? "download",
    includesSecrets: Boolean(env.includesSecrets),
    encrypted: Boolean(env.encrypted),
    summary: { ...emptySummary(), ...(env.summary ?? {}) },
  };
}

export async function decodeBackup(buf: Buffer, password?: string): Promise<{ meta: BackupInspectResult; data: BackupData }> {
  const env = readEnvelope(buf);
  const meta = inspectBackup(buf);
  let data: unknown = env.data;
  if (env.encrypted) {
    if (!password) throw new BackupError("Backup ini dikunci password. Masukkan password-nya.");
    if (!env.kdf || !env.iv || !env.tag || typeof env.data !== "string" || !sane(env.kdf)) {
      throw new BackupError("Ini bukan file backup Raffia (atau filenya rusak).");
    }
    try {
      const key = await scrypt(password, Buffer.from(env.kdf.salt, "base64"), env.kdf);
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
      d.setAAD(aad(env));
      d.setAuthTag(Buffer.from(env.tag, "base64"));
      data = JSON.parse(Buffer.concat([d.update(Buffer.from(env.data, "base64")), d.final()]).toString("utf8"));
    } catch {
      throw new BackupError("Password salah, atau filenya rusak.");
    }
  }
  const d = data as Partial<BackupData> | null;
  if (!d || typeof d !== "object" || !d.tables || typeof d.tables !== "object") {
    throw new BackupError("Ini bukan file backup Raffia (atau filenya rusak).");
  }
  return {
    meta,
    data: {
      tables: d.tables,
      skills: Array.isArray(d.skills) ? d.skills.filter((f) => f && typeof f.path === "string" && typeof f.data === "string") : [],
      ui: cleanUi(d.ui),
    },
  };
}

/** raffia.* browser preferences; the server connection (URL / access token) and per-device switches stay put. */
export function cleanUi(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!/^raffia\.[\w.-]{1,80}$/.test(k) || typeof val !== "string" || val.length > 100_000) continue;
    if (DEVICE_ONLY_UI_KEYS.includes(k)) continue;
    out[k] = val;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

function emptySummary(): BackupSummary {
  return { folders: 0, conversations: 0, messages: 0, providers: 0, plugins: 0, mcpServers: 0, memories: 0, schedules: 0, skills: 0, uiPrefs: 0 };
}

function settingJson(tables: BackupData["tables"], key: string): unknown {
  const row = tables.settings?.find((r) => r.key === key);
  if (!row || typeof row.value !== "string") return undefined;
  try {
    return JSON.parse(row.value);
  } catch {
    return undefined;
  }
}

export function summarize(data: BackupData): BackupSummary {
  const t = data.tables;
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const mcp = settingJson(t, "mcp") as { servers?: unknown[] } | undefined;
  const mem = settingJson(t, "memory") as { items?: unknown[] } | undefined;
  return {
    folders: len(t.folders),
    conversations: len(t.conversations),
    messages: len(t.messages),
    providers: len(t.providers),
    plugins: (t.plugins ?? []).filter((r) => r.source !== "builtin").length,
    mcpServers: len(mcp?.servers),
    memories: len(mem?.items),
    schedules: len(settingJson(t, "schedules")),
    skills: data.skills.filter((f) => /(^|\/)SKILL\.md$/i.test(f.path)).length,
    uiPrefs: Object.keys(data.ui ?? {}).length,
  };
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

/**
 * Visit every secret in the tables (mutating them): `fn(where, value)` returns the new value.
 * `where` names the spot (`provider:<id>`, `builtin:groqApiKey`, `mcp:<id>:header:Authorization`, …)
 * so the same secret can be found again in another copy of the data.
 */
export function walkSecrets(tables: BackupData["tables"], fn: (where: string, value: string) => string): void {
  for (const row of tables.providers ?? []) {
    // Keyed by the address too: a kept key is only reused for the same endpoint.
    const spot = `provider:${String(row.id)}:${String(row.base_url ?? "")}`;
    row.api_key = fn(spot, typeof row.api_key === "string" ? row.api_key : "");
    if (typeof row.extra_keys === "string" && row.extra_keys) {
      try {
        const list = JSON.parse(row.extra_keys);
        if (Array.isArray(list)) {
          let changed = false;
          for (const k of list) {
            if (!k || typeof k !== "object" || typeof k.id !== "string") continue;
            const cur = typeof k.key === "string" ? k.key : "";
            const next = fn(`${spot}:extra:${k.id}`, cur);
            if (next !== cur) {
              k.key = next;
              changed = true;
            }
          }
          if (changed) row.extra_keys = JSON.stringify(list);
        }
      } catch {
        /* not JSON: leave it */
      }
    }
  }
  for (const row of tables.plugins ?? []) {
    if (typeof row.config !== "string") continue;
    try {
      const cfg = JSON.parse(row.config) as Record<string, unknown>;
      if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
      let changed = false;
      for (const [k, v] of Object.entries(cfg)) {
        if (typeof v !== "string" || !SECRET_OPTION.test(k)) continue;
        const next = fn(`plugin:${String(row.name)}:${k}`, v);
        if (next !== v) {
          cfg[k] = next;
          changed = true;
        }
      }
      if (changed) row.config = JSON.stringify(cfg);
    } catch {
      /* not JSON: leave it */
    }
  }
  for (const row of tables.settings ?? []) {
    if (typeof row.value !== "string") continue;
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(row.value) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    if (row.key === "builtin") {
      const s = v.secrets as Record<string, unknown> | undefined;
      if (!s || typeof s !== "object") continue;
      for (const k of Object.keys(s)) s[k] = fn(`builtin:${k}`, typeof s[k] === "string" ? (s[k] as string) : "");
    } else if (row.key === "update") {
      v.token = fn("update:token", typeof v.token === "string" ? v.token : "");
    } else if (row.key === "mcp") {
      const servers = Array.isArray(v.servers) ? (v.servers as Record<string, unknown>[]) : [];
      const auth = (v.auth && typeof v.auth === "object" ? v.auth : {}) as Record<string, unknown>;
      for (const srv of servers) {
        const id = String(srv.id);
        // Same id AND same address/command: a kept token never goes to a different server.
        const target = `${id}:${String(srv.transport === "stdio" ? srv.command : srv.url)}`;
        for (const kind of ["headers", "env"] as const) {
          const list = Array.isArray(srv[kind]) ? (srv[kind] as { name?: unknown; value?: unknown; secret?: unknown }[]) : [];
          for (const kv of list) {
            if (!kv?.secret) continue;
            kv.value = fn(`mcp:${target}:${kind}:${String(kv.name)}`, typeof kv.value === "string" ? kv.value : "");
          }
        }
        const signedIn = auth[id] ? JSON.stringify(auth[id]) : "";
        const next = fn(`mcp:${target}:auth`, signedIn);
        if (next !== signedIn) {
          if (next) auth[id] = JSON.parse(next);
          else delete auth[id];
        }
      }
      // Sign-ins of servers that no longer exist
      for (const id of Object.keys(auth)) {
        if (!servers.some((s) => String(s.id) === id) && !fn(`mcp-orphan:${id}:auth`, JSON.stringify(auth[id]))) delete auth[id];
      }
      v.auth = auth;
    } else {
      continue;
    }
    row.value = JSON.stringify(v);
  }
}

/** Blank every secret; returns how many were set. */
export function stripSecrets(tables: BackupData["tables"]): number {
  let n = 0;
  walkSecrets(tables, (_w, v) => {
    if (v) n++;
    return "";
  });
  return n;
}

/** Fill the blank secrets of `incoming` from `current` (same spot); returns how many were filled. */
export function keepSecrets(incoming: BackupData["tables"], current: BackupData["tables"]): number {
  const have = new Map<string, string>();
  walkSecrets(JSON.parse(JSON.stringify(current)) as BackupData["tables"], (w, v) => {
    if (v) have.set(w, v);
    return v;
  });
  let n = 0;
  walkSecrets(incoming, (w, v) => {
    if (v || !have.has(w)) return v;
    n++;
    return have.get(w)!;
  });
  return n;
}

// ---------------------------------------------------------------------------
// Skills folder
// ---------------------------------------------------------------------------

export async function readSkillFiles(dir: string): Promise<BackupFile[]> {
  const out: BackupFile[] = [];
  let total = 0;
  const walk = async (rel: string): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(path.join(dir, rel));
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (SKIP_DIRS.has(name) || name.endsWith(".tmp")) continue;
      const relPath = rel ? `${rel}/${name}` : name;
      const abs = path.join(dir, relPath);
      const st = await lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(relPath);
      } else if (st.isFile() && st.size <= MAX_SKILL_FILE && total + st.size <= MAX_SKILL_TOTAL) {
        total += st.size;
        out.push({ path: relPath, data: (await readFile(abs)).toString("base64") });
      }
    }
  };
  await walk("");
  return out;
}

/** Swap the skills folder for the files of a backup (written aside first, so a failure leaves the old one). */
export async function writeSkillFiles(dir: string, files: BackupFile[]): Promise<void> {
  const root = path.resolve(dir);
  const stamp = `${Date.now()}-${randomBytes(3).toString("hex")}`;
  const tmp = `${root}.restore-${stamp}`;
  await mkdir(tmp, { recursive: true });
  try {
    for (const f of files) {
      const target = path.resolve(tmp, f.path);
      if (!target.startsWith(tmp + path.sep) || f.path.split(/[\\/]/).some((p) => p === ".." || SKIP_DIRS.has(p))) continue;
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(f.data, "base64"));
    }
    const old = `${root}.old-${stamp}`;
    if (existsSync(root)) await rename(root, old);
    await mkdir(path.dirname(root), { recursive: true });
    await rename(tmp, root);
    await rm(old, { recursive: true, force: true });
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export interface BackupManagerOptions {
  store: RaffiaStore;
  /** Agent Skills folder (a function, because tests can swap the manager) */
  skillsDir: () => string;
  /** Local backup folder */
  dir: string;
  appVersion?: string | null;
  /** Reload everything that caches stored data; may return plugins that need reinstalling */
  onRestored?: () => Promise<{ missingPlugins?: string[] } | void>;
  now?: () => number;
}

interface StoredConfig extends BackupConfig {
  lastAutoAt: number | null;
  lastError: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function downloadName(ms: number): string {
  const d = new Date(ms);
  return `raffia-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${BACKUP_EXT}`;
}

export function normalizeBackupConfig(v: unknown, base: BackupConfig = DEFAULT_BACKUP_CONFIG): BackupConfig {
  const o = (v && typeof v === "object" ? v : {}) as Partial<BackupConfig>;
  const keep = typeof o.keep === "number" && Number.isFinite(o.keep) ? Math.round(o.keep) : base.keep;
  return {
    auto: typeof o.auto === "boolean" ? o.auto : base.auto,
    frequency: BACKUP_FREQUENCIES.includes(o.frequency as BackupFrequency) ? (o.frequency as BackupFrequency) : base.frequency,
    keep: Math.min(60, Math.max(1, keep)),
  };
}

export class BackupManager {
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstRun: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private readonly now: () => number;

  constructor(private readonly opts: BackupManagerOptions) {
    this.now = opts.now ?? Date.now;
  }

  get dir(): string {
    return this.opts.dir;
  }

  // ----- config -----

  private stored(): StoredConfig {
    let raw: Partial<StoredConfig> = {};
    try {
      raw = JSON.parse(this.opts.store.getSetting(STORE_KEY) ?? "{}") as Partial<StoredConfig>;
    } catch {
      /* corrupt: defaults */
    }
    return {
      ...normalizeBackupConfig(raw),
      lastAutoAt: typeof raw.lastAutoAt === "number" ? raw.lastAutoAt : null,
      lastError: typeof raw.lastError === "string" ? raw.lastError : null,
    };
  }

  private saveStored(s: StoredConfig): void {
    this.opts.store.setSetting(STORE_KEY, JSON.stringify(s));
  }

  async setConfig(patch: Partial<BackupConfig>): Promise<BackupState> {
    const s = this.stored();
    this.saveStored({ ...s, ...normalizeBackupConfig(patch, s) });
    await this.prune();
    return this.state();
  }

  async state(): Promise<BackupState> {
    const s = this.stored();
    const files = await this.list();
    const lastAutoAt = s.lastAutoAt ?? files.find((f) => f.kind === "auto")?.createdAt ?? null;
    return {
      config: { auto: s.auto, frequency: s.frequency, keep: s.keep },
      dir: this.opts.dir,
      lastAutoAt,
      nextAutoAt: s.auto ? (lastAutoAt === null ? this.now() : lastAutoAt + INTERVAL_MS[s.frequency]) : null,
      lastError: s.lastError,
      files,
    };
  }

  // ----- local files -----

  async list(): Promise<BackupFileInfo[]> {
    let names: string[];
    try {
      names = await readdir(this.opts.dir);
    } catch {
      return [];
    }
    const out: BackupFileInfo[] = [];
    for (const name of names) {
      const m = FILE_RE.exec(name);
      if (!m) continue;
      const st = await stat(path.join(this.opts.dir, name)).catch(() => null);
      if (!st?.isFile()) continue;
      out.push({ name, kind: m[1] as BackupKind, size: st.size, createdAt: Math.round(st.mtimeMs) });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
  }

  private file(name: string): string {
    if (!FILE_RE.test(name)) throw new BackupError("Nama file backup tidak valid.");
    return path.join(this.opts.dir, name);
  }

  async readLocal(name: string): Promise<Buffer> {
    try {
      return await readFile(this.file(name));
    } catch (e) {
      if (e instanceof BackupError) throw e;
      throw new BackupError("File backup tidak ditemukan.", 404);
    }
  }

  async deleteLocal(name: string): Promise<void> {
    try {
      await unlink(this.file(name));
    } catch (e) {
      if (e instanceof BackupError) throw e;
      throw new BackupError("File backup tidak ditemukan.", 404);
    }
  }

  private async prune(): Promise<void> {
    const files = await this.list();
    const keep = { auto: this.stored().keep, "pre-restore": KEEP_PRE_RESTORE } as const;
    for (const kind of ["auto", "pre-restore"] as const) {
      for (const f of files.filter((x) => x.kind === kind).slice(keep[kind])) {
        await unlink(path.join(this.opts.dir, f.name)).catch(() => undefined);
      }
    }
  }

  // ----- making backups -----

  private async collect(ui?: Record<string, string>): Promise<BackupData> {
    const tables = this.opts.store.dumpTables() as BackupData["tables"];
    tables.settings = (tables.settings ?? []).filter((r) => !LOCAL_ONLY_SETTINGS.includes(String(r.key)));
    return { tables, skills: await readSkillFiles(this.opts.skillsDir()), ui: cleanUi(ui) };
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new BackupError("Backup atau restore lain sedang berjalan. Tunggu sebentar.", 409);
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  /** A full local backup (keys included, not encrypted: it stays next to raffia.db). */
  createLocal(kind: BackupKind, ui?: Record<string, string>): Promise<BackupFileInfo> {
    return this.exclusive(() => this.writeLocal(kind, ui));
  }

  private async writeLocal(kind: BackupKind, ui?: Record<string, string>): Promise<BackupFileInfo> {
    const createdAt = this.now();
    const data = await this.collect(ui);
    const buf = await encodeBackup({ createdAt, appVersion: this.opts.appVersion ?? null, kind, includesSecrets: true, summary: summarize(data) }, data);
    await mkdir(this.opts.dir, { recursive: true });
    let name = `raffia-${kind}-${stamp(createdAt)}${BACKUP_EXT}`;
    for (let i = 2; existsSync(path.join(this.opts.dir, name)); i++) name = `raffia-${kind}-${stamp(createdAt)}-${i}${BACKUP_EXT}`;
    const target = path.join(this.opts.dir, name);
    await writeFile(`${target}.tmp`, buf);
    await rename(`${target}.tmp`, target);
    if (kind === "auto") this.saveStored({ ...this.stored(), lastAutoAt: createdAt, lastError: null });
    await this.prune();
    return { name, kind, size: buf.length, createdAt };
  }

  /** A backup file to download: keys only when asked, and then encrypted with the password. */
  async download(req: BackupDownloadRequest): Promise<{ name: string; data: Buffer }> {
    const includeSecrets = req.includeSecrets === true;
    const password = typeof req.password === "string" ? req.password : "";
    if (includeSecrets && password.length < 8) {
      throw new BackupError("Backup yang berisi API key wajib dikunci password (minimal 8 karakter).");
    }
    return this.exclusive(async () => {
      const createdAt = this.now();
      const data = await this.collect(req.ui);
      if (!includeSecrets) stripSecrets(data.tables);
      const buf = await encodeBackup(
        { createdAt, appVersion: this.opts.appVersion ?? null, kind: "download", includesSecrets: includeSecrets, summary: summarize(data) },
        data,
        includeSecrets ? password : undefined
      );
      return { name: downloadName(createdAt), data: buf };
    });
  }

  // ----- restoring -----

  restore(buf: Buffer, password?: string): Promise<BackupRestoreResult> {
    return this.exclusive(async () => {
      const { meta, data } = await decodeBackup(buf, password || undefined);
      // Safety copy of what is here now, so the restore can be undone.
      const safety = await this.writeLocal("pre-restore");
      const keptSecrets = meta.includesSecrets ? 0 : keepSecrets(data.tables, this.opts.store.dumpTables() as BackupData["tables"]);
      const tables: BackupData["tables"] = {};
      for (const t of BACKUP_TABLES) tables[t] = Array.isArray(data.tables[t]) ? data.tables[t] : [];
      tables.settings = tables.settings!.filter((r) => !LOCAL_ONLY_SETTINGS.includes(String(r.key)));
      try {
        this.opts.store.replaceTables(tables, LOCAL_ONLY_SETTINGS);
      } catch (e) {
        throw new BackupError(`Restore gagal, data lama tidak berubah: ${(e as Error)?.message ?? String(e)}`, 500);
      }
      let skillsError: unknown = null;
      try {
        await writeSkillFiles(this.opts.skillsDir(), data.skills);
      } catch (e) {
        skillsError = e;
      }
      // The database is restored either way: everything that caches it reloads.
      const after = (await this.opts.onRestored?.()) || {};
      if (skillsError) {
        throw new BackupError(
          `Data dipulihkan, tapi folder skill gagal ditulis: ${(skillsError as Error)?.message ?? String(skillsError)}`,
          500
        );
      }
      return {
        ok: true,
        summary: summarize(data),
        safetyBackup: safety.name,
        keptSecrets,
        missingPlugins: after.missingPlugins ?? [],
        ui: data.ui ?? {},
      };
    });
  }

  async restoreLocal(name: string, password?: string): Promise<BackupRestoreResult> {
    return this.restore(await this.readLocal(name), password);
  }

  // ----- schedule -----

  /** Nothing worth saving yet (fresh install): no chats, providers, MCP servers, memories or schedules. */
  private isEmpty(): boolean {
    const n = this.opts.store.countRows();
    if (n.conversations || n.folders || n.providers) return false;
    const rows = this.opts.store.dumpTables().settings;
    return !rows.some((r) => ["mcp", "memory", "schedules", "builtin"].includes(String(r.key)));
  }

  /** Make the scheduled backup when it is due. */
  async tick(): Promise<BackupFileInfo | null> {
    const s = this.stored();
    if (!s.auto || this.busy) return null;
    const st = await this.state();
    if (st.nextAutoAt !== null && st.nextAutoAt > this.now()) return null;
    if (this.isEmpty()) return null;
    try {
      return await this.createLocal("auto");
    } catch (e) {
      if (e instanceof BackupError && e.status === 409) return null;
      this.saveStored({ ...this.stored(), lastError: ((e as Error)?.message ?? String(e)).slice(0, 300) });
      return null;
    }
  }

  start(intervalMs = 30 * 60_000, firstDelayMs = 2 * 60_000): void {
    if (this.timer) return;
    this.firstRun = setTimeout(() => void this.tick(), firstDelayMs);
    this.firstRun.unref?.();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
    this.timer = null;
    this.firstRun = null;
  }
}

let current: BackupManager | null = null;
export function setBackups(m: BackupManager | null): void {
  current = m;
}
export function getBackups(): BackupManager | null {
  return current;
}
