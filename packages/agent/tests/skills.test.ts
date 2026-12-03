import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SkillManager,
  catalogLinks,
  isScriptPath,
  parseSkillMd,
  runSkillTool,
  setSkills,
  skillSlug,
} from "../src/skills.js";
import { getToolSchemas, runTool } from "../src/tools.js";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import { runAgent } from "../src/agent.js";
import type { StreamChatFn } from "../src/llm.js";

function skillMd(name: string, description: string, body = "Do the thing.", extra = "") {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# ${name}\n\n${body}\n`;
}

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString();

describe("SKILL.md parsing", () => {
  it("reads frontmatter, requires and body", () => {
    const r = parseSkillMd(skillMd("pdf", "Work with PDF files", "Body here", "license: MIT\nrequires: [browser, shell]\n"));
    expect(r.meta).toEqual({ name: "pdf", description: "Work with PDF files", license: "MIT", requires: ["browser", "shell"] });
    expect(r.body).toContain("Body here");
    expect(r.error).toBeUndefined();
  });

  it("is lenient with unquoted colons and missing frontmatter", () => {
    const r = parseSkillMd("---\nname: seo\ndescription: SEO: titles, meta: tags\n---\nx");
    expect(r.meta.name).toBe("seo");
    expect(r.meta.description).toContain("SEO");
    expect(parseSkillMd("# no frontmatter").error).toMatch(/frontmatter/);
  });

  it("slugs and script detection", () => {
    expect(skillSlug("Frontend Design!")).toBe("frontend-design");
    expect(isScriptPath("scripts/fill.py")).toBe(true);
    expect(isScriptPath("reference.md")).toBe(false);
    expect(isScriptPath("tools/run.sh")).toBe(true);
  });

  it("extracts catalog links from an awesome list", () => {
    const links = catalogLinks(
      "- [anthropics/pdf](https://github.com/anthropics/skills/tree/main/skills/pdf) - PDF things\n" +
        "| [seo](https://github.com/o/r/tree/main/seo) | SEO audit |\n" +
        "[issues](https://github.com/o/r/issues)\n"
    );
    expect(links.map((l) => l.url)).toEqual(["https://github.com/anthropics/skills/tree/main/skills/pdf", "https://github.com/o/r/tree/main/seo"]);
    expect(links[0].description).toBe("PDF things");
    expect(links[1].description).toBe("SEO audit");
  });
});

describe("SkillManager", () => {
  let tmp: string;
  let m: SkillManager;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-skills-"));
    m = new SkillManager({ dir: path.join(tmp, "skills") });
    setSkills(m);
  });

  afterEach(() => {
    setSkills(null);
    rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps the on/off state of built-ins saved under the old rune/ namespace", async () => {
    mkdirSync(path.join(tmp, "skills"), { recursive: true });
    writeFileSync(path.join(tmp, "skills", "skills.json"), JSON.stringify({ version: 1, skills: { "rune/skill-finder": { enabled: false } } }));
    const list = await m.list(["shell"]);
    expect(list.map((s) => s.id)).toEqual(["raffia/skill-finder"]);
    expect(list[0].enabled).toBe(false);
  });

  it("lists the built-in skill and builds the prompt index", async () => {
    const list = await m.list(["shell"]);
    expect(list.map((s) => s.id)).toEqual(["raffia/skill-finder"]);
    expect(list[0].source).toBe("builtin");
    const prompt = await m.prompt(["shell"]);
    expect(prompt).toContain("raffia/skill-finder:");
    expect(prompt).toContain("use_skill");
  });

  it("installs from a local folder, toggles, hides skills with missing tools, uninstalls", async () => {
    const src = path.join(tmp, "src");
    write(path.join(src, "a", "SKILL.md"), skillMd("alpha", "Alpha skill"));
    write(path.join(src, "a", "scripts", "go.py"), "print(1)");
    write(path.join(src, "b", "SKILL.md"), skillMd("beta", "Needs a browser", "x", "requires: browser\n"));

    const preview = await m.preview(src);
    expect(preview.candidates.map((c) => [c.path, c.id])).toEqual([
      ["a", "local/alpha"],
      ["b", "local/beta"],
    ]);
    expect(preview.candidates[0].warnings.join()).toMatch(/1 script/);

    const r = await m.install(src);
    expect(r.installed.map((s) => s.id)).toEqual(["local/alpha", "local/beta"]);
    expect(existsSync(path.join(tmp, "skills", "local", "alpha", "scripts", "go.py"))).toBe(true);

    let list = await m.list(["shell"]);
    expect(list.find((s) => s.id === "local/beta")).toMatchObject({ missingTools: ["browser"], active: false });
    expect(await m.prompt(["shell"])).not.toContain("local/beta");
    expect(await m.prompt(["shell", "browser"])).toContain("local/beta");

    await m.update("local/alpha", { enabled: false });
    list = await m.list(["shell"]);
    expect(list.find((s) => s.id === "local/alpha")).toMatchObject({ enabled: false, active: false });
    expect(await m.prompt(["shell"])).not.toContain("local/alpha");

    // the edited source is picked up by refresh
    write(path.join(src, "a", "SKILL.md"), skillMd("alpha", "Alpha skill v2"));
    const refreshed = await m.refresh("local/alpha");
    expect(refreshed?.description).toBe("Alpha skill v2");
    expect(refreshed?.enabled).toBe(false);

    expect(await m.uninstall("local/alpha")).toBe(true);
    expect((await m.list()).map((s) => s.id)).toEqual(["raffia/skill-finder", "local/beta"]);
    await expect(m.uninstall("raffia/skill-finder")).rejects.toThrow(/bawaan/);
  });

  it("refuses to overwrite a skill with the same id from another source", async () => {
    write(path.join(tmp, "one", "SKILL.md"), skillMd("same", "One"));
    write(path.join(tmp, "two", "SKILL.md"), skillMd("same", "Two"));
    await m.install(path.join(tmp, "one"));
    const r = await m.install(path.join(tmp, "two"));
    expect(r.installed).toHaveLength(0);
    expect(r.skipped[0].reason).toMatch(/sudah dipakai/);
    expect((await m.get("local/same"))?.description).toBe("One");
  });

  it("creates and edits user skills, rejects bad input", async () => {
    const s = await m.create({ name: "My Review", description: "Review PRs my way", body: "1. Read the diff" });
    expect(s).toMatchObject({ id: "user/my-review", source: "user", enabled: true });
    await expect(m.create({ name: "my-review", description: "x", body: "" })).rejects.toThrow(/sudah ada/);
    await expect(m.create({ name: "x", description: "", body: "" })).rejects.toThrow(/Deskripsi/);
    const edited = await m.update("user/my-review", { content: skillMd("my-review", "Review PRs, v2") });
    expect(edited?.description).toBe("Review PRs, v2");
    await expect(m.update("user/my-review", { content: "no frontmatter" })).rejects.toThrow();
    await expect(m.update("raffia/skill-finder", { content: "x" })).rejects.toThrow(/bawaan/);
  });

  it("reads helper files safely", async () => {
    write(path.join(tmp, "s", "SKILL.md"), skillMd("helper", "Has files"));
    write(path.join(tmp, "s", "reference.md"), "REF");
    write(path.join(tmp, "secret.txt"), "SECRET");
    await m.install(path.join(tmp, "s"));
    expect(await m.readSkillFile("local/helper", "reference.md")).toBe("REF");
    await expect(m.readSkillFile("local/helper", "../../../secret.txt")).rejects.toThrow();
    await expect(m.readSkillFile("local/helper", "nope.md")).rejects.toThrow();
  });

  it("installs selected skills from a git repo with a sparse checkout, and updates them", async () => {
    const repo = path.join(tmp, "repo");
    write(path.join(repo, "README.md"), "# skills");
    write(path.join(repo, "skills", "pdf", "SKILL.md"), skillMd("pdf", "PDF files"));
    write(path.join(repo, "skills", "pdf", "scripts", "fill.py"), "print('fill')");
    write(path.join(repo, "skills", "docx", "SKILL.md"), skillMd("docx", "Word files"));
    write(path.join(repo, "other", "big.bin"), "x".repeat(1000));
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");

    const gm = new SkillManager({ dir: path.join(tmp, "skills"), remoteUrl: () => `file://${repo}` });
    const p = await gm.preview("acme/skills");
    expect(p.source).toBe("github");
    expect(p.candidates.map((c) => [c.path, c.id])).toEqual([
      ["skills/docx", "acme/docx"],
      ["skills/pdf", "acme/pdf"],
    ]);
    expect(p.candidates[1].files.map((f) => f.path)).toEqual(["SKILL.md", "scripts/fill.py"]);

    const r = await gm.install("https://github.com/acme/skills", ["skills/pdf"]);
    expect(r.installed.map((s) => [s.id, s.sourceSpec])).toEqual([["acme/pdf", "acme/skills/skills/pdf"]]);
    expect(readFileSync(path.join(tmp, "skills", "acme", "pdf", "scripts", "fill.py"), "utf8")).toContain("fill");
    expect(existsSync(path.join(tmp, "skills", "acme", "docx"))).toBe(false);

    write(path.join(repo, "skills", "pdf", "SKILL.md"), skillMd("pdf", "PDF files v2"));
    git(repo, "commit", "-qam", "v2");
    const up = await gm.refresh("acme/pdf");
    expect(up?.description).toBe("PDF files v2");

    await expect(gm.preview("acme/skills/missing")).rejects.toThrow(/tidak ada/);
  });
});

describe("skill tools", () => {
  let tmp: string;
  let m: SkillManager;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-skilltools-"));
    m = new SkillManager({ dir: path.join(tmp, "skills") });
    setSkills(m);
  });

  afterEach(() => {
    setSkills(null);
    rmSync(tmp, { recursive: true, force: true });
  });

  it("are exposed to the model", () => {
    const names = getToolSchemas().map((t) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(["use_skill", "list_skills", "preview_skills", "install_skill", "set_skill"]));
  });

  it("use_skill loads instructions and helper files", async () => {
    write(path.join(tmp, "s", "SKILL.md"), skillMd("helper", "Has files", "STEP ONE"));
    write(path.join(tmp, "s", "ref.md"), "REFERENCE");
    await m.install(path.join(tmp, "s"));
    const r = await runTool("use_skill", { name: "helper" }, {});
    expect(r.output).toContain("STEP ONE");
    expect(r.output).toContain("ref.md");
    expect((await runTool("use_skill", { name: "local/helper", file: "ref.md" }, {})).output).toBe("REFERENCE");
    expect((await runTool("use_skill", { name: "nope" }, {})).output).toMatch(/tidak ditemukan/);
    expect((await runTool("use_skill", { name: "skill-finder" }, {})).output).toContain("Skill finder");
  });

  it("install_skill asks outside Full access, installs directly in Full access", async () => {
    write(path.join(tmp, "src", "a", "SKILL.md"), skillMd("alpha", "Alpha"));
    write(path.join(tmp, "src", "b", "SKILL.md"), skillMd("beta", "Beta"));
    const asked: string[] = [];
    const ask = (answer: boolean) => async (_t: string, _a: string, _args: Record<string, unknown>, reason?: string) => {
      asked.push(reason ?? "");
      return answer;
    };

    const no = await runSkillTool("install_skill", { source: path.join(tmp, "src"), skills: ["a"] }, { mode: "workspace-write", confirm: ask(false) });
    expect(no.output).toMatch(/menolak/);
    expect(asked[0]).toMatch(/Pasang 1 skill .*local\/alpha/);
    expect((await m.list()).map((s) => s.id)).toEqual(["raffia/skill-finder"]);

    const noUi = await runSkillTool("install_skill", { source: path.join(tmp, "src") }, {});
    expect(noUi.output).toMatch(/persetujuan/);

    const yes = await runSkillTool("install_skill", { source: path.join(tmp, "src"), skills: ["a"] }, { mode: "read-only", confirm: ask(true) });
    expect(yes.output).toContain("local/alpha");
    expect(asked).toHaveLength(2);

    const full = await runSkillTool("install_skill", { source: path.join(tmp, "src"), skills: ["b"] }, { mode: "danger-full-access", confirm: ask(false) });
    expect(full.output).toContain("local/beta");
    expect(asked).toHaveLength(2);
    expect((await m.list()).map((s) => s.id)).toEqual(["raffia/skill-finder", "local/alpha", "local/beta"]);

    const listed = await runSkillTool("list_skills", {}, {});
    expect(listed.output).toContain("local/alpha [aktif");
  });

  it("set_skill toggles and removes skills with the same approval rule", async () => {
    write(path.join(tmp, "s", "SKILL.md"), skillMd("gamma", "Gamma"));
    await m.install(path.join(tmp, "s"));
    let asked = 0;
    const confirm = async () => {
      asked++;
      return true;
    };
    expect((await runTool("set_skill", { name: "gamma", action: "disable" }, { mode: "workspace-write", confirm })).output).toMatch(/dinonaktifkan/);
    expect(asked).toBe(1);
    expect((await m.get("local/gamma"))?.enabled).toBe(false);
    expect((await runTool("set_skill", { name: "local/gamma", action: "disable" }, { mode: "danger-full-access" })).output).toMatch(/sudah nonaktif/);
    expect((await runTool("set_skill", { name: "gamma", action: "enable" }, { mode: "danger-full-access" })).output).toMatch(/diaktifkan/);
    expect(asked).toBe(1);
    expect((await runTool("set_skill", { name: "skill-finder", action: "uninstall" }, { mode: "danger-full-access" })).output).toMatch(/bawaan/);
    expect((await runTool("set_skill", { name: "gamma", action: "uninstall" }, { mode: "workspace-write", confirm: async () => false })).output).toMatch(/menolak/);
    expect((await runTool("set_skill", { name: "gamma", action: "uninstall" }, { mode: "danger-full-access" })).output).toMatch(/dicopot/);
    expect(await m.get("local/gamma")).toBeNull();
  });

  it("preview_skills filters candidates by query", async () => {
    write(path.join(tmp, "src", "seo", "SKILL.md"), skillMd("seo", "Search engine optimisation"));
    write(path.join(tmp, "src", "pdf", "SKILL.md"), skillMd("pdf", "PDF files"));
    const r = await runSkillTool("preview_skills", { source: path.join(tmp, "src"), query: "seo" }, {});
    expect(r.output).toContain('path="seo"');
    expect(r.output).not.toContain('path="pdf"');
  });

  it("the agent's system prompt carries the skills index", async () => {
    write(path.join(tmp, "s", "SKILL.md"), skillMd("landing", "Build landing pages"));
    await m.install(path.join(tmp, "s"));
    let system = "";
    const stream: StreamChatFn = async function* (messages) {
      system = String(messages[0].content);
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    await runAgent({ messages: [{ role: "user", content: "hi" }], model: "m", streamFn: stream, onEvent: () => {} });
    expect(system).toContain("- local/landing: Build landing pages");
    expect(system).toContain("raffia/skill-finder");
  });

  it("serves the Settings → Skills API", async () => {
    const store = createRaffiaDb(":memory:");
    write(path.join(tmp, "s", "SKILL.md"), skillMd("api-skill", "Via API"));
    const server = createServer({ store, plugins: null, skills: m }).listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const j = (method: string, body?: unknown) => ({
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try {
      const prev = await (await fetch(`${base}/api/skills/preview`, j("POST", { spec: path.join(tmp, "s") }))).json();
      expect(prev.candidates[0].id).toBe("local/api-skill");
      expect(prev.candidates[0].content).toContain("Via API");

      const inst = await fetch(`${base}/api/skills`, j("POST", { spec: path.join(tmp, "s") }));
      expect(inst.status).toBe(201);
      expect((await inst.json()).installed[0].id).toBe("local/api-skill");

      const detail = await (await fetch(`${base}/api/skills/local/api-skill`)).json();
      expect(detail.content).toContain("Via API");

      const off = await (await fetch(`${base}/api/skills/local/api-skill`, j("PATCH", { enabled: false }))).json();
      expect(off.enabled).toBe(false);

      const created = await fetch(`${base}/api/skills/create`, j("POST", { name: "mine", description: "Mine", body: "go" }));
      expect(created.status).toBe(201);

      const list = await (await fetch(`${base}/api/skills`)).json();
      expect(list.map((s: { id: string }) => s.id)).toEqual(["raffia/skill-finder", "local/api-skill", "user/mine"]);

      expect((await fetch(`${base}/api/skills/user/mine`, j("DELETE"))).status).toBe(200);
      expect((await fetch(`${base}/api/skills/user/mine`)).status).toBe(404);
      expect((await fetch(`${base}/api/skills/raffia/skill-finder`, j("DELETE"))).status).toBe(400);
      expect((await fetch(`${base}/api/skills/preview`, j("POST", { spec: "dsh-hello" }))).status).toBe(400);
    } finally {
      server.close();
      store.close();
    }
  });
});
