import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb, filesField } from "../src/db.js";
import { externalTools } from "../src/external_tools.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { MAX_RESULT_FILES, mimeOf, resultFiles, servableFile, snapshotFiles } from "../src/workspace.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-results-"));
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  rmSync(ws, { recursive: true, force: true });
  if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
  else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
  if (savedEnv.token === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
});

const write = (rel: string, text = "x", ageSec = 0) => {
  const abs = path.join(ws, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  if (ageSec) {
    const t = Date.now() / 1000 - ageSec;
    utimesSync(abs, t, t);
  }
};

describe("result files of a turn", () => {
  it("finds created and changed files, newest first; skips dependencies, dot-folders and secrets", async () => {
    write("keep.txt", "same", 100);
    write("old.md", "v1", 100);
    const before = await snapshotFiles(ws);
    expect(before?.has("keep.txt")).toBe(true);

    write("old.md", "version 2", 50);
    write("site/index.html", "<h1>hi</h1>", 10);
    write("node_modules/pkg/index.js");
    write(".cache/x.txt");
    write(".env", "SECRET=1");
    const files = await resultFiles(ws, before, await snapshotFiles(ws));
    expect(files).toEqual(["site/index.html", "old.md"]);
  });

  it("adds the edit tools' paths (also without snapshots), only existing files inside the workspace", async () => {
    write("a.txt");
    write(".github/ci.yml");
    const files = await resultFiles(ws, null, null, ["a.txt", ".github/ci.yml", "gone.txt", "../outside.txt", "server.key"]);
    expect(files.sort()).toEqual([".github/ci.yml", "a.txt"]);
  });

  it("caps the list", async () => {
    const before = await snapshotFiles(ws);
    for (let i = 0; i < MAX_RESULT_FILES + 5; i++) write(`f${i}.txt`);
    expect(await resultFiles(ws, before, await snapshotFiles(ws))).toHaveLength(MAX_RESULT_FILES);
  });

  it("gives up on huge workspaces (only the edit tools count then)", async () => {
    for (let i = 0; i < 5001; i++) writeFileSync(path.join(ws, `${i}.txt`), "");
    expect(await snapshotFiles(ws)).toBeNull();
  });

  it("stores the files on the reply's meta", () => {
    expect(filesField(JSON.stringify({ files: ["a.html", 3, ""] }))).toEqual({ files: ["a.html"] });
    expect(filesField(JSON.stringify({ limit: true }))).toEqual({});
    expect(filesField("{oops")).toEqual({});
    expect(filesField(null)).toEqual({});
  });
});

describe("serving workspace files", () => {
  it("resolves files and folders (index.html); refuses secrets, dotfiles, escapes and folders without a page", async () => {
    write("site/index.html");
    write("pic.png");
    write(".git/config");
    write(".env");
    expect(await servableFile(ws, "pic.png")).toBe(path.join(ws, "pic.png"));
    expect(await servableFile(ws, "site")).toBe(path.join(ws, "site", "index.html"));
    await expect(servableFile(ws, ".env")).rejects.toThrow();
    await expect(servableFile(ws, ".git/config")).rejects.toThrow();
    await expect(servableFile(ws, "../etc/passwd")).rejects.toThrow();
    await expect(servableFile(ws, "missing.txt")).rejects.toThrow();
    mkdirSync(path.join(ws, "empty"));
    await expect(servableFile(ws, "empty")).rejects.toThrow();
  });

  it("refuses symlinks that lead out of the workspace", async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "raffia-outside-"));
    try {
      writeFileSync(path.join(outside, "secret.txt"), "s");
      try {
        symlinkSync(path.join(outside, "secret.txt"), path.join(ws, "link.txt"));
      } catch {
        return; // no symlink rights (Windows without developer mode)
      }
      await expect(servableFile(ws, "link.txt")).rejects.toThrow();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("knows the common content types", () => {
    expect(mimeOf("a/index.HTML")).toMatch(/^text\/html/);
    expect(mimeOf("x.png")).toBe("image/png");
    expect(mimeOf("x.xlsx")).toBe("application/octet-stream");
  });
});

async function startServer(stream: StreamChatFn) {
  const store = createRaffiaDb(":memory:");
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return { store, base };
}

const noChat: StreamChatFn = async function* () {
  yield { type: "done", text: "" };
};

describe("server: result files, raw files and the website preview", () => {
  it("reports the files a turn made (SSE + stored on the reply)", async () => {
    process.env.RAFFIA_WORKSPACE = ws;
    delete process.env.RAFFIA_AUTH_TOKEN;
    write("before.txt", "old", 100);
    disposers.push(
      externalTools.register({
        name: "t_make_site",
        description: "",
        parameters: { type: "object", properties: {} },
        owner: "test",
        run: async () => {
          write("web/index.html", "<p>hi</p>");
          write("web/style.css", "p{}", 5);
          return { output: "made" };
        },
      })
    );
    let call = 0;
    const stream: StreamChatFn = async function* (_m, tools) {
      call++;
      if (tools.length && call === 1) {
        yield { type: "tool_call", name: "t_make_site", args: {} };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Sudah" };
        yield { type: "done", text: "Sudah" };
      }
    };
    const { store, base } = await startServer(stream);
    const sse = await (
      await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", message: "buat web" }) })
    ).text();
    expect(sse).toContain('"type":"files","files":["web/index.html","web/style.css"]');
    const conv = store.listConversations(null)[0];
    const msgs = store.getDisplayMessages(conv.id);
    expect(msgs[msgs.length - 1]).toMatchObject({ role: "assistant", content: "Sudah", files: ["web/index.html", "web/style.css"] });
  });

  it("no files event when nothing changed", async () => {
    process.env.RAFFIA_WORKSPACE = ws;
    delete process.env.RAFFIA_AUTH_TOKEN;
    const stream: StreamChatFn = async function* () {
      yield { type: "text", text: "Halo" };
      yield { type: "done", text: "Halo" };
    };
    const { base } = await startServer(stream);
    const sse = await (
      await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", message: "hai" }) })
    ).text();
    expect(sse).not.toContain('"type":"files"');
  });

  it("raw needs the token; preview works with its key only, sandboxed, and never serves secrets", async () => {
    process.env.RAFFIA_WORKSPACE = ws;
    process.env.RAFFIA_AUTH_TOKEN = "tok-123";
    write("site/index.html", "<link rel=stylesheet href=style.css>");
    write("site/style.css", "body{}");
    write("pic.png", "PNG");
    write(".env", "SECRET=1");
    const { base } = await startServer(noChat);
    const auth = { Authorization: "Bearer tok-123" };

    expect((await fetch(`${base}/api/workspace/raw?path=pic.png`)).status).toBe(401);
    const raw = await fetch(`${base}/api/workspace/raw?path=pic.png`, { headers: auth });
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-type")).toBe("image/png");
    expect(raw.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await raw.text()).toBe("PNG");
    expect((await fetch(`${base}/api/workspace/raw?path=.env`, { headers: auth })).status).toBe(404);

    expect((await fetch(`${base}/api/workspace/preview`)).status).toBe(401);
    const { base: previewBase } = (await (await fetch(`${base}/api/workspace/preview`, { headers: auth })).json()) as { base: string };
    expect(previewBase).toMatch(/^\/preview\/[\w-]{20,}\/$/);

    // Folder → redirect with a slash (relative links), then its index.html, sandboxed and never cached
    const dir = await fetch(`${base}${previewBase}site`, { redirect: "manual" });
    expect(dir.status).toBe(302);
    expect(dir.headers.get("location")).toBe(`${previewBase}site/`);
    const page = await fetch(`${base}${previewBase}site/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    // Pages get in-memory storage first (the sandbox has none); the file itself is unchanged
    const htmlText = await page.text();
    expect(htmlText.startsWith("<script>")).toBe(true);
    expect(htmlText).toContain("localStorage");
    expect(htmlText.endsWith("<link rel=stylesheet href=style.css>")).toBe(true);
    expect(await (await fetch(`${base}${previewBase}site/style.css`)).text()).toBe("body{}");

    expect((await fetch(`${base}${previewBase}.env`)).status).toBe(404);
    expect((await fetch(`${base}${previewBase}..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
    expect((await fetch(`${base}/preview/wrong-key/site/`)).status).toBe(404);
  });

  it("a sandboxed page (Origin: null) gets no API, even with a token", async () => {
    process.env.RAFFIA_WORKSPACE = ws;
    delete process.env.RAFFIA_AUTH_TOKEN;
    const { base } = await startServer(noChat);
    expect((await fetch(`${base}/api/config`)).status).toBe(200);
    expect((await fetch(`${base}/api/config`, { headers: { Origin: "null" } })).status).toBe(403);
  });
});
