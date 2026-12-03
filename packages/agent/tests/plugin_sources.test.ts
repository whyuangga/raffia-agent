import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { PluginManager, parsePatchRows, parsePatchYaml, isRowDisabled } from "../src/plugins.js";
import { parseInstallSpec } from "../src/plugin_sources.js";
import { externalTools } from "../src/external_tools.js";
import { setChatPluginManager } from "../src/plugin_tools.js";
import { getToolSchemas, runTool } from "../src/tools.js";

describe("parseInstallSpec", () => {
  it("recognises npm specs", () => {
    expect(parseInstallSpec("dsh-hello-tool")).toMatchObject({ kind: "npm", name: "dsh-hello-tool" });
    expect(parseInstallSpec("@scope/dsh-x@1.2.0")).toMatchObject({ kind: "npm", name: "@scope/dsh-x", version: "1.2.0" });
  });

  it("recognises GitHub shorthands and URLs", () => {
    expect(parseInstallSpec("owner/repo")).toMatchObject({
      kind: "github",
      owner: "owner",
      repo: "repo",
      url: "https://github.com/owner/repo.git",
      slug: "owner--repo",
      display: "owner/repo",
    });
    expect(parseInstallSpec("github:Owner/Repo#v1.0.0")).toMatchObject({ kind: "github", ref: "v1.0.0", display: "Owner/Repo#v1.0.0" });
    expect(parseInstallSpec("owner/mono/packages/tool-a")).toMatchObject({
      kind: "github",
      subdir: "packages/tool-a",
      slug: "owner--mono--packages-tool-a",
    });
    expect(parseInstallSpec("https://github.com/owner/repo.git")).toMatchObject({ kind: "github", repo: "repo" });
    expect(parseInstallSpec("https://github.com/owner/repo/tree/dev/packages/x")).toMatchObject({
      kind: "github",
      ref: "dev",
      subdir: "packages/x",
      display: "owner/repo/packages/x#dev",
    });
    expect(parseInstallSpec("git@github.com:owner/repo.git#main")).toMatchObject({ kind: "github", repo: "repo", ref: "main" });
  });

  it("recognises local folders", () => {
    expect(parseInstallSpec("/opt/my-plugin")).toMatchObject({ kind: "local", path: path.resolve("/opt/my-plugin") });
    expect(parseInstallSpec("~/dev/p")).toMatchObject({ kind: "local", path: path.join(os.homedir(), "dev/p") });
    expect(parseInstallSpec("file:/opt/x")).toMatchObject({ kind: "local", path: path.resolve("/opt/x") });
  });

  it("rejects unsafe or malformed specs", () => {
    expect(() => parseInstallSpec("owner/repo#--upload-pack=evil")).toThrow();
    expect(() => parseInstallSpec("owner/repo/../../etc")).toThrow();
    expect(() => parseInstallSpec("Not A Package")).toThrow();
    expect(() => parseInstallSpec("")).toThrow();
  });
});

describe("cordis.patch.yml with DSH !!js expressions", () => {
  it("parses the tag and only treats literal true as disabled", () => {
    const rows = parsePatchRows(
      parsePatchYaml(
        "- insert:\n    - name: a\n      disabled: !!js \"ctx.loader.entries().length > 1\"\n    - name: b\n      disabled: true\n"
      )
    );
    expect(rows.map((r) => [r.name, isRowDisabled(r)])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });
});

// A stand-in for npm: `install file:<dir>` symlinks node_modules/<name> → <dir>, `uninstall <name>` removes it.
const FAKE_NPM = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const [cmd, ...rest] = process.argv.slice(2);
const pkgs = rest.filter((a) => !a.startsWith("-"));
const nm = path.join(process.cwd(), "node_modules");
for (const spec of pkgs) {
  if (cmd === "install" && spec.startsWith("file:")) {
    const target = path.resolve(process.cwd(), spec.slice(5));
    const name = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).name;
    const link = path.join(nm, ...name.split("/"));
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.rmSync(link, { force: true, recursive: true });
    fs.symlinkSync(target, link, "dir");
  } else if (cmd === "uninstall") {
    fs.rmSync(path.join(nm, ...spec.split("/")), { force: true, recursive: true });
  } else {
    console.error("fake npm: unsupported " + cmd + " " + spec);
    process.exit(1);
  }
}
`;

describe("installing a plugin from a local folder", () => {
  let store: RaffiaStore;
  let root: string;
  let dir: string;
  let src: string;
  let pm: PluginManager;

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    root = mkdtempSync(path.join(os.tmpdir(), "raffia-local-"));
    dir = path.join(root, "plugins");
    src = path.join(root, "my-plugin");
    // Runtime already present (skips the network install) + a peer only the runtime has.
    for (const [name, body] of [
      ["@deepseek-ai/dsh-tools", "export const marker = 1"],
      ["@fake/peer", "export const greeting = (n) => 'Hai, ' + n + '!'"],
    ]) {
      const p = path.join(dir, "node_modules", ...name.split("/"));
      mkdirSync(p, { recursive: true });
      writeFileSync(path.join(p, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js" }));
      writeFileSync(path.join(p, "index.js"), body);
    }
    // The user's plugin: no node_modules of its own, multi-file, imports the peer.
    mkdirSync(path.join(src, "lib"), { recursive: true });
    writeFileSync(
      path.join(src, "package.json"),
      JSON.stringify({
        name: "my-plugin",
        version: "0.1.0",
        type: "module",
        main: "./lib/index.js",
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      })
    );
    writeFileSync(path.join(src, "cordis.patch.yml"), "- insert:\n    - id: my-plugin\n      name: my-plugin\n");
    writeFileSync(path.join(src, "lib/describe.js"), "export const description = 'versi satu'\n");
    writeFileSync(
      path.join(src, "lib/index.js"),
      `import { greeting } from '@fake/peer'
import { description } from './describe.js'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({
    name: 'my_greet', description,
    parameters: { type: 'object', properties: { name: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) { return greeting(args.name) },
  })
}
`
    );
    const npm = path.join(root, "fake-npm.cjs");
    writeFileSync(npm, FAKE_NPM);
    chmodSync(npm, 0o755);
    pm = new PluginManager({ store, dir, npmCommand: npm });
  });

  afterEach(async () => {
    for (const row of store.listPluginRows()) await pm.unload(row.name);
    externalTools.clear();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("links the folder, resolves peers from the runtime, reloads edits, never deletes the folder", async () => {
    const p = await pm.install(src);
    expect(p).toMatchObject({ name: "my-plugin", source: "local", sourceSpec: src, state: "active" });
    expect(p.tools.map((t) => [t.name, t.description])).toEqual([["my_greet", "versi satu"]]);
    const out = await runTool("my_greet", { name: "Wahyu" }, { cwd: root, trusted: false } as never);
    expect(JSON.stringify(out)).toContain("Hai, Wahyu!");

    // Edit a *relative* import, then "Muat ulang".
    writeFileSync(path.join(src, "lib/describe.js"), "export const description = 'versi dua'\n");
    const r = await pm.refresh("my-plugin");
    expect(r?.tools[0].description).toBe("versi dua");

    expect(await pm.uninstall("my-plugin")).toBe(true);
    expect(existsSync(path.join(dir, "node_modules/my-plugin"))).toBe(false);
    expect(existsSync(path.join(src, "lib/index.js"))).toBe(true);
  });

  it("is managed from chat: install / disable / enable / uninstall, asking outside Full access", async () => {
    setChatPluginManager(pm);
    try {
      expect(getToolSchemas().map((t) => t.function.name)).toEqual(expect.arrayContaining(["find_plugins", "install_plugin", "set_plugin"]));
      const asked: string[] = [];
      const ask = (answer: boolean) => async (_t: string, _a: string, _args: Record<string, unknown>, reason?: string) => {
        asked.push(reason ?? "");
        return answer;
      };

      // Workspace: approval card, refusal stops it
      const no = await runTool("install_plugin", { spec: src }, { mode: "workspace-write", confirm: ask(false) });
      expect(no.output).toMatch(/menolak/);
      expect(asked[0]).toMatch(/Pasang plugin .*kode/);
      expect(await pm.list()).toHaveLength(0);

      // Full access: installs directly, no card
      const yes = await runTool("install_plugin", { spec: src }, { mode: "danger-full-access", confirm: ask(false) });
      expect(yes.output).toContain("my_greet");
      expect(asked).toHaveLength(1);
      expect(getToolSchemas().map((t) => t.function.name)).toContain("my_greet");

      const listed = await runTool("find_plugins", {}, {});
      expect(listed.output).toContain("my-plugin v0.1.0 [aktif");

      // Workspace toggle asks; Full access does not
      const off = await runTool("set_plugin", { name: "my-plugin", action: "disable" }, { mode: "workspace-write", confirm: ask(true) });
      expect(off.output).toContain("nonaktif");
      expect(asked).toHaveLength(2);
      expect(getToolSchemas().map((t) => t.function.name)).not.toContain("my_greet");
      const on = await runTool("set_plugin", { name: "my", action: "enable" }, { mode: "danger-full-access" });
      expect(on.output).toContain("aktif");
      expect(getToolSchemas().map((t) => t.function.name)).toContain("my_greet");

      expect((await runTool("set_plugin", { name: "nope", action: "disable" }, { mode: "danger-full-access" })).output).toMatch(/tidak terpasang/);
      const gone = await runTool("set_plugin", { name: "my-plugin", action: "uninstall" }, { mode: "danger-full-access" });
      expect(gone.output).toContain("dicopot");
      expect(await pm.list()).toHaveLength(0);
      expect(existsSync(path.join(src, "lib/index.js"))).toBe(true);
    } finally {
      setChatPluginManager(null);
    }
    expect(getToolSchemas().map((t) => t.function.name)).not.toContain("install_plugin");
  });

  it("explains what is missing", async () => {
    await expect(pm.install(path.join(root, "nope"))).rejects.toThrow(/tidak ditemukan/);
    rmSync(path.join(src, "lib"), { recursive: true });
    await expect(pm.install(src)).rejects.toThrow(/Build dulu/);
    writeFileSync(path.join(src, "package.json"), JSON.stringify({ name: "x" }));
    await expect(pm.install(src)).rejects.toThrow(/Bukan plugin DSH/);
  });
});
