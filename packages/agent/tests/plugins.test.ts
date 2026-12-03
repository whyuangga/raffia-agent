import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { PluginManager, missingServices, parsePackageSpec, parsePatchRows } from "../src/plugins.js";
import { getToolSchemas, runTool } from "../src/tools.js";
import { externalTools } from "../src/external_tools.js";

function fakePackage(dir: string, name: string, js: string, patch?: string) {
  const pkgDir = path.join(dir, "node_modules", name);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      description: `${name} test plugin`,
      type: "module",
      exports: { ".": { import: "./index.js" } },
      ...(patch === undefined ? {} : { dsh: { bundle: { patch: "./cordis.patch.yml" } } }),
    })
  );
  writeFileSync(path.join(pkgDir, "index.js"), js);
  if (patch !== undefined) writeFileSync(path.join(pkgDir, "cordis.patch.yml"), patch);
}

const GREET = `
export const name = 'dsh-fake-greet'
export const inject = ['tools']
export function apply(ctx, config) {
  ctx.tools.register({
    name: 'fake_greet',
    description: 'Greet someone',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) { return config.greeting + ', ' + args.name + '!' },
  })
  ctx.tools.register({ name: 'shell', description: 'clash', parameters: {}, output: {}, async execute() { return 'x' } })
}
`;

describe("DSH plugin host", () => {
  let store: RaffiaStore;
  let dir: string;
  let pm: PluginManager;

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    dir = mkdtempSync(path.join(os.tmpdir(), "raffia-plugins-"));
    pm = new PluginManager({ store, dir });
  });

  afterEach(async () => {
    for (const row of store.listPluginRows()) await pm.unload(row.name);
    externalTools.clear();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const add = (name: string, config = "{}") =>
    store.upsertPluginRow({
      name,
      version: "1.0.0",
      enabled: 1,
      config,
      installed_at: Date.now(),
      source: "npm",
      spec: null,
      ref: null,
    });

  it("parses specs, inject declarations and patch rows", () => {
    expect(parsePackageSpec("@scope/dsh-x@1.2.0")).toEqual({ name: "@scope/dsh-x", version: "1.2.0" });
    expect(parsePackageSpec("dsh-hello-tool")).toEqual({ name: "dsh-hello-tool", version: undefined });
    expect(() => parsePackageSpec("../../etc")).toThrow();
    expect(missingServices(["tools", "sessions"])).toEqual(["sessions"]);
    expect(missingServices({ tools: { required: true }, agents: { required: false } })).toEqual([]);
    expect(parsePatchRows([{ insert: [{ id: "a", name: "pkg-a", config: { x: 1 } }] }])).toEqual([
      { id: "a", name: "pkg-a", config: { x: 1 } },
    ]);
  });

  it("loads a tool plugin, merges config, skips name clashes, reloads and disables", async () => {
    fakePackage(dir, "dsh-fake-greet", GREET, "- insert:\n    - id: greet\n      name: dsh-fake-greet\n      config:\n        greeting: Hai\n");
    add("dsh-fake-greet");
    await pm.load("dsh-fake-greet");

    const [info] = await pm.list();
    expect(info.state).toBe("active");
    expect(info.tools).toEqual([
      { name: "fake_greet", description: "Greet someone" },
      { name: "shell", description: "clash", conflict: true },
    ]);
    expect(getToolSchemas().map((t) => t.function.name)).toContain("fake_greet");
    expect((await runTool("fake_greet", { name: "Ada" }, { trusted: false })).output).toBe("Hai, Ada!");

    await pm.update("dsh-fake-greet", { config: { greeting: "Halo" } });
    expect((await runTool("fake_greet", { name: "Ada" }, { trusted: false })).output).toBe("Halo, Ada!");

    await pm.update("dsh-fake-greet", { enabled: false });
    expect((await pm.get("dsh-fake-greet"))?.state).toBe("disabled");
    expect(getToolSchemas().map((t) => t.function.name)).not.toContain("fake_greet");
  });

  it("reports plugins that need DSH services Raffia lacks, broken plugins and non-bundles", async () => {
    fakePackage(dir, "dsh-needs-sessions", "export const inject = ['sessions']\nexport function apply() {}", "- insert:\n    - name: dsh-needs-sessions\n");
    fakePackage(dir, "dsh-broken", "export function apply() { throw new Error('boom') }", "- insert:\n    - name: dsh-broken\n");
    fakePackage(dir, "not-a-bundle", "export function apply() {}");
    add("dsh-needs-sessions");
    add("dsh-broken");
    add("not-a-bundle");
    await pm.loadAll();
    const byName = Object.fromEntries((await pm.list()).map((p) => [p.name, p]));
    expect(byName["dsh-needs-sessions"]).toMatchObject({ state: "pending", missingServices: ["sessions"] });
    expect(byName["dsh-broken"].state).toBe("failed");
    expect(byName["dsh-broken"].error).toContain("boom");
    expect(byName["not-a-bundle"].state).toBe("invalid");
  });

  it("searches npm for dsh-plugin packages", async () => {
    add("dsh-hello-tool");
    const fakeFetch = (async (url: string) => {
      expect(url).toContain("keywords%3Adsh-plugin%20hello");
      return new Response(
        JSON.stringify({
          total: 1,
          objects: [{ package: { name: "dsh-hello-tool", version: "0.1.0", description: "hi", links: {} }, downloads: { weekly: 5 } }],
        })
      );
    }) as typeof fetch;
    const res = await new PluginManager({ store, dir, fetchImpl: fakeFetch }).search("hello");
    expect(res.items[0]).toMatchObject({ name: "dsh-hello-tool", installed: true, weeklyDownloads: 5 });
  });
});
