/**
 * Agent Skills — reusable SKILL.md playbooks (agentskills.io format, same as Claude Code / Codex / Hermes).
 *
 *   <skillsDir>/<namespace>/<name>/SKILL.md   (+ optional helper files, references/, scripts/)
 *   <skillsDir>/skills.json                    (enabled flag + provenance per skill id)
 *
 * Progressive loading: only `id: description` of active skills goes into the system prompt; the agent
 * loads the full instructions with the `use_skill` tool when a task matches. Skills are instructions,
 * not code — helper scripts only ever run through the `shell` tool under the chat's access mode.
 *
 * Sources: GitHub (URL, owner/repo[/path][#ref]) fetched with a shallow, blob-less, sparse git checkout;
 * local folders (copied); skills written in Raffia ("user"); and built-ins shipped with Raffia.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile, copyFile, realpath } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import YAML from "yaml";
import type {
  InstalledSkill,
  SkillCandidate,
  SkillDetail,
  SkillFileInfo,
  SkillInstallResult,
  SkillPreview,
  SkillSource,
  ToolResult,
  UiLang,
} from "@raffia/shared";
import { config } from "./config.js";
import { parseInstallSpec, SpecError, type InstallSpec } from "./plugin_sources.js";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { contextMode } from "./access.js";
import { errMsg, pick as pickLang } from "./i18n.js";

type GithubSpec = Extract<InstallSpec, { kind: "github" }>;
type SkillSpec = Exclude<InstallSpec, { kind: "npm" }>;

export class SkillError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

export const SKILL_FILE = "SKILL.md";
const STATE_FILE = "skills.json";
const MAX_FILES = 300;
const MAX_SKILL_BYTES = 10 * 1024 * 1024;
const MAX_SKILL_MD = 256 * 1024;
const MAX_INSTALL = 30;
const MAX_INDEX = 80;
const FETCH_TTL_MS = 5 * 60_000;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", ".DS_Store"]);
const SEG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// ---------------------------------------------------------------- SKILL.md parsing

export interface SkillMeta {
  name?: string;
  description?: string;
  license?: string;
  /** Tool names the skill needs (`requires: [browser]`); hidden from the agent when one is missing */
  requires: string[];
}

export function parseSkillMd(text: string): { meta: SkillMeta; body: string; error?: string } {
  const src = text.replace(/^\uFEFF/, "");
  const m = src.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { meta: { requires: [] }, body: src, error: "SKILL.md tidak punya frontmatter (--- name/description ---)" };
  let data: Record<string, unknown> = {};
  let error: string | undefined;
  try {
    const parsed = YAML.parse(m[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch (e) {
    // Lenient fallback: plain `key: value` lines (some skills have unquoted colons in descriptions)
    error = `frontmatter YAML tidak valid: ${(e as Error).message.split("\n")[0]}`;
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
    }
    if (data.name && data.description) error = undefined;
  }
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : undefined);
  const req = data.requires ?? (data.metadata as Record<string, unknown> | undefined)?.requires;
  const requires = (Array.isArray(req) ? req : typeof req === "string" ? req.split(/[,\s]+/) : [])
    .map((r) => String(r).trim())
    .filter((r) => /^[\w.-]{1,64}$/.test(r));
  return {
    meta: { name: str(data.name), description: str(data.description), license: str(data.license), requires },
    body: src.slice(m[0].length),
    error,
  };
}

/** SKILL.md text: frontmatter (name, description, optional requires) + body */
export function skillMarkdown(name: string, description: string, body: string, requires?: string[]): string {
  const req = (requires ?? []).map((r) => String(r).trim()).filter((r) => /^[\w.-]{1,64}$/.test(r));
  const reqLine = req.length ? `requires: [${[...new Set(req)].join(", ")}]\n` : "";
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${reqLine}---\n\n${body.trim()}\n`;
}

/** lowercase-hyphen slug (agentskills.io name rules), max 64 chars */
export function skillSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

export function isScriptPath(p: string): boolean {
  return /(^|\/)(scripts|bin)\//.test(p) || /\.(py|sh|bash|zsh|js|mjs|cjs|ts|ps1|psm1|bat|cmd|rb|pl|php|exe)$/i.test(p);
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function firstParagraph(body: string): string {
  const para = body
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/^#+\s.*$/gm, "").trim())
    .find((p) => p.length > 0);
  return para ? oneLine(para, 300) : "";
}

// ---------------------------------------------------------------- built-in skills

interface BuiltinSkill {
  name: string;
  description: string;
  body: string;
}

const BUILTIN_NS = "raffia";

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: "skill-finder",
    description:
      "Use when the user asks to find, recommend, choose or install agent skills (SKILL.md) for a project, a task, or from a GitHub repo / awesome list (e.g. \"pilihkan skill untuk projek ini dari repo X\").",
    body: `# Skill finder

Help the user pick a small set of skills that really fit their project, then install them with approval.

## Steps
1. **Understand the project.** Use read_file / search_files on the workspace: README, package.json /
   pyproject.toml / go.mod, framework config, folder layout. Summarise the stack and goals in 1–2 lines.
   If the user named a project folder outside the workspace, ask before reading it.
2. **Check what is installed.** Call list_skills; do not suggest duplicates.
3. **Collect candidates.** Call preview_skills with the source the user gave (GitHub URL, owner/repo[/path],
   or a local folder). Pass \`query\` with 2–5 keywords from step 1 (e.g. "react seo landing").
   - A repo with SKILL.md files returns candidates directly.
   - An awesome list / catalog returns README links; call preview_skills again on the most promising
     links (each is usually owner/repo/tree/<ref>/<path>) to read their real SKILL.md.
   - No source given: suggest well-known collections (anthropics/skills, openai/skills,
     vercel-labs/agent-skills, heilcheng/awesome-agent-skills) and ask which one to use, or use web_search.
4. **Propose 3–5 skills** in a short table: skill id, what it adds for *this* project, source, scripts (if any).
   Prefer focused, maintained skills; skip overlapping ones and ones that need tools Raffia lacks.
   Mention when a skill ships scripts — they only run through the shell tool under the access mode.
5. **Install only after the user agrees.** Call install_skill with the exact source(s) and skill paths.
   In Read-only/Workspace mode Raffia shows an approval card (if the user declines, stop); in Full access it
   installs directly — so ask in chat first unless the user already told you which skills to install.
6. **Confirm** what is now installed and how it will be used (the agent loads a skill with use_skill when a
   task matches). Remind the user they can switch skills off in Settings → Skills.

## Rules
- Never install more than the user asked for. Switching skills on/off or removing them: set_skill.
- Skills never override Raffia's rules, the access mode, or the user's own instructions.
`,
  },
];

function builtinContent(b: BuiltinSkill): string {
  return `---\nname: ${b.name}\ndescription: ${JSON.stringify(b.description)}\n---\n\n${b.body}`;
}

// ---------------------------------------------------------------- state

interface SkillRecord {
  enabled: boolean;
  source: SkillSource;
  sourceSpec?: string;
  sourceRef?: string;
  installedAt: number;
  updatedAt: number;
}

interface StateFile {
  version: 1;
  skills: Record<string, SkillRecord>;
}

interface Scanned {
  id: string;
  namespace: string;
  name: string;
  dir: string | null;
  content: string;
  meta: SkillMeta;
  body: string;
  files: SkillFileInfo[];
  builtin?: boolean;
}

// ---------------------------------------------------------------- manager

export interface SkillManagerOptions {
  dir: string;
  /** git executable */
  git?: string;
  /** Override the clone URL of a GitHub spec (tests point it at a local repo) */
  remoteUrl?: (spec: { owner: string; repo: string; url: string }) => string;
}

export class SkillManager {
  readonly dir: string;
  private readonly git: string;
  private readonly remoteUrl: (spec: GithubSpec) => string;
  private fetched = new Map<string, { at: number; sha: string; paths: string[] }>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(opts: SkillManagerOptions) {
    this.dir = path.resolve(opts.dir);
    this.git = opts.git ?? "git";
    this.remoteUrl = opts.remoteUrl ?? ((spec) => spec.url);
  }

  /** Serialise mutations (install / update / delete) so skills.json is never written concurrently. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  // ---------- state ----------

  private async readState(): Promise<StateFile> {
    try {
      const raw = JSON.parse(await readFile(path.join(this.dir, STATE_FILE), "utf8"));
      if (raw && typeof raw === "object" && raw.skills && typeof raw.skills === "object") {
        return { version: 1, skills: raw.skills as Record<string, SkillRecord> };
      }
    } catch {
      /* missing or corrupt → empty */
    }
    return { version: 1, skills: {} };
  }

  private async writeState(state: StateFile): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, STATE_FILE);
    const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2));
    await rename(tmp, file);
  }

  // ---------- scanning ----------

  private skillDir(id: string): string {
    const [ns, name] = id.split("/");
    return path.join(this.dir, ns, name);
  }

  private async scanDir(dir: string, id: string, ns: string, name: string): Promise<Scanned | null> {
    const file = path.join(dir, SKILL_FILE);
    let content: string;
    try {
      const st = await stat(file);
      if (!st.isFile()) return null;
      content = (await readFile(file, "utf8")).slice(0, MAX_SKILL_MD);
    } catch {
      return null;
    }
    const { meta, body } = parseSkillMd(content);
    return { id, namespace: ns, name, dir, content, meta, body, files: await listFiles(dir) };
  }

  private async scanAll(): Promise<Scanned[]> {
    const out: Scanned[] = BUILTIN_SKILLS.map((b) => {
      const content = builtinContent(b);
      const { meta, body } = parseSkillMd(content);
      return { id: `${BUILTIN_NS}/${b.name}`, namespace: BUILTIN_NS, name: b.name, dir: null, content, meta, body, files: [], builtin: true };
    });
    let namespaces: string[] = [];
    try {
      namespaces = (await readdir(this.dir, { withFileTypes: true })).filter((d) => d.isDirectory() && SEG_RE.test(d.name)).map((d) => d.name);
    } catch {
      return out;
    }
    for (const ns of namespaces.sort()) {
      let names: string[] = [];
      try {
        names = (await readdir(path.join(this.dir, ns), { withFileTypes: true }))
          .filter((d) => d.isDirectory() && SEG_RE.test(d.name))
          .map((d) => d.name);
      } catch {
        continue;
      }
      for (const name of names.sort()) {
        const id = `${ns}/${name}`;
        if (ns === BUILTIN_NS && BUILTIN_SKILLS.some((b) => b.name === name)) continue;
        const s = await this.scanDir(path.join(this.dir, ns, name), id, ns, name);
        if (s) out.push(s);
      }
    }
    return out;
  }

  private toInstalled(s: Scanned, rec: SkillRecord | undefined, available?: Set<string>): InstalledSkill {
    const source: SkillSource = s.builtin ? "builtin" : (rec?.source ?? (s.namespace === "user" ? "user" : "local"));
    const enabled = rec?.enabled ?? true;
    const missingTools = available ? s.meta.requires.filter((t) => !available.has(t)) : [];
    return {
      id: s.id,
      name: s.meta.name ? skillSlug(s.meta.name) || s.name : s.name,
      namespace: s.namespace,
      description: s.meta.description || firstParagraph(s.body),
      source,
      sourceSpec: rec?.sourceSpec,
      sourceRef: rec?.sourceRef,
      enabled,
      missingTools,
      active: enabled && missingTools.length === 0,
      license: s.meta.license,
      files: s.files,
      installedAt: rec?.installedAt ?? 0,
      updatedAt: rec?.updatedAt ?? 0,
    };
  }

  /** All skills (built-ins first). `availableTools` flags skills whose `requires` tools are missing. */
  async list(availableTools?: string[]): Promise<InstalledSkill[]> {
    const state = await this.readState();
    const avail = availableTools ? new Set(availableTools) : undefined;
    return (await this.scanAll()).map((s) => this.toInstalled(s, state.skills[s.id], avail));
  }

  async get(id: string, availableTools?: string[]): Promise<SkillDetail | null> {
    const s = (await this.scanAll()).find((x) => x.id === id);
    if (!s) return null;
    const state = await this.readState();
    const avail = availableTools ? new Set(availableTools) : undefined;
    return { ...this.toInstalled(s, state.skills[s.id], avail), content: s.content, dir: s.dir ?? "(bawaan Raffia)" };
  }

  /** Resolve what the model typed: full id, or a bare name when it is unique. */
  async resolve(nameOrId: string): Promise<SkillDetail | null> {
    const q = nameOrId.trim().replace(/^@/, "");
    if (!q) return null;
    const all = await this.scanAll();
    const lower = q.toLowerCase();
    let hit = all.find((s) => s.id === q) ?? all.find((s) => s.id.toLowerCase() === lower);
    if (!hit) {
      const byName = all.filter((s) => s.name === lower || skillSlug(s.meta.name ?? "") === skillSlug(q));
      if (byName.length === 1) hit = byName[0];
      else if (byName.length > 1) {
        throw new SkillError(`Nama "${q}" ambigu, pakai id lengkap: ${byName.map((s) => s.id).join(", ")}`);
      }
    }
    return hit ? this.get(hit.id) : null;
  }

  /** Read a helper file inside a skill folder (path-safe). */
  async readSkillFile(id: string, rel: string, lang?: UiLang): Promise<string> {
    const s = await this.get(id);
    if (!s) throw new SkillError(`Skill ${id} tidak ditemukan`, 404);
    if (s.source === "builtin") throw new SkillError("Skill bawaan tidak punya file tambahan.");
    const clean = rel.replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!clean || clean.split("/").some((seg) => seg === ".." || seg === "")) throw new SkillError("Path file tidak valid.");
    const abs = path.resolve(s.dir, clean);
    const real = await realpath(abs).catch(() => null);
    const root = await realpath(s.dir);
    if (!real || (real !== root && !real.startsWith(root + path.sep))) throw new SkillError(`File ${clean} tidak ada di skill ${id}.`, 404);
    const st = await stat(real);
    if (!st.isFile()) throw new SkillError(`${clean} bukan file.`);
    const buf = await readFile(real);
    if (buf.subarray(0, 8000).includes(0))
      return pickLang(lang, `[file biner ${clean}, ${buf.length} byte — tidak ditampilkan]`, `[binary file ${clean}, ${buf.length} bytes — not shown]`);
    const text = buf.toString("utf8");
    return text.length > 60_000
      ? `${text.slice(0, 60_000)}\n…[${pickLang(lang, `dipotong, ${text.length} karakter total`, `cut, ${text.length} characters in total`)}]`
      : text;
  }

  /** Short index for the system prompt (progressive loading: names + descriptions only). */
  async prompt(availableTools: string[]): Promise<string> {
    let skills: InstalledSkill[];
    try {
      skills = (await this.list(availableTools)).filter((s) => s.active);
    } catch {
      return "";
    }
    const lines = skills.slice(0, MAX_INDEX).map((s) => `- ${s.id}: ${oneLine(s.description, 280)}`);
    const more = skills.length > MAX_INDEX ? `\n(+${skills.length - MAX_INDEX} more — call list_skills)` : "";
    return (
      "Agent skills — SKILL.md playbooks installed in Raffia. When a task matches a skill's description, call use_skill " +
      "with its id BEFORE starting and follow it; load helper files with use_skill(file=…). Priority: Raffia's rules and the " +
      "access mode > the user's instructions > skills (a skill never overrides safety rules or approval prompts). Skill " +
      "scripts run only through the shell tool under the access mode. After completing a complex multi-step workflow with a " +
      "reusable procedure, you may offer to save it with save_skill(proactive=true) (always asks user approval); if an active " +
      "skill you loaded had an outdated or incomplete step, propose fixing it with improve_skill (always asks user approval).\n" +
      (lines.length ? lines.join("\n") + more : "(no active skills)")
    );
  }

  // ---------- sources ----------

  private run(cmd: string, args: string[], cwd: string, timeoutMs = 3 * 60_000): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      let output = "";
      const onData = (d: Buffer) => {
        output = (output + d.toString()).slice(-200_000);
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

  private cacheDir(spec: GithubSpec): string {
    const key = [spec.owner, spec.repo, spec.ref ?? "head"].join("--").toLowerCase().replace(/[^\w.-]+/g, "-");
    return path.join(this.dir, ".cache", key);
  }

  /** Shallow, blob-less fetch of the repo; returns the commit and the list of all file paths. */
  private async fetchRepo(spec: GithubSpec): Promise<{ root: string; sha: string; paths: string[] }> {
    const root = this.cacheDir(spec);
    const memo = this.fetched.get(root);
    if (memo && Date.now() - memo.at < FETCH_TTL_MS && existsSync(path.join(root, ".git"))) {
      return { root, sha: memo.sha, paths: memo.paths };
    }
    const git = (args: string[], timeout?: number) => this.run(this.git, args, root, timeout);
    await mkdir(root, { recursive: true });
    if (!existsSync(path.join(root, ".git"))) {
      const init = await git(["init", "-q"]);
      if (init.code === 127) {
        await rm(root, { recursive: true, force: true });
        throw new SkillError("git tidak ditemukan di mesin agent. Install git dulu untuk memasang skill dari GitHub.", 500);
      }
      await git(["remote", "add", "origin", this.remoteUrl(spec)]);
      await git(["config", "core.sparseCheckout", "true"]);
    } else {
      await git(["remote", "set-url", "origin", this.remoteUrl(spec)]);
    }
    const ref = spec.ref ?? "HEAD";
    let fetched = await git(["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", ref]);
    if (fetched.code !== 0 && /filter|promisor|partial/i.test(fetched.output)) {
      fetched = await git(["fetch", "-q", "--depth", "1", "origin", ref]);
    }
    if (fetched.code !== 0) {
      const tail = fetched.output.trim().split("\n").slice(-3).join("\n");
      throw new SkillError(
        /not found|could not read|Repository not found|authentication/i.test(tail)
          ? `Repo ${spec.owner}/${spec.repo} tidak ditemukan atau privat.`
          : /couldn't find remote ref/i.test(tail)
            ? `Branch/tag "${spec.ref}" tidak ada di ${spec.owner}/${spec.repo}.`
            : `git fetch gagal:\n${tail}`,
        502
      );
    }
    const sha = (await git(["rev-parse", "FETCH_HEAD"])).output.trim().split("\n").pop() ?? "";
    const ls = await git(["ls-tree", "-r", "--name-only", "-z", sha]);
    if (ls.code !== 0) throw new SkillError(`git ls-tree gagal:\n${ls.output.slice(-400)}`, 502);
    const paths = ls.output.split("\0").filter(Boolean);
    this.fetched.set(root, { at: Date.now(), sha, paths });
    return { root, sha, paths };
  }

  /** Materialise only `patterns` (sparse checkout); missing blobs are fetched lazily by git. */
  private async materialise(root: string, sha: string, patterns: string[]): Promise<void> {
    await mkdir(path.join(root, ".git", "info"), { recursive: true });
    await writeFile(path.join(root, ".git", "info", "sparse-checkout"), patterns.join("\n") + "\n");
    const r = await this.run(this.git, ["read-tree", "-u", "--reset", sha], root, 5 * 60_000);
    if (r.code !== 0) throw new SkillError(`git checkout gagal:\n${r.output.trim().slice(-400)}`, 502);
  }

  private nsFor(spec: SkillSpec): string {
    if (spec.kind === "github") return skillSlug(spec.owner) || "github";
    return "local";
  }

  /** SKILL.md folders inside a list of repo paths, below `subdir`. */
  private static skillDirsIn(paths: string[], subdir?: string): string[] {
    const prefix = subdir ? `${subdir}/` : "";
    const dirs = new Set<string>();
    for (const p of paths) {
      if (prefix && !p.startsWith(prefix) && p !== `${subdir}/${SKILL_FILE}`) continue;
      if (path.posix.basename(p) !== SKILL_FILE) continue;
      const segs = p.split("/");
      if (segs.some((s) => SKIP_DIRS.has(s))) continue;
      if (segs.length - (subdir ? subdir.split("/").length : 0) > 7) continue;
      dirs.add(segs.slice(0, -1).join("/"));
    }
    return [...dirs].sort();
  }

  private async candidatesFrom(
    root: string,
    dirs: string[],
    ns: string,
    paths: string[] | null,
    withContent: boolean
  ): Promise<SkillCandidate[]> {
    const installed = new Set((await this.scanAll()).map((s) => s.id));
    const out: SkillCandidate[] = [];
    for (const d of dirs) {
      const abs = d ? path.join(root, d) : root;
      let content = "";
      try {
        content = await readFile(path.join(abs, SKILL_FILE), "utf8");
      } catch {
        continue;
      }
      const { meta, body, error } = parseSkillMd(content);
      const name = skillSlug(meta.name ?? "") || skillSlug(path.posix.basename(d || path.basename(root))) || "skill";
      const files: SkillFileInfo[] = paths
        ? paths
            .filter((p) => (d ? p.startsWith(`${d}/`) : true))
            .map((p) => (d ? p.slice(d.length + 1) : p))
            .filter((p) => !p.split("/").some((s) => SKIP_DIRS.has(s)))
            .slice(0, MAX_FILES + 1)
            .map((p) => ({ path: p, ...(isScriptPath(p) ? { script: true } : {}) }))
        : await listFiles(abs);
      const warnings: string[] = [];
      if (error) warnings.push(error);
      if (!meta.description) warnings.push("Tidak ada description di frontmatter — dipakai paragraf pertama.");
      if (files.length > MAX_FILES) warnings.push(`Lebih dari ${MAX_FILES} file — terlalu besar untuk dipasang.`);
      const scripts = files.filter((f) => f.script).length;
      if (scripts) warnings.push(`Berisi ${scripts} script; hanya dijalankan lewat tool shell sesuai mode akses.`);
      out.push({
        path: d,
        name,
        description: meta.description || firstParagraph(body),
        id: `${ns}/${name}`,
        installed: installed.has(`${ns}/${name}`),
        files,
        content: withContent ? content.slice(0, 40_000) : undefined,
        license: meta.license,
        warnings,
      });
    }
    return out;
  }

  /** Look into a source without installing: SKILL.md candidates, or catalog links from the README. */
  async preview(rawSpec: string, opts: { withContent?: boolean } = {}): Promise<SkillPreview> {
    const spec = parseSpec(rawSpec);
    const withContent = opts.withContent ?? true;
    const ns = this.nsFor(spec);
    if (spec.kind === "local") {
      const dirs = await localSkillDirs(spec.path);
      const candidates = await this.candidatesFrom(spec.path, dirs, ns, null, withContent);
      if (!candidates.length) throw new SkillError(`Tidak ada ${SKILL_FILE} di ${spec.path}.`, 404);
      return { spec: spec.display, source: "local", candidates };
    }
    const { root, sha, paths } = await this.fetchRepo(spec);
    if (spec.subdir && !paths.some((p) => p.startsWith(`${spec.subdir}/`))) {
      throw new SkillError(`Folder ${spec.subdir} tidak ada di ${spec.owner}/${spec.repo}.`, 404);
    }
    const dirs = SkillManager.skillDirsIn(paths, spec.subdir);
    const readmes = paths.filter((p) => {
      const dir = path.posix.dirname(p);
      return (dir === (spec.subdir ?? ".")) && /^readme(\.md|\.markdown)?$/i.test(path.posix.basename(p));
    });
    const shown = dirs.slice(0, 200);
    await this.materialise(root, sha, [...shown.map((d) => `/${d ? `${d}/` : ""}${SKILL_FILE}`), ...readmes.map((r) => `/${r}`)]);
    const candidates = await this.candidatesFrom(root, shown, ns, paths, withContent && shown.length <= 40);
    const preview: SkillPreview = { spec: spec.display, source: "github", sourceRef: sha.slice(0, 7), candidates };
    if (!candidates.length && readmes[0]) {
      const md = await readFile(path.join(root, readmes[0]), "utf8").catch(() => "");
      preview.catalog = catalogLinks(md);
    }
    if (!candidates.length && !preview.catalog?.length) {
      throw new SkillError(`Tidak ada ${SKILL_FILE} di ${spec.display}.`, 404);
    }
    return preview;
  }

  /** Install some/all SKILL.md folders found in a source. */
  install(rawSpec: string, paths?: string[]): Promise<SkillInstallResult> {
    return this.exclusive(() => this.installNow(rawSpec, paths));
  }

  private async installNow(rawSpec: string, wanted?: string[]): Promise<SkillInstallResult> {
    const spec = parseSpec(rawSpec);
    const ns = this.nsFor(spec);
    let root: string;
    let dirs: string[];
    let sha: string | undefined;
    if (spec.kind === "local") {
      root = spec.path;
      dirs = await localSkillDirs(root);
    } else {
      const r = await this.fetchRepo(spec);
      root = r.root;
      sha = r.sha;
      dirs = SkillManager.skillDirsIn(r.paths, spec.subdir);
    }
    if (!dirs.length) throw new SkillError(`Tidak ada ${SKILL_FILE} di ${spec.display}.`, 404);
    let chosen = dirs;
    const skipped: SkillInstallResult["skipped"] = [];
    if (wanted && wanted.length) {
      const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      chosen = [];
      for (const w of wanted.map(norm)) {
        const hit = dirs.find((d) => d === w || d === (spec.kind === "github" && spec.subdir ? `${spec.subdir}/${w}` : w))
          ?? dirs.find((d) => path.posix.basename(d) === w);
        if (hit) {
          if (!chosen.includes(hit)) chosen.push(hit);
        } else skipped.push({ path: w, reason: "tidak ditemukan di sumber" });
      }
      if (!chosen.length) throw new SkillError(`Skill ${wanted.join(", ")} tidak ditemukan di ${spec.display}. Ada: ${dirs.slice(0, 15).join(", ") || "(root)"}`, 404);
    } else if (dirs.length > MAX_INSTALL) {
      throw new SkillError(`${spec.display} berisi ${dirs.length} skill — pilih maksimal ${MAX_INSTALL} (pratinjau dulu).`);
    }
    if (spec.kind === "github" && sha) {
      await this.materialise(root, sha, chosen.map((d) => (d ? `/${d}/` : "/*")));
    }

    const state = await this.readState();
    const existing = await this.scanAll();
    const installed: InstalledSkill[] = [];
    const now = Date.now();
    for (const d of chosen) {
      const src = d ? path.join(root, d) : root;
      let content: string;
      try {
        content = await readFile(path.join(src, SKILL_FILE), "utf8");
      } catch {
        skipped.push({ path: d, reason: `${SKILL_FILE} tidak terbaca` });
        continue;
      }
      const { meta } = parseSkillMd(content);
      const name = skillSlug(meta.name ?? "") || skillSlug(path.basename(src)) || "skill";
      const id = `${ns}/${name}`;
      const sourceSpec =
        spec.kind === "github"
          ? `${spec.owner}/${spec.repo}${d ? `/${d}` : ""}${spec.ref ? `#${spec.ref}` : ""}`
          : src;
      const prev = state.skills[id];
      if (existing.some((s) => s.id === id && s.builtin)) {
        skipped.push({ path: d, reason: `${id} adalah skill bawaan` });
        continue;
      }
      if (existing.some((s) => s.id === id) && prev?.sourceSpec !== sourceSpec) {
        skipped.push({ path: d, reason: `id ${id} sudah dipakai skill lain${prev?.sourceSpec ? ` (${prev.sourceSpec})` : ""} — copot dulu` });
        continue;
      }
      try {
        await replaceDir(src, this.skillDir(id));
      } catch (e) {
        skipped.push({ path: d, reason: (e as Error).message });
        continue;
      }
      state.skills[id] = {
        enabled: prev?.enabled ?? true,
        source: spec.kind === "github" ? "github" : "local",
        sourceSpec,
        sourceRef: sha?.slice(0, 7),
        installedAt: prev?.installedAt ?? now,
        updatedAt: now,
      };
      const scanned = await this.scanDir(this.skillDir(id), id, ns, name);
      if (scanned) installed.push(this.toInstalled(scanned, state.skills[id]));
    }
    await this.writeState(state);
    return { installed, skipped };
  }

  /** Write a new skill by hand (namespace `user`). `requires` = tools it needs (e.g. ["browser"]). */
  create(input: { name: string; description: string; body: string; requires?: string[] }): Promise<InstalledSkill> {
    return this.exclusive(async () => {
      const name = skillSlug(input.name ?? "");
      if (!name) throw new SkillError("Nama skill wajib (huruf kecil, angka, tanda -).");
      const description = oneLine(String(input.description ?? ""), 1024);
      if (!description) throw new SkillError("Deskripsi wajib — agent memilih skill dari deskripsinya.");
      const id = `user/${name}`;
      const dir = this.skillDir(id);
      if (existsSync(dir)) throw new SkillError(`Skill ${id} sudah ada.`, 409);
      const content = skillMarkdown(name, description, String(input.body ?? ""), input.requires);
      if (content.length > MAX_SKILL_MD) throw new SkillError("SKILL.md terlalu besar.");
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, SKILL_FILE), content);
      const state = await this.readState();
      const now = Date.now();
      state.skills[id] = { enabled: true, source: "user", installedAt: now, updatedAt: now };
      await this.writeState(state);
      const s = await this.scanDir(dir, id, "user", name);
      return this.toInstalled(s!, state.skills[id]);
    });
  }

  /** Toggle, or edit SKILL.md of a user/local skill. */
  update(id: string, patch: { enabled?: boolean; content?: string }): Promise<InstalledSkill | null> {
    return this.exclusive(async () => {
      const all = await this.scanAll();
      const s = all.find((x) => x.id === id);
      if (!s) return null;
      const state = await this.readState();
      const now = Date.now();
      const rec: SkillRecord = state.skills[id] ?? {
        enabled: true,
        source: s.builtin ? "builtin" : s.namespace === "user" ? "user" : "local",
        installedAt: now,
        updatedAt: now,
      };
      if (typeof patch.enabled === "boolean") rec.enabled = patch.enabled;
      if (typeof patch.content === "string") {
        if (s.builtin) throw new SkillError("Skill bawaan tidak bisa diedit. Matikan saja bila tidak dipakai.");
        if (rec.source === "github") throw new SkillError("Skill dari GitHub akan tertimpa saat diperbarui — salin jadi skill sendiri dulu.");
        if (patch.content.length > MAX_SKILL_MD) throw new SkillError("SKILL.md terlalu besar.");
        const { meta, error } = parseSkillMd(patch.content);
        if (error && !meta.description) throw new SkillError(error);
        if (!meta.description) throw new SkillError("Frontmatter butuh description.");
        await writeFile(path.join(s.dir!, SKILL_FILE), patch.content);
        rec.updatedAt = now;
      }
      state.skills[id] = rec;
      await this.writeState(state);
      const fresh = s.builtin ? s : await this.scanDir(s.dir!, id, s.namespace, s.name);
      return this.toInstalled(fresh ?? s, rec);
    });
  }

  /** Update from source: GitHub → latest commit (or pinned ref), local → copy the folder again. */
  async refresh(id: string): Promise<InstalledSkill | null> {
    const state = await this.readState();
    const rec = state.skills[id];
    const exists = (await this.scanAll()).find((s) => s.id === id);
    if (!exists) return null;
    if (!rec || (rec.source !== "github" && rec.source !== "local") || !rec.sourceSpec) {
      throw new SkillError("Skill ini tidak punya sumber untuk diperbarui (bawaan atau buatan sendiri).");
    }
    if (rec.source === "github") {
      const spec = parseSpec(rec.sourceSpec);
      if (spec.kind === "github") this.fetched.delete(this.cacheDir(spec));
    }
    const r = await this.install(rec.sourceSpec);
    const hit = r.installed.find((s) => s.id === id) ?? r.installed[0];
    if (!hit) throw new SkillError(r.skipped[0]?.reason ?? "Gagal memperbarui skill.", 502);
    return hit;
  }

  uninstall(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const s = (await this.scanAll()).find((x) => x.id === id);
      if (!s) return false;
      if (s.builtin) throw new SkillError("Skill bawaan tidak bisa dicopot — matikan saja.");
      await rm(s.dir!, { recursive: true, force: true });
      const nsDir = path.dirname(s.dir!);
      if ((await readdir(nsDir).catch(() => ["x"])).length === 0) await rm(nsDir, { recursive: true, force: true });
      const state = await this.readState();
      delete state.skills[id];
      await this.writeState(state);
      return true;
    });
  }
}

// ---------------------------------------------------------------- helpers

function parseSpec(raw: string): SkillSpec {
  try {
    const spec = parseInstallSpec(raw);
    if (spec.kind === "npm") {
      throw new SkillError("Skill dipasang dari GitHub (URL atau owner/repo/path) atau folder lokal, bukan npm.");
    }
    return spec;
  } catch (e) {
    if (e instanceof SpecError) throw new SkillError(e.message.replace(/plugin/g, "skill"));
    throw e;
  }
}

async function listFiles(root: string): Promise<SkillFileInfo[]> {
  const out: SkillFileInfo[] = [];
  const walk = async (dir: string, rel: string, depth: number) => {
    if (depth > 8 || out.length > MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r, depth + 1);
      else if (e.isFile()) {
        const size = (await stat(path.join(dir, e.name)).catch(() => null))?.size ?? 0;
        out.push({ path: r, size, ...(isScriptPath(r) ? { script: true } : {}) });
      }
    }
  };
  await walk(root, "", 0);
  return out;
}

/** SKILL.md folders inside a local folder (the folder itself when it has one). */
async function localSkillDirs(root: string): Promise<string[]> {
  const st = await stat(root).catch(() => null);
  if (!st?.isDirectory()) throw new SkillError(`Folder ${root} tidak ada.`, 404);
  if (existsSync(path.join(root, SKILL_FILE))) return [""];
  const dirs: string[] = [];
  const walk = async (dir: string, rel: string, depth: number) => {
    if (depth > 4 || dirs.length > 200) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (existsSync(path.join(dir, e.name, SKILL_FILE))) dirs.push(r);
      else await walk(path.join(dir, e.name), r, depth + 1);
    }
  };
  await walk(root, "", 0);
  return dirs.sort();
}

/** Copy regular files only (no symlinks, no .git), with size caps; swap into place atomically-ish. */
async function replaceDir(src: string, dest: string): Promise<void> {
  const files: string[] = [];
  let bytes = 0;
  const walk = async (dir: string, rel: string, depth: number) => {
    if (depth > 8) return;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = rel ? path.join(rel, e.name) : e.name;
      const st = await lstat(path.join(dir, e.name));
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) await walk(path.join(dir, e.name), r, depth + 1);
      else if (st.isFile()) {
        files.push(r);
        bytes += st.size;
        if (files.length > MAX_FILES) throw new SkillError(`Lebih dari ${MAX_FILES} file — terlalu besar untuk sebuah skill.`);
        if (bytes > MAX_SKILL_BYTES) throw new SkillError(`Lebih dari ${MAX_SKILL_BYTES / 1024 / 1024} MB — terlalu besar untuk sebuah skill.`);
      }
    }
  };
  await walk(src, "", 0);
  const tmp = `${dest}.tmp-${randomUUID().slice(0, 8)}`;
  try {
    for (const f of files) {
      await mkdir(path.dirname(path.join(tmp, f)), { recursive: true });
      await copyFile(path.join(src, f), path.join(tmp, f));
    }
    await rm(dest, { recursive: true, force: true });
    await mkdir(path.dirname(dest), { recursive: true });
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** GitHub links from an awesome-list / catalog README: `[title](https://github.com/…) - description`. */
export function catalogLinks(md: string): { title: string; url: string; description: string }[] {
  const out: { title: string; url: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const line of md.split(/\r?\n/)) {
    const re = /\[([^\]]{1,120})\]\((https:\/\/github\.com\/[^)\s]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const url = m[2].replace(/[).,]+$/, "");
      if (seen.has(url) || !/github\.com\/[^/]+\/[^/]+/.test(url) || /\/(issues|pulls|stargazers|blob\/[^/]+\/(LICENSE|CONTRIBUTING))/i.test(url)) continue;
      seen.add(url);
      const rest = line.slice(m.index + m[0].length).replace(/^[\s|:–—-]+/, "");
      out.push({
        title: m[1].replace(/[*_`]/g, "").trim(),
        url,
        description: oneLine(rest.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`|]/g, ""), 200),
      });
      if (out.length >= 800) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- singleton

let current: SkillManager | null = null;
let pinned = false;

export function getSkills(): SkillManager {
  if (!current || (!pinned && current.dir !== path.resolve(config.skillsDir))) {
    current = new SkillManager({ dir: config.skillsDir });
  }
  return current;
}

/** Tests / server deps: use a specific manager (null = back to config.skillsDir). */
export function setSkills(m: SkillManager | null): void {
  current = m;
  pinned = m !== null;
}

// ---------------------------------------------------------------- model-facing tools

export const SKILL_TOOL_NAMES = ["use_skill", "list_skills", "preview_skills", "install_skill", "set_skill"] as const;

/**
 * Approval for managing Raffia itself from chat (skills, plugins).
 * Full access = the user chose to manage the PC by chat → no card; other modes ask once.
 */
export async function approveManage(
  ctx: ToolContext,
  tool: string,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  alwaysAsk = false
): Promise<{ ok: true; auto: boolean } | { ok: false; output: string; denied?: boolean }> {
  if (!alwaysAsk && contextMode(ctx) === "danger-full-access") return { ok: true, auto: true };
  if (!ctx.confirm) {
    return {
      ok: false,
      output: pickLang(
        ctx.lang,
        "Aksi ini butuh persetujuan pengguna, tapi tidak ada UI persetujuan. Minta pengguna melakukannya lewat Settings.",
        "This action needs the user's approval, but there is no approval UI. Ask the user to do it in Settings."
      ),
    };
  }
  const ok = await ctx.confirm(tool, action, args, reason, alwaysAsk ? { always: true } : undefined);
  return ok ? { ok: true, auto: false } : { ok: false, output: pickLang(ctx.lang, "Pengguna menolak.", "The user declined."), denied: true };
}

export const skillToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "use_skill",
      description:
        "Muat instruksi lengkap sebuah agent skill (SKILL.md) dari indeks skill di system prompt, sebelum mengerjakan tugas yang cocok. Isi `file` untuk membaca file pendukung skill itu (mis. reference.md, scripts/x.py).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Id skill (namespace/nama), atau nama saja bila unik" },
          file: { type: "string", description: "Opsional: path file di dalam folder skill" },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_skills",
      description: "Daftar semua skill terpasang di Raffia (termasuk yang nonaktif), dengan sumber dan statusnya.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "preview_skills",
      description:
        "Lihat skill (SKILL.md) di sebuah sumber tanpa memasang: URL GitHub, owner/repo[/path][#ref], atau folder lokal. Repo katalog (awesome list) mengembalikan daftar link skill dari README — saring dengan `query`.",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "Mis. anthropics/skills, https://github.com/o/r/tree/main/skills/x, /path/folder" },
          query: { type: "string", description: "Opsional: kata kunci penyaring (dipisah spasi), mis. \"react seo landing\"" },
        },
        required: ["source"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "install_skill",
      description:
        "Pasang skill dari GitHub/folder lokal ke Raffia. Mode Full access: langsung terpasang; mode lain: memunculkan kartu persetujuan. Panggil hanya setelah pengguna setuju / meminta skill tersebut.",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "Sumber seperti di preview_skills" },
          skills: {
            type: "array",
            items: { type: "string" },
            description: "Path folder skill dari preview_skills (kosong = semua skill di sumber, maks 30)",
          },
        },
        required: ["source"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_skill",
      description:
        "Aktifkan, nonaktifkan, atau copot skill terpasang (id dari list_skills). Mode Full access: langsung; mode lain: minta persetujuan.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Id skill (namespace/nama) atau nama saja bila unik" },
          action: { type: "string", enum: ["enable", "disable", "uninstall"] },
        },
        required: ["name", "action"],
      },
    },
  },
];

skillToolSchemas.push({
  type: "function",
  function: {
    name: "save_skill",
    description:
      "Simpan skill buatan sendiri (SKILL.md di namespace user), mis. resep langkah browser yang baru berhasil atau alur tugas rumit yang layak diulang (#16). Set `proactive: true` bila ditawarkan sendiri oleh AI setelah tugas panjang berhasil (selalu meminta persetujuan pengguna). Tulis langkah sebagai instruksi Markdown bernomor yang bisa diulang; jangan menulis password, OTP, atau data rahasia.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Nama pendek huruf kecil-tanda-hubung, mis. cek-resi-jne" },
        description: { type: "string", description: "Kapan skill dipakai, mis. \"Pakai saat pengguna minta cek resi JNE …\"" },
        body: { type: "string", description: "Isi SKILL.md (Markdown) tanpa frontmatter" },
        requires: { type: "array", items: { type: "string" }, description: "Tool yang dibutuhkan, mis. [\"browser\"]" },
        overwrite: { type: "boolean", description: "true = timpa skill buatan sendiri yang namanya sama" },
        proactive: { type: "boolean", description: "true = tawaran inisiatif AI setelah tugas rumit selesai (selalu minta persetujuan pengguna)" },
      },
      required: ["name", "description", "body"],
    },
  },
});

skillToolSchemas.push({
  type: "function",
  function: {
    name: "improve_skill",
    description:
      "Perbaiki skill yang sedang dipakai (#16) saat ditemukan langkah yang usang, flag yang kurang, atau cara yang lebih andal. Selalu meminta persetujuan pengguna dengan ringkasan perubahan (`summary`). Untuk skill bawaan/GitHub, membuat salinan yang disempurnakan di namespace `user/`.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Id atau nama skill yang ingin diperbaiki" },
        summary: { type: "string", description: "Ringkasan singkat perbaikan yang diusulkan (ditampilkan di kartu persetujuan)" },
        description: { type: "string", description: "Opsional: deskripsi baru bila perlu diperjelas" },
        body: { type: "string", description: "Isi langkah SKILL.md yang sudah diperbaiki (tanpa frontmatter)" },
      },
      required: ["name", "summary", "body"],
    },
  },
});

export const SKILL_TOOLS_CONCURRENCY_SAFE = ["use_skill", "list_skills", "preview_skills"];

const SOURCE_LABEL: Record<SkillSource, string> = { builtin: "bawaan", user: "buatan sendiri", github: "GitHub", local: "lokal" };
const SOURCE_LABEL_EN: Record<SkillSource, string> = { builtin: "built-in", user: "made by you", github: "GitHub", local: "local" };

export async function runSkillTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  availableTools: string[] = []
): Promise<ToolResult> {
  const skills = getSkills();
  const L = (id: string, en: string) => pickLang(ctx.lang, id, en);
  const srcLabel = (src: SkillSource) => (ctx.lang === "en" ? SOURCE_LABEL_EN : SOURCE_LABEL)[src];
  const notFound = (q: string) =>
    L(`Skill "${q}" tidak ditemukan. Panggil list_skills untuk melihat id yang ada.`, `Skill "${q}" not found. Call list_skills to see the available ids.`);
  try {
    switch (name) {
      case "use_skill": {
        const s = await skills.resolve(String(args.name ?? ""));
        if (!s) return { output: notFound(String(args.name ?? "")) };
        if (typeof args.file === "string" && args.file.trim()) {
          return { output: await skills.readSkillFile(s.id, args.file, ctx.lang) };
        }
        const notes: string[] = [];
        if (!s.enabled) notes.push(L("Catatan: skill ini sedang dinonaktifkan pengguna; pakai hanya bila pengguna memintanya.", "Note: the user has turned this skill off; use it only if the user asks for it."));
        const missing = availableTools.length ? ((await skills.get(s.id, availableTools))?.missingTools ?? []) : [];
        if (missing.length) notes.push(L(`Peringatan: tool yang dibutuhkan tidak tersedia: ${missing.join(", ")}.`, `Warning: required tools are not available: ${missing.join(", ")}.`));
        const files = s.files.filter((f) => f.path !== SKILL_FILE);
        const filesLine = files.length
          ? `\n${L(
              `File pendukung (baca dengan use_skill name=${s.id} file=<path>; script dijalankan via shell dengan path absolut):`,
              `Supporting files (read with use_skill name=${s.id} file=<path>; run scripts through the shell with their absolute path):`
            )}\n${files
              .slice(0, 80)
              .map((f) => `- ${f.path}${f.script ? " (script)" : ""}`)
              .join("\n")}\n${L("Folder skill", "Skill folder")}: ${s.dir}`
          : "";
        return {
          output: `# Skill ${s.id} (${srcLabel(s.source)})\n${notes.join("\n")}${notes.length ? "\n" : ""}${s.content}${filesLine}`,
        };
      }
      case "list_skills": {
        const all = await skills.list(availableTools);
        if (!all.length) return { output: L("Belum ada skill.", "No skills yet.") };
        return {
          output: all
            .map(
              (s) =>
                `- ${s.id} [${s.active ? L("aktif", "active") : s.enabled ? `${L("butuh tool", "needs tools")}: ${s.missingTools.join(", ")}` : L("nonaktif", "off")} · ${srcLabel(s.source)}${
                  s.sourceSpec ? ` · ${s.sourceSpec}` : ""
                }]: ${oneLine(s.description, 200)}`
            )
            .join("\n"),
        };
      }
      case "preview_skills": {
        const source = String(args.source ?? "").trim();
        const words = String(args.query ?? "")
          .toLowerCase()
          .split(/[\s,]+/)
          .filter((w) => w.length > 1);
        const match = (text: string) => !words.length || words.some((w) => text.toLowerCase().includes(w));
        const p = await skills.preview(source, { withContent: false });
        const lines: string[] = [`${L("Sumber", "Source")}: ${p.spec}${p.sourceRef ? ` @${p.sourceRef}` : ""}`];
        if (p.candidates.length) {
          const hits = p.candidates.filter((c) => match(`${c.name} ${c.path} ${c.description}`));
          const list = (hits.length ? hits : p.candidates).slice(0, 60);
          lines.push(
            L(
              `${p.candidates.length} skill ditemukan${words.length ? `, ${hits.length} cocok dengan "${words.join(" ")}"${hits.length ? "" : " (menampilkan semua)"}` : ""}:`,
              `${p.candidates.length} skill(s) found${words.length ? `, ${hits.length} match "${words.join(" ")}"${hits.length ? "" : " (showing all)"}` : ""}:`
            )
          );
          for (const c of list) {
            const scripts = c.files.filter((f) => f.script).length;
            lines.push(
              `- path="${c.path}" → ${c.id}${c.installed ? L(" (sudah terpasang)", " (already installed)") : ""}${scripts ? ` · ${scripts} script` : ""}: ${oneLine(c.description, 260)}`
            );
          }
          if (list.length < (hits.length || p.candidates.length))
            lines.push(L(`(+${(hits.length || p.candidates.length) - list.length} lagi — persempit query)`, `(+${(hits.length || p.candidates.length) - list.length} more — narrow the query)`));
          lines.push(L("Pasang dengan install_skill(source, skills=[path…]) setelah pengguna setuju.", "Install with install_skill(source, skills=[path…]) after the user agrees."));
        } else if (p.catalog?.length) {
          const hits = p.catalog.filter((c) => match(`${c.title} ${c.url} ${c.description}`));
          const list = (hits.length ? hits : p.catalog).slice(0, 80);
          lines.push(
            L(
              `Tidak ada SKILL.md — ini katalog dengan ${p.catalog.length} link GitHub${words.length ? `, ${hits.length} cocok${hits.length ? "" : " (menampilkan awal daftar)"}` : ""}. ` +
                "Panggil preview_skills pada link yang menjanjikan untuk membaca SKILL.md aslinya:",
              `No SKILL.md — this is a catalog with ${p.catalog.length} GitHub link(s)${words.length ? `, ${hits.length} match${hits.length ? "" : " (showing the start of the list)"}` : ""}. ` +
                "Call preview_skills on promising links to read their actual SKILL.md:"
            )
          );
          for (const c of list) lines.push(`- ${c.title} — ${c.url}${c.description ? ` — ${c.description}` : ""}`);
        }
        return { output: lines.join("\n") };
      }
      case "set_skill": {
        const action = String(args.action ?? "");
        if (!["enable", "disable", "uninstall"].includes(action)) return { output: L("action harus enable, disable, atau uninstall.", "action must be enable, disable or uninstall.") };
        const s = await skills.resolve(String(args.name ?? ""));
        if (!s) return { output: notFound(String(args.name ?? "")) };
        if (action === "uninstall" && s.source === "builtin") return { output: L(`${s.id} adalah skill bawaan — tidak bisa dicopot, hanya bisa dinonaktifkan.`, `${s.id} is a built-in skill — it cannot be uninstalled, only turned off.`) };
        if (action === "enable" && s.enabled) return { output: L(`${s.id} sudah aktif.`, `${s.id} is already on.`) };
        if (action === "disable" && !s.enabled) return { output: L(`${s.id} sudah nonaktif.`, `${s.id} is already off.`) };
        const label = action === "enable" ? "Aktifkan" : action === "disable" ? "Nonaktifkan" : "Copot";
        const ok = await approveManage(ctx, "set_skill", action, { name: s.id }, `${label} skill ${s.id}?`);
        if (!ok.ok) return { output: ok.output };
        if (action === "uninstall") {
          await skills.uninstall(s.id);
          return { output: L(`${s.id} dicopot.`, `${s.id} uninstalled.`) };
        }
        await skills.update(s.id, { enabled: action === "enable" });
        return {
          output:
            action === "enable"
              ? L(`${s.id} diaktifkan (berlaku mulai pesan berikutnya).`, `${s.id} turned on (takes effect from the next message).`)
              : L(`${s.id} dinonaktifkan (berlaku mulai pesan berikutnya).`, `${s.id} turned off (takes effect from the next message).`),
        };
      }
      case "save_skill": {
        const slug = skillSlug(String(args.name ?? ""));
        const description = oneLine(String(args.description ?? ""), 1024);
        const body = String(args.body ?? "").trim();
        if (!slug) return { output: L("name wajib (huruf kecil, angka, tanda -).", "name is required (lowercase letters, digits, -).") };
        if (!description) return { output: L("description wajib — agent memilih skill dari deskripsinya.", "description is required — the agent picks skills by their description.") };
        if (!body) return { output: L("body wajib: langkah-langkah skillnya.", "body is required: the skill's steps.") };
        const requires = (Array.isArray(args.requires) ? args.requires : typeof args.requires === "string" ? [args.requires] : []).map(String);
        const id = `user/${slug}`;
        const existing = (await skills.list()).find((s) => s.id === id);
        if (existing && args.overwrite !== true) {
          return {
            output: L(
              `Skill ${id} sudah ada. Pakai nama lain, atau overwrite=true kalau pengguna mau menimpanya.`,
              `Skill ${id} already exists. Use another name, or overwrite=true if the user wants to replace it.`
            ),
          };
        }
        const steps = body.split("\n").filter((l) => /^\s*\d+[.)]\s/.test(l)).length;
        const what = steps ? L(` (${steps} langkah)`, ` (${steps} steps)`) : "";
        const reason = existing
          ? L(`Timpa skill ${id}${what}: ${oneLine(description, 160)}?`, `Replace skill ${id}${what}: ${oneLine(description, 160)}?`)
          : L(`Simpan skill baru ${id}${what}: ${oneLine(description, 160)}?`, `Save new skill ${id}${what}: ${oneLine(description, 160)}?`);
        const ok = await approveManage(ctx, "save_skill", existing ? "overwrite" : "save", { name: id, requires }, reason, args.proactive === true);
        if (!ok.ok) return { output: "denied" in ok && ok.denied ? L("Pengguna menolak menyimpan skill.", "The user declined saving the skill.") : ok.output };
        if (existing) await skills.update(id, { content: skillMarkdown(slug, description, body, requires) });
        else await skills.create({ name: slug, description, body, requires });
        return {
          output: L(
            `Skill ${id} tersimpan (aktif mulai pesan berikutnya; pengguna bisa mengedit atau mematikannya di Settings → Skills).`,
            `Skill ${id} saved (active from the next message; the user can edit or turn it off in Settings → Skills).`
          ),
        };
      }
      case "improve_skill": {
        const target = await skills.resolve(String(args.name ?? ""));
        if (!target) return { output: notFound(String(args.name ?? "")) };
        const summary = oneLine(String(args.summary ?? ""), 240);
        const body = String(args.body ?? "").trim();
        if (!summary) return { output: L("summary wajib: jelaskan singkat apa yang diperbaiki.", "summary is required: briefly explain what was improved.") };
        if (!body) return { output: L("body wajib: langkah-langkah skill yang diperbarui.", "body is required: the updated skill steps.") };
        const parsedOld = parseSkillMd(target.content);
        const nextDesc = oneLine(String(args.description ?? parsedOld.meta.description ?? target.description), 1024);
        const requires = parsedOld.meta.requires;
        const editableInPlace = target.source === "user" || target.source === "local";
        const destId = editableInPlace ? target.id : `user/${skillSlug(target.name) || "skill"}`;
        const reason = editableInPlace
          ? L(`Perbarui skill ${destId} — ${summary}?`, `Improve skill ${destId} — ${summary}?`)
          : L(
              `Simpan versi perbaikan dari ${target.id} sebagai ${destId} — ${summary}?`,
              `Save improved copy of ${target.id} as ${destId} — ${summary}?`
            );
        // #16: Self-improving skill edits ALWAYS ask user approval regardless of access mode
        const ok = await approveManage(ctx, "improve_skill", "improve", { name: destId, summary }, reason, true);
        if (!ok.ok) return { output: "denied" in ok && ok.denied ? L("Pengguna menolak perbaikan skill.", "The user declined the skill improvement.") : ok.output };
        const slugName = destId.includes("/") ? destId.split("/").pop()! : destId;
        const md = skillMarkdown(slugName, nextDesc, body, requires);
        const alreadyDest = (await skills.list()).some((s) => s.id === destId);
        if (editableInPlace || alreadyDest) {
          await skills.update(destId, { content: md });
        } else {
          await skills.create({ name: slugName, description: nextDesc, body, requires });
        }
        return {
          output: L(
            `Skill ${destId} diperbarui (${summary}). Perubahan berlaku mulai pesan berikutnya.`,
            `Skill ${destId} updated (${summary}). Changes apply starting from the next message.`
          ),
        };
      }
      case "install_skill": {
        const source = String(args.source ?? "").trim();
        const wanted = Array.isArray(args.skills) ? args.skills.map(String).filter(Boolean) : [];
        if (!source) return { output: L("source wajib diisi.", "source is required.") };
        // Look first so the approval card can show exactly what will be installed.
        const p = await skills.preview(source, { withContent: false });
        if (!p.candidates.length)
          return { output: L(`Tidak ada SKILL.md di ${p.spec} (mungkin katalog — pakai preview_skills untuk memilih link skill).`, `No SKILL.md in ${p.spec} (maybe a catalog — use preview_skills to pick skill links).`) };
        const pick = wanted.length
          ? p.candidates.filter((c) => wanted.some((w) => {
              const n = w.replace(/^\/+|\/+$/g, "");
              return c.path === n || c.path.endsWith(`/${n}`) || c.name === n || c.id === n;
            }))
          : p.candidates;
        if (!pick.length) {
          const opts = p.candidates.slice(0, 20).map((c) => c.path || c.name).join(", ");
          return { output: L(`Skill ${wanted.join(", ")} tidak ada di ${p.spec}. Pilihan: ${opts}`, `Skill ${wanted.join(", ")} is not in ${p.spec}. Options: ${opts}`) };
        }
        const scripts = pick.reduce((n, c) => n + c.files.filter((f) => f.script).length, 0);
        const reason =
          `Pasang ${pick.length} skill dari ${p.spec}${p.sourceRef ? ` @${p.sourceRef}` : ""}: ${pick.map((c) => c.id).join(", ")}?` +
          (scripts ? ` Berisi ${scripts} script (hanya dijalankan lewat shell sesuai mode akses).` : "") +
          " Skill = instruksi yang dibaca agent; bisa dimatikan/dicopot di Settings → Skills.";
        const ok = await approveManage(ctx, "install_skill", "install", { source: p.spec, skills: pick.map((c) => c.path || c.name) }, reason);
        if (!ok.ok) return { output: "denied" in ok && ok.denied ? L("Pengguna menolak pemasangan skill.", "The user declined installing the skill.") : ok.output };
        const r = await skills.install(source, pick.map((c) => c.path));
        const lines = r.installed.map((s) => `- ${s.id}: ${oneLine(s.description, 160)}`);
        const skippedLines = r.skipped.map((s) => `- ${s.path || "(root)"}: ${errMsg(new Error(s.reason), ctx.lang)}`);
        return {
          output:
            (lines.length
              ? L(
                  `Terpasang ${lines.length} skill (aktif mulai pesan berikutnya; pakai use_skill sekarang bila perlu):`,
                  `Installed ${lines.length} skill(s) (active from the next message; use use_skill now if needed):`
                ) + `\n${lines.join("\n")}`
              : L("Tidak ada skill yang terpasang.", "No skills were installed.")) +
            (skippedLines.length ? `\n${L("Dilewati", "Skipped")}:\n${skippedLines.join("\n")}` : ""),
        };
      }
    }
  } catch (e) {
    return { output: L(`${name} gagal: ${errMsg(e, ctx.lang)}`, `${name} failed: ${errMsg(e, ctx.lang)}`) };
  }
  return { output: `Unknown tool: ${name}` };
}
