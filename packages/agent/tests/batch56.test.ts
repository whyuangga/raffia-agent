import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http, { type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { modelSupportsTools } from "@raffia/shared";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings, setSettingsForTests } from "../src/settings.js";
import { extractAgentChecks } from "../src/turn_checks.js";
import { discoverLocalServers } from "../src/local_models.js";

describe("Batch #56 backend features (#6, #7, #23, #25, #29, #30, #31)", () => {
  let ws = "";
  const disposers: (() => void)[] = [];
  const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

  beforeEach(() => {
    resetSettings();
    ws = mkdtempSync(path.join(os.tmpdir(), "raffia-b56-"));
    process.env.RAFFIA_WORKSPACE = ws;
    delete process.env.RAFFIA_AUTH_TOKEN;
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

  async function startApp(streamFn: StreamChatFn) {
    const store = createRaffiaDb(":memory:");
    const server: Server = createServer({ store, streamFn, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    disposers.push(() => {
      server.close();
      store.close();
    });
    return { store, base };
  }

  // ---------- #23 Built-in Code Editor ----------
  it("#23 reads workspace file with hash, saves edits, guards 409 conflicts, and blocks traversal", async () => {
    writeFileSync(path.join(ws, "hello.ts"), "export const x = 1;\n", "utf8");
    const noopStream: StreamChatFn = async function* () {
      yield { type: "done", text: "" };
    };
    const { base } = await startApp(noopStream);

    const r1 = await fetch(`${base}/api/workspace/file?path=hello.ts`);
    expect(r1.status).toBe(200);
    const body1 = (await r1.json()) as { content: string; hash: string };
    expect(body1.content).toBe("export const x = 1;\n");
    expect(body1.hash).toMatch(/^[a-f0-9]{64}$/);

    // Save matching expectedHash -> 200
    const save1 = await fetch(`${base}/api/workspace/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "hello.ts", content: "export const x = 2;\n", expectedHash: body1.hash }),
    });
    expect(save1.status).toBe(200);
    const saved1 = (await save1.json()) as { ok: boolean; hash: string };
    expect(saved1.ok).toBe(true);
    expect(readFileSync(path.join(ws, "hello.ts"), "utf8")).toBe("export const x = 2;\n");

    // Simulate AI modifying the file behind the editor -> stale expectedHash returns 409 conflict
    writeFileSync(path.join(ws, "hello.ts"), "export const x = 99; // AI edit\n", "utf8");
    const saveConflict = await fetch(`${base}/api/workspace/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "hello.ts", content: "export const x = 3;\n", expectedHash: saved1.hash }),
    });
    expect(saveConflict.status).toBe(409);
    const conflictBody = (await saveConflict.json()) as { ok: boolean; code: string; hash: string };
    expect(conflictBody.ok).toBe(false);
    expect(conflictBody.code).toBe("changed");
    expect(readFileSync(path.join(ws, "hello.ts"), "utf8")).toBe("export const x = 99; // AI edit\n");

    // Force overwrite succeeds
    const saveForce = await fetch(`${base}/api/workspace/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "hello.ts", content: "export const x = 3;\n", force: true }),
    });
    expect(saveForce.status).toBe(200);
    expect(readFileSync(path.join(ws, "hello.ts"), "utf8")).toBe("export const x = 3;\n");

    // Path traversal blocked
    const bad = await fetch(`${base}/api/workspace/file`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "../escape.ts", content: "nope" }),
    });
    expect(bad.status).toBe(400);
  });

  // ---------- #25 Easier Local Models ----------
  it("#25 discovers a local Ollama-compatible server and flags models without tool support", async () => {
    const fakeOllama = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/tags") {
        res.end(
          JSON.stringify({
            models: [{ name: "qwen2.5-coder:7b" }, { name: "nomic-embed-text:latest" }, { name: "gemma:2b" }],
          })
        );
        return;
      }
      if (req.url === "/api/show" && req.method === "POST") {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          const parsed = JSON.parse(raw || "{}") as { model?: string; name?: string };
          const m = parsed.model || parsed.name || "";
          const caps = m.startsWith("qwen2.5-coder") ? ["completion", "tools"] : ["completion"];
          res.end(JSON.stringify({ capabilities: caps }));
        });
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
    fakeOllama.listen(0, "127.0.0.1");
    await new Promise((r) => fakeOllama.once("listening", r));
    disposers.push(() => fakeOllama.close());
    const port = (fakeOllama.address() as { port: number }).port;

    const found = await discoverLocalServers({ host: `127.0.0.1:${port}` });
    expect(found.length).toBe(1);
    expect(found[0]!.models).toEqual(["qwen2.5-coder:7b", "nomic-embed-text:latest", "gemma:2b"]);
    expect(found[0]!.noTools).toContain("nomic-embed-text:latest");
    expect(found[0]!.noTools).toContain("gemma:2b");
    expect(found[0]!.noTools).not.toContain("qwen2.5-coder:7b");

    expect(modelSupportsTools("qwen2.5-coder:7b", found[0]!.noTools)).toBe(true);
    expect(modelSupportsTools("gemma:2b", found[0]!.noTools)).toBe(false);
    expect(["deepseek-r1:7b", "qwen3:8b", "bge-m3"].filter((m) => !modelSupportsTools(m))).toEqual(["deepseek-r1:7b", "bge-m3"]);
  });

  // ---------- #29 Check Result Card + Stale Tracking + #6 Auto Post-Edit Rules ----------
  it("#29 marks earlier checks stale when files are edited again, and #6 runs afterEditCommand automatically", async () => {
    const unitChecks = extractAgentChecks(
      [
        { role: "assistant", content: "", toolName: "shell", toolArgs: { command: "npm test" }, toolCallId: "c1" },
        { role: "tool", content: "", toolCallId: "c1", toolResult: "[exit 0]\nPASS all" },
        { role: "assistant", content: "", toolName: "write_file", toolArgs: { path: "a.ts", content: "1" }, toolCallId: "c2" },
        { role: "tool", content: "", toolCallId: "c2", toolResult: "wrote a.ts", diffs: [{ path: "a.ts", kind: "add", added: 1, removed: 0, hunks: [] }] },
      ],
      "id"
    );
    expect(unitChecks).toHaveLength(1);
    expect(unitChecks[0]).toMatchObject({ command: "npm test", status: "passed", stale: true, origin: "agent" });

    // End-to-end #6 + #29 over POST /api/chat
    let step = 0;
    const streamFn: StreamChatFn = async function* () {
      if (step++ === 0) {
        yield { type: "tool_call", name: "write_file", args: { path: "src.txt", content: "hello\n" } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Sudah diubah." };
        yield { type: "done", text: "Sudah diubah." };
      }
    };
    const { store, base } = await startApp(streamFn);
    setSettingsForTests({
      agent: {
        afterEditCommand: `node -e "require('fs').writeFileSync('after-edit.txt', 'ok')"`,
      },
    });
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "buat src.txt", model: "m", workspaceDir: ws, accessMode: "danger-full-access" }),
    });
    const sse = await res.text();
    expect(sse).toContain(`"type":"checks"`);
    expect(existsSync(path.join(ws, "after-edit.txt"))).toBe(true);

    const convId = store.listConversations(null)[0]!.id;
    const msgs = store.getDisplayMessages(convId);
    const reply = msgs.find((m) => m.role === "assistant")!;
    expect(reply.checks?.items.some((i) => i.origin === "auto" && i.status === "passed")).toBe(true);
  });

  // ---------- #7 AI Self-Review (/periksa) ----------
  it("#7 runs a read-only AI review pass with uncommitted git diff injected", async () => {
    execFileSync("git", ["init"], { cwd: ws });
    execFileSync("git", ["config", "user.email", "test@raffia.local"], { cwd: ws });
    execFileSync("git", ["config", "user.name", "Raffia Test"], { cwd: ws });
    writeFileSync(path.join(ws, "calc.ts"), "export const add = (a: number, b: number) => a + b;\n", "utf8");
    execFileSync("git", ["add", "calc.ts"], { cwd: ws });
    execFileSync("git", ["commit", "-m", "init"], { cwd: ws });
    // Introduce a bug in uncommitted working tree
    writeFileSync(path.join(ws, "calc.ts"), "export const add = (a: number, b: number) => a - b;\n", "utf8");

    let offeredTools: string[] = [];
    let seenPrompt = "";
    const streamFn: StreamChatFn = async function* (messages, tools) {
      offeredTools = tools.map((t) => t.function.name);
      seenPrompt = messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
      yield { type: "text", text: "calc.ts:1 — operator minus seharusnya plus." };
      yield { type: "done", text: "calc.ts:1 — operator minus seharusnya plus." };
    };
    const { base } = await startApp(streamFn);
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "🔍 Periksa perubahan",
        model: "reviewer-m",
        workspaceDir: ws,
        accessMode: "danger-full-access",
        codeReview: true,
      }),
    });
    const sse = await res.text();
    expect(sse).toContain("operator minus");
    expect(seenPrompt).toContain("a - b");
    expect(offeredTools).toContain("read_file");
    expect(offeredTools).not.toContain("write_file");
    expect(offeredTools).not.toContain("edit_file");
    expect(offeredTools).not.toContain("shell");
  });

  // ---------- #30 Retry Reply With Another Model ----------
  it("#30 retries a turn with another model while preserving @mentions, consecutive retries, and altReplies", async () => {
    writeFileSync(path.join(ws, "catatan.md"), "ISI_PENTING_CATATAN\n", "utf8");
    const seenPrompts: string[] = [];
    const streamFn: StreamChatFn = async function* (messages, _tools, model) {
      seenPrompts.push(messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n"));
      const text = model === "model-kosong" ? "" : `Jawaban dari ${model}`;
      if (text) yield { type: "text", text };
      yield { type: "done", text };
    };
    const { store, base } = await startApp(streamFn);

    await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Jelaskan @catatan.md ini", model: "model-pertama", workspaceDir: ws }),
      })
    ).text();

    const convId = store.listConversations(null)[0]!.id;
    const firstTurnId = store.getDisplayMessages(convId).find((m) => m.role === "user")!.turnId!;

    const retryRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "retry",
        model: "model-kedua",
        conversationId: convId,
        retryTurn: { turnId: firstTurnId },
      }),
    });
    const retrySse = await retryRes.text();
    expect(retrySse).toContain(`"type":"reply_meta"`);
    expect(retrySse).toContain(`"replyModel":"model-kedua"`);
    // @file mention context from the original user prompt must still be resolved on retry
    expect(seenPrompts[1]).toContain("ISI_PENTING_CATATAN");

    // Extract fresh turnId from SSE `turn` event and perform a second consecutive retry after an empty reply
    const turnMatch = /"type":"turn","turnId":(\d+)/.exec(retrySse);
    expect(turnMatch).toBeTruthy();
    const secondTurnId = Number(turnMatch![1]);
    expect(secondTurnId).not.toBe(firstTurnId);

    const retryEmpty = await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "retry",
          model: "model-kosong",
          conversationId: convId,
          retryTurn: { turnId: secondTurnId },
        }),
      })
    ).text();
    const thirdTurnId = Number(/"type":"turn","turnId":(\d+)/.exec(retryEmpty)![1]);

    await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "retry",
          model: "model-ketiga",
          conversationId: convId,
          retryTurn: { turnId: thirdTurnId },
        }),
      })
    ).text();

    const msgs = store.getDisplayMessages(convId);
    expect(msgs.filter((m) => m.role === "user")).toHaveLength(1);
    const asst = msgs.find((m) => m.role === "assistant")!;
    expect(asst.content).toBe("Jawaban dari model-ketiga");
    expect(asst.replyModel).toBe("model-ketiga");
    // Empty intermediate reply ("model-kosong") is not archived as a blank version
    expect(asst.altReplies).toHaveLength(2);
    expect(asst.altReplies!.map((a) => a.model)).toEqual(["model-pertama", "model-kedua"]);
  });

  // ---------- #31 Separate Plan vs Execution Models ----------
  it("#31 uses agent.planModel in Plan mode and the chat model when executing", async () => {
    const usedModels: string[] = [];
    let planProposed = false;
    const streamFn: StreamChatFn = async function* (_messages, tools, model) {
      usedModels.push(model);
      if (tools.some((t) => t.function.name === "propose_plan") && !planProposed) {
        planProposed = true;
        yield { type: "tool_call", name: "propose_plan", args: { summary: "Rencana fitur A", tasks: ["Langkah 1"] } };
        yield { type: "done", text: "" };
        return;
      }
      const ans = `oleh ${model}`;
      yield { type: "text", text: ans };
      yield { type: "done", text: ans };
    };
    const { store, base } = await startApp(streamFn);
    const putSettings = await fetch(`${base}/api/settings/builtin`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: { planModel: "planner-pintar" } }),
    });
    expect(putSettings.status).toBe(200);

    // 1. Plan mode -> uses "planner-pintar" on every step
    await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Susun rencana fitur A", model: "pekerja-cepat", workspaceDir: ws, plan: true }),
      })
    ).text();
    const convId = store.listConversations(null)[0]!.id;

    // 2. Execution mode -> uses "pekerja-cepat"
    await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Jalankan rencana",
          model: "pekerja-cepat",
          conversationId: convId,
          planTasks: ["Langkah 1"],
        }),
      })
    ).text();

    expect(usedModels.slice(0, 2)).toEqual(["planner-pintar", "planner-pintar"]);
    expect(usedModels.slice(2)).toEqual(["pekerja-cepat", "pekerja-cepat"]);
  });
});
