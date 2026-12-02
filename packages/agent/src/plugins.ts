/**
 * DeepSeek Harness (DSH) plugin host for Rune.
 *
 * DSH plugins are Cordis plugins published as npm packages whose package.json
 * declares `dsh.bundle.patch` (a cordis.patch.yml that inserts plugin rows).
 * Rune runs them on the real Cordis runtime and provides the `tools` service,
 * so plugins that register model-facing tools via `ctx.tools.register(...)`
 * work as-is. Plugins that inject other DSH services (sessions, agents, llm,
 * client UI, ...) stay "pending" and are reported as needing those services.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Context, Service } from "@deepseek-ai/cordis";
import YAML from "yaml";
import type {
  InstalledPlugin,
  PluginSearchItem,
  PluginSearchResult,
  PluginState,
  PluginToolInfo,
  ToolResult,
} from "@rune/shared";
import type { PluginRow, RuneStore } from "./db.js";
import { externalTools } from "./external_tools.js";
import { BUILTIN_TOOL_NAMES } from "./tools.js";

/** Services Rune offers to DSH plugins (Cordis itself provides the rest of this list). */
export const PROVIDED_SERVICES = ["tools", "events", "logger", "reflect", "registry"];

/** Packages DSH plugins usually expect the host to provide (peer/dev deps). */
const RUNTIME_PACKAGES = [
  "@deepseek-ai/cordis@~4.1.0",
  "@deepseek-ai/schemastery@~3.19.0",
  "@deepseek-ai/dsh-tools@next",
];

const NPM_NAME_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const MAX_TOOL_OUTPUT = 20_000;

export class PluginError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

/** Split "name@version" (scoped names keep their leading @). */
export function parsePackageSpec(raw: string): { name: string; version?: string } {
  const spec = raw.trim();
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const version = at > 0 ? spec.slice(at + 1).trim() : undefined;
  if (!NPM_NAME_RE.test(name) || name.length > 214) {
    throw new PluginError("Nama paket npm tidak valid. Contoh: dsh-hello-tool atau @scope/nama@1.2.0");
  }
  if (version !== undefined && !/^[\w.^~<>=*|+ -]{1,64}$/.test(version)) {
    throw new PluginError("Versi paket tidak valid.");
  }
  return { name, version: version || undefined };
}

/** Normalise Cordis `inject` declarations to required/optional service names. */
export function parseInject(inject: unknown): { required: string[]; optional: string[] } {
  const required: string[] = [];
  const optional: string[] = [];
  if (Array.isArray(inject)) {
    for (const item of inject) {
      if (typeof item !== "string") continue;
      if (item.endsWith("?")) optional.push(item.slice(0, -1));
      else required.push(item);
    }
  } else if (inject && typeof inject === "object") {
    const obj = inject as Record<string, unknown>;
    if (Array.isArray(obj.required) || Array.isArray(obj.optional)) {
      for (const n of (obj.required as unknown[]) ?? []) if (typeof n === "string") required.push(n);
      for (const n of (obj.optional as unknown[]) ?? []) if (typeof n === "string") optional.push(n);
    } else {
      for (const [key, val] of Object.entries(obj)) {
        const isReq = !(val && typeof val === "object" && (val as { required?: boolean }).required === false);
        (isReq ? required : optional).push(key);
      }
    }
  }
  return { required, optional };
}

export function missingServices(inject: unknown, provided: string[] = PROVIDED_SERVICES): string[] {
  return parseInject(inject).required.filter((s) => !provided.includes(s.split(".")[0]));
}

interface PatchRow {
  id?: string;
  name: string;
  config?: Record<string, unknown>;
  disabled?: boolean;
}

/** Extract inserted plugin rows from a cordis.patch.yml document. */
export function parsePatchRows(doc: unknown): PatchRow[] {
  const rows: PatchRow[] = [];
  const visit = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj.insert)) {
      for (const r of obj.insert) {
        if (r && typeof r === "object" && typeof (r as PatchRow).name === "string") rows.push(r as PatchRow);
      }
    } else if (typeof obj.name === "string" && !("replace" in obj) && !("remove" in obj)) {
      rows.push(obj as unknown as PatchRow);
    }
  };
  visit(doc);
  return rows;
}

/** Turn DSH tool output blocks into the plain text Rune feeds back to the model. */
export function renderToolContent(def: DshToolDefinition, args: unknown, value: unknown): string {
  let blocks: unknown;
  try {
    blocks = def.output?.render ? def.output.render(args, value) : undefined;
  } catch {
    blocks = undefined;
  }
  let text = "";
  if (Array.isArray(blocks)) {
    text = blocks
      .map((b) => {
        const blk = b as { type?: string; text?: string };
        if (blk?.type === "text" && typeof blk.text === "string") return blk.text;
        if (blk?.type === "image") return "[image]";
        return blk ? JSON.stringify(blk) : "";
      })
      .filter(Boolean)
      .join("\n");
  } else {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  }
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n…[dipotong]` : text;
}

export interface DshToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  output?: { render?: (args: unknown, value: unknown) => unknown };
  execute(args: unknown, exec: Record<string, unknown>): Promise<unknown> | unknown;
}

interface Disposable {
  dispose?: () => unknown;
}

interface LoadedPlugin {
  fibers: Disposable[];
  tools: PluginToolInfo[];
  disposers: (() => void)[];
  state: PluginState;
  error?: string;
  missing: string[];
}

interface PackageMeta {
  name: string;
  version: string;
  description: string;
  homepage?: string;
  patchFile?: string;
  peerDependencies: Record<string, string>;
  pkgDir: string;
}

function sanitizeConfig(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export interface PluginManagerOptions {
  store: RuneStore;
  dir: string;
  npmCommand?: string;
  /** Override for tests (defaults to global fetch) */
  fetchImpl?: typeof fetch;
}

export class PluginManager {
  private loaded = new Map<string, LoadedPlugin>();
  private busy = new Set<string>();
  private readonly store: RuneStore;
  readonly dir: string;
  private readonly npm: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: PluginManagerOptions) {
    this.store = opts.store;
    this.dir = opts.dir;
    this.npm = opts.npmCommand || (process.platform === "win32" ? "npm.cmd" : "npm");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  // ---------- filesystem / npm ----------

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const pkg = path.join(this.dir, "package.json");
    if (!existsSync(pkg)) {
      await writeFile(
        pkg,
        JSON.stringify({ name: "rune-plugins", private: true, type: "module", dependencies: {} }, null, 2)
      );
    }
  }

  private runNpm(args: string[], timeoutMs = 5 * 60_000): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(this.npm, args, {
        cwd: this.dir,
        env: { ...process.env, npm_config_yes: "true", npm_config_update_notifier: "false" },
        shell: process.platform === "win32",
      });
      let output = "";
      const onData = (d: Buffer) => {
        output = (output + d.toString()).slice(-8000);
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ code: 127, output: `${output}\n${e.message}` });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, output });
      });
    });
  }

  private async npmInstall(specs: string[]): Promise<void> {
    const base = ["install", ...specs, "--ignore-scripts", "--no-audit", "--no-fund", "--save"];
    let res = await this.runNpm(base);
    if (res.code !== 0 && /ERESOLVE|peer dep/i.test(res.output)) {
      res = await this.runNpm([...base, "--legacy-peer-deps"]);
    }
    if (res.code !== 0) {
      const tail = res.output.trim().split("\n").slice(-6).join("\n");
      throw new PluginError(`npm install gagal:\n${tail}`, 502);
    }
  }

  private async ensureRuntime(): Promise<void> {
    if (existsSync(path.join(this.dir, "node_modules/@deepseek-ai/dsh-tools/package.json"))) return;
    await this.npmInstall(RUNTIME_PACKAGES);
  }

  private async readMeta(name: string): Promise<PackageMeta> {
    const pkgDir = path.join(this.dir, "node_modules", ...name.split("/"));
    const raw = JSON.parse(await readFile(path.join(pkgDir, "package.json"), "utf8"));
    const patch = raw?.dsh?.bundle?.patch;
    const patchFile = Array.isArray(patch) ? patch.find((p: unknown) => typeof p === "string") : patch;
    const homepage =
      typeof raw.homepage === "string"
        ? raw.homepage
        : typeof raw.repository === "string"
          ? raw.repository
          : raw.repository?.url?.replace(/^git\+/, "").replace(/\.git$/, "");
    return {
      name: raw.name ?? name,
      version: raw.version ?? "0.0.0",
      description: raw.description ?? "",
      homepage,
      patchFile: typeof patchFile === "string" ? patchFile : undefined,
      peerDependencies: raw.peerDependencies ?? {},
      pkgDir,
    };
  }

  private async readPatchRows(meta: PackageMeta): Promise<PatchRow[]> {
    if (!meta.patchFile) return [];
    try {
      const text = await readFile(path.join(meta.pkgDir, meta.patchFile), "utf8");
      return parsePatchRows(YAML.parse(text));
    } catch {
      return [];
    }
  }

  /** Resolve an ESM entry for `spec` from the plugins dir (exports → import/default, main, index.js). */
  private resolveEntry(spec: string): string | null {
    const parts = spec.startsWith("@") ? spec.split("/") : [spec.split("/")[0]];
    const pkgName = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    const subpath = spec.slice(pkgName.length); // "" or "/x"
    const pkgDir = path.join(this.dir, "node_modules", ...pkgName.split("/"));
    const pkgJson = path.join(pkgDir, "package.json");
    if (!existsSync(pkgJson)) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let raw: any;
    try {
      raw = JSON.parse(readFileSync(pkgJson, "utf8"));
    } catch {
      return null;
    }
    const pick = (target: unknown): string | null => {
      if (typeof target === "string") return target;
      if (Array.isArray(target)) {
        for (const t of target) {
          const r = pick(t);
          if (r) return r;
        }
        return null;
      }
      if (target && typeof target === "object") {
        const o = target as Record<string, unknown>;
        for (const cond of ["import", "node", "default", "require"]) {
          if (cond in o) {
            const r = pick(o[cond]);
            if (r) return r;
          }
        }
      }
      return null;
    };
    let rel: string | null = null;
    const exp = raw.exports;
    const key = subpath ? `.${subpath}` : ".";
    if (exp !== undefined) {
      if (typeof exp === "string" || Array.isArray(exp)) rel = key === "." ? pick(exp) : null;
      else if (exp && typeof exp === "object") {
        const hasDotKeys = Object.keys(exp).some((k) => k.startsWith("."));
        rel = hasDotKeys ? pick(exp[key]) : key === "." ? pick(exp) : null;
      }
    }
    if (!rel) rel = subpath ? `.${subpath}` : raw.module || raw.main || "index.js";
    const full = path.join(pkgDir, rel!);
    if (existsSync(full)) return full;
    for (const ext of [".js", ".mjs", "/index.js"]) if (existsSync(full + ext)) return full + ext;
    return null;
  }

  // ---------- loading ----------

  private createToolsService(owner: string, record: LoadedPlugin) {
    const ownerTools = record;
    return class RuneToolsService extends Service {
      constructor(ctx: Context) {
        super(ctx, "tools");
      }
      register(def: DshToolDefinition): () => void {
        const name = String(def?.name ?? "").trim();
        if (!name || typeof def.execute !== "function") {
          throw new Error(`${owner}: ctx.tools.register() butuh { name, execute }`);
        }
        const description = String(def.description ?? "");
        const conflict = BUILTIN_TOOL_NAMES.includes(name) || externalTools.has(name);
        ownerTools.tools.push({ name, description: description.slice(0, 300), conflict: conflict || undefined });
        if (conflict) return () => {};
        const unregister = externalTools.register({
          name,
          description: description || `Tool dari plugin ${owner}`,
          parameters:
            def.parameters && typeof def.parameters === "object"
              ? def.parameters
              : { type: "object", properties: {} },
          owner,
          run: async (args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> => {
            const ac = new AbortController();
            signal?.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
            const exec = {
              callId: randomUUID(),
              name,
              arguments: args,
              signal: ac.signal,
              token: Symbol(name),
              agent: {
                id: "rune",
                inject: () => undefined,
              },
            };
            const value = await def.execute(args, exec);
            return { output: renderToolContent(def, args, value) };
          },
        });
        const dispose = () => {
          unregister();
          const i = ownerTools.tools.findIndex((t) => t.name === name && !t.conflict);
          if (i >= 0) ownerTools.tools.splice(i, 1);
        };
        record.disposers.push(dispose);
        // Effect-based like DSH: unloading the plugin fiber unregisters the tool.
        try {
          (this.ctx as unknown as { effect?: (fn: () => () => void) => void }).effect?.(() => dispose);
        } catch {
          /* effect unavailable outside a fiber — manual dispose still works */
        }
        return dispose;
      }
      list(): string[] {
        return externalTools.list().map((t) => t.name);
      }
    };
  }

  async load(name: string): Promise<void> {
    await this.unload(name);
    const row = this.store.getPluginRow(name);
    if (!row) return;
    const record: LoadedPlugin = { fibers: [], tools: [], disposers: [], state: "active", missing: [] };
    this.loaded.set(name, record);
    if (!row.enabled) {
      record.state = "disabled";
      return;
    }
    let meta: PackageMeta;
    try {
      meta = await this.readMeta(name);
    } catch {
      record.state = "failed";
      record.error = "Paket tidak ditemukan di folder plugin. Coba pasang ulang.";
      return;
    }
    const rows = (await this.readPatchRows(meta)).filter((r) => !r.disabled);
    if (!meta.patchFile || rows.length === 0) {
      record.state = "invalid";
      record.error = "Bukan bundle DSH (package.json tidak punya dsh.bundle.patch yang memasang plugin).";
      return;
    }

    const userConfig = sanitizeConfig(safeJson(row.config));
    const ctx = new Context();
    record.fibers.push(ctx.plugin(this.createToolsService(name, record)) as unknown as Disposable);

    const errors: string[] = [];
    const missing = new Set<string>();
    let pending = false;
    for (const r of rows) {
      const entry = this.resolveEntry(r.name);
      if (!entry) {
        // Rows may mount DSH built-ins (e.g. @deepseek-ai/dsh-*) that Rune cannot provide.
        missing.add(r.name);
        pending = true;
        continue;
      }
      try {
        const mod = await import(`${pathToFileURL(entry).href}?v=${Date.now()}`);
        const plugin = pickPluginExport(mod);
        if (!plugin) {
          errors.push(`${r.name}: tidak mengekspor apply()/plugin`);
          continue;
        }
        const need = missingServices((plugin as { inject?: unknown }).inject);
        need.forEach((s) => missing.add(s));
        let cfg: unknown = { ...sanitizeConfig(r.config), ...(r.name === name ? userConfig : {}) };
        const schema = (plugin as { Config?: unknown }).Config ?? (mod as { Config?: unknown }).Config;
        if (typeof schema === "function") {
          try {
            cfg = (schema as (v: unknown) => unknown)(cfg);
          } catch (e) {
            errors.push(`${r.name}: konfigurasi tidak valid — ${(e as Error).message}`);
            continue;
          }
        }
        const fiber = ctx.plugin(plugin as never, cfg as never) as unknown as PromiseLike<unknown> & {
          state?: number;
        } & Disposable;
        record.fibers.unshift(fiber);
        if (need.length) {
          pending = true;
          continue; // Cordis keeps it waiting for the missing services
        }
        const outcome = await Promise.race([
          Promise.resolve(fiber).then(
            () => "ok",
            (e: unknown) => `err:${(e as Error)?.message ?? String(e)}`
          ),
          new Promise<string>((res) => setTimeout(() => res("timeout"), 5000)),
        ]);
        if (outcome.startsWith("err:")) errors.push(`${r.name}: ${outcome.slice(4)}`);
        else if (outcome === "timeout" && fiber.state === 0) pending = true;
      } catch (e) {
        errors.push(`${r.name}: ${(e as Error)?.message ?? String(e)}`);
      }
    }
    record.missing = [...missing];
    if (errors.length) {
      record.state = "failed";
      record.error = errors.join("\n").slice(0, 1200);
    } else if (pending && record.tools.length === 0) {
      record.state = "pending";
    } else {
      record.state = "active";
    }
  }

  async unload(name: string): Promise<void> {
    const rec = this.loaded.get(name);
    if (!rec) return;
    this.loaded.delete(name);
    // Plugin fibers first (newest first), the tools service last; effects unwind with them.
    for (const fiber of rec.fibers.splice(0)) {
      try {
        await Promise.race([
          Promise.resolve(fiber.dispose?.()),
          new Promise((res) => setTimeout(res, 3000)),
        ]);
      } catch {
        /* best effort */
      }
    }
    for (const d of rec.disposers.splice(0)) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
  }

  async loadAll(): Promise<void> {
    for (const row of this.store.listPluginRows()) {
      try {
        await this.load(row.name);
      } catch (e) {
        console.warn(`[plugins] gagal memuat ${row.name}:`, (e as Error).message);
      }
    }
  }

  // ---------- public API ----------

  async list(): Promise<InstalledPlugin[]> {
    const out: InstalledPlugin[] = [];
    for (const row of this.store.listPluginRows()) {
      let meta: Partial<PackageMeta> = {};
      try {
        meta = await this.readMeta(row.name);
      } catch {
        /* missing on disk */
      }
      const rec = this.loaded.get(row.name);
      out.push({
        name: row.name,
        version: meta.version ?? row.version,
        description: meta.description ?? "",
        homepage: meta.homepage,
        enabled: Boolean(row.enabled),
        state: rec?.state ?? (row.enabled ? "pending" : "disabled"),
        error: rec?.error,
        missingServices: rec?.missing ?? [],
        tools: rec ? rec.tools.map((t) => ({ ...t })) : [],
        config: sanitizeConfig(safeJson(row.config)),
        installedAt: row.installed_at,
      });
    }
    return out;
  }

  async get(name: string): Promise<InstalledPlugin | undefined> {
    return (await this.list()).find((p) => p.name === name);
  }

  private async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(name)) throw new PluginError(`${name} sedang diproses, tunggu sebentar.`, 409);
    this.busy.add(name);
    try {
      return await fn();
    } finally {
      this.busy.delete(name);
    }
  }

  async install(spec: string): Promise<InstalledPlugin> {
    const { name, version } = parsePackageSpec(spec);
    return this.withLock(name, async () => {
      await this.ensureDir();
      await this.ensureRuntime();
      await this.npmInstall([version ? `${name}@${version}` : name]);
      const meta = await this.readMeta(name);
      if (!meta.patchFile) {
        await this.runNpm(["uninstall", name, "--no-audit", "--no-fund"]);
        throw new PluginError(`${name} bukan plugin DSH (tidak ada dsh.bundle.patch di package.json).`);
      }
      // Best effort: peers published on npm that the first pass did not bring in.
      const missingPeers = Object.entries(meta.peerDependencies)
        .filter(([peer]) => !existsSync(path.join(this.dir, "node_modules", ...peer.split("/"), "package.json")))
        .map(([peer, range]) => `${peer}@${range.startsWith("workspace:") ? "next" : range}`);
      if (missingPeers.length) {
        await this.runNpm(["install", ...missingPeers, "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"]);
      }
      const existing = this.store.getPluginRow(name);
      const row: PluginRow = {
        name,
        version: meta.version,
        enabled: existing ? existing.enabled : 1,
        config: existing?.config ?? "{}",
        installed_at: existing?.installed_at ?? Date.now(),
      };
      this.store.upsertPluginRow(row);
      await this.load(name);
      return (await this.get(name))!;
    });
  }

  async update(
    name: string,
    patch: { enabled?: boolean; config?: Record<string, unknown> }
  ): Promise<InstalledPlugin | undefined> {
    const row = this.store.getPluginRow(name);
    if (!row) return undefined;
    return this.withLock(name, async () => {
      const next: PluginRow = { ...row };
      if (patch.enabled !== undefined) next.enabled = patch.enabled ? 1 : 0;
      if (patch.config !== undefined) next.config = JSON.stringify(sanitizeConfig(patch.config));
      this.store.upsertPluginRow(next);
      await this.load(name);
      return this.get(name);
    });
  }

  async uninstall(name: string): Promise<boolean> {
    const row = this.store.getPluginRow(name);
    if (!row) return false;
    return this.withLock(name, async () => {
      await this.unload(name);
      this.store.deletePluginRow(name);
      if (existsSync(path.join(this.dir, "package.json"))) {
        await this.runNpm(["uninstall", name, "--no-audit", "--no-fund", "--legacy-peer-deps"]);
      }
      return true;
    });
  }

  /** Search the npm registry for packages tagged `dsh-plugin` (the DSH plugin convention). */
  async search(query: string, from = 0): Promise<PluginSearchResult> {
    const q = query.trim().slice(0, 100);
    const text = encodeURIComponent(`keywords:dsh-plugin${q ? ` ${q}` : ""}`);
    const url = `https://registry.npmjs.org/-/v1/search?text=${text}&size=20&from=${Math.max(0, from | 0)}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    try {
      const res = await this.fetchImpl(url, { signal: ac.signal, headers: { Accept: "application/json" } });
      if (!res.ok) throw new PluginError(`Registry npm membalas HTTP ${res.status}`, 502);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data: any = await res.json();
      const installed = new Set(this.store.listPluginRows().map((r) => r.name));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const items: PluginSearchItem[] = (data.objects ?? []).map((o: any) => {
        const p = o.package ?? {};
        return {
          name: p.name,
          version: p.version,
          description: p.description ?? "",
          keywords: Array.isArray(p.keywords) ? p.keywords.slice(0, 12) : [],
          date: p.date,
          publisher: p.publisher?.username,
          weeklyDownloads: o.downloads?.weekly,
          npmUrl: p.links?.npm ?? `https://www.npmjs.com/package/${p.name}`,
          repositoryUrl: p.links?.repository,
          homepage: p.links?.homepage,
          installed: installed.has(p.name),
        } satisfies PluginSearchItem;
      });
      return { total: data.total ?? items.length, items };
    } catch (e) {
      if (e instanceof PluginError) throw e;
      const err = e as Error;
      throw new PluginError(
        err.name === "AbortError" ? "Registry npm tidak menjawab (timeout)." : `Gagal mencari plugin: ${err.message}`,
        502
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function pickPluginExport(mod: Record<string, unknown>): unknown {
  const isPlugin = (v: unknown) =>
    typeof v === "function" || (v !== null && typeof v === "object" && typeof (v as { apply?: unknown }).apply === "function");
  // `export function apply` (+ name/inject/Config) — the documented DSH shape
  if (typeof mod.apply === "function") return mod;
  // `export default { name, apply }`, a plugin function, or a Service subclass
  const def = mod.default;
  if (def && isPlugin(def)) return def;
  return null;
}
