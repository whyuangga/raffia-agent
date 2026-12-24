/**
 * DeepSeek Harness (DSH) plugin host for Raffia.
 *
 * DSH plugins are Cordis plugins published as npm packages whose package.json
 * declares `dsh.bundle.patch` (a cordis.patch.yml that inserts plugin rows).
 * Raffia runs them on the real Cordis runtime and provides the `tools` service,
 * so plugins that register model-facing tools via `ctx.tools.register(...)`
 * work as-is. Plugins that inject other DSH services (sessions, agents, llm,
 * client UI, ...) stay "pending" and are reported as needing those services.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { Context, Service } from "@deepseek-ai/cordis";
import YAML from "yaml";
import type {
  InstalledPlugin,
  PluginSearchItem,
  PluginSource,
  PluginSearchResult,
  PluginState,
  PluginToolInfo,
  ToolImage,
  ToolResult,
  ToolView,
  UiLang,
} from "@raffia/shared";
import type { PluginRow, RaffiaStore } from "./db.js";
import { addModuleFallback, cacheBustQuery, parseInstallSpec, type InstallSpec } from "./plugin_sources.js";
import { externalTools, type ExternalToolContext } from "./external_tools.js";
import { declarativePanelsFromPackageJson, pluginPanels, type PluginPanelRegistration } from "./plugin_panels.js";
import { BUILTIN_TOOL_NAMES } from "./tools.js";
import { errMsg, learn, pick } from "./i18n.js";

/** Services Raffia offers to DSH plugins (Cordis itself provides the rest of this list). #22 adds `panels`. */
export const PROVIDED_SERVICES = ["tools", "panels", "events", "logger", "reflect", "registry"];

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
  /** true, or a `!!js` expression (DSH evaluates those against its loader; see parsePatchYaml) */
  disabled?: unknown;
}

/** Marker for DSH `!!js "<expr>"` values, which the DSH loader evaluates at boot. */
const DSH_EXPR = "__dshExpr";
const JS_TAG = {
  tag: "tag:yaml.org,2002:js",
  resolve: (src: string) => ({ [DSH_EXPR]: src }),
};

function isDshExpr(v: unknown): boolean {
  return Boolean(v && typeof v === "object" && DSH_EXPR in (v as object));
}

/** Parse cordis.patch.yml, understanding DSH's `!!js` expression tag. */
export function parsePatchYaml(text: string): unknown {
  return YAML.parse(text, { customTags: [JS_TAG] });
}

/**
 * Raffia has no DSH loader to evaluate `!!js` expressions: a dynamic `disabled` is a double-mount
 * guard in practice (Raffia mounts each bundle once) so only a literal `true` disables a row, and
 * expression-valued config keys are dropped so the plugin's Config schema supplies defaults.
 */
export function isRowDisabled(row: PatchRow): boolean {
  return row.disabled === true;
}

function stripExprs(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((v) => !isDshExpr(v)).map(stripExprs);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (!isDshExpr(v)) out[k] = stripExprs(v);
    return out;
  }
  return value;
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

/** Turn DSH tool output blocks into the plain text Raffia feeds back to the model. */
export function renderToolContent(def: DshToolDefinition, args: unknown, value: unknown): string {
  return renderToolResult(def, args, value).output;
}

const MAX_IMAGE_BASE64 = 6_000_000; // ~4.5 MB of bytes

/**
 * Render a DSH tool value into model text plus inline images.
 * Image blocks carrying base64 bytes (`{ type: 'image', data, mimeType }`, MCP-style) become
 * ToolImage entries for vision models; attachment-only images stay as an "[image]" placeholder.
 */
export function renderToolResult(def: DshToolDefinition, args: unknown, value: unknown, lang?: UiLang): ToolResult {
  let blocks: unknown;
  try {
    blocks = def.output?.render ? def.output.render(args, value) : undefined;
  } catch {
    blocks = undefined;
  }
  let text = "";
  const images: ToolImage[] = [];
  let view: ToolView | undefined;
  if (Array.isArray(blocks)) {
    text = blocks
      .map((b) => {
        const blk = b as { type?: string; text?: string; data?: unknown; mimeType?: unknown; mediaType?: unknown; caption?: unknown; url?: unknown };
        if (blk?.type === "text" && typeof blk.text === "string") return blk.text;
        // Raffia extension: a live picture for the right panel, not for the model
        if (blk?.type === "raffia_view") {
          if (typeof blk.data === "string" && blk.data.length <= 2_000_000) {
            view = {
              data: blk.data,
              mimeType: typeof blk.mimeType === "string" ? blk.mimeType : "image/jpeg",
              caption: typeof blk.caption === "string" ? blk.caption.slice(0, 200) : "",
              url: typeof blk.url === "string" ? blk.url.slice(0, 500) : "",
            };
          }
          return "";
        }
        if (blk?.type === "image") {
          const mime = typeof blk.mimeType === "string" ? blk.mimeType : typeof blk.mediaType === "string" ? blk.mediaType : "";
          if (typeof blk.data === "string" && /^image\/(png|jpe?g|webp|gif)$/.test(mime) && blk.data.length <= MAX_IMAGE_BASE64) {
            images.push({ mimeType: mime, data: blk.data });
            return "";
          }
          return "[image]";
        }
        return blk ? JSON.stringify(blk) : "";
      })
      .filter(Boolean)
      .join("\n");
  } else {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  }
  const output = text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n…[${pick(lang, "dipotong", "cut")}]` : text;
  return { output, ...(images.length ? { images } : {}), ...(view ? { view } : {}) };
}

export interface DshToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  output?: { render?: (args: unknown, value: unknown) => unknown };
  execute(args: unknown, exec: Record<string, unknown>): Promise<unknown> | unknown;
  isConcurrencySafe?: (args: unknown) => boolean;
  /** Raffia extension: called when an agent reply that may have used the tool has finished */
  onTurnEnd?: (turnId: string) => unknown;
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
  rawPkg?: Record<string, unknown>;
}

function sanitizeConfig(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** A plugin that ships with Raffia (pre-built, cannot be uninstalled, enabled by default). */
export interface BuiltinPlugin {
  name: string;
  /** Package directory containing package.json + cordis.patch.yml + lib/ */
  dir: string;
}

/**
 * Settings → Browser → "Folder unduhan": checked when saved, so a typo is reported right away instead of the
 * downloads silently landing in the usual folder. `~` is the home folder; the folder is created when missing.
 * Returns the full path to store ("" = the chat's work folder).
 */
export async function checkDownloadFolder(raw: unknown): Promise<string> {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") throw new PluginError("Folder unduhan tidak valid.", 400);
  let v = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!v) return "";
  if (v === "~" || v.startsWith("~/") || v.startsWith("~\\")) v = path.join(os.homedir(), v.slice(1));
  const example = process.platform === "win32" ? "D:\\Unduhan" : "~/Unduhan";
  if (v.includes("\0") || !path.isAbsolute(v) || /^[a-zA-Z]:$/.test(v)) {
    throw new PluginError(`Folder unduhan harus berupa path lengkap, mis. ${example}: ${raw.trim()}`, 400);
  }
  const abs = path.resolve(v);
  let st;
  try {
    st = await stat(abs);
  } catch {
    try {
      await mkdir(abs, { recursive: true });
      return abs;
    } catch (e) {
      throw new PluginError(`Folder unduhan tidak bisa dibuat: ${abs} (${(e as Error)?.message ?? String(e)})`, 400);
    }
  }
  if (!st.isDirectory()) throw new PluginError(`Folder unduhan menunjuk ke file, bukan folder: ${abs}`, 400);
  return abs;
}

/** Plugins bundled in this repo as workspace packages. */
export function defaultBuiltins(): BuiltinPlugin[] {
  const req = createRequire(import.meta.url);
  const out: BuiltinPlugin[] = [];
  for (const name of ["@raffia/dsh-browser"]) {
    try {
      out.push({ name, dir: path.dirname(req.resolve(`${name}/package.json`)) });
    } catch {
      /* not installed (e.g. stripped deployment) */
    }
  }
  return out;
}

export interface PluginManagerOptions {
  store: RaffiaStore;
  dir: string;
  npmCommand?: string;
  gitCommand?: string;
  /** Pre-built plugins shipped with Raffia (defaults to defaultBuiltins()) */
  builtins?: BuiltinPlugin[];
  /** Override for tests (defaults to global fetch) */
  fetchImpl?: typeof fetch;
}

export class PluginManager {
  private loaded = new Map<string, LoadedPlugin>();
  private busy = new Set<string>();
  private readonly store: RaffiaStore;
  readonly dir: string;
  private readonly npm: string;
  private readonly git: string;
  private readonly fetchImpl: typeof fetch;
  private readonly builtins: BuiltinPlugin[];

  constructor(opts: PluginManagerOptions) {
    this.store = opts.store;
    this.dir = opts.dir;
    this.npm = opts.npmCommand || (process.platform === "win32" ? "npm.cmd" : "npm");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.git = opts.gitCommand || "git";
    this.builtins = opts.builtins ?? defaultBuiltins();
    // GitHub checkouts and local folders resolve missing peers from the plugin runtime here.
    addModuleFallback(this.dir);
  }

  // ---------- filesystem / npm ----------

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const pkg = path.join(this.dir, "package.json");
    if (!existsSync(pkg)) {
      await writeFile(
        pkg,
        JSON.stringify({ name: "raffia-plugins", private: true, type: "module", dependencies: {} }, null, 2)
      );
    }
  }

  private runNpm(args: string[], timeoutMs = 5 * 60_000, cwd = this.dir): Promise<{ code: number; output: string }> {
    return this.run(this.npm, args, cwd, timeoutMs);
  }

  private run(cmd: string, args: string[], cwd: string, timeoutMs = 5 * 60_000): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, {
        cwd,
        env: {
          ...process.env,
          npm_config_yes: "true",
          npm_config_update_notifier: "false",
          GIT_TERMINAL_PROMPT: "0",
        },
        shell: process.platform === "win32" && cmd.endsWith(".cmd"),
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
    if (res.code !== 0 && /ENOENT|is not recognized|tidak dikenali|command not found/i.test(res.output)) {
      throw new PluginError(
        "npm tidak ditemukan di PC ini. Pasang Node.js (https://nodejs.org) lalu buka ulang Raffia agar bisa menambah plugin dari npm/GitHub. Plugin bawaan tetap jalan.",
        502
      );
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

  /** Where a package lives: the bundled directory for built-ins, else <dir>/node_modules/<name>. */
  private pkgDir(name: string): string {
    return this.builtins.find((b) => b.name === name)?.dir ?? path.join(this.dir, "node_modules", ...name.split("/"));
  }

  isBuiltin(name: string): boolean {
    return this.builtins.some((b) => b.name === name);
  }

  private async readMeta(name: string): Promise<PackageMeta> {
    const pkgDir = this.pkgDir(name);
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
      rawPkg: raw && typeof raw === "object" ? raw : undefined,
    };
  }

  private async readPatchRows(meta: PackageMeta): Promise<PatchRow[]> {
    if (!meta.patchFile) return [];
    try {
      const text = await readFile(path.join(meta.pkgDir, meta.patchFile), "utf8");
      return parsePatchRows(parsePatchYaml(text));
    } catch {
      return [];
    }
  }

  /** Resolve an ESM entry for `spec` from the plugins dir (exports → import/default, main, index.js). */
  private resolveEntry(spec: string): string | null {
    const parts = spec.startsWith("@") ? spec.split("/") : [spec.split("/")[0]];
    const pkgName = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    const subpath = spec.slice(pkgName.length); // "" or "/x"
    return resolvePackageEntry(this.pkgDir(pkgName), subpath);
  }

  // ---------- loading ----------

  private createToolsService(owner: string, record: LoadedPlugin) {
    const ownerTools = record;
    /** "Selalu izinkan di …": add the value to a list in the plugin's saved config (no reload: the plugin applied it already) */
    const store = this.store;
    const saveRemembered = (key: string, value: string) => {
      try {
        const row = store.getPluginRow(owner);
        if (!row) return;
        const cfg = sanitizeConfig(safeJson(row.config));
        const list = Array.isArray(cfg[key]) ? (cfg[key] as unknown[]).filter((x): x is string => typeof x === "string") : [];
        if (list.includes(value)) return;
        store.upsertPluginRow({ ...row, config: JSON.stringify({ ...cfg, [key]: [...list, value] }) });
      } catch {
        /* remembered for this session at least */
      }
    };
    return class RaffiaToolsService extends Service {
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
          ...(typeof def.isConcurrencySafe === "function"
            ? { isConcurrencySafe: (a: Record<string, unknown>) => Boolean(def.isConcurrencySafe?.(a)) }
            : {}),
          ...(typeof def.onTurnEnd === "function" ? { onTurnEnd: (id: string) => def.onTurnEnd?.(id) as void } : {}),
          run: async (args: Record<string, unknown>, rctx: ExternalToolContext): Promise<ToolResult> => {
            const signal = rctx.signal;
            const ac = new AbortController();
            signal?.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
            const exec = {
              callId: randomUUID(),
              name,
              arguments: args,
              signal: ac.signal,
              token: Symbol(name),
              agent: {
                id: "raffia",
                inject: () => undefined,
                // Raffia extensions (DSH hosts leave them out): the chat's work folder, question cards, reply id
                workspaceDir: rctx.workspaceDir,
                ask: rctx.ask,
                lang: rctx.lang,
                turnId: rctx.turnId,
                mode: rctx.mode,
              },
            };
            const gate = await this.preExecute(exec, name, args, rctx, saveRemembered);
            if (gate) return { output: gate };
            const value = await def.execute(args, exec);
            return renderToolResult(def, args, value, rctx.lang);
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

      /**
       * DSH approval contract: run the `tools/pre-execute` waterfall (plugins return allow, deny,
       * cancel or ask). `ask` becomes Raffia's "Butuh izin" card. Returns a refusal text, or null to run.
       */
      async preExecute(
        exec: Record<string, unknown>,
        toolName: string,
        args: Record<string, unknown>,
        rctx: ExternalToolContext,
        saveRemembered?: (key: string, value: string) => void
      ): Promise<string | null> {
        type Remember = { site?: unknown; configKey?: unknown; value?: unknown; apply?: unknown };
        type Decision = { kind?: string; reason?: string; displayReason?: Record<string, string>; remember?: Remember };
        let gate: Decision = { kind: "allow" };
        try {
          const waterfall = (this.ctx as unknown as { waterfall?: (...a: unknown[]) => Promise<Decision> }).waterfall;
          if (typeof waterfall === "function") {
            gate =
              (await waterfall.call(this.ctx, "tools/pre-execute", exec, () => Promise.resolve({ kind: "allow" }))) ??
              { kind: "allow" };
          }
        } catch (e) {
          return pick(rctx.lang, `Error: pemeriksaan izin tool gagal: ${errMsg(e, rctx.lang)}`, `Error: the tool permission check failed: ${errMsg(e, rctx.lang)}`);
        }
        if (gate.kind === "deny") return `Error: ${gate.reason ?? pick(rctx.lang, "ditolak oleh kebijakan plugin", "refused by the plugin policy")}`;
        if (gate.kind === "cancel") return pick(rctx.lang, "Dibatalkan.", "Cancelled.");
        if (gate.kind === "ask") {
          const action = typeof args.action === "string" ? args.action : toolName;
          const prompt = gate.displayReason?.id ?? gate.displayReason?.en ?? gate.reason;
          learn(gate.displayReason?.id, gate.displayReason?.en);
          // Raffia extension: "Selalu izinkan di <site>" (the plugin applies it; Raffia saves it in the plugin config)
          const rem = gate.remember;
          const remember =
            rem && typeof rem.site === "string" && rem.site
              ? {
                  site: rem.site,
                  onRemember: () => {
                    try {
                      if (typeof rem.apply === "function") (rem.apply as () => void)();
                    } catch {
                      /* the plugin's own bookkeeping failed: the saved config still applies after a reload */
                    }
                    if (typeof rem.configKey === "string" && typeof rem.value === "string") saveRemembered?.(rem.configKey, rem.value);
                  },
                }
              : undefined;
          if (rctx.confirm) {
            const ok = await rctx.confirm(toolName, action, args, prompt, remember ? { remember } : undefined);
            if (!ok) return pick(rctx.lang, `Aksi ${toolName} "${action}" ditolak oleh pengguna.`, `Action ${toolName} "${action}" was refused by the user.`);
          } else if (!rctx.trusted) {
            return pick(
              rctx.lang,
              `Aksi ${toolName} "${action}" butuh persetujuan pengguna (atau mode akses Workspace/Full access).`,
              `Action ${toolName} "${action}" needs the user's approval (or the Workspace/Full access mode).`
            );
          }
        }
        return null;
      }
    };
  }

  private createPanelsService(owner: string, record: LoadedPlugin) {
    return class RaffiaPanelsService extends Service {
      constructor(ctx: Context) {
        super(ctx, "panels");
      }
      register(def: Omit<PluginPanelRegistration, "pluginName">): () => void {
        const unregister = pluginPanels.register({ ...def, pluginName: owner });
        record.disposers.push(unregister);
        return unregister;
      }
      list() {
        return pluginPanels.list().filter((p) => p.pluginName === owner);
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
    const declPanels = meta.rawPkg ? declarativePanelsFromPackageJson(name, meta.pkgDir, meta.rawPkg) : [];
    for (const p of declPanels) {
      record.disposers.push(pluginPanels.register(p));
    }
    const hasRaffiaField = Boolean(meta.rawPkg && typeof meta.rawPkg.raffia === "object" && meta.rawPkg.raffia);
    let rows = (await this.readPatchRows(meta)).filter((r) => !isRowDisabled(r));
    if ((!meta.patchFile || rows.length === 0) && hasRaffiaField && this.resolveEntry(name)) {
      rows = [{ id: name, name, config: {} }];
    }
    if ((!meta.patchFile && !hasRaffiaField) || rows.length === 0) {
      if (declPanels.length > 0) {
        record.state = "active";
        return;
      }
      record.state = "invalid";
      record.error = "Bukan bundle DSH (package.json tidak punya dsh.bundle.patch yang memasang plugin).";
      return;
    }

    const userConfig = sanitizeConfig(safeJson(row.config));
    const ctx = new Context();
    record.fibers.push(ctx.plugin(this.createToolsService(name, record)) as unknown as Disposable);
    record.fibers.push(ctx.plugin(this.createPanelsService(name, record)) as unknown as Disposable);

    const errors: string[] = [];
    const missing = new Set<string>();
    let pending = false;
    for (const r of rows) {
      const entry = this.resolveEntry(r.name);
      if (!entry) {
        // Rows may mount DSH built-ins (e.g. @deepseek-ai/dsh-*) that Raffia cannot provide.
        missing.add(r.name);
        pending = true;
        continue;
      }
      try {
        const mod = await import(`${pathToFileURL(entry).href}?${cacheBustQuery()}`);
        const plugin = pickPluginExport(mod);
        if (!plugin) {
          errors.push(`${r.name}: tidak mengekspor apply()/plugin`);
          continue;
        }
        const need = missingServices((plugin as { inject?: unknown }).inject);
        need.forEach((s) => missing.add(s));
        let cfg: unknown = { ...sanitizeConfig(stripExprs(r.config)), ...(r.name === name ? userConfig : {}) };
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

  /** Make sure every bundled plugin has a row (enabled by default, config seeded from its patch). */
  private async ensureBuiltinRows(): Promise<void> {
    for (const b of this.builtins) {
      const existing = this.store.getPluginRow(b.name);
      if (existing && existing.source === "builtin") continue;
      if (existing) continue; // the user installed a package with the same name from elsewhere
      let version = "0.0.0";
      let config = "{}";
      try {
        const meta = await this.readMeta(b.name);
        version = meta.version;
        const row = (await this.readPatchRows(meta)).find((r) => r.name === b.name);
        if (row?.config) config = JSON.stringify(stripExprs(row.config));
      } catch {
        /* keep defaults */
      }
      this.store.upsertPluginRow({
        name: b.name,
        version,
        enabled: 1,
        config,
        installed_at: Date.now(),
        source: "builtin",
        spec: b.name,
        ref: null,
      });
    }
  }

  /** Unload everything and load again from the stored rows (after a backup restore). */
  async reloadAll(): Promise<void> {
    for (const name of [...this.loaded.keys()]) await this.unload(name);
    await this.loadAll();
  }

  /** Stored plugins whose package is not on disk (e.g. restored from another PC). */
  async missingPackages(): Promise<string[]> {
    const out: string[] = [];
    for (const row of this.store.listPluginRows()) {
      if (row.source === "builtin") continue;
      try {
        await this.readMeta(row.name);
      } catch {
        out.push(row.name);
      }
    }
    return out;
  }

  async loadAll(): Promise<void> {
    await this.ensureBuiltinRows();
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
    const rows = this.store.listPluginRows();
    // Bundled plugins first, then in install order.
    rows.sort((a, b) => Number(b.source === "builtin") - Number(a.source === "builtin"));
    for (const row of rows) {
      let meta: Partial<PackageMeta> = {};
      try {
        meta = await this.readMeta(row.name);
      } catch {
        /* missing on disk */
      }
      const rec = this.loaded.get(row.name);
      out.push({
        name: row.name,
        source: (["npm", "github", "local", "builtin"].includes(row.source) ? row.source : "npm") as PluginSource,
        sourceSpec: row.spec || row.name,
        sourceRef: row.ref ?? undefined,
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

  /**
   * Install from npm (`name[@version]`), GitHub (`owner/repo[/subdir][#ref]` or a github.com URL)
   * or a local folder (absolute path). Every source ends up under `<dir>/node_modules/<name>`.
   */
  async install(rawSpec: string): Promise<InstalledPlugin> {
    let spec: InstallSpec;
    try {
      spec = parseInstallSpec(rawSpec);
    } catch (e) {
      throw new PluginError((e as Error).message);
    }
    const lockKey = spec.kind === "npm" ? spec.name : `${spec.kind}:${spec.display}`;
    return this.withLock(lockKey, async () => {
      await this.ensureDir();
      await this.ensureRuntime();
      if (spec.kind === "npm") return this.installFromNpm(spec);
      if (spec.kind === "github") return this.installFromGithub(spec);
      return this.installFromLocal(spec);
    });
  }

  private async installFromNpm(spec: Extract<InstallSpec, { kind: "npm" }>): Promise<InstalledPlugin> {
    const { name, version } = spec;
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
    return this.register(name, meta.version, "npm", spec.display, null);
  }

  private sourceDir(slug: string): string {
    return path.join(this.dir, "sources", slug);
  }

  /** Shallow-fetch `ref` (branch, tag, commit; default branch when omitted) into `dest`. */
  private async fetchGithub(spec: Extract<InstallSpec, { kind: "github" }>, dest: string): Promise<string> {
    const git = (args: string[], timeout = 3 * 60_000) => this.run(this.git, args, dest, timeout);
    await mkdir(dest, { recursive: true });
    if (!existsSync(path.join(dest, ".git"))) {
      const init = await git(["init", "-q"]);
      if (init.code === 127) {
        await rm(dest, { recursive: true, force: true });
        throw new PluginError("git tidak ditemukan di mesin agent. Install git dulu untuk memasang plugin dari GitHub.", 500);
      }
      await git(["remote", "add", "origin", spec.url]);
    } else {
      await git(["remote", "set-url", "origin", spec.url]);
    }
    const fetched = await git(["fetch", "-q", "--depth", "1", "origin", spec.ref ?? "HEAD"]);
    if (fetched.code !== 0) {
      const tail = fetched.output.trim().split("\n").slice(-3).join("\n");
      throw new PluginError(
        /not found|could not read|Repository not found|authentication/i.test(tail)
          ? `Repo ${spec.owner}/${spec.repo} tidak ditemukan atau privat.`
          : /couldn't find remote ref/i.test(tail)
            ? `Branch/tag "${spec.ref}" tidak ada di ${spec.owner}/${spec.repo}.`
            : `git fetch gagal:\n${tail}`,
        502
      );
    }
    const co = await git(["checkout", "-q", "-f", "FETCH_HEAD"]);
    if (co.code !== 0) throw new PluginError(`git checkout gagal:\n${co.output.trim().slice(-400)}`, 502);
    await git(["clean", "-q", "-fdx", "-e", "node_modules"]);
    const sha = await git(["rev-parse", "--short", "HEAD"]);
    return sha.output.trim().split("\n").pop() ?? "";
  }

  /** Install runtime deps (and build when the entry file is missing) inside a checkout. */
  private async prepareCheckout(pkgRoot: string, raw: PackageJson): Promise<void> {
    const pnpmLock = existsSync(path.join(pkgRoot, "pnpm-lock.yaml"));
    const needsBuild = !resolvePackageEntry(pkgRoot);
    const hasDeps = Object.keys(raw.dependencies ?? {}).length > 0;
    if (needsBuild) {
      if (!raw.scripts?.build) {
        throw new PluginError(
          "Repo ini tidak menyertakan file hasil build (mis. lib/) dan tidak punya script build. Coba pasang dari npm atau rilis/tag lain."
        );
      }
      const pnpm = pnpmLock ? await this.run("pnpm", ["--version"], pkgRoot, 20_000) : { code: 1, output: "" };
      const useP = pnpm.code === 0;
      const inst = useP
        ? await this.run("pnpm", ["install", "--ignore-scripts", "--config.strict-peer-dependencies=false"], pkgRoot, 10 * 60_000)
        : await this.runNpm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"], 10 * 60_000, pkgRoot);
      if (inst.code !== 0) throw new PluginError(`Gagal memasang dependency untuk build:\n${tail(inst.output)}`, 502);
      const build = useP
        ? await this.run("pnpm", ["run", "build"], pkgRoot, 10 * 60_000)
        : await this.runNpm(["run", "build"], 10 * 60_000, pkgRoot);
      if (build.code !== 0) throw new PluginError(`Build gagal:\n${tail(build.output)}`, 502);
      if (!resolvePackageEntry(pkgRoot)) throw new PluginError("Build selesai tapi file entry plugin tetap tidak ada.");
      return;
    }
    if (hasDeps) {
      const inst = await this.runNpm(
        ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps", "--no-package-lock"],
        10 * 60_000,
        pkgRoot
      );
      if (inst.code !== 0) throw new PluginError(`Gagal memasang dependency plugin:\n${tail(inst.output)}`, 502);
    }
  }

  /** List DSH bundles inside a monorepo checkout, as installable sub-specs. */
  private async findBundlesIn(root: string, spec: Extract<InstallSpec, { kind: "github" }>): Promise<string[]> {
    const found: string[] = [];
    for (const parent of ["packages", "plugins", "apps"]) {
      const dir = path.join(root, parent);
      if (!existsSync(dir)) continue;
      for (const entry of await readdir(dir)) {
        const pj = readPackageJson(path.join(dir, entry));
        if (pj?.dsh?.bundle?.patch) found.push(`${spec.owner}/${spec.repo}/${parent}/${entry}`);
      }
    }
    return found.slice(0, 12);
  }

  private async installFromGithub(spec: Extract<InstallSpec, { kind: "github" }>): Promise<InstalledPlugin> {
    const dest = this.sourceDir(spec.slug);
    const fresh = !existsSync(dest);
    try {
      const sha = await this.fetchGithub(spec, dest);
      const pkgRoot = spec.subdir ? path.join(dest, spec.subdir) : dest;
      const raw = readPackageJson(pkgRoot);
      if (!raw) {
        throw new PluginError(
          spec.subdir
            ? `Tidak ada package.json di ${spec.subdir}.`
            : "Tidak ada package.json di root repo. Kalau plugin ada di subfolder, tulis owner/repo/path/ke/plugin."
        );
      }
      if (!raw.dsh?.bundle?.patch) {
        const subs = spec.subdir ? [] : await this.findBundlesIn(dest, spec);
        throw new PluginError(
          subs.length
            ? `Repo ini monorepo. Pilih salah satu plugin di dalamnya:\n${subs.join("\n")}`
            : `${raw.name ?? spec.display} bukan plugin DSH (tidak ada dsh.bundle.patch di package.json).`
        );
      }
      if (typeof raw.name !== "string" || !raw.name) throw new PluginError("package.json repo tidak punya \"name\".");
      await this.prepareCheckout(pkgRoot, raw);
      await this.npmInstall([`file:${toPosix(path.relative(this.dir, pkgRoot))}`]);
      return await this.register(raw.name, raw.version ?? "0.0.0", "github", spec.display, sha);
    } catch (e) {
      if (fresh) await rm(dest, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  private async installFromLocal(spec: Extract<InstallSpec, { kind: "local" }>): Promise<InstalledPlugin> {
    const dir = spec.path;
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) throw new PluginError(`Folder tidak ditemukan di mesin agent: ${dir}`);
    const raw = readPackageJson(dir);
    if (!raw) throw new PluginError(`Tidak ada package.json di ${dir}`);
    if (!raw.dsh?.bundle?.patch) {
      throw new PluginError(
        'Bukan plugin DSH: package.json perlu "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }.'
      );
    }
    if (typeof raw.name !== "string" || !raw.name) throw new PluginError('package.json tidak punya "name".');
    if (!resolvePackageEntry(dir)) {
      throw new PluginError(
        `File entry (${raw.main ?? "exports/main"}) belum ada. Build dulu di folder itu (mis. npm run build), lalu pasang lagi.`
      );
    }
    if (path.resolve(dir).startsWith(path.resolve(this.dir) + path.sep)) {
      throw new PluginError("Folder plugin tidak boleh berada di dalam folder plugin Raffia.");
    }
    await this.npmInstall([`file:${toPosix(dir)}`]);
    return this.register(raw.name, raw.version ?? "0.0.0", "local", dir, null);
  }

  private async register(
    name: string,
    version: string,
    source: PluginSource,
    spec: string,
    ref: string | null
  ): Promise<InstalledPlugin> {
    const existing = this.store.getPluginRow(name);
    this.store.upsertPluginRow({
      name,
      version,
      enabled: existing ? existing.enabled : 1,
      config: existing?.config ?? "{}",
      installed_at: existing?.installed_at ?? Date.now(),
      source,
      spec,
      ref,
    });
    await this.load(name);
    return (await this.get(name))!;
  }

  /**
   * npm: reinstall the stored spec (latest when unpinned) · GitHub: fetch the branch/tag again,
   * rebuild if needed · local: just re-import the folder (pick up edits).
   */
  async refresh(name: string): Promise<InstalledPlugin | undefined> {
    const row = this.store.getPluginRow(name);
    if (!row) return undefined;
    return this.withLock(name, async () => {
      if (row.source === "builtin") {
        await this.load(name);
        return this.get(name);
      }
      if (row.source === "local") {
        const raw = readPackageJson(row.spec ?? "");
        if (raw?.version && raw.version !== row.version) this.store.upsertPluginRow({ ...row, version: raw.version });
        await this.load(name);
        return this.get(name);
      }
      let spec: InstallSpec;
      try {
        spec = parseInstallSpec(row.spec || row.name);
      } catch (e) {
        throw new PluginError((e as Error).message);
      }
      if (spec.kind === "github") {
        const dest = this.sourceDir(spec.slug);
        const sha = await this.fetchGithub(spec, dest);
        const pkgRoot = spec.subdir ? path.join(dest, spec.subdir) : dest;
        const raw = readPackageJson(pkgRoot);
        if (!raw) throw new PluginError("package.json hilang setelah update.");
        await this.prepareCheckout(pkgRoot, raw);
        this.store.upsertPluginRow({ ...row, version: raw.version ?? row.version, ref: sha });
      } else if (spec.kind === "npm") {
        await this.npmInstall([spec.version ? `${spec.name}@${spec.version}` : `${spec.name}@latest`]);
        const meta = await this.readMeta(name);
        this.store.upsertPluginRow({ ...row, version: meta.version });
      }
      await this.load(name);
      return this.get(name);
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
      if (patch.config !== undefined) {
        const cfg = sanitizeConfig(patch.config);
        if (row.source === "builtin" && name === "@raffia/dsh-browser" && "downloadFolder" in cfg) {
          const folder = await checkDownloadFolder(cfg.downloadFolder);
          if (folder) cfg.downloadFolder = folder;
          else delete cfg.downloadFolder;
        }
        next.config = JSON.stringify(cfg);
      }
      this.store.upsertPluginRow(next);
      await this.load(name);
      return this.get(name);
    });
  }

  async uninstall(name: string): Promise<boolean> {
    const row = this.store.getPluginRow(name);
    if (!row) return false;
    if (row.source === "builtin") {
      throw new PluginError("Plugin bawaan Raffia tidak bisa dicopot. Matikan saja lewat toggle.", 400);
    }
    return this.withLock(name, async () => {
      await this.unload(name);
      this.store.deletePluginRow(name);
      if (existsSync(path.join(this.dir, "package.json"))) {
        await this.runNpm(["uninstall", name, "--no-audit", "--no-fund", "--legacy-peer-deps"]);
      }
      // GitHub checkouts are Raffia's own copies; local folders belong to the user and are never touched.
      if (row.source === "github" && row.spec) {
        try {
          const spec = parseInstallSpec(row.spec);
          if (spec.kind === "github") await rm(this.sourceDir(spec.slug), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      return true;
    });
  }

  /** Search the npm registry for packages tagged `dsh-plugin` (the DSH plugin convention). */
  async search(query: string, from = 0, source: "npm" | "github" = "npm"): Promise<PluginSearchResult> {
    if (source === "github") return this.searchGithub(query, from);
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
          source: "npm",
          installSpec: p.name,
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

  /** GitHub repositories with the `dsh-plugin` topic (https://github.com/topics/dsh-plugin). */
  async searchGithub(query: string, from = 0): Promise<PluginSearchResult> {
    const q = query.trim().slice(0, 100);
    const perPage = 20;
    const page = Math.floor(Math.max(0, from | 0) / perPage) + 1;
    if (page > 50) return { total: 1000, items: [] }; // GitHub serves the first 1000 results only
    const text = encodeURIComponent(`topic:dsh-plugin${q ? ` ${q}` : ""}`);
    const url = `https://api.github.com/search/repositories?q=${text}&sort=stars&order=desc&per_page=${perPage}&page=${page}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "raffia-agent",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    try {
      const res = await this.fetchImpl(url, { signal: ac.signal, headers });
      if (res.status === 403 || res.status === 429) {
        return {
          total: 0,
          items: [],
          notice:
            "Batas pencarian GitHub tercapai (10×/menit tanpa token). Tunggu sebentar, atau set GITHUB_TOKEN di .env server.",
        };
      }
      if (!res.ok) throw new PluginError(`GitHub membalas HTTP ${res.status}`, 502);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const data: any = await res.json();
      const installed = new Set(
        this.store
          .listPluginRows()
          .filter((r) => r.source === "github" && r.spec)
          .map((r) => r.spec!.split("#")[0].split("/").slice(0, 2).join("/").toLowerCase())
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const items: PluginSearchItem[] = (data.items ?? []).map((r: any) => ({
        source: "github",
        installSpec: r.full_name,
        name: r.full_name,
        version: r.default_branch ?? "",
        description: r.description ?? "",
        keywords: Array.isArray(r.topics) ? r.topics.filter((t: string) => t !== "dsh-plugin").slice(0, 8) : [],
        date: r.pushed_at,
        publisher: r.owner?.login,
        stars: r.stargazers_count,
        npmUrl: r.html_url,
        repositoryUrl: r.html_url,
        homepage: r.homepage || undefined,
        installed: installed.has(String(r.full_name).toLowerCase()),
      }));
      return { total: Math.min(data.total_count ?? items.length, 1000), items };
    } catch (e) {
      if (e instanceof PluginError) throw e;
      const err = e as Error;
      throw new PluginError(
        err.name === "AbortError" ? "GitHub tidak menjawab (timeout)." : `Gagal mencari di GitHub: ${err.message}`,
        502
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Entry file of a package directory (exports → import/node/default, module, main, index.js). */
export function resolvePackageEntry(pkgDir: string, subpath = ""): string | null {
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PackageJson = Record<string, any>;

function readPackageJson(dir: string): PackageJson | null {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function tail(output: string, lines = 8): string {
  return output.trim().split("\n").slice(-lines).join("\n");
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
