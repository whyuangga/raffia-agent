import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginPanelInfo, ScheduleInboxItem, SshJobInfo, SshTarget, SshTestResult } from "@raffia/shared";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { hasNoFindings, ScheduleInbox, stripNoFindingsMarker } from "../src/schedule_inbox.js";
import {
  buildSshArgs,
  checkSshJob,
  setSshRunnerForTests,
  setSshStore,
  startSshDetachedJob,
  validateSshInput,
} from "../src/ssh_remote.js";
import { discoverExternalConfigs } from "../src/external_discovery.js";
import { declarativePanelsFromPackageJson, pluginPanels } from "../src/plugin_panels.js";
import { PluginManager } from "../src/plugins.js";
import { SkillManager, runSkillTool, setSkills } from "../src/skills.js";
import { loadProjectInstructions } from "../src/instructions.js";

describe("Batch #57 backend features (#5, #9, #16, #17, #21, #22)", () => {
  let ws = "";
  let userRoot = "";
  const disposers: (() => void)[] = [];
  const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

  beforeEach(() => {
    resetSettings();
    ws = mkdtempSync(path.join(os.tmpdir(), "raffia-b57-ws-"));
    userRoot = mkdtempSync(path.join(os.tmpdir(), "raffia-b57-home-"));
    process.env.RAFFIA_WORKSPACE = ws;
    delete process.env.RAFFIA_AUTH_TOKEN;
    pluginPanels.clear();
  });

  afterEach(async () => {
    setSshRunnerForTests(null);
    setSshStore(null);
    setSkills(null);
    pluginPanels.clear();
    while (disposers.length) disposers.pop()!();
    resetSettings();
    rmSync(ws, { recursive: true, force: true });
    rmSync(userRoot, { recursive: true, force: true });
    if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
    else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
    if (savedEnv.token === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
    else process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
  });

  async function startApp(streamFn: StreamChatFn, opts?: { plugins?: PluginManager | null }) {
    const store = createRaffiaDb(":memory:");
    const skills = new SkillManager({ dir: path.join(userRoot, "skills") });
    const server: Server = createServer({
      store,
      streamFn,
      skills,
      plugins: opts?.plugins ?? null,
      mcp: null,
      scheduler: null,
    }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    disposers.push(() => {
      server.close();
      store.close();
    });
    return { store, base, skills };
  }

  // ---------- #5 Scheduled task result inbox ----------
  it("#5 auto-archives no-finding runs and handles accept / revise / discard in ScheduleInbox & HTTP", async () => {
    expect(hasNoFindings("[TIDAK_ADA_TEMUAN] Semua tes hijau.", 0, false)).toBe(true);
    expect(hasNoFindings("[NO_FINDINGS] Clean check.", 0, false)).toBe(true);
    expect(hasNoFindings("Tidak ada masalah baru hari ini.", 0, false)).toBe(true);
    expect(hasNoFindings("Ditemukan 2 kerentanan di package-lock.json yang perlu diperbarui.", 0, false)).toBe(false);
    expect(hasNoFindings("[NO_FINDINGS]", 2, false)).toBe(false);
    expect(stripNoFindingsMarker("[TIDAK_ADA_TEMUAN] Aman.")).toBe("Aman.");

    const noopStream: StreamChatFn = async function* () {
      yield { type: "done", text: "Sudah direvisi." };
    };
    const { store } = await startApp(noopStream);

    const convClean = store.createConversation(null, "Jadwal bersih");
    const convIssue = store.createConversation(null, "Jadwal temuan");
    const convDiscard = store.createConversation(null, "Jadwal buang");

    const seed = new ScheduleInbox(store);
    const cleanItem = seed.record({
      taskId: "t1",
      taskName: "Cek log harian",
      conversationId: convClean.id,
      replyText: "[TIDAK_ADA_TEMUAN] Semua layanan sehat.",
      changedFilesCount: 0,
    });
    expect(cleanItem.status).toBe("archived");
    expect(cleanItem.autoArchived).toBe(true);

    const issueItem = seed.record({
      taskId: "t2",
      taskName: "Audit keamanan",
      conversationId: convIssue.id,
      replyText: "Ditemukan 3 paket kedaluwarsa dengan CVE tinggi pada modul pembayaran.",
      changedFilesCount: 1,
    });
    expect(issueItem.status).toBe("pending");

    const discardItem = seed.record({
      taskId: "t3",
      taskName: "Rapikan draft",
      conversationId: convDiscard.id,
      replyText: "Mengusulkan perubahan README yang belum diperlukan.",
      changedFilesCount: 1,
    });
    expect(discardItem.status).toBe("pending");

    const server2 = createServer({ store, streamFn: noopStream, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server2.once("listening", r));
    const addr2 = server2.address();
    const base2 = `http://127.0.0.1:${typeof addr2 === "object" && addr2 ? addr2.port : 0}`;
    disposers.push(() => server2.close());

    const listRes = await fetch(`${base2}/api/schedules/inbox`);
    expect(listRes.status).toBe(200);
    const items = (await listRes.json()) as ScheduleInboxItem[];
    expect(items).toHaveLength(3);

    const acceptRes = await fetch(`${base2}/api/schedules/inbox/${issueItem.id}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "accept" }),
    });
    expect(acceptRes.status).toBe(200);
    expect(((await acceptRes.json()) as ScheduleInboxItem).status).toBe("accepted");

    const discardRes = await fetch(`${base2}/api/schedules/inbox/${discardItem.id}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "discard" }),
    });
    expect(discardRes.status).toBe(200);
    expect(((await discardRes.json()) as ScheduleInboxItem).status).toBe("discarded");
    expect(store.getConversation(convDiscard.id)).toBeUndefined();
  });

  // ---------- #9 Remote SSH server targets & detached background jobs ----------
  it("#9 manages SSH targets, builds safe SSH args, tests connection, and tracks detached remote jobs", async () => {
    const validated = validateSshInput({
      name: "VPS Produksi",
      host: "203.0.113.10",
      user: "ubuntu",
      port: 2222,
      remoteCwd: "~/projects/app",
      isDefault: true,
    });
    expect(validated.port).toBe(2222);
    expect(() => validateSshInput({ name: "Bad", host: "-oProxyCommand=evil", user: "root" })).toThrow();

    const args = buildSshArgs({ id: "s1", ...validated }, "npm test");
    expect(args).toContain("BatchMode=yes");
    expect(args).toContain("-p");
    expect(args).toContain("2222");
    expect(args).toContain("ubuntu@203.0.113.10");

    let jobAlive = true;
    setSshRunnerForTests(async (_sshArgs) => {
      const cmd = _sshArgs[_sshArgs.length - 1] ?? "";
      if (cmd.includes("uname -sr")) {
        return { code: 0, stdout: "Linux 6.8.0-vps-prod\n/srv/app\n", stderr: "" };
      }
      if (cmd.includes("nohup")) {
        return { code: 0, stdout: "42424\n", stderr: "" };
      }
      if (cmd.includes("__STATE__")) {
        return {
          code: 0,
          stdout: jobAlive
            ? "__STATE__:RUNNING:\nBuilding modules (45%)...\n"
            : "__STATE__:DONE:0\nBuild complete in 18.2s!\n",
          stderr: "",
        };
      }
      return { code: 0, stdout: "ok\n", stderr: "" };
    });

    const noopStream: StreamChatFn = async function* () {
      yield { type: "done", text: "" };
    };
    const { store, base } = await startApp(noopStream);

    const createRes = await fetch(`${base}/api/ssh/targets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "VPS Kantor",
        host: "10.10.0.5",
        user: "dev",
        port: 22,
        remoteCwd: "/srv/app",
        isDefault: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as SshTarget;
    expect(created.isDefault).toBe(true);

    const testRes = await fetch(`${base}/api/ssh/targets/${created.id}/test`, { method: "POST" });
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as SshTestResult;
    expect(testBody.ok).toBe(true);
    expect(testBody.remoteOs).toContain("vps-prod");

    const job = await startSshDetachedJob(store, created, "npm run build:prod");
    expect(job.running).toBe(true);
    expect(job.pid).toBe(42424);

    const runningCheck = await checkSshJob(store, job.id);
    expect(runningCheck.running).toBe(true);
    expect(runningCheck.outputTail).toContain("Building modules");

    jobAlive = false;
    const finishedRes = await fetch(`${base}/api/ssh/jobs/${job.id}`);
    expect(finishedRes.status).toBe(200);
    const finished = (await finishedRes.json()) as SshJobInfo;
    expect(finished.running).toBe(false);
    expect(finished.exitCode).toBe(0);
    expect(finished.outputTail).toContain("Build complete");
  });

  // ---------- #16 Proactive skill proposal & self-improving skill ----------
  it("#16 ALWAYS asks approval on proactive save_skill & improve_skill even in danger-full-access", async () => {
    const sm = new SkillManager({ dir: path.join(userRoot, "skills") });
    setSkills(sm);

    const prompts: string[] = [];
    // Even in danger-full-access, proactive: true MUST ask user confirmation!
    const declined = await runSkillTool(
      "save_skill",
      {
        name: "deploy-staging",
        description: "Langkah deploy ke staging dengan migrasi aman",
        body: "1. Jalankan migrasi\n2. Build artefak\n3. Restart service",
        proactive: true,
      },
      {
        mode: "danger-full-access",
        workspaceDir: ws,
        lang: "id",
        confirm: async (_tool, _args, reason) => {
          prompts.push(reason);
          return false;
        },
      }
    );
    expect(prompts).toHaveLength(1);
    expect(declined.output).toContain("menolak");
    expect((await sm.list()).some((s) => s.id === "user/deploy-staging")).toBe(false);

    // User approves proactive skill offer -> skill IS saved
    const approved = await runSkillTool(
      "save_skill",
      {
        name: "deploy-staging",
        description: "Langkah deploy ke staging dengan migrasi aman",
        body: "1. Jalankan migrasi\n2. Build artefak\n3. Restart service",
        proactive: true,
      },
      {
        mode: "danger-full-access",
        workspaceDir: ws,
        lang: "en",
        confirm: async () => true,
      }
    );
    expect(approved.output).toContain("saved");
    expect((await sm.list()).some((s) => s.id === "user/deploy-staging")).toBe(true);

    // Self-improving existing skill also ALWAYS asks confirmation
    let askedImprove = false;
    const improved = await runSkillTool(
      "improve_skill",
      {
        name: "user/deploy-staging",
        summary: "Added health-check verification step",
        body: "1. Run migrations\n2. Build artifacts\n3. Restart service\n4. Verify /health",
      },
      {
        mode: "danger-full-access",
        workspaceDir: ws,
        lang: "en",
        confirm: async () => {
          askedImprove = true;
          return true;
        },
      }
    );
    expect(askedImprove).toBe(true);
    expect(improved.output).toContain("updated");
  });

  // ---------- #17 External Claude Code & Cursor discovery + import ----------
  it("#17 discovers Claude Code / Cursor skills, .mdc rules, and MCP configs, and imports skills into Raffia", async () => {
    mkdirSync(path.join(ws, ".claude", "skills", "audit-api"), { recursive: true });
    writeFileSync(
      path.join(ws, ".claude", "skills", "audit-api", "SKILL.md"),
      `---\nname: Audit API\ndescription: Check REST endpoints and status codes\n---\nVerify every route validates input.\n`,
      "utf8"
    );

    mkdirSync(path.join(ws, ".cursor", "rules"), { recursive: true });
    writeFileSync(
      path.join(ws, ".cursor", "rules", "frontend-style.mdc"),
      `---\ndescription: Keep React components pure and accessible\nalwaysApply: true\n---\nAlways add aria-label to icon-only buttons.\n`,
      "utf8"
    );

    writeFileSync(
      path.join(ws, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "postgres-dev": {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
          },
        },
      }),
      "utf8"
    );

    const loadedInstr = loadProjectInstructions(ws);
    expect(loadedInstr.files).toContain(".cursor/rules (1)");
    expect(loadedInstr.prompt).toContain("frontend-style.mdc");

    const discovered = discoverExternalConfigs({ workspaceDir: ws, homeDir: userRoot });
    expect(discovered.skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(["audit-api", "frontend-style"])
    );
    expect(discovered.mcpServers.map((m) => m.name)).toContain("postgres-dev");

    const noopStream: StreamChatFn = async function* () {
      yield { type: "done", text: "" };
    };
    const { base, skills } = await startApp(noopStream);
    const discRes = await fetch(`${base}/api/discovery/external`);
    expect(discRes.status).toBe(200);
    const discBody = (await discRes.json()) as ReturnType<typeof discoverExternalConfigs>;
    const targetSkill = discBody.skills.find((s) => s.name === "frontend-style");
    expect(targetSkill).toBeDefined();

    const impRes = await fetch(`${base}/api/discovery/import-skill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: targetSkill!.id }),
    });
    expect(impRes.status).toBe(200);
    expect((await skills.list()).some((s) => s.id.includes("frontend-style"))).toBe(true);
  });

  // ---------- #21 Video / screen-recording frame attachments ----------
  it("#21 forwards extracted video / screen-recording image frames to vision streamFn and persists attachments", async () => {
    let seenImagesCount = 0;
    const visionStream: StreamChatFn = async function* (messages) {
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      seenImagesCount = Array.isArray(lastUser?.content)
        ? lastUser.content.filter((p) => (p as { type?: string }).type === "image_url").length
        : 0;
      yield { type: "text", text: `Melihat ${seenImagesCount} frame rekaman layar.` };
      yield { type: "done", text: `Melihat ${seenImagesCount} frame rekaman layar.` };
    };
    const { store, base } = await startApp(visionStream);

    const tinyJpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const chatRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Apa bug tombol yang terlihat di rekaman layar ini?",
        model: "gpt-4o",
        accessMode: "ask",
        attachments: [
          {
            name: "screen-rec.mp4",
            content: "",
            kind: "video",
            durationSec: 12,
            images: [
              { mimeType: "image/jpeg", data: tinyJpegB64 },
              { mimeType: "image/jpeg", data: tinyJpegB64 },
              { mimeType: "image/jpeg", data: tinyJpegB64 },
            ],
          },
        ],
      }),
    });
    expect(chatRes.status).toBe(200);
    const sseText = await chatRes.text();
    expect(sseText).toContain("Melihat 3 frame rekaman layar.");
    expect(seenImagesCount).toBe(3);

    const convs = store.listConversations();
    expect(convs).toHaveLength(1);
    const msgs = store.getMessageRows(convs[0].id);
    expect(msgs[0].content).toContain("Video: screen-rec.mp4 (3 frames extracted, 12s)");
  });

  // ---------- #22 Custom plugin UI panels ----------
  it("#22 registers programmatic ctx.panels + declarative raffia.panels and serves render & action routes", async () => {
    const pluginStore = createRaffiaDb(":memory:");
    const pluginsRoot = path.join(userRoot, "plugins");
    const pkgName = "dsh-demo-metrics";
    const pkgDir = path.join(pluginsRoot, "node_modules", pkgName);
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, "panel.html"), "<h2>Declarative Panel Ready</h2>", "utf8");
    const rawPkg = {
      name: pkgName,
      version: "1.0.0",
      description: "Demo Metrics plugin",
      type: "module",
      exports: { ".": { import: "./index.js" } },
      raffia: {
        panels: [{ id: "static-doc", title: "Docs View", file: "panel.html" }],
      },
    };
    writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify(rawPkg), "utf8");
    writeFileSync(
      path.join(pkgDir, "index.js"),
      `export const name = "dsh-demo-metrics";
export const inject = ["panels"];
export function apply(ctx) {
  let counter = 1;
  ctx.panels.register({
    id: "live",
    title: "Metrics",
    render: () => ({
      html: "<div id='cnt'>Count: " + counter + "</div><button data-raffia-action='inc'>+1</button>",
    }),
    onAction: (action) => {
      if (action === "inc") counter += 1;
      return { counter };
    },
  });
}\n`,
      "utf8"
    );

    const decl = declarativePanelsFromPackageJson(pkgName, pkgDir, rawPkg);
    expect(decl).toHaveLength(1);

    const pm = new PluginManager({ store: pluginStore, dir: pluginsRoot, builtins: [] });
    pluginStore.upsertPluginRow({
      name: pkgName,
      version: "1.0.0",
      enabled: 1,
      config: "{}",
      installed_at: Date.now(),
      source: "npm",
      spec: null,
      ref: null,
    });

    const noopStream: StreamChatFn = async function* () {
      yield { type: "done", text: "" };
    };
    const { base } = await startApp(noopStream, { plugins: pm });
    disposers.push(() => {
      void pm.unload(pkgName);
      pluginStore.close();
    });

    const listRes = await fetch(`${base}/api/plugins/panels`);
    expect(listRes.status).toBe(200);
    const panels = (await listRes.json()) as PluginPanelInfo[];
    expect(panels.map((p) => p.id)).toEqual(
      expect.arrayContaining([`${pkgName}:live`, `${pkgName}:static-doc`])
    );

    const render1 = await fetch(`${base}/api/plugins/panels/${encodeURIComponent(`${pkgName}:live`)}/render`);
    expect(render1.status).toBe(200);
    expect(((await render1.json()) as { html: string }).html).toContain("Count: 1");

    const actRes = await fetch(`${base}/api/plugins/panels/${encodeURIComponent(`${pkgName}:live`)}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "inc", payload: {} }),
    });
    expect(actRes.status).toBe(200);

    const render2 = await fetch(`${base}/api/plugins/panels/${encodeURIComponent(`${pkgName}:live`)}/render`);
    expect(((await render2.json()) as { html: string }).html).toContain("Count: 2");
  });
});
