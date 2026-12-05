/** @file mentions: the picker's file search, and attaching the mentioned files' contents to the turn. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import {
  MENTION_FILE_CHARS,
  clearMentionIndex,
  findWorkspaceFiles,
  matchScore,
  parseMentions,
  resolveMentions,
} from "../src/mentions.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-mention-"));
  process.env.RAFFIA_WORKSPACE = ws;
  delete process.env.RAFFIA_AUTH_TOKEN;
  clearMentionIndex();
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

const write = (rel: string, text: string | Buffer = "x", ageSec = 0) => {
  const abs = path.join(ws, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  if (ageSec) {
    const t = Date.now() / 1000 - ageSec;
    utimesSync(abs, t, t);
  }
};

describe("parsing @mentions", () => {
  it("finds plain and quoted paths, drops sentence punctuation and duplicates, ignores e-mail addresses", () => {
    expect(parseMentions("cek @src/app.ts dan @\"catatan rapat.md\", lalu @src/app.ts.")).toEqual(["src/app.ts", "catatan rapat.md"]);
    expect(parseMentions("@README.md")).toEqual(["README.md"]);
    expect(parseMentions("(lihat @docs/)")).toEqual(["docs/"]);
    expect(parseMentions("kirim ke budi@mail.com")).toEqual([]);
    expect(parseMentions("tanpa mention")).toEqual([]);
  });

  it("scores matches: exact name, name prefix, name part, path part, letters in order", () => {
    const s = (p: string, q: string) => matchScore(p, q);
    expect(s("docs/app.ts", "app.ts")).toBeGreaterThan(s("docs/apps.ts", "app"));
    expect(s("src/app.ts", "app")).toBeGreaterThan(s("src/myapp.ts", "app"));
    expect(s("src/myapp.ts", "app")).toBeGreaterThan(s("app/x.ts", "app"));
    expect(s("README.md", "rdm")).toBeGreaterThan(0);
    expect(s("README.md", "xyz")).toBe(-1);
    // Loose letters only within the name, unless the query has a "/"
    expect(s("src/app.ts", "cat")).toBe(-1);
    expect(s("src/components/App.tsx", "src/app")).toBeGreaterThan(0);
    expect(s("README.md", "")).toBe(0);
  });
});

describe("finding workspace files for the picker", () => {
  it("lists recent files for an empty query; matches files and folders; skips dependencies, dot-folders and secrets", async () => {
    write("old.txt", "x", 500);
    write("src/app.ts", "x", 100);
    write("src/components/AppBar.tsx", "x", 50);
    write("node_modules/app/index.js");
    write(".git/app");
    write(".env", "SECRET=1");
    write("server.key", "k");
    const recent = await findWorkspaceFiles(ws, "");
    expect(recent.map((m) => m.path)).toEqual(["src/components/AppBar.tsx", "src/app.ts", "old.txt"]);

    const app = await findWorkspaceFiles(ws, "app");
    expect(app[0]).toEqual({ path: "src/app.ts", type: "file" });
    expect(app.map((m) => m.path)).toContain("src/components/AppBar.tsx");
    expect(app.some((m) => m.path.includes("node_modules") || m.path.includes(".git"))).toBe(false);

    expect(await findWorkspaceFiles(ws, "compo")).toContainEqual({ path: "src/components/", type: "dir" });
    expect(await findWorkspaceFiles(ws, "env")).toEqual([]);
    expect(await findWorkspaceFiles(ws, "key")).toEqual([]);
    expect(await findWorkspaceFiles(ws, "@app", 1)).toHaveLength(1);
  });
});

describe("attaching the mentioned files", () => {
  it("attaches file contents and folder listings; ignores unknown names and paths outside the workspace", async () => {
    write("a.txt", "halo dunia");
    write("docs/one.md", "1");
    write("docs/sub/two.md", "2");
    const r = await resolveMentions(ws, "rapikan @a.txt sesuai @docs/ ya @budi @../luar.txt", "id");
    expect(r.attached).toEqual(["a.txt", "docs/"]);
    expect(r.note).toContain("--- @a.txt ---\nhalo dunia");
    expect(r.note).toContain("--- @docs/ (isi folder) ---\nsub/\none.md");
    expect(r.note).not.toContain("budi");
    expect(r.note).not.toContain("luar");

    expect(await resolveMentions(ws, "halo @budi", "id")).toEqual({ note: "", attached: [] });
    expect(await resolveMentions(ws, "tanpa mention")).toEqual({ note: "", attached: [] });
  });

  it("never attaches secrets or binary data, and cuts long files", async () => {
    write(".env", "API_KEY=rahasia");
    write("pic.png", Buffer.from([0x89, 0x50, 0x00, 0x01]));
    write("big.log", "a".repeat(MENTION_FILE_CHARS + 500));
    const r = await resolveMentions(ws, "@.env @pic.png @big.log", "en");
    expect(r.note).not.toContain("rahasia");
    expect(r.note).toContain("(secret file, contents not attached)");
    expect(r.note).toContain("(binary file, contents not attached)");
    expect(r.note).toContain("(truncated; read the rest with read_file)");
    expect(r.attached).toEqual(["pic.png", "big.log"]);
    expect(r.note.length).toBeLessThan(MENTION_FILE_CHARS + 1_000);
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

describe("server: @ picker + mentions in a chat turn", () => {
  it("serves the picker's matches", async () => {
    write("notes/plan.md");
    const { base } = await startServer(async function* () {
      yield { type: "done", text: "" };
    });
    const res = await fetch(`${base}/api/workspace/find?q=plan`);
    expect(await res.json()).toEqual([{ path: "notes/plan.md", type: "file" }]);
  });

  it("sends the mentioned file's contents to the model, but keeps the visible message as typed", async () => {
    write("a.txt", "isi file a");
    let system = "";
    const stream: StreamChatFn = async function* (messages) {
      system = messages
        .filter((m) => (m as { role: string }).role === "system")
        .map((m) => String((m as { content: unknown }).content))
        .join("\n");
      yield { type: "text", text: "ok" };
      yield { type: "done", text: "ok" };
    };
    const { store, base } = await startServer(stream);
    const out = await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "m", message: "ringkas @a.txt" }),
      })
    ).text();
    expect(out).toContain("event: message_end");
    expect(system).toContain("--- @a.txt ---\nisi file a");
    const conv = store.listConversations()[0]!;
    const user = store.getDisplayMessages(conv.id).find((m) => m.role === "user")!;
    expect(user.content).toBe("ringkas @a.txt");
  });
});
