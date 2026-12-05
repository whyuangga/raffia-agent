import express from "express";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckCommandInfo, CheckResult } from "@raffia/shared";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import { getCheckCommand, guessCheckCommand, resolveCheckCommand, runCheck, setCheckCommand, stripAnsi } from "../src/check.js";
import { resetSettings, setSettingsForTests } from "../src/settings.js";

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "raffia-check-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, name);
    mkdirSync(name.endsWith("/") ? abs : path.dirname(abs), { recursive: true });
    if (!name.endsWith("/")) writeFileSync(abs, content);
  }
  return dir;
}

async function withServer(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const savedToken = process.env.RAFFIA_AUTH_TOKEN;
afterEach(() => {
  if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedToken;
  resetSettings();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const pkg = (test: string) => JSON.stringify({ name: "x", scripts: { test } });

describe("guessing the test command", () => {
  it("recognises the usual project kinds", () => {
    expect(guessCheckCommand(project({ "package.json": pkg("vitest run") }))).toBe("npm test");
    expect(guessCheckCommand(project({ "package.json": pkg("jest"), "pnpm-lock.yaml": "" }))).toBe("pnpm test");
    expect(guessCheckCommand(project({ "package.json": pkg("jest"), "yarn.lock": "" }))).toBe("yarn test");
    expect(guessCheckCommand(project({ "package.json": pkg("bun test"), "bun.lock": "" }))).toBe("bun run test");
    expect(guessCheckCommand(project({ "Cargo.toml": "[package]" }))).toBe("cargo test");
    expect(guessCheckCommand(project({ "go.mod": "module x" }))).toBe("go test ./...");
    expect(guessCheckCommand(project({ "deno.json": "{}" }))).toBe("deno test");
    expect(guessCheckCommand(project({ "pyproject.toml": "[tool.pytest.ini_options]" }))).toBe("pytest");
    expect(guessCheckCommand(project({ "requirements.txt": "flask", "tests/": "" }))).toBe("pytest");
    expect(guessCheckCommand(project({ "pom.xml": "<project/>" }))).toBe("mvn test");
    expect(guessCheckCommand(project({ gradlew: "" }), "linux")).toBe("./gradlew test");
    expect(guessCheckCommand(project({ gradlew: "" }), "win32")).toBe("gradlew.bat test");
    expect(guessCheckCommand(project({ Makefile: "build:\n\tcc x.c\ntest: build\n\t./x\n" }))).toBe("make test");
  });

  it("finds nothing in a folder without tests", () => {
    // npm's `npm init` placeholder is not a test, a Makefile without a test target neither
    expect(guessCheckCommand(project({ "package.json": pkg('echo "Error: no test specified" && exit 1') }))).toBeNull();
    expect(guessCheckCommand(project({ "package.json": JSON.stringify({ name: "x" }) }))).toBeNull();
    expect(guessCheckCommand(project({ Makefile: "all:\n\techo hi\n" }))).toBeNull();
    expect(guessCheckCommand(project({ "catatan.txt": "belanja", "package.json": "{rusak" }))).toBeNull();
    expect(guessCheckCommand(path.join(os.tmpdir(), "raffia-no-such-dir"))).toBeNull();
  });
});

describe("test command per workspace", () => {
  it("stores one command per workspace (Default included) and falls back to the guess", () => {
    const store = createRaffiaDb(":memory:");
    const dir = project({ "package.json": pkg("vitest run") });
    expect(resolveCheckCommand(store, null, dir)).toEqual({ command: "npm test", source: "guess" });
    expect(setCheckCommand(store, null, "  npm run test:unit \n")).toBe("npm run test:unit");
    expect(setCheckCommand(store, "f1", "pytest -q")).toBe("pytest -q");
    expect(resolveCheckCommand(store, null, dir)).toEqual({ command: "npm run test:unit", source: "custom" });
    expect(resolveCheckCommand(store, "f1", dir)).toEqual({ command: "pytest -q", source: "custom" });
    expect(resolveCheckCommand(store, "f2", dir)).toEqual({ command: "npm test", source: "guess" });
    // empty = back to the guess
    setCheckCommand(store, null, "   ");
    expect(getCheckCommand(store, null)).toBe("");
    expect(getCheckCommand(store, "f1")).toBe("pytest -q");
    expect(resolveCheckCommand(store, null, project({}))).toBeNull();

    // kept in backups (the settings table)
    const other = createRaffiaDb(":memory:");
    other.replaceTables(store.dumpTables());
    expect(getCheckCommand(other, "f1")).toBe("pytest -q");
    store.close();
    other.close();
  });
});

describe.skipIf(process.platform === "win32")("running the tests", () => {
  const shell = { shell: "auto" as const, shellPath: "" };

  it("passes on exit 0 and fails with the output otherwise, without colours, non-interactive", async () => {
    const dir = project({});
    const ok = await runCheck("echo \"CI=$CI\"; printf '\\033[32mlulus\\033[0m\\n'", dir, { shell });
    expect(ok).toMatchObject({ ok: true, exitCode: 0, timedOut: false, cancelled: false });
    expect(ok.output).toBe("CI=1\nlulus");

    const bad = await runCheck("echo '1 test gagal' >&2; exit 3", dir, { shell });
    expect(bad).toMatchObject({ ok: false, exitCode: 3 });
    expect(bad.output).toContain("1 test gagal");
  });

  it("stops at the time limit and when cancelled", async () => {
    const dir = project({});
    const slow = await runCheck("sleep 5", dir, { shell, timeoutMs: 200 });
    expect(slow).toMatchObject({ ok: false, exitCode: null, timedOut: true });
    expect(slow.durationMs).toBeLessThan(4000);

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const cancelled = await runCheck("sleep 5", dir, { shell, signal: ac.signal });
    expect(cancelled).toMatchObject({ ok: false, cancelled: true });
  });

  it("keeps the beginning and the end of a long output", async () => {
    const r = await runCheck("echo AWAL; seq 1 20000; echo AKHIR-GAGAL; exit 1", project({}), { shell });
    expect(r.output.length).toBeLessThan(8_200);
    expect(r.output.startsWith("AWAL")).toBe(true);
    expect(r.output.endsWith("AKHIR-GAGAL")).toBe(true);
  });

  it("removes ANSI codes", () => {
    expect(stripAnsi("\u001b[1m\u001b[31mFAIL\u001b[39m\u001b[22m x")).toBe("FAIL x");
  });
});

describe.skipIf(process.platform === "win32")("POST /api/conversations/:id/check", () => {
  it("is off by default, then runs the workspace's command and reports the result", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, streamFn: async () => ({ content: "", toolCalls: [] }) as never, plugins: null, mcp: null, scheduler: null });
    const folder = store.createFolder("Toko online");
    const dir = project({ "package.json": pkg("node -e \"process.exit(0)\"") });
    const conv = store.createConversation(folder.id, "Sesi", null, dir);
    const empty = store.createConversation(null, "Kosong", null, project({ "catatan.txt": "x" }));
    const check = (base: string, id: string, lang = "id") =>
      fetch(`${base}/api/conversations/${id}/check`, { method: "POST", headers: { "accept-language": lang } });

    await withServer(app, async (base) => {
      const cfg = (await (await fetch(`${base}/api/config`)).json()) as { testCheck?: boolean };
      expect(cfg.testCheck).toBe(false);
      const off = await check(base, conv.id);
      expect(off.status).toBe(403);
      expect(((await off.json()) as { error: string }).error).toContain("Pengaturan");

      setSettingsForTests({ agent: { testCheck: true } });
      expect(((await (await fetch(`${base}/api/config`)).json()) as { testCheck?: boolean }).testCheck).toBe(true);
      expect((await check(base, "nope")).status).toBe(404);

      // guessed: npm test in the session's project folder
      const guessed = (await (await check(base, conv.id)).json()) as CheckResult;
      expect(guessed).toMatchObject({ status: "done", command: "npm test", source: "guess", ok: true, exitCode: 0 });

      // a command typed for the workspace wins; a failure carries the output
      const put = await fetch(`${base}/api/check-command`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderId: folder.id, command: "echo 'expected 2, got 3'; exit 1" }),
      });
      expect(((await put.json()) as CheckCommandInfo).custom).toBe("echo 'expected 2, got 3'; exit 1");
      const failed = (await (await check(base, conv.id)).json()) as CheckResult;
      expect(failed).toMatchObject({ status: "done", source: "custom", ok: false, exitCode: 1 });
      expect(failed.status === "done" && failed.output).toContain("expected 2, got 3");

      // nothing to run in a folder without tests
      expect(await (await check(base, empty.id)).json()).toEqual({ status: "none" });

      // deleting the workspace forgets its command
      await fetch(`${base}/api/folders/${folder.id}`, { method: "DELETE" });
      expect(getCheckCommand(store, folder.id)).toBe("");
    });
    store.close();
  });

  it("refuses a second run of the same session and stops the tests when the request closes", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, streamFn: async () => ({ content: "", toolCalls: [] }) as never, plugins: null, mcp: null, scheduler: null });
    setSettingsForTests({ agent: { testCheck: true } });
    const conv = store.createConversation(null, "Sesi", null, project({}));
    setCheckCommand(store, null, "sleep 3; echo selesai > hasil.txt");

    await withServer(app, async (base) => {
      const ac = new AbortController();
      const first = fetch(`${base}/api/conversations/${conv.id}/check`, { method: "POST", signal: ac.signal }).catch((e: Error) => e);
      await new Promise((r) => setTimeout(r, 200));
      const second = await fetch(`${base}/api/conversations/${conv.id}/check`, { method: "POST", headers: { "accept-language": "en" } });
      expect(second.status).toBe(409);
      expect(((await second.json()) as { error: string }).error).toBe("This session's tests are already running.");
      ac.abort();
      expect(await first).toBeInstanceOf(Error);
      // stopped: it can run again right away
      await new Promise((r) => setTimeout(r, 300));
      setCheckCommand(store, null, "exit 0");
      expect(await (await fetch(`${base}/api/conversations/${conv.id}/check`, { method: "POST" })).json()).toMatchObject({ ok: true });
    });
    store.close();
  });

  it("checks the workspace and the command in /api/check-command", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    const store = createRaffiaDb(":memory:");
    const app = createServer({ store, streamFn: async () => ({ content: "", toolCalls: [] }) as never, plugins: null, mcp: null, scheduler: null });
    await withServer(app, async (base) => {
      const get = await fetch(`${base}/api/check-command`);
      expect(((await get.json()) as CheckCommandInfo).custom).toBe("");
      const unknown = await fetch(`${base}/api/check-command?folderId=nope`, { headers: { "accept-language": "en" } });
      expect(unknown.status).toBe(404);
      expect(((await unknown.json()) as { error: string }).error).toBe("Workspace not found.");
      const put = (body: unknown) =>
        fetch(`${base}/api/check-command`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await put({ command: 5 })).status).toBe(400);
      expect((await put({ command: "x".repeat(501) })).status).toBe(400);
      expect(((await (await put({ command: "npm run cek" })).json()) as CheckCommandInfo).custom).toBe("npm run cek");
      expect(((await (await fetch(`${base}/api/check-command?folderId=`)).json()) as CheckCommandInfo).custom).toBe("npm run cek");
    });
    store.close();
  });
});
