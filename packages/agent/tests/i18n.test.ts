import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { catalogProblems, learn, localize, localizeBody, reqLang, _resetLearned } from "../src/i18n.js";
import { EN } from "../src/i18n_en.js";
import { checkShellCommand } from "../src/access.js";
import { normalizeWhen } from "../src/scheduler.js";
import { addMemory, MemoryError, setMemoryStore } from "../src/memory.js";
import { resolveShell } from "../src/shells.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import { runShell } from "../src/shell.js";
import { readFileTool } from "../src/fs_tools.js";
import { runMemoryTool } from "../src/memory.js";
import { formatSearch } from "../src/web_search.js";

const errorOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a throw");
};

describe("server message catalog", () => {
  it("keeps placeholders in sync and has no empty entries", () => {
    expect(catalogProblems()).toEqual([]);
    expect(Object.keys(EN).length).toBeGreaterThan(150);
  });

  it("leaves Indonesian and unknown text untouched", () => {
    expect(localize("Plugin tidak ditemukan", "id")).toBe("Plugin tidak ditemukan");
    expect(localize("ECONNREFUSED 127.0.0.1:3001", "en")).toBe("ECONNREFUSED 127.0.0.1:3001");
    expect(localize("", "en")).toBe("");
  });

  it("translates exact messages and templates, including nested reasons", () => {
    expect(localize("Plugin tidak ditemukan", "en")).toBe("Plugin not found");
    expect(localize("Ingatan ab12cd tidak ada.", "en")).toBe("Memory ab12cd does not exist.");
    expect(localize("Tidak bisa terhubung: Timeout (12 detik) — endpoint tidak menjawab.", "en")).toBe(
      "Could not connect: Timeout (12 seconds) — the endpoint did not answer."
    );
    expect(localize("npm install gagal:\nERR! 404 not found", "en")).toBe("npm install failed:\nERR! 404 not found");
  });

  it("translates multi-line text line by line", () => {
    expect(localize("Custom tanpa path — memakai Auto\nbash 5.2", "en")).toBe("Custom without a path — using Auto\nbash 5.2");
  });

  it("translates real access-policy reasons inside the shell approval prompt", () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), "raffia-i18n-"));
    const r = checkShellCommand("echo hi > /etc/raffia-test.txt", "workspace-write", ws, { platform: "linux" });
    expect(r.ok).toBe(false);
    const reason = (r as { reason: string }).reason;
    const en = localize(reason, "en");
    expect(en).not.toBe(reason);
    expect(en).toMatch(/outside the workspace/);

    const prompt = `Mode Workspace: ${reason}. Izinkan sekali untuk perintah ini?\necho hi > /etc/raffia-test.txt`;
    const enPrompt = localize(prompt, "en");
    expect(enPrompt.startsWith("Workspace mode: ")).toBe(true);
    expect(enPrompt).toContain("Allow it once for this command?\necho hi > /etc/raffia-test.txt");
    expect(enPrompt).not.toMatch(/Izinkan|menulis/);

    const ro = checkShellCommand("touch notes.txt", "read-only", ws, { platform: "linux" });
    expect(ro.ok).toBe(false);
    expect(localize((ro as { reason: string }).reason, "en")).toMatch(/may change files/);
  });

  it("translates errors thrown by real modules", () => {
    expect(localize(errorOf(() => normalizeWhen({ kind: "daily", time: "jam tujuh" })), "en")).toBe(
      "The time must look like HH:MM, e.g. 07:00."
    );
    const store = createRaffiaDb(":memory:");
    setMemoryStore(store);
    try {
      const msg = errorOf(() => addMemory("   "));
      expect(localize(msg, "en")).toBe("The memory text is empty.");
      expect(localize(errorOf(() => addMemory("api key = sk-abcdefghijklmnopqrstuvwx")), "en")).toMatch(/^Not saved:/);
    } finally {
      setMemoryStore(null);
      store.close();
    }
    expect(new MemoryError("x")).toBeInstanceOf(Error);

    const sh = resolveShell({ shell: "custom", shellPath: "" });
    expect(localize(sh.fallback ?? "", "en")).toBe("Custom without a path — using Auto");
  });

  it("only touches message fields in JSON bodies", () => {
    const body = {
      error: "Skill tidak ditemukan",
      name: "Skill tidak ditemukan",
      providers: [{ provider: "brave", cooldown: { reason: "API key Brave ditolak." } }],
      warnings: ["SKILL.md terlalu besar."],
    };
    expect(localizeBody(body, "en")).toEqual({
      error: "Skill not found",
      name: "Skill tidak ditemukan",
      providers: [{ provider: "brave", cooldown: { reason: "The Brave API key was rejected." } }],
      warnings: ["SKILL.md is too large."],
    });
    expect(localizeBody(body, "id")).toBe(body);
  });

  it("learns plugin-provided id/en pairs at runtime", () => {
    learn("Hapus berkas penting?", "Delete an important file?");
    expect(localize("Hapus berkas penting?", "en")).toBe("Delete an important file?");
    _resetLearned();
    expect(localize("Hapus berkas penting?", "en")).toBe("Hapus berkas penting?");
  });

  it("reads the language from Accept-Language", () => {
    expect(reqLang({ headers: { "accept-language": "en" } })).toBe("en");
    expect(reqLang({ headers: { "accept-language": "en-GB,en;q=0.9" } })).toBe("en");
    expect(reqLang({ headers: { "accept-language": "id-ID" } })).toBe("id");
    expect(reqLang({ headers: { "accept-language": "*" } })).toBe("id");
    expect(reqLang({ headers: {} })).toBe("id");
  });
});

describe("HTTP responses follow Accept-Language", () => {
  let store: RaffiaStore;
  beforeEach(() => {
    store = createRaffiaDb(":memory:");
  });
  afterEach(() => store.close());

  it("localizes API errors for English clients and keeps Indonesian by default", async () => {
    const prevToken = process.env.RAFFIA_AUTH_TOKEN;
    process.env.RAFFIA_AUTH_TOKEN = "tok";
    const app = createServer({ store, plugins: null });
    const server = app.listen(0);
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const en = await fetch(`${base}/api/config`, { headers: { "Accept-Language": "en" } });
      expect(en.status).toBe(401);
      expect((await en.json()).error).toMatch(/^The access token is invalid or empty/);

      const id = await fetch(`${base}/api/config`, { headers: { "Accept-Language": "id" } });
      expect((await id.json()).error).toMatch(/^Token akses tidak valid/);

      const plugins = await fetch(`${base}/api/plugins`, { headers: { "Accept-Language": "en", Authorization: "Bearer tok" } });
      expect(plugins.status).toBe(503);
      expect((await plugins.json()).error).toBe("The plugin system is turned off on the server (RAFFIA_DISABLE_PLUGINS).");

      const post = (p: string, lang: string) =>
        fetch(`${base}${p}`, { method: "POST", headers: { "Accept-Language": lang, Authorization: "Bearer tok", "Content-Type": "application/json" }, body: "{}" });
      expect((await (await post("/api/folders", "en")).json()).name).toBe("New folder");
      expect((await (await post("/api/folders", "id")).json()).name).toBe("Folder baru");
      expect((await (await post("/api/conversations", "en")).json()).title).toBe("New conversation");
    } finally {
      server.close();
      if (prevToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
      else process.env.RAFFIA_AUTH_TOKEN = prevToken;
    }
  });
});

describe("tool results follow the chat language", () => {
  it("writes Raffia's own tool messages in English for English chats", async () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), "raffia-i18n-tools-"));
    expect((await runShell("   ", { mode: "workspace-write", workspaceDir: ws, lang: "en" })).output).toBe("Empty shell command.");
    expect((await runShell("   ", { mode: "workspace-write", workspaceDir: ws })).output).toBe("Perintah shell kosong.");
    expect((await readFileTool("nope.txt", { mode: "workspace-write", workspaceDir: ws, lang: "en" })).output).toBe("File not found: nope.txt");
    const outside = await readFileTool("../x", { mode: "workspace-write", workspaceDir: ws, lang: "en" });
    expect(outside.output).toBe("Error: Path outside the workspace refused: ../x");

    // Read-only refusal without an approval UI: Raffia's text and the policy reason are both English.
    const ro = await runShell("echo hi > out.txt", { mode: "read-only", workspaceDir: ws, lang: "en" });
    expect(ro.output).toMatch(/^Command refused by Read-only mode: /);
    expect(ro.output).not.toMatch(/ditolak|menulis|Minta pengguna/);
  });

  it("formats memory and search results in English", () => {
    setMemoryStore(null);
    expect(runMemoryTool({ action: "bogus" }, "en").output).toBe("Unknown action: bogus. Use add, update, delete or list.");
    expect(runMemoryTool({ action: "add", text: "" }, "en").output).toBe("The memory text is empty.");
    const r = {
      query: "q",
      provider: "duckduckgo" as const,
      results: [],
      tried: [{ provider: "brave" as const, error: "tidak bisa terhubung", ms: 1 }, { provider: "duckduckgo" as const, ms: 1 }],
    };
    expect(formatSearch(r as never, "en")).toBe("No results for \"q\" (DuckDuckGo (after Brave Search failed)).");
    expect(formatSearch(r as never)).toContain("setelah Brave Search gagal");
  });
});
