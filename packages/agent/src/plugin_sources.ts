/**
 * Where DSH plugins can come from, and how Raffia makes them importable.
 *
 *   npm     dsh-hello-tool · @scope/name@1.2.0
 *   GitHub  owner/repo · github:owner/repo#v1.0 · https://github.com/owner/repo/tree/main/packages/x
 *   local   /home/me/my-plugin · ~/dev/my-plugin · file:/abs/path · C:\dev\my-plugin
 *
 * GitHub repos are fetched into `<pluginsDir>/sources/<slug>` and local folders are
 * symlinked (npm `file:` dependency), so both end up under `<pluginsDir>/node_modules`
 * like npm plugins do.
 */
import module from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export type InstallSpec =
  | { kind: "npm"; name: string; version?: string; display: string }
  | {
      kind: "github";
      owner: string;
      repo: string;
      ref?: string;
      subdir?: string;
      url: string;
      /** Folder name under <pluginsDir>/sources */
      slug: string;
      /** Canonical spec stored in the DB: owner/repo[/subdir][#ref] */
      display: string;
    }
  | { kind: "local"; path: string; display: string };

export class SpecError extends Error {}

const NPM_NAME_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const GH_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,38})$/;
const GH_REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
// No leading "-" (would be read as a git option) and no "..".
const GIT_REF_RE = /^(?!-)(?!.*\.\.)[\w./+-]{1,120}$/;
const SUBDIR_SEG_RE = /^(?!\.\.?$)[\w.@+-]{1,100}$/;

function isLocalPath(s: string): boolean {
  return (
    s.startsWith("/") ||
    s.startsWith("~/") ||
    s === "~" ||
    s.startsWith("file:") ||
    s.startsWith("./") ||
    s.startsWith("../") ||
    /^[A-Za-z]:[\\/]/.test(s) ||
    s.startsWith("\\\\")
  );
}

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function cleanSubdir(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const segs = raw.split("/").filter(Boolean);
  if (segs.length === 0) return undefined;
  if (segs.length > 8 || !segs.every((s) => SUBDIR_SEG_RE.test(s))) {
    throw new SpecError("Subfolder repo tidak valid.");
  }
  return segs.join("/");
}

function githubSpec(owner: string, repo: string, ref?: string, subdir?: string): InstallSpec {
  repo = repo.replace(/\.git$/, "");
  if (!GH_OWNER_RE.test(owner) || !GH_REPO_RE.test(repo) || repo === "." || repo === "..") {
    throw new SpecError("Repo GitHub tidak valid. Contoh: owner/repo atau https://github.com/owner/repo");
  }
  if (ref !== undefined && !GIT_REF_RE.test(ref)) throw new SpecError("Branch/tag/commit tidak valid.");
  const sub = cleanSubdir(subdir);
  const slug = [owner, repo, ...(sub ? [sub.replace(/[^\w.-]+/g, "-")] : [])].join("--").toLowerCase();
  return {
    kind: "github",
    owner,
    repo,
    ref: ref || undefined,
    subdir: sub,
    url: `https://github.com/${owner}/${repo}.git`,
    slug,
    display: `${owner}/${repo}${sub ? `/${sub}` : ""}${ref ? `#${ref}` : ""}`,
  };
}

/** Classify and validate what the user typed in "Pasang dari sumber lain". */
export function parseInstallSpec(raw: string, cwd: string = process.cwd()): InstallSpec {
  const s = raw.trim();
  if (!s) throw new SpecError("Isi nama paket, repo GitHub, atau path folder plugin.");
  if (s.length > 500) throw new SpecError("Terlalu panjang.");

  if (isLocalPath(s)) {
    let p = s.startsWith("file:") ? s.slice(5).replace(/^\/\/(?=\/)/, "") : s;
    p = path.resolve(cwd, expandHome(p));
    return { kind: "local", path: p, display: p };
  }

  // https://github.com/owner/repo[.git][/tree/<ref>[/sub/dir]][#ref]
  const url = s.match(
    /^(?:git\+)?https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/#?\s]+)(?:\/(?:tree|blob)\/([^/#?\s]+)(?:\/([^#?\s]*))?)?\/?(?:\?[^#]*)?(?:#(.+))?$/i
  );
  if (url) return githubSpec(url[1], url[2], url[5] ?? url[3], url[4]);

  // git@github.com:owner/repo.git[#ref]
  const ssh = s.match(/^git@github\.com:([^/\s]+)\/([^#\s]+?)(?:#(.+))?$/i);
  if (ssh) return githubSpec(ssh[1], ssh[2], ssh[3]);

  // github:owner/repo[/sub][#ref]  or bare owner/repo[/sub][#ref] (npm names never contain "/" unscoped)
  const short = s.replace(/^github:/i, "").match(/^([^@/\s][^/\s]*)\/([^/#\s]+)((?:\/[^#\s]+)?)(?:#(.+))?$/);
  if (short && (s.toLowerCase().startsWith("github:") || !s.startsWith("@"))) {
    return githubSpec(short[1], short[2], short[4], short[3]);
  }

  // npm: name[@version]
  const at = s.lastIndexOf("@");
  const name = at > 0 ? s.slice(0, at) : s;
  const version = at > 0 ? s.slice(at + 1).trim() : undefined;
  if (!NPM_NAME_RE.test(name) || name.length > 214) {
    throw new SpecError(
      "Tidak dikenali. Contoh: dsh-hello-tool, @scope/nama@1.2.0, owner/repo, https://github.com/owner/repo, atau /path/ke/plugin"
    );
  }
  if (version !== undefined && !/^[\w.^~<>=*|+ -]{1,64}$/.test(version)) {
    throw new SpecError("Versi paket tidak valid.");
  }
  return { kind: "npm", name, version: version || undefined, display: version ? `${name}@${version}` : name };
}

// ---------------------------------------------------------------------------
// Module resolution fallback
//
// A plugin imported from a GitHub checkout or a local folder resolves bare imports
// from its *real* location. Packages it does not ship (typically peers such as
// @deepseek-ai/dsh-tools or @deepseek-ai/schemastery) are then looked up in Raffia's
// plugin runtime folder. The hook only acts when normal resolution has already
// failed, so it never changes what a working import resolves to.
//
// It also propagates the `raffia-v` cache-busting query from a plugin entry to the
// plugin's own relative imports (files outside node_modules), so "Muat ulang"
// really picks up edited multi-file local plugins.
// ---------------------------------------------------------------------------

const fallbackBases: string[] = [];
let hooksInstalled = false;
const BUST = "raffia-v";

type ResolveResult = { url: string; format?: string | null; shortCircuit?: boolean };
type ResolveContext = { parentURL?: string; conditions?: readonly string[] };

function bustFor(parentURL: string | undefined): string | null {
  if (!parentURL) return null;
  const q = parentURL.indexOf("?");
  if (q < 0) return null;
  return new URLSearchParams(parentURL.slice(q + 1)).get(BUST);
}

function withBust(result: ResolveResult, ctx: ResolveContext): ResolveResult {
  const v = bustFor(ctx.parentURL);
  if (!v || !ctx.conditions?.includes("import")) return result;
  if (!result.url.startsWith("file:") || result.url.includes("?") || result.url.includes("/node_modules/")) return result;
  return { ...result, url: `${result.url}?${BUST}=${v}` };
}

function isBare(specifier: string): boolean {
  return !/^(?:\.{1,2}\/|\/|file:|node:|data:|https?:)/.test(specifier) && !/^[A-Za-z]:[\\/]/.test(specifier);
}

export function cacheBustQuery(): string {
  return `${BUST}=${Date.now().toString(36)}`;
}

/** Make `dir/node_modules` a last-resort lookup location for bare imports (idempotent). */
export function addModuleFallback(dir: string): void {
  const base = pathToFileURL(path.join(path.resolve(dir), "package.json")).href;
  if (fallbackBases.includes(base)) return;
  fallbackBases.push(base);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = module as any;
  if (typeof mod.registerHooks === "function") {
    if (hooksInstalled) return; // the sync hook reads fallbackBases live
    hooksInstalled = true;
    mod.registerHooks({
      resolve(
        specifier: string,
        context: ResolveContext,
        next: (s: string, c?: ResolveContext) => ResolveResult
      ): ResolveResult {
        try {
          return withBust(next(specifier, context), context);
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code !== "ERR_MODULE_NOT_FOUND" || !isBare(specifier)) throw err;
          for (const b of fallbackBases) {
            if (context.parentURL === b) continue;
            try {
              return next(specifier, { ...context, parentURL: b });
            } catch {
              /* try the next base */
            }
          }
          throw err;
        }
      },
    });
    return;
  }

  // Older Node (< 22.15): async loader hook on the loader thread, one per base.
  if (typeof mod.register === "function") {
    const src = `
      const BUST = ${JSON.stringify(BUST)};
      let base;
      export function initialize(d) { base = d.base; }
      const isBare = ${isBare.toString()};
      function bustFor(p) { if (!p) return null; const q = p.indexOf("?"); return q < 0 ? null : new URLSearchParams(p.slice(q + 1)).get(BUST); }
      export async function resolve(specifier, context, next) {
        try {
          const r = await next(specifier, context);
          const v = bustFor(context.parentURL);
          if (v && context.conditions?.includes("import") && r.url.startsWith("file:") && !r.url.includes("?") && !r.url.includes("/node_modules/")) {
            return { ...r, url: r.url + "?" + BUST + "=" + v };
          }
          return r;
        } catch (err) {
          if (err?.code !== "ERR_MODULE_NOT_FOUND" || !isBare(specifier) || context.parentURL === base) throw err;
          return next(specifier, { ...context, parentURL: base });
        }
      }`;
    mod.register(`data:text/javascript,${encodeURIComponent(src)}`, { data: { base } });
  }
}
