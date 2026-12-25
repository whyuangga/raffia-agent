import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { existsSync, statSync } from "node:fs";
import { mkdir as mkdirAsync, readFile as readFileAsync, stat as statAsync, writeFile as writeFileAsync } from "node:fs/promises";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  DesktopBusy,
  CheckCommandInfo,
  CheckResult,
  CompactResponse,
  BtwEvent,
  BtwRequest,
  ConversationUsage,
  AskAnswer,
  AskQuestion,
  AskResponse,
  ChatEvent,
  ChatRequest,
  ConfirmRemember,
  FileDiff,
  HealthStatus,
  ProviderInput,
  BuiltinSettingsPatch,
  ProviderTestRequest,
  PublicConfig,
  TurnCheckItem,
  WebSearchProvider,
  WorkspaceWriteRequest,
  AltReply,
} from "@raffia/shared";
import { MAX_PENDING_MESSAGES, isThinkingLevel } from "@raffia/shared";
import { config } from "./config.js";
import { checksField, getStore, isTurnStart, limitMeta, type RaffiaStore } from "./db.js";
import { cacheControlFor, compressedAssets } from "./static_assets.js";
import { runAgent, type StepRecord } from "./agent.js";
import { sanitizeTasks } from "./plan.js";
import { findWorkspaceFiles, resolveMentions } from "./mentions.js";
import { lightDiff } from "./edit_tools.js";
import { ASK_TIMEOUT_MS, normalizeAnswers } from "./ask.js";
import { checkpointTurns, MAX_CHECKPOINT_BYTES, previewRestore, recordCheckpoint, restoreFrom, restoreUndoInfo, undoRestore } from "./checkpoints.js";
import { localize, localizeBody, pick, reqLang } from "./i18n.js";
import { checkShellCommand, normalizeAccessMode } from "./access.js";
import { clearShellCache, resolveShell as resolveUserShell, shellsInfo, testShell } from "./shells.js";
import { turnFileChanges } from "./turn_changes.js";
import { getChangedFiles, getWorkspaceChanges, listWorkspaceDir, mimeOf, readWorkspaceFile, resultFiles, servableFile, snapshotFiles, writeWorkspaceFile, type FileStamp } from "./workspace.js";
import { discoverLocalServers } from "./local_models.js";
import { buildTurnChecks, extractAgentChecks, markChecksStale, runAfterEditHook } from "./turn_checks.js";
import { prepareCodeReview } from "./code_review.js";
import type { LlmEndpoint, StreamChatFn } from "./llm.js";
import {
  ProviderInputError,
  createProvider,
  deleteProvider,
  listProviders,
  recordProviderStatus,
  resolveProvider,
  testProviderEndpoint,
  updateProvider,
  ENV_PROVIDER_ID,
  endpointOf,
  providerKeyById,
} from "./providers.js";
import { PluginError, PluginManager } from "./plugins.js";
import { getSecrets, getSettings, loadSettings, normalizeShell, publicSettings, updateSettings, WEB_SEARCH_PROVIDERS } from "./settings.js";
import { endPcControl, pcStatus, stopPcControl } from "./pc_control.js";
import { clearCooldowns, refreshQuotas, searchStatus, setSearchStatusStore, webSearch } from "./web_search.js";
import { getSkills, setSkills, SkillError, type SkillManager } from "./skills.js";
import { addMemory, clearMemories, deleteMemory, MemoryError, memoryState, setMemoryConfig, setMemoryStore, updateMemory } from "./memory.js";
import { getScheduler, ScheduleError, Scheduler, setScheduler, type ScheduleRunner } from "./scheduler.js";
import { MAX_AUDIO_BYTES, transcribe, TranscribeError } from "./transcribe.js";
import { checkForUpdate, currentVersion, desktopFeed, desktopKeyMatches, setUpdateConfig, setUpdateStore, updateInfo } from "./update.js";
import { availableToolNames, getToolSchemas } from "./tools.js";
import { resetConfigUndo, setConfigToolStore } from "./config_tools.js";
import { ScheduleInbox } from "./schedule_inbox.js";
import {
  checkSshJob,
  deleteSshJob,
  deleteSshTarget,
  getDefaultSshTarget,
  getSshTarget,
  listStoredSshJobs,
  listSshTargets,
  saveSshTarget,
  setSshStore,
  testSshTarget,
} from "./ssh_remote.js";
import { discoverExternalConfigs, importDiscoveredMcp, importDiscoveredSkill } from "./external_discovery.js";
import { pluginPanels } from "./plugin_panels.js";
import { resetKeyPool } from "./key_pool.js";
import { searchAllChats, setChatSearchStore } from "./chat_search.js";
import { createWorktree, mergeWorktree, removeWorktree, worktreeStatus, WorktreeError } from "./worktree.js";
import { afterCheck, checkGoal, goalPrompt, goalTokensUsed, nextRoundPrompt, pauseReason, resumeGoal, resumePrompt, startGoal, type GoalCheckInput } from "./goal.js";
import { contextWindowInfo, learnFromError, setContextWindowStore } from "./context_windows.js";
import { compactConversation, contextWindow, pinnedPrompt, shouldCompact, tokensOf, type CompactOptions } from "./compact.js";
import { askBtw } from "./btw.js";
import { setChatPluginManager } from "./plugin_tools.js";
import { McpError, McpManager, oauthResultPage, setMcp } from "./mcp.js";
import { commitAll, createPr, getReview, pushBranch, revertChange } from "./review.js";
import { loadPty, setTerminals, TerminalManager } from "./terminals.js";
import { BackupError, BackupManager, cleanUi, getBackups, inspectBackup, setBackups } from "./backup.js";
import { catalogEntry, MCP_CATALOG, searchRegistry } from "./mcp_catalog.js";
import { networkInfo } from "./network.js";
import { CHECK_COMMAND_MAX, getCheckCommand, guessCheckCommand, resolveCheckCommand, runCheck, setCheckCommand } from "./check.js";
import type { ChatSearchResponse, ContextWindowInfo, Conversation, GoalContinueResponse, GoalState, WorktreeResponse, McpServerInfo, McpTemplate, SharedFileWarning, UiLang } from "@raffia/shared";
import { KANVAS_DIR } from "@raffia/shared";
import { buildSite, kanvasBuildNote, normalizeSite, sanitizeBuild, SiteError, siteErrorText } from "./kanvas_build.js";
import { designWritable, isBoardPath, KANVAS_PREFIX, KANVAS_SHIM, libsFor, listKanvasProjects, rewriteHtmlVh, rewriteVh, sanitizeDesign } from "./kanvas.js";
import { ensureKanvasLibs, type KanvasLib } from "./kanvas_lib.js";
import { BoardEditError, BoardUndo, applyBoardEdit, sanitizeBoardEdit, tagBoardIds } from "./kanvas_edit.js";
import { KANVAS_EDITOR } from "./kanvas_editor.js";
import { FrameError, assetName, createFrame } from "./kanvas_parts.js";
import { localStylesheets, parseColor, recolorCss } from "./kanvas_motion.js";
import { DEVICE_SIZE, isDevice, NoBrowserError, shootBoard } from "./kanvas_shot.js";
import { isRecordFormat, isRecordSize, RecordError, RecordJobs } from "./kanvas_record.js";
import { addMoodboard, applyProjectStyle, captureWebsiteReference, NotesError, readNotes, readProjectStyle, saveMoodImage, writeNotes } from "./kanvas_notes.js";
import { DevError, DevServers, devDir, findDevProjects, inspectDevProject } from "./kanvas_dev.js";
import { DevEditError, applyDevEditDetailed, inspectDevElement, type DevEditOp } from "./kanvas_dev_edit.js";
import { codeText, ExportError, exportBoard, exportName, isDeviceFrame, isExportFormat, sectionCode, type ExportOptions } from "./kanvas_export.js";
import { makeZip, uniqueNames, type ZipEntry } from "./zip.js";
import { crossSiteReason } from "./origin_guard.js";
import { SharedEdits } from "./shared_edits.js";
import { buildUsageReport, rangeDays, USAGE_RANGES } from "./usage_report.js";

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export interface ServerDeps {
  store?: RaffiaStore;
  streamFn?: StreamChatFn;
  /** Pass null to disable plugins (tests); omitted = default manager when enabled in config */
  plugins?: PluginManager | null;
  /** Agent Skills manager (tests); omitted = <config.skillsDir> */
  skills?: SkillManager;
  fetchImpl?: typeof fetch;
  /** Pass null to disable scheduled tasks (tests); omitted = started with the server */
  scheduler?: Scheduler | null;
  /** Pass null to turn MCP off (tests); omitted = default manager (connects enabled servers) unless RAFFIA_DISABLE_MCP */
  mcp?: McpManager | null;
  /** null = no backups (tests). Scheduled backups only run with the real server (no `store` passed). */
  backup?: null;
  /** Local backup folder (tests); omitted = config.backupDir */
  backupDir?: string;
  /** Built-in terminals; omitted = saved next to the database (real server) or none (tests that pass a store) */
  terminals?: TerminalManager | null;
}

/** Default titles of a fresh chat (the web UI creates it in the user's language) — retitled on the first message. */
/** How long an approval card waits for an answer (RAFFIA_CONFIRM_TIMEOUT_MS: tests only) */
const CONFIRM_TIMEOUT_MS = Number(process.env.RAFFIA_CONFIRM_TIMEOUT_MS) > 0 ? Number(process.env.RAFFIA_CONFIRM_TIMEOUT_MS) : 60_000;

const NEW_CHAT_TITLES = new Set(["Percakapan baru", "New conversation"]);

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Workspace files served raw (pictures, website previews, downloads) are always sandboxed: a page made in the workspace
 * runs with an opaque origin, so it cannot reach the Raffia API, the app's storage or the token.
 */
const SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";
function sendWorkspaceFile(res: Response, abs: string): void {
  res.setHeader("Content-Type", mimeOf(abs));
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", SANDBOX_CSP);
  res.setHeader("Referrer-Policy", "no-referrer");
  res.sendFile(abs, { dotfiles: "allow", lastModified: false, etag: false });
}

/**
 * Runs first in a website preview: the sandbox has no storage or cookies (reading them throws), which would break
 * pages that keep data in localStorage. They get in-memory stand-ins (gone on reload).
 */
const PREVIEW_SHIM = `<script>(function(){function m(){var d=new Map();return{get length(){return d.size},key:function(i){return Array.from(d.keys())[i]??null},getItem:function(k){k=String(k);return d.has(k)?d.get(k):null},setItem:function(k,v){d.set(String(k),String(v))},removeItem:function(k){d.delete(String(k))},clear:function(){d.clear()}}}["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}});try{document.cookie}catch(e){var c="";try{Object.defineProperty(document,"cookie",{get:function(){return c},set:function(v){c=String(v).split(";")[0]},configurable:true})}catch(_){}}})();</script>`;
const PREVIEW_SHIM_MAX = 5 * 1024 * 1024;

/** The page with the storage shim first (right after <head> or the doctype), or null to send the file as is. */
async function previewHtml(abs: string, board = false): Promise<string | null> {
  const st = await statAsync(abs);
  if (st.size > PREVIEW_SHIM_MAX) return null;
  let html = await readFileAsync(abs, "utf8");
  // Kanvas board: vh pinned to the device height + the size/section reporter
  const shim = board ? PREVIEW_SHIM + KANVAS_SHIM + KANVAS_EDITOR : PREVIEW_SHIM;
  // Numbers on the file's elements (direct edits name them), then vh pinned to the device height
  if (board) html = rewriteHtmlVh(tagBoardIds(html));
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + shim + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + shim + html.slice(at);
}

export function createServer(deps: ServerDeps = {}) {
  const store = deps.store ?? getStore();
  const plugins =
    deps.plugins !== undefined
      ? deps.plugins
      : config.pluginsEnabled
        ? new PluginManager({ store, dir: config.pluginsDir })
        : null;
  loadSettings(store);
  setSearchStatusStore(store);
  setMemoryStore(store);
  setUpdateStore(store);
  setConfigToolStore(store, deps.fetchImpl);
  setSshStore(store);
  const scheduleInbox = new ScheduleInbox(store);
  setChatSearchStore(store);
  setContextWindowStore(store);
  setChatPluginManager(plugins);
  const mcp =
    deps.mcp !== undefined
      ? deps.mcp
      : config.mcpEnabled
        ? new McpManager({ store, workspaceDir: config.workspaceDir, defaultRedirectBase: `http://localhost:${config.port}` })
        : null;
  setMcp(mcp);
  const terminals =
    deps.terminals !== undefined
      ? deps.terminals
      : deps.store
        ? null
        : new TerminalManager({
            stateFile: config.terminalsFile,
            workspaceDir: () => config.workspaceDir,
            shell: () => resolveUserShell(getSettings().shell),
            port: config.port,
          });
  setTerminals(terminals);
  const app = express();
  catchAsyncErrors(app);
  /** Key in the website preview URLs (new on every start) */
  const previewKey = randomBytes(18).toString("base64url");
  app.use(
    cors({
      origin: true,
      allowedHeaders: ["Content-Type", "Authorization", "Accept-Language", "X-Backup-Password"],
      exposedHeaders: ["X-Backup-Name", "Content-Disposition"],
    })
  );
  app.use(express.json({ limit: "8mb" }));
  // Sandboxed pages (website previews, files opened from disk) send "Origin: null": they never get the API
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    if (req.headers.origin === "null") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    // No access token: requests sent by other websites open in the browser are refused (see origin_guard.ts)
    if (!config.authToken) {
      const why = crossSiteReason(
        {
          origin: req.headers.origin,
          host: req.headers.host,
          secFetchSite: String(req.headers["sec-fetch-site"] ?? ""),
          secFetchMode: String(req.headers["sec-fetch-mode"] ?? ""),
        },
        { bindHost: config.host, extraOrigins: (process.env.RAFFIA_ALLOWED_ORIGINS ?? "").split(",") }
      );
      if (why) {
        res.status(403).json({ error: "Forbidden (cross-site request)", code: "cross_site" });
        return;
      }
    }
    next();
  });

  // Messages for the screen follow the UI language the client sends (Accept-Language: id | en).
  // Conversation content is never touched.
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const lang = reqLang(req);
    res.locals.lang = lang;
    if (lang !== "id" && !req.path.startsWith("/conversations")) {
      const json = res.json.bind(res);
      res.json = ((body: unknown) => json(localizeBody(body, lang))) as Response["json"];
    }
    next();
  });

  // Pending risky-tool confirmations keyed by request id
  /** `all`: approve this one and every later one until the reply ends ("Approve all"); `remember`: "Always allow on <site>" */
  const pendingConfirms = new Map<string, (approved: boolean, all?: boolean, remember?: boolean) => void>();
  /** Open ask_user questions keyed by request id (the questions are kept to check the answers) */
  const pendingAsks = new Map<string, { questions: AskQuestion[]; resolve: (answers: AskAnswer[] | null) => void }>();
  /** Longest session title a rename keeps */
  const MAX_TITLE_CHARS = 120;
  /** Longest steering message ("Arahkan sekarang"); longer texts are queued as ordinary messages by the app */
  const MAX_STEER_CHARS = 20_000;
  /**
   * Conversations with a chat turn in progress (their files must not be restored meanwhile).
   * steer: messages sent with "Arahkan sekarang" that the agent hasn't read yet (it takes them between steps).
   */
  /** `autoApprove`: the user chose "Approve all" — the rest of this reply's approvals are given without asking */
  /** `abort`: stop this reply from the server side (Kendali PC's stop shortcut) */
  /** Per chat: real tokens per estimated token, from the provider's counts (kept until the agent restarts) */
  const tokenRatios = new Map<string, number>();
  /** Files changed by each chat recently: a warning when another chat changes the same file (shared_edits.ts) */
  const sharedEdits = new SharedEdits((id) => store.getConversation(id)?.title ?? "");
  const runningChats = new Map<
    string,
    {
      signal: AbortSignal;
      done: Promise<void>;
      steer: string[];
      autoApprove: boolean;
      abort: () => void;
      /** Text the agent is writing right now, not saved yet ("/btw" sees it too) */
      live: string;
      /** Workspace folder of this turn + workspace-relative POSIX paths touched during this live turn (#23) */
      workDir: string;
      editedFiles: Set<string>;
    }
  >();
  const workspaceRootFor = (convId?: string): string => {
    if (convId) {
      const dir = store.getConversation(convId)?.workspaceDir;
      if (dir && isDirectory(dir)) return dir;
    }
    return config.workspaceDir;
  };
  const aiStatusForFile = (root: string, relPath: string): { busyInWorkspace: boolean; touchedFile: boolean } => {
    const absRoot = path.resolve(root);
    const cleanRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    let busyInWorkspace = false;
    let touchedFile = false;
    for (const r of runningChats.values()) {
      if (path.resolve(r.workDir) === absRoot) {
        busyInWorkspace = true;
        if (cleanRel && r.editedFiles.has(cleanRel)) touchedFile = true;
      }
    }
    return { busyInWorkspace, touchedFile };
  };
  /** Marks the latest assistant reply's check card in a session (or sessions in `root`) stale when files change (#29). */
  const markLatestReplyChecksStale = (convId: string) => {
    const rows = store.getMessageRows(convId);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if (r.role === "assistant" && !r.tool_name) {
        const existing = checksField(r.tool_meta).checks;
        if (existing) store.mergeMessageMeta(r.id, { checks: markChecksStale(existing) });
        break;
      }
    }
  };
  const recordManualCheckOnReply = (convId: string, item: TurnCheckItem) => {
    const rows = store.getMessageRows(convId);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if (r.role === "assistant" && !r.tool_name) {
        const prev = checksField(r.tool_meta).checks?.items.filter((x) => x.status !== "unchecked") ?? [];
        store.mergeMessageMeta(r.id, {
          checks: { items: [...prev, item], updatedAt: Date.now() },
        });
        break;
      }
    }
  };
  try {
    store.pruneCheckpoints(MAX_CHECKPOINT_BYTES);
    store.pruneRestoreUndo(7 * 24 * 60 * 60 * 1000);
  } catch {
    // an old database without the table yet is fine
  }

  // ---------- Health Check (always public for mobile/PWA reachability check) ----------
  app.get("/api/health", (req: Request, res: Response) => {
    const local = /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress ?? "");
    const status: HealthStatus = {
      ok: true,
      authRequired: Boolean(config.authToken),
      version: "0.1.0",
      // The desktop app recognises a leftover agent of an earlier run by this (and stops it); only asked on this PC
      ...(local ? { pid: process.pid } : {}),
    };
    res.json(status);
  });

  // ---------- MCP OAuth redirect (opened by the browser, so no Bearer token; the one-time `state` protects it) ----------
  app.get("/api/mcp/oauth/callback", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const q = req.query as Record<string, string | undefined>;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (!mcp) {
      res.status(404).send(oauthResultPage(false, localize("MCP dimatikan di server (RAFFIA_DISABLE_MCP).", lang), lang));
      return;
    }
    if (q.error) {
      res.status(400).send(oauthResultPage(false, `${q.error}${q.error_description ? `: ${q.error_description}` : ""}`, lang));
      return;
    }
    if (!q.state || !q.code) {
      res.status(400).send(oauthResultPage(false, localize("Parameter code/state tidak ada.", lang), lang));
      return;
    }
    try {
      const name = await mcp.finishAuth(String(q.state), String(q.code));
      res.send(oauthResultPage(true, localize(`${name} sudah terhubung ke Raffia.`, lang), lang));
    } catch (e) {
      res.status(400).send(oauthResultPage(false, localize((e as Error)?.message ?? String(e), lang), lang));
    }
  });

  // ---------- Live website preview (right panel iframe; the per-start key stands in for the token) ----------
  app.get(["/preview/:key", "/preview/:key/*"], async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const notFound = (msg: string) => res.status(404).type("text/plain").setHeader("Cache-Control", "no-store").send(msg);
    if (!tokenMatches(String(req.params.key ?? ""), previewKey)) {
      notFound(pick(lang, "Pratinjau tidak ditemukan.", "Preview not found."));
      return;
    }
    let rel = String((req.params as Record<string, string>)[0] ?? "");
    // Kanvas boards: /preview/<key>/~kanvas/desain/… (relative links keep the prefix, so their CSS is adjusted too)
    const board = rel.startsWith(KANVAS_PREFIX) && rel.slice(KANVAS_PREFIX.length).startsWith(`${KANVAS_DIR}/`);
    if (board) rel = rel.slice(KANVAS_PREFIX.length);
    try {
      // A folder needs a trailing slash, or the page's relative links (style.css, img/…) would miss it
      const abs = await servableFile(config.workspaceDir, rel);
      if (path.basename(abs) === "index.html" && !rel.endsWith("index.html") && !req.path.endsWith("/")) {
        const q = req.originalUrl.indexOf("?");
        res.redirect(302, `${req.path}/${q >= 0 ? req.originalUrl.slice(q) : ""}`);
        return;
      }
      if (board && /^text\/css/.test(mimeOf(abs)) && (await statAsync(abs)).size <= PREVIEW_SHIM_MAX) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", SANDBOX_CSP);
        res.type("text/css; charset=utf-8").send(rewriteVh(await readFileAsync(abs, "utf8")));
        return;
      }
      const html = /^text\/html/.test(mimeOf(abs)) ? await previewHtml(abs, board) : null;
      if (html === null) {
        sendWorkspaceFile(res, abs);
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", SANDBOX_CSP);
      res.setHeader("Referrer-Policy", "no-referrer");
      res.type("text/html; charset=utf-8").send(html);
    } catch {
      notFound(pick(lang, `File tidak ditemukan: ${rel || "/"}`, `File not found: ${rel || "/"}`));
    }
  });

  // ---------- Optional Bearer Token Guard for LAN / Mobile ----------
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const required = config.authToken;
    if (!required) {
      next();
      return;
    }
    const header = req.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!provided || !tokenMatches(provided, required)) {
      res.status(401).json({
        error: "Token akses tidak valid atau kosong. Isi Access Token (RAFFIA_AUTH_TOKEN) di Settings.",
      });
      return;
    }
    next();
  });

  // ---------- Runtime Config (safe, no secrets) ----------
  app.get("/api/config", (_req: Request, res: Response) => {
    const pub: PublicConfig = {
      hasApiKey: Boolean(config.llmApiKey),
      baseUrl: config.llmBaseUrl,
      model: config.llmModel,
      cdpTarget: config.cdpTarget,
      workspaceName: path.basename(config.workspaceDir) || "workspace",
      authRequired: Boolean(config.authToken),
      hostName: os.hostname(),
      contextWindow: contextWindow(getSettings().agent),
      pluginsEnabled: Boolean(plugins),
      mcpEnabled: Boolean(mcp),
      mcpTokens: mcp ? mcp.state().tokens : 0,
      baseTokens: Math.max(0, requestOverheadTokens() - (mcp ? mcp.state().tokens : 0)),
      voice: getSecrets().groqApiKey ? "groq" : "browser",
      testCheck: getSettings().agent.testCheck,
      ...(getSettings().agent.planModel ? { planModel: getSettings().agent.planModel } : {}),
    };
    res.json(pub);
  });

  // ---------- Settings → Phone access: addresses of this PC + Tailscale status (behind the token guard) ----------
  app.get("/api/network", async (req: Request, res: Response) => {
    try {
      res.json(
        await networkInfo({
          port: config.port,
          bind: config.host,
          authRequired: Boolean(config.authToken),
          refresh: req.query.refresh === "1",
        })
      );
    } catch (e) {
      res.status(500).json({ error: localize((e as Error)?.message ?? String(e), reqLang(req)) });
    }
  });

  // ---------- Settings → Models (providers; API keys never leave the server) ----------
  const providerError = (res: Response, e: unknown) => {
    const status = e instanceof ProviderInputError ? 400 : 500;
    res.status(status).json({ error: (e as Error)?.message ?? String(e) });
  };

  app.get("/api/providers", (_req: Request, res: Response) => {
    res.json(listProviders(store));
  });

  app.get("/api/providers/local", async (req: Request, res: Response) => {
    try {
      const host = typeof req.query.host === "string" ? req.query.host.slice(0, 120) : undefined;
      const scanLan = req.query.scanLan === "1";
      res.json(await discoverLocalServers({ store, fetchImpl: deps.fetchImpl, host, scanLan }));
    } catch (e) {
      providerError(res, e);
    }
  });

  // ---------- Usage page (Settings → Pemakaian): tokens per day and per model ----------
  app.get("/api/usage", (req: Request, res: Response) => {
    const asked = Number(req.query.days);
    const days = (USAGE_RANGES as readonly number[]).includes(asked) ? asked : 30;
    const names = new Map(listProviders(store).map((p) => [p.id, p.name]));
    const since = rangeDays(days)[0];
    res.json(buildUsageReport(store.usageRows(since), days, (id) => names.get(id || ENV_PROVIDER_ID) ?? ""));
  });

  // ---------- Context window of a model (the ring in the composer follows the chosen model) ----------
  app.get("/api/context-window", (req: Request, res: Response) => {
    const model = typeof req.query.model === "string" ? req.query.model.slice(0, 200) : "";
    const body: ContextWindowInfo = contextWindowInfo(getSettings().agent, model || config.llmModel);
    res.json(body);
  });

  // ---------- Search in every session (sidebar search) ----------
  app.get("/api/search", (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
    const body: ChatSearchResponse = { hits: searchAllChats(store, q, limit) };
    res.json(body);
  });

  app.post("/api/providers", (req: Request, res: Response) => {
    try {
      res.status(201).json(createProvider(store, (req.body ?? {}) as ProviderInput));
    } catch (e) {
      providerError(res, e);
    }
  });

  app.patch("/api/providers/:id", (req: Request, res: Response) => {
    try {
      const updated = updateProvider(store, req.params.id, (req.body ?? {}) as ProviderInput);
      if (!updated) {
        res.status(404).json({ error: "Provider tidak ditemukan" });
        return;
      }
      res.json(updated);
    } catch (e) {
      providerError(res, e);
    }
  });

  app.delete("/api/providers/:id", (req: Request, res: Response) => {
    try {
      deleteProvider(store, req.params.id);
      res.json({ ok: true });
    } catch (e) {
      providerError(res, e);
    }
  });

  // Test an unsaved draft (baseUrl + apiKey) or a saved provider (providerId, optional new apiKey)
  app.post("/api/providers/test", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as ProviderTestRequest;
    let baseUrl = body.baseUrl ?? "";
    let apiKey = body.apiKey ?? "";
    const id = (body.providerId ?? "").trim();
    if (id) {
      if (id === ENV_PROVIDER_ID) {
        baseUrl = baseUrl || config.llmBaseUrl;
        apiKey = body.apiKey !== undefined && body.apiKey !== "" ? body.apiKey : config.llmApiKey;
      } else {
        const row = store.getProviderRow(id);
        if (!row) {
          res.status(404).json({ error: "Provider tidak ditemukan" });
          return;
        }
        baseUrl = baseUrl || row.base_url;
        const keyId = typeof body.keyId === "string" ? body.keyId : "";
        const saved = keyId ? providerKeyById(row, keyId) : row.api_key;
        if (saved === undefined) {
          res.status(404).json({ error: pick(reqLang(req), "Key tidak ditemukan.", "Key not found.") });
          return;
        }
        apiKey = body.apiKey !== undefined && body.apiKey !== "" ? body.apiKey : saved;
      }
    }
    const result = await testProviderEndpoint(baseUrl, apiKey, deps.fetchImpl);
    // The status dot follows the main key
    if (id && !body.baseUrl && !body.keyId && (body.apiKey === undefined || body.apiKey === "")) {
      recordProviderStatus(store, id, result);
    }
    res.json(result);
  });

  // ---------- Settings → Plugins (DeepSeek Harness plugins: npm, GitHub, local folders) ----------
  const pluginGuard = (res: Response): PluginManager | null => {
    if (!plugins) {
      res.status(503).json({ error: "Sistem plugin dimatikan di server (RAFFIA_DISABLE_PLUGINS)." });
      return null;
    }
    return plugins;
  };
  const pluginError = (res: Response, e: unknown) => {
    const status = e instanceof PluginError ? e.status : 500;
    res.status(status).json({ error: (e as Error)?.message ?? String(e) });
  };

  // ---------- Settings → Plugins → built-in plugin settings ----------
  app.get("/api/settings/builtin", (_req: Request, res: Response) => {
    res.json(publicSettings());
  });

  app.patch("/api/settings/builtin", (req: Request, res: Response) => {
    const body = (req.body ?? {}) as BuiltinSettingsPatch;
    if (typeof body !== "object" || Array.isArray(body)) {
      res.status(400).json({ error: "body harus objek { web?, shell?, agent?, voice? }" });
      return;
    }
    // New keys / URL: give every provider a fresh chance.
    if (body.web) clearCooldowns();
    res.json(updateSettings(store, body));
  });

  // ---------- Settings → Plugins → Kendali PC: does this PC support it (Windows + winget)? ----------
  app.get("/api/pc/status", async (_req: Request, res: Response) => {
    res.json(await pcStatus());
  });

  // Kendali PC's stop: the desktop's global shortcut (Ctrl+Alt+Shift+Backspace) — every reply operating an app stops now
  app.post("/api/pc/stop", (_req: Request, res: Response) => {
    const ids = stopPcControl();
    for (const id of ids) runningChats.get(id)?.abort();
    res.json({ ok: true, stopped: ids.length });
  });

  // ---------- Voice input: raw audio (MediaRecorder blob) → text via Groq Whisper ----------
  const rawAudio = express.raw({ type: () => true, limit: MAX_AUDIO_BYTES });
  app.post(
    "/api/transcribe",
    (req: Request, res: Response, next: NextFunction) => {
      // Body-parser errors (too large / aborted upload) → JSON like every other route, not Express's HTML page
      rawAudio(req, res, (err?: unknown) => {
        if (!err) return next();
        const e = err as { type?: string; status?: number };
        if (e.type === "entity.too.large" || e.status === 413) {
          res.status(413).json({ error: "Rekaman terlalu besar (maks 25 MB)." });
        } else {
          res.status(e.status && e.status >= 400 && e.status < 500 ? e.status : 400).json({ error: "Upload rekaman gagal." });
        }
      });
    },
    async (req: Request, res: Response) => {
      const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      try {
        const text = await transcribe(audio, String(req.headers["content-type"] ?? "audio/webm"), { fetchImpl: deps.fetchImpl });
        res.json({ text });
      } catch (e) {
        const status = e instanceof TranscribeError ? e.status : 500;
        res.status(status).json({ error: (e as Error)?.message ?? String(e) });
      }
    }
  );

  // Shell templates detected on this machine (+ what "auto" resolves to)
  app.get("/api/settings/shells", (req: Request, res: Response) => {
    if (req.query.rescan) clearShellCache();
    res.json(shellsInfo(getSettings().shell));
  });

  app.post("/api/settings/shells/test", async (req: Request, res: Response) => {
    const s = normalizeShell({ ...getSettings().shell, ...(req.body ?? {}) }, getSettings().shell);
    res.json(await testShell(s, config.workspaceDir));
  });

  app.post("/api/settings/web-search/test", async (req: Request, res: Response) => {
    const query = String(req.body?.query ?? "").trim() || "Raffia AI agent";
    const provider = WEB_SEARCH_PROVIDERS.includes(req.body?.provider) ? (req.body.provider as WebSearchProvider) : undefined;
    try {
      res.json(await webSearch(query, { provider }, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.get("/api/settings/web-search/status", async (req: Request, res: Response) => {
    await refreshQuotas({ force: req.query.refresh === "1" });
    res.json(searchStatus());
  });

  app.delete("/api/settings/web-search/cooldown", (req: Request, res: Response) => {
    const p = typeof req.query.provider === "string" ? req.query.provider : "";
    clearCooldowns(WEB_SEARCH_PROVIDERS.includes(p as WebSearchProvider) ? (p as WebSearchProvider) : undefined);
    res.json(searchStatus());
  });

  // Plugins (the browser tool) and MCP connections start just after start-up, so the first screen is served
  // before them (the MCP library alone takes a moment to load on a slow PC). A chat or scheduled task that
  // starts earlier waits for them instead.
  let background: Promise<void> | null = null;
  const startBackground = (): Promise<void> => {
    background ??= (async () => {
      if (mcp && deps.mcp === undefined) mcp.start();
      if (plugins) await plugins.loadAll().catch(() => undefined);
    })();
    return background;
  };
  if ((mcp && deps.mcp === undefined) || plugins) {
    if (config.startupDeferMs > 0) setTimeout(() => void startBackground(), config.startupDeferMs).unref();
    else void startBackground();
  }

  // ---------- #22 Custom plugin panels (registered before /api/plugins/* wildcard) ----------
  app.get("/api/plugins/panels", async (_req: Request, res: Response) => {
    if (plugins) await startBackground();
    res.json(pluginPanels.list());
  });

  app.get("/api/plugins/panels/:panelId/render", async (req: Request, res: Response) => {
    if (plugins) await startBackground();
    const lang = reqLang(req);
    const convId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
    try {
      const html = await pluginPanels.render(req.params.panelId, {
        workspaceDir: workspaceRootFor(convId),
        conversationId: convId,
        lang,
      });
      res.json({ html });
    } catch (e) {
      res.status(404).json({ error: (e as Error).message });
    }
  });

  app.post("/api/plugins/panels/:panelId/action", async (req: Request, res: Response) => {
    if (plugins) await startBackground();
    const lang = reqLang(req);
    const body = req.body ?? {};
    const action = typeof body.action === "string" ? body.action : "";
    const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {};
    const convId = typeof body.conversationId === "string" ? body.conversationId : undefined;
    try {
      const result = await pluginPanels.dispatchAction(req.params.panelId, action, payload, {
        workspaceDir: workspaceRootFor(convId),
        conversationId: convId,
        lang,
      });
      res.json({ result });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/plugins", async (_req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    try {
      res.json(await pm.list());
    } catch (e) {
      pluginError(res, e);
    }
  });

  app.get("/api/plugins/search", async (req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    try {
      const source = req.query.source === "github" ? "github" : "npm";
      res.json(await pm.search(String(req.query.q ?? ""), Number(req.query.from ?? 0), source));
    } catch (e) {
      pluginError(res, e);
    }
  });

  app.post("/api/plugins", async (req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    // { spec } — npm name, GitHub repo/URL, or absolute local path. `name` kept for older clients.
    const body = req.body ?? {};
    const spec = typeof body.spec === "string" ? body.spec : typeof body.name === "string" ? body.name : "";
    if (!spec.trim()) {
      res.status(400).json({ error: "spec required" });
      return;
    }
    try {
      res.status(201).json(await pm.install(spec));
    } catch (e) {
      pluginError(res, e);
    }
  });

  // Update from source: npm → latest/pinned spec, GitHub → fetch again, local → re-import.
  app.post(/^\/api\/plugins\/(.+)\/refresh$/, async (req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    const name = decodeURIComponent((req.params as unknown as string[])[0]);
    try {
      const updated = await pm.refresh(name);
      if (!updated) {
        res.status(404).json({ error: "Plugin tidak ditemukan" });
        return;
      }
      res.json(updated);
    } catch (e) {
      pluginError(res, e);
    }
  });

  // Package names may be scoped (@scope/name) — take everything after /api/plugins/
  app.patch(/^\/api\/plugins\/(.+)$/, async (req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    const name = decodeURIComponent((req.params as unknown as string[])[0]);
    try {
      const body = req.body ?? {};
      const updated = await pm.update(name, {
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        config: body.config && typeof body.config === "object" ? body.config : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: "Plugin tidak ditemukan" });
        return;
      }
      res.json(updated);
    } catch (e) {
      pluginError(res, e);
    }
  });

  app.delete(/^\/api\/plugins\/(.+)$/, async (req: Request, res: Response) => {
    const pm = pluginGuard(res);
    if (!pm) return;
    const name = decodeURIComponent((req.params as unknown as string[])[0]);
    try {
      const ok = await pm.uninstall(name);
      if (!ok) {
        res.status(404).json({ error: "Plugin tidak ditemukan" });
        return;
      }
      res.json({ ok: true });
    } catch (e) {
      pluginError(res, e);
    }
  });

  // ---------- Settings → MCP servers ----------
  const mcpGuard = (res: Response): McpManager | null => {
    if (!mcp) res.status(503).json({ error: "MCP dimatikan di server (RAFFIA_DISABLE_MCP)." });
    return mcp;
  };
  const mcpError = (res: Response, e: unknown) => {
    res.status(e instanceof McpError ? e.status : 500).json({ error: (e as Error)?.message ?? String(e) });
  };
  /** Base URL the browser reaches this server at (OAuth redirect target). */
  const redirectBase = (req: Request): string | undefined => {
    const raw = (req.body as Record<string, unknown> | undefined)?.redirectBase;
    if (typeof raw !== "string" || !raw.trim()) return undefined;
    try {
      const u = new URL(raw.trim());
      return u.protocol === "http:" || u.protocol === "https:" ? u.origin + u.pathname.replace(/\/+$/, "") : undefined;
    } catch {
      return undefined;
    }
  };
  const added = (servers: McpServerInfo[]) => ({
    catalog: new Set(servers.map((s) => s.catalogId).filter(Boolean)),
    registry: new Set(servers.map((s) => s.registryName).filter(Boolean)),
    urls: new Set(servers.map((s) => s.url).filter(Boolean)),
  });

  app.get("/api/mcp", (_req: Request, res: Response) => {
    res.json(mcp ? mcp.state() : { enabled: false, servers: [], tokens: 0 });
  });
  app.get("/api/mcp/catalog", (_req: Request, res: Response) => {
    const a = added(mcp?.state().servers ?? []);
    res.json(MCP_CATALOG.map((c) => ({ ...c, added: a.catalog.has(c.id) || Boolean(c.url && a.urls.has(c.url)) })));
  });
  app.get("/api/mcp/registry", async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q : "";
      const cursor = typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined;
      const r = await searchRegistry(q, cursor, deps.fetchImpl);
      const a = added(mcp?.state().servers ?? []);
      res.json({
        ...r,
        items: r.items.map((it) => ({ ...it, added: a.registry.has(it.id) || Boolean(it.template?.url && a.urls.has(it.template.url)) })),
      });
    } catch (e) {
      res.json({ items: [], error: pick(reqLang(req), `MCP Registry tidak bisa dihubungi: ${(e as Error).message}`, `Could not reach the MCP Registry: ${(e as Error).message}`) });
    }
  });
  app.get("/api/mcp/export", (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    res.json(m.export(req.query.secrets === "1"));
  });
  app.post("/api/mcp/import", (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      const text = (req.body ?? {}).text;
      if (typeof text !== "string" || !text.trim()) throw new McpError("Tempel config JSON dulu.");
      res.json(m.import(text));
    } catch (e) {
      mcpError(res, e);
    }
  });
  app.post("/api/mcp", async (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const values = (b.values && typeof b.values === "object" ? b.values : {}) as Record<string, string>;
      let input;
      if (typeof b.catalogId === "string" && b.catalogId) {
        const c = catalogEntry(b.catalogId);
        if (!c) throw new McpError("Item katalog tidak ditemukan", 404);
        const lang = reqLang(req);
        input = m.fromTemplate({ ...c, catalogId: c.id, description: lang === "en" ? c.descriptionEn : c.description }, values, lang);
        if (typeof b.name === "string" && b.name.trim()) input.name = b.name.trim();
      } else if (b.template && typeof b.template === "object") {
        input = m.fromTemplate(b.template as McpTemplate, values, reqLang(req));
        if (typeof b.name === "string" && b.name.trim()) input.name = b.name.trim();
      } else {
        input = (b.server ?? b) as Record<string, unknown>;
      }
      res.status(201).json(await m.add(input, redirectBase(req)));
    } catch (e) {
      mcpError(res, e);
    }
  });
  app.patch("/api/mcp/:id", async (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      res.json(await m.update(req.params.id, req.body ?? {}, redirectBase(req)));
    } catch (e) {
      mcpError(res, e);
    }
  });
  app.delete("/api/mcp/:id", async (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      await m.remove(req.params.id);
      res.status(204).end();
    } catch (e) {
      mcpError(res, e);
    }
  });
  app.post("/api/mcp/:id/connect", async (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      res.json(await m.connect(req.params.id, { redirectBase: redirectBase(req) }));
    } catch (e) {
      mcpError(res, e);
    }
  });
  app.post("/api/mcp/:id/logout", async (req: Request, res: Response) => {
    const m = mcpGuard(res);
    if (!m) return;
    try {
      res.json(await m.logout(req.params.id));
    } catch (e) {
      mcpError(res, e);
    }
  });

  // ---------- Settings → Skills (SKILL.md: GitHub, local folders, written in Raffia) ----------
  if (deps.skills) setSkills(deps.skills);
  const skills = () => getSkills();
  const skillError = (res: Response, e: unknown) => {
    const status = e instanceof SkillError ? e.status : 500;
    res.status(status).json({ error: (e as Error)?.message ?? String(e) });
  };
  const skillId = (req: Request) => decodeURIComponent((req.params as unknown as string[])[0]);

  app.get("/api/skills", async (_req: Request, res: Response) => {
    try {
      res.json(await skills().list(availableToolNames()));
    } catch (e) {
      skillError(res, e);
    }
  });

  app.post("/api/skills/preview", async (req: Request, res: Response) => {
    const spec = typeof req.body?.spec === "string" ? req.body.spec : "";
    if (!spec.trim()) {
      res.status(400).json({ error: "spec required" });
      return;
    }
    try {
      res.json(await skills().preview(spec));
    } catch (e) {
      skillError(res, e);
    }
  });

  app.post("/api/skills", async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const spec = typeof body.spec === "string" ? body.spec : "";
    if (!spec.trim()) {
      res.status(400).json({ error: "spec required" });
      return;
    }
    const paths = Array.isArray(body.paths) ? body.paths.filter((p: unknown) => typeof p === "string") : undefined;
    try {
      const r = await skills().install(spec, paths);
      if (!r.installed.length) {
        res.status(400).json({ error: r.skipped.map((s) => `${s.path || "(root)"}: ${s.reason}`).join("\n") || "Tidak ada skill terpasang." });
        return;
      }
      res.status(201).json(r);
    } catch (e) {
      skillError(res, e);
    }
  });

  app.post("/api/skills/create", async (req: Request, res: Response) => {
    const b = req.body ?? {};
    try {
      res.status(201).json(await skills().create({ name: String(b.name ?? ""), description: String(b.description ?? ""), body: String(b.body ?? "") }));
    } catch (e) {
      skillError(res, e);
    }
  });

  app.post(/^\/api\/skills\/([^/]+\/[^/]+)\/refresh$/, async (req: Request, res: Response) => {
    try {
      const s = await skills().refresh(skillId(req));
      if (!s) {
        res.status(404).json({ error: "Skill tidak ditemukan" });
        return;
      }
      res.json(s);
    } catch (e) {
      skillError(res, e);
    }
  });

  app.get(/^\/api\/skills\/([^/]+\/[^/]+)$/, async (req: Request, res: Response) => {
    try {
      const s = await skills().get(skillId(req), availableToolNames());
      if (!s) {
        res.status(404).json({ error: "Skill tidak ditemukan" });
        return;
      }
      res.json(s);
    } catch (e) {
      skillError(res, e);
    }
  });

  app.patch(/^\/api\/skills\/([^/]+\/[^/]+)$/, async (req: Request, res: Response) => {
    const b = req.body ?? {};
    try {
      const s = await skills().update(skillId(req), {
        enabled: typeof b.enabled === "boolean" ? b.enabled : undefined,
        content: typeof b.content === "string" ? b.content : undefined,
      });
      if (!s) {
        res.status(404).json({ error: "Skill tidak ditemukan" });
        return;
      }
      res.json(s);
    } catch (e) {
      skillError(res, e);
    }
  });

  app.delete(/^\/api\/skills\/([^/]+\/[^/]+)$/, async (req: Request, res: Response) => {
    try {
      const ok = await skills().uninstall(skillId(req));
      if (!ok) {
        res.status(404).json({ error: "Skill tidak ditemukan" });
        return;
      }
      res.json({ ok: true });
    } catch (e) {
      skillError(res, e);
    }
  });

  // ---------- Folders ----------
  app.get("/api/folders", (_req: Request, res: Response) => {
    res.json(store.listFolders());
  });
  app.post("/api/folders", (req: Request, res: Response) => {
    const name = String(req.body?.name ?? "").trim() || pick(reqLang(req), "Folder baru", "New folder");
    res.json(store.createFolder(name));
  });
  app.patch("/api/folders/:id", (req: Request, res: Response) => {
    // A rename in the same request is checked first, so a bad name changes nothing
    if (req.body?.name !== undefined && !String(req.body.name).trim()) {
      res.status(400).json({ error: "name required" });
      return;
    }
    // Pin / unpin (to the top of the workspace list)
    if (req.body?.pinned !== undefined) {
      if (typeof req.body.pinned !== "boolean") {
        res.status(400).json({ error: pick(reqLang(req), "Nilai sematan tidak valid.", "Invalid pin value.") });
        return;
      }
      const folder = store.pinFolder(req.params.id, req.body.pinned);
      if (!folder) {
        res.status(404).json({ error: pick(reqLang(req), "Workspace tidak ditemukan.", "Workspace not found.") });
        return;
      }
      if (req.body.name === undefined) {
        res.json({ ok: true, folder });
        return;
      }
    }
    const name = String(req.body?.name ?? "").trim();
    if (!name) {
      res.status(400).json({ error: "name required" });
      return;
    }
    store.renameFolder(req.params.id, name);
    res.json({ ok: true });
  });
  app.delete("/api/folders/:id", (req: Request, res: Response) => {
    store.deleteFolder(req.params.id);
    if (getCheckCommand(store, req.params.id)) setCheckCommand(store, req.params.id, "");
    res.json({ ok: true });
  });

  // ---------- "Cek sekarang": the project's tests after the agent changed files ----------
  /** folderId absent / "" = the Default workspace; an unknown workspace → 404 */
  const checkFolder = (req: Request, res: Response, raw: unknown): string | null | undefined => {
    const id = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    if (id && !store.listFolders().some((f) => f.id === id)) {
      res.status(404).json({ error: pick(reqLang(req), "Workspace tidak ditemukan.", "Workspace not found.") });
      return undefined;
    }
    return id;
  };
  app.get("/api/check-command", (req: Request, res: Response) => {
    const folderId = checkFolder(req, res, req.query.folderId);
    if (folderId === undefined) return;
    const info: CheckCommandInfo = { custom: getCheckCommand(store, folderId), guessed: guessCheckCommand(config.workspaceDir) };
    res.json(info);
  });
  app.put("/api/check-command", (req: Request, res: Response) => {
    const folderId = checkFolder(req, res, req.body?.folderId);
    if (folderId === undefined) return;
    const command = req.body?.command;
    if (typeof command !== "string" || command.length > CHECK_COMMAND_MAX) {
      res.status(400).json({
        error: pick(reqLang(req), `Perintah tes harus teks (maks. ${CHECK_COMMAND_MAX} karakter).`, `The test command must be text (max ${CHECK_COMMAND_MAX} characters).`),
      });
      return;
    }
    const info: CheckCommandInfo = { custom: setCheckCommand(store, folderId, command), guessed: guessCheckCommand(config.workspaceDir) };
    res.json(info);
  });
  const runningChecks = new Set<string>();
  app.post("/api/conversations/:id/check", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const convId = req.params.id;
    const conv = store.getConversation(convId);
    if (!conv) {
      res.status(404).json({ error: pick(lang, "Sesi tidak ditemukan.", "Session not found.") });
      return;
    }
    if (!getSettings().agent.testCheck && !getSettings().agent.afterEditTest && req.body?.fromCard !== true) {
      res.status(403).json({ error: pick(lang, "Cek tes dimatikan. Nyalakan di Pengaturan → Agent loop.", "Test checks are off. Turn them on in Settings → Agent loop.") });
      return;
    }
    if (runningChats.has(convId)) {
      res.status(409).json({ error: pick(lang, "Agent masih bekerja di sesi ini. Tunggu sampai selesai, lalu coba lagi.", "The agent is still working in this session. Wait until it finishes, then try again.") });
      return;
    }
    if (runningChecks.has(convId)) {
      res.status(409).json({ error: pick(lang, "Tes sesi ini sedang berjalan.", "This session's tests are already running.") });
      return;
    }
    const dir = conv.workspaceDir && isDirectory(conv.workspaceDir) ? conv.workspaceDir : config.workspaceDir;
    const cmd = resolveCheckCommand(store, conv.folderId, dir);
    if (!cmd) {
      const none: CheckResult = { status: "none" };
      res.json(none);
      return;
    }
    // Closing the request (the "Batalkan" button) stops the tests
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });
    runningChecks.add(convId);
    try {
      const r = await runCheck(cmd.command, dir, { shell: getSettings().shell, signal: ac.signal, lang });
      if (r.cancelled || res.writableEnded) return;
      const out: CheckResult = {
        status: "done",
        command: cmd.command,
        source: cmd.source,
        ok: r.ok,
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        output: r.output,
        ...(r.timedOut ? { timedOut: true } : {}),
      };
      recordManualCheckOnReply(convId, {
        command: cmd.command,
        status: r.ok ? "passed" : "failed",
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        ...(r.output ? { output: r.output.slice(0, 3000) } : {}),
        origin: "manual",
      });
      res.json(out);
    } finally {
      runningChecks.delete(convId);
    }
  });

  // ---------- Conversations ----------
  app.get("/api/conversations", (req: Request, res: Response) => {
    const folderId = req.query.folderId ? String(req.query.folderId) : null;
    res.json(store.listConversations(folderId));
  });
  app.post("/api/conversations", (req: Request, res: Response) => {
    const folderId = req.body?.folderId ?? null;
    const title = String(req.body?.title ?? "").trim() || pick(reqLang(req), "Percakapan baru", "New conversation");
    res.json(store.createConversation(folderId, title));
  });
  app.patch("/api/conversations/:id", (req: Request, res: Response) => {
    let title: string | undefined;
    if (req.body?.title !== undefined) {
      title = typeof req.body.title === "string" ? req.body.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) : "";
      if (!title) {
        res.status(400).json({ error: pick(reqLang(req), "Judul sesi tidak boleh kosong.", "The session title can't be empty.") });
        return;
      }
    }
    if (req.body?.pinned !== undefined && typeof req.body.pinned !== "boolean") {
      res.status(400).json({ error: pick(reqLang(req), "Nilai sematan tidak valid.", "Invalid pin value.") });
      return;
    }
    const updated = store.updateConversation(req.params.id, {
      title,
      folderId: req.body?.folderId,
      pinned: req.body?.pinned,
      ...(req.body?.accessMode !== undefined ? { accessMode: normalizeAccessMode(req.body.accessMode) } : {}),
      ...(req.body?.sshTargetId !== undefined
        ? { sshTargetId: typeof req.body.sshTargetId === "string" && req.body.sshTargetId.trim() ? req.body.sshTargetId.trim() : null }
        : {}),
    });
    if (!updated) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    res.json(updated);
  });
  app.delete("/api/conversations/:id", async (req: Request, res: Response) => {
    const run = runningChats.get(req.params.id);
    if (run) {
      // The app stops its own chat before deleting: let that turn wind down instead of deleting under it
      if (!run.signal.aborted) {
        res.status(409).json({ error: pick(reqLang(req), "Agent masih bekerja di sesi ini. Hentikan dulu, lalu coba lagi.", "The agent is still working in this session. Stop it first, then try again.") });
        return;
      }
      await Promise.race([run.done, new Promise((r) => setTimeout(r, 5_000))]);
    }
    // A session in its own worktree: the folder goes, its branch stays (the work is still in git)
    const wt = store.getConversation(req.params.id)?.worktree;
    if (wt) await removeWorktree(wt, "keep").catch(() => {});
    store.deleteConversation(req.params.id);
    res.json({ ok: true });
  });
  // "Arahkan sekarang": a message for the agent working on this session; it reads it before its next step.
  // Not working (finished, stopped) → 409, and the app sends it as an ordinary message instead.
  app.post("/api/conversations/:id/steer", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const run = runningChats.get(req.params.id);
    if (!run || run.signal.aborted) {
      res.status(409).json({ error: pick(lang, "Agent tidak sedang bekerja di sesi ini.", "The agent is not working in this session."), notRunning: true });
      return;
    }
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message) {
      res.status(400).json({ error: pick(lang, "Pesan kosong.", "Empty message.") });
      return;
    }
    if (message.length > MAX_STEER_CHARS) {
      res.status(400).json({ error: pick(lang, "Pesan terlalu panjang untuk diselipkan.", "The message is too long to send while the agent works.") });
      return;
    }
    if (run.steer.length >= MAX_PENDING_MESSAGES) {
      res.status(429).json({ error: pick(lang, "Terlalu banyak pesan menunggu dibaca. Tunggu sebentar.", "Too many messages waiting to be read. Wait a moment.") });
      return;
    }
    run.steer.push(message);
    res.json({ ok: true, pending: run.steer.length });
  });
  app.post("/api/conversations/:id/fork", (req: Request, res: Response) => {
    const raw = req.body?.upToTurn;
    let upToTurn = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
    // The stored id of the turn's message is exact (the app's own count can include messages that failed to send)
    const byId = req.body?.upToTurnId;
    if (typeof byId === "number") {
      const idx = store.getMessageRows(req.params.id).filter(isTurnStart).findIndex((r) => r.id === byId);
      if (idx >= 0) upToTurn = idx;
    }
    const forked = store.forkConversation(req.params.id, upToTurn);
    if (!forked) {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    res.json(forked);
  });
  app.get("/api/conversations/:id/messages", (req: Request, res: Response) => {
    res.json(store.getDisplayMessages(req.params.id));
  });

  // ---------- Checkpoints: undo the file changes of a turn ("Restore") ----------
  const turnParam = (raw: unknown): number | undefined => {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  app.get("/api/conversations/:id/checkpoints", (req: Request, res: Response) => {
    if (!store.getConversation(req.params.id)) {
      res.status(404).json({ error: pick(reqLang(req), "Sesi tidak ditemukan.", "Session not found.") });
      return;
    }
    res.json(checkpointTurns(store, req.params.id));
  });
  app.get("/api/conversations/:id/checkpoints/:turnId", async (req: Request, res: Response) => {
    const turnId = turnParam(req.params.turnId);
    if (!store.getConversation(req.params.id) || !turnId) {
      res.status(404).json({ error: pick(reqLang(req), "Titik pemulihan tidak ditemukan.", "Restore point not found.") });
      return;
    }
    try {
      res.json(await previewRestore(store, req.params.id, turnId, reqLang(req)));
    } catch (e: unknown) {
      res.status(500).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  app.post("/api/conversations/:id/restore", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const convId = req.params.id;
    const turnId = turnParam(req.body?.turnId);
    if (!store.getConversation(convId) || !turnId || !store.getMessageRows(convId).some((r) => r.id === turnId && isTurnStart(r))) {
      res.status(404).json({ error: pick(lang, "Titik pemulihan tidak ditemukan.", "Restore point not found.") });
      return;
    }
    if (runningChats.has(convId)) {
      res.status(409).json({ error: pick(lang, "Agent masih bekerja di sesi ini. Hentikan dulu, lalu coba lagi.", "The agent is still working in this session. Stop it first, then try again.") });
      return;
    }
    try {
      res.json(await restoreFrom(store, convId, turnId, { truncate: req.body?.truncate === true, lang }));
    } catch (e: unknown) {
      res.status(500).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  // Undo the last restore (available until the next chat message in the session)
  app.get("/api/conversations/:id/restore-undo", async (req: Request, res: Response) => {
    if (!store.getConversation(req.params.id)) {
      res.status(404).json({ error: pick(reqLang(req), "Sesi tidak ditemukan.", "Session not found.") });
      return;
    }
    try {
      res.json(await restoreUndoInfo(store, req.params.id, reqLang(req)));
    } catch (e: unknown) {
      res.status(500).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  app.post("/api/conversations/:id/restore-undo", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const convId = req.params.id;
    if (!store.getConversation(convId) || !store.getRestoreUndo(convId, false)) {
      res.status(404).json({ error: pick(lang, "Tidak ada pemulihan yang bisa diurungkan.", "There is no restore to undo.") });
      return;
    }
    if (runningChats.has(convId)) {
      res.status(409).json({ error: pick(lang, "Agent masih bekerja di sesi ini. Hentikan dulu, lalu coba lagi.", "The agent is still working in this session. Stop it first, then try again.") });
      return;
    }
    try {
      res.json(await undoRestore(store, convId, lang));
    } catch (e: unknown) {
      res.status(500).json({ error: (e as Error)?.message ?? String(e) });
    }
  });

  // ---------- Workspace Browser (read-only, right panel) ----------
  app.get("/api/workspace/tree", async (req: Request, res: Response) => {
    try {
      const rel = req.query.path ? String(req.query.path) : "";
      res.json(await listWorkspaceDir(config.workspaceDir, rel));
    } catch (e: unknown) {
      res.status(400).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  /** Files and folders for the @ picker in the chat box (a session started from a code editor uses its project folder) */
  app.get("/api/workspace/find", async (req: Request, res: Response) => {
    try {
      const conv = req.query.conversationId ? store.getConversation(String(req.query.conversationId)) : undefined;
      const root = conv?.workspaceDir && isDirectory(conv.workspaceDir) ? conv.workspaceDir : config.workspaceDir;
      const limit = Number(req.query.limit) || 20;
      res.json(await findWorkspaceFiles(root, String(req.query.q ?? "").slice(0, 200), limit));
    } catch (e: unknown) {
      res.status(400).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  app.get("/api/workspace/changed", async (req: Request, res: Response) => {
    // ?detail=1: also says whether the work folder is a git repo (older apps get the plain list)
    if (req.query.detail === "1") res.json(await getWorkspaceChanges(config.workspaceDir));
    else res.json(await getChangedFiles(config.workspaceDir));
  });
  app.get("/api/workspace/file", async (req: Request, res: Response) => {
    try {
      const convId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
      const root = workspaceRootFor(convId);
      const rel = String(req.query.path ?? "");
      const file = await readWorkspaceFile(root, rel);
      const ai = aiStatusForFile(root, file.path);
      res.json({
        ...file,
        ...(ai.busyInWorkspace || ai.touchedFile ? { aiEditing: true } : {}),
      });
    } catch (e: unknown) {
      res.status(400).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  app.put("/api/workspace/file", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Partial<WorkspaceWriteRequest>;
    if (typeof b.path !== "string" || typeof b.content !== "string") {
      res.status(400).json({ ok: false, error: pick(lang, "Path dan isi file wajib diisi.", "File path and content are required.") });
      return;
    }
    const convId = typeof b.conversationId === "string" ? b.conversationId : undefined;
    const root = workspaceRootFor(convId);
    const ai = aiStatusForFile(root, b.path);
    if (ai.touchedFile && !b.force) {
      res.status(409).json({
        ok: false,
        code: "ai_busy",
        error: pick(
          lang,
          "AI sedang mengubah file yang sama di giliran yang masih berjalan. Tunggu sebentar atau pilih Simpan tetap untuk menimpa.",
          "The AI is modifying this same file in a turn that is still running. Wait a moment or choose Save anyway to overwrite."
        ),
      });
      return;
    }
    const result = await writeWorkspaceFile(root, b.path, b.content, {
      expectedHash: typeof b.expectedHash === "string" ? b.expectedHash : undefined,
      force: b.force === true,
      lang,
    });
    if (!result.ok) {
      res.status(result.code === "changed" || result.code === "ai_busy" ? 409 : 400).json(result);
      return;
    }
    if (convId) markLatestReplyChecksStale(convId);
    else {
      for (const c of store.listConversations()) {
        if (path.resolve(c.workspaceDir || config.workspaceDir) === path.resolve(root)) {
          markLatestReplyChecksStale(c.id);
        }
      }
    }
    res.json(result);
  });
  /** The file's bytes (pictures and downloads in the right panel; the client fetches it with its token) */
  app.get("/api/workspace/raw", async (req: Request, res: Response) => {
    try {
      sendWorkspaceFile(res, await servableFile(config.workspaceDir, String(req.query.path ?? "")));
    } catch (e: unknown) {
      res.status(404).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  /** Base URL of the live website preview (an iframe cannot send the token, so the URL carries a key instead) */
  app.get("/api/workspace/preview", (_req: Request, res: Response) => {
    res.json({ base: `/preview/${previewKey}/` });
  });

  // ---------- Kanvas (design mode) ----------
  const boardUndo = new BoardUndo();
  app.get("/api/kanvas/projects", async (_req: Request, res: Response) => {
    res.json(await listKanvasProjects(config.workspaceDir).catch(() => []));
  });
  /** PNG of a board (whole page, or the graphic's exact size) or of one of its sections */
  app.get("/api/kanvas/png", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const rel = String(req.query.path ?? "");
    if (!isBoardPath(rel)) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    const device = isDevice(req.query.device) ? req.query.device : "pc";
    const w = Math.round(Number(req.query.w));
    const h = Math.round(Number(req.query.h));
    const fixed = w >= 16 && h >= 16 && w <= 8000 && h <= 8000;
    const n = Number(req.query.section);
    const section = Number.isInteger(n) && n >= 0 ? n : undefined;
    try {
      const shot = await shootBoard({
        root: config.workspaceDir,
        rel,
        width: fixed ? w : DEVICE_SIZE[device].w,
        height: fixed ? h : DEVICE_SIZE[device].h,
        fullPage: !fixed,
        section,
        format: "png",
      });
      res.setHeader("Cache-Control", "no-store");
      res.type("image/png").send(shot.data);
    } catch (e) {
      const msg =
        e instanceof NoBrowserError
          ? pick(lang, "Butuh Chrome, Edge, atau Brave di PC ini untuk membuat gambar.", "Chrome, Edge or Brave is needed on this PC to make the picture.")
          : e instanceof RangeError
            ? pick(lang, "Section itu tidak ada lagi.", "That section no longer exists.")
            : pick(lang, `Gagal membuat gambar: ${(e as Error)?.message ?? e}`, `Could not make the picture: ${(e as Error)?.message ?? e}`);
      res.status(e instanceof NoBrowserError ? 503 : 400).json({ error: msg });
    }
  });

  /** Error text of a failed Kanvas download / copy */
  const exportError = (lang: UiLang | undefined, e: unknown): { status: number; error: string } => {
    if (e instanceof NoBrowserError) return { status: 503, error: pick(lang, "Butuh Chrome, Edge, atau Brave di PC ini untuk membuat file unduhan.", "Chrome, Edge or Brave is needed on this PC to make the download.") };
    if (e instanceof RangeError) return { status: 400, error: pick(lang, "Bagian itu tidak ada lagi. Muat ulang papannya lalu coba lagi.", "That part no longer exists. Reload the board and try again.") };
    if (e instanceof ExportError)
      return {
        status: 400,
        error:
          e.code === "frame"
            ? pick(lang, "Bingkai perangkat hanya untuk PNG atau JPG dari seluruh papan.", "Device frames are only for PNG or JPG of the whole board.")
            : pick(lang, "Pilihan unduhan tidak valid.", "Invalid download options."),
      };
    return { status: 400, error: pick(lang, `Gagal membuat file: ${(e as Error)?.message ?? e}`, `Could not make the file: ${(e as Error)?.message ?? e}`) };
  };
  /** Download options from a query string / JSON body (null = not a board) */
  const exportOptions = (q: Record<string, unknown>, rel: string): ExportOptions => {
    const device = isDevice(q.device) ? q.device : "pc";
    const w = Math.round(Number(q.w));
    const h = Math.round(Number(q.h));
    const fixed = w >= 16 && h >= 16 && w <= 8000 && h <= 8000 ? { w, h } : undefined;
    const part = q.part === "screen" || q.part === "section" || q.part === "part" ? q.part : "page";
    const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
    return {
      root: config.workspaceDir,
      rel,
      device,
      ...(fixed ? { fixed } : {}),
      part,
      ...(part === "section" ? { section: num(q.section) } : {}),
      ...(part === "part" ? { id: num(q.id), tag: String(q.tag ?? "") } : {}),
      format: isExportFormat(q.format) ? q.format : "png",
      scale: Number(q.scale) || 1,
      transparent: q.transparent === true || q.transparent === "1" || q.transparent === "true",
      ...(isDeviceFrame(q.frame) ? { frame: q.frame } : {}),
    };
  };
  /** One download of a board: PNG / JPG / PDF / SVG, 1x–3x, see-through, device frame, page / screen / section / part */
  app.get("/api/kanvas/export", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const rel = String(req.query.path ?? "");
    if (!isBoardPath(rel)) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    try {
      const r = await exportBoard(exportOptions(req.query as Record<string, unknown>, rel));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Kanvas-Scale", String(r.scale));
      res.type(r.mimeType).send(r.data);
    } catch (e) {
      const { status, error } = exportError(lang, e);
      res.status(status).json({ error });
    }
  });
  /** Several boards in one ZIP (the same options for each; at most 24 boards) */
  app.post("/api/kanvas/export-zip", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const boards = (Array.isArray(body.boards) ? body.boards : [])
      .map((b) => (b && typeof b === "object" ? (b as Record<string, unknown>) : {}))
      .filter((b) => typeof b.path === "string" && isBoardPath(b.path))
      .slice(0, 24);
    if (!boards.length) {
      res.status(400).json({ error: pick(lang, "Tidak ada papan untuk diunduh.", "No boards to download.") });
      return;
    }
    try {
      const files: ZipEntry[] = [];
      let scale = Infinity;
      for (const b of boards) {
        const o = exportOptions({ ...body, w: b.w, h: b.h, part: body.part === "screen" ? "screen" : "page" }, String(b.path));
        const r = await exportBoard(o);
        scale = Math.min(scale, r.scale);
        const ext = o.format;
        const label = typeof b.name === "string" ? b.name : "";
        files.push({ name: label ? exportName(`x/${label}`, ext) : exportName(String(b.path), ext), data: r.data });
      }
      const names = uniqueNames(files.map((f) => f.name));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Kanvas-Scale", String(scale));
      res.type("application/zip").send(makeZip(files.map((f, i) => ({ name: names[i]!, data: f.data }))));
    } catch (e) {
      const { status, error } = exportError(lang, e);
      res.status(status).json({ error });
    }
  });
  /** GIF / MP4 of a board: started in the background, the Kanvas asks for the progress, then fetches the file */
  const recordJobs = new RecordJobs();
  const recordError = (lang: UiLang | undefined, e: unknown): { status: number; error: string } => {
    if (e instanceof RecordError) {
      if (e.code === "busy") return { status: 409, error: pick(lang, "Masih ada rekaman lain yang berjalan. Tunggu sampai selesai.", "Another recording is still running. Wait until it is done.") };
      if (e.code === "codec")
        return { status: 503, error: pick(lang, "Browser di PC ini tidak bisa membuat video MP4. Coba GIF, atau perbarui Chrome / Edge.", "The browser on this PC cannot make MP4 videos. Try GIF, or update Chrome / Edge.") };
      return { status: 400, error: pick(lang, "Rekaman dibatalkan.", "Recording cancelled.") };
    }
    return exportError(lang, e);
  };
  app.post("/api/kanvas/record", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const q = (req.body ?? {}) as Record<string, unknown>;
    const rel = String(q.path ?? "");
    if (!isBoardPath(rel)) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    const w = Math.round(Number(q.w));
    const h = Math.round(Number(q.h));
    const fixed = w >= 16 && h >= 16 && w <= 8000 && h <= 8000 ? { w, h } : undefined;
    try {
      const job = recordJobs.start({
        root: config.workspaceDir,
        rel,
        device: isDevice(q.device) ? q.device : "pc",
        ...(fixed ? { fixed } : {}),
        format: isRecordFormat(q.format) ? q.format : "gif",
        seconds: Number(q.seconds),
        speed: Number(q.speed),
        size: isRecordSize(q.size) ? q.size : "m",
        scroll: q.scroll === true,
      });
      res.json({ id: job.id, total: job.total });
    } catch (e) {
      const { status, error } = recordError(lang, e);
      res.status(status).json({ error });
    }
  });
  app.get("/api/kanvas/record/:id", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const job = recordJobs.get(String(req.params.id));
    if (!job) {
      res.status(404).json({ error: pick(lang, "Rekaman tidak ditemukan.", "Recording not found.") });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ state: job.state, done: job.done, total: job.total, ...(job.state === "error" ? { error: recordError(lang, job.error).error } : {}) });
  });
  app.get("/api/kanvas/record/:id/file", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const r = recordJobs.take(String(req.params.id));
    if (!r) {
      res.status(404).json({ error: pick(lang, "Rekaman belum selesai atau sudah diambil.", "The recording is not finished or was already fetched.") });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (r.codec) res.setHeader("X-Kanvas-Codec", r.codec);
    res.type(r.mimeType).send(r.data);
  });
  app.delete("/api/kanvas/record/:id", (req: Request, res: Response) => {
    res.json({ ok: recordJobs.cancel(String(req.params.id)) });
  });
  /** Jadikan website: the chosen board of each page becomes a website folder (plain HTML or a Vite project) */
  app.post("/api/kanvas/site", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    try {
      const site = normalizeSite((req.body ?? {}) as Record<string, unknown>);
      res.json(await buildSite(config.workspaceDir, site, lang));
    } catch (e) {
      const { status, error } = siteErrorText(lang, e);
      res.status(status).json({ error, ...(e instanceof SiteError ? { code: e.code } : {}) });
    }
  });
  /** Salin kode: a section's HTML (as written in the file) with the CSS that styles it */
  app.get("/api/kanvas/code", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const rel = String(req.query.path ?? "");
    const id = Number(req.query.id);
    const tag = String(req.query.tag ?? "");
    if (!isBoardPath(rel) || !Number.isInteger(id) || id < 0 || !/^[a-z][a-z0-9-]*$/i.test(tag)) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    try {
      const code = await sectionCode(config.workspaceDir, rel, id, tag);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ...code, text: codeText(code) });
    } catch (e) {
      const { status, error } = exportError(lang, e);
      res.status(e instanceof RangeError ? 409 : status).json({ error });
    }
  });

  /**
   * Direct edit of a board (text, colour, font, size, alignment, delete, duplicate, section order / height, empty
   * space) or "undo" of the last one. Only board files inside desain/<project>/ are changed.
   */
  app.post("/api/kanvas/edit", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const rel = String(req.body?.path ?? "");
    if (!isBoardPath(rel) || !(await designWritable(config.workspaceDir, rel))) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    const abs = path.join(config.workspaceDir, rel);
    try {
      const cur = await readFileAsync(abs, "utf8");
      if (req.body?.undo === true) {
        const step = boardUndo.popStep(abs, cur);
        if (step === undefined || step === "changed") {
          res.status(409).json({
            code: "noundo",
            error:
              step === "changed"
                ? pick(
                    lang,
                    "Papan ini sudah diubah lagi (misalnya oleh AI), jadi Batalkan tidak dipakai supaya perubahan itu tidak hilang. Untuk mundur, pakai tombol Kembalikan di chat.",
                    "This board was changed again (for example by the AI), so Undo is skipped to keep that change. To go back, use Restore in the chat."
                  )
                : pick(lang, "Tidak ada lagi yang bisa dibatalkan di papan ini.", "Nothing more to undo on this board."),
          });
          return;
        }
        // Other files of that edit (the board's own stylesheets of a recolour), only when nobody changed them since
        for (const f of step.also) {
          const now = await readFileAsync(f.file, "utf8").catch(() => null);
          if (now === f.next) await writeFileAsync(f.file, f.prev, "utf8");
        }
        await writeFileAsync(abs, step.prev, "utf8");
        res.json({ ok: true, select: null, undo: boardUndo.size(abs, step.prev), updatedAt: Math.round((await statAsync(abs)).mtimeMs) });
        return;
      }
      const edit = sanitizeBoardEdit(req.body?.edit);
      if (!edit) {
        res.status(400).json({ error: pick(lang, "Perubahan ini tidak bisa dipakai.", "This change cannot be used.") });
        return;
      }
      const out = applyBoardEdit(cur, edit, lang);
      // Tweaks recolour: the board's own stylesheets (next to it in the same project) change along with it
      const also: { file: string; prev: string; next: string }[] = [];
      if (edit.op === "recolor") {
        const from = parseColor(edit.from)!;
        const to = parseColor(edit.to)!;
        for (const href of localStylesheets(cur)) {
          const relCss = path.posix.normalize(path.posix.join(path.posix.dirname(rel), href));
          if (relCss.split("/")[1] !== rel.split("/")[1] || !(await designWritable(config.workspaceDir, relCss))) continue;
          const file = path.join(config.workspaceDir, relCss);
          const prev = await readFileAsync(file, "utf8").catch(() => null);
          if (prev === null || prev.length > 2 * 1024 * 1024) continue;
          const r = recolorCss(prev, from, to);
          if (r.n) also.push({ file, prev, next: r.text });
        }
        for (const f of also) await writeFileAsync(f.file, f.next, "utf8");
      }
      if (out.html !== cur || also.length) {
        await writeFileAsync(abs, out.html, "utf8");
        boardUndo.push(abs, cur, out.html, also);
      }
      res.json({ ok: true, select: out.select, undo: boardUndo.size(abs, out.html), changed: out.html !== cur || also.length > 0, updatedAt: Math.round((await statAsync(abs)).mtimeMs) });
    } catch (e) {
      if (e instanceof BoardEditError) {
        const msg =
          e.code === "stale"
            ? pick(lang, "Papan ini baru saja berubah. Sudah dimuat ulang, silakan pilih lagi.", "This board just changed. It was reloaded, please select again.")
            : e.code === "mixed"
              ? pick(lang, "Teks ini bercampur dengan bagian lain. Klik bagian yang lebih kecil, atau minta AI mengubahnya.", "This text is mixed with other parts. Click a smaller part, or ask the AI to change it.")
              : e.code === "siblings"
                ? pick(lang, "Section ini tidak bisa dipindah ke sana.", "This section cannot be moved there.")
                : pick(lang, "Perubahan ini tidak bisa dipakai.", "This change cannot be used.");
        res.status(e.code === "stale" ? 409 : 400).json({ error: msg, code: e.code });
        return;
      }
      res.status(500).json({ error: pick(lang, `Gagal mengubah papan: ${(e as Error)?.message ?? e}`, `Could not change the board: ${(e as Error)?.message ?? e}`) });
    }
  });

  /** Bingkai: a new empty board (new page, new direction of a page, or a new project) */
  app.post("/api/kanvas/frame", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const np = b.newProject as Record<string, unknown> | undefined;
    try {
      // An existing project must really be inside desain/ (no symlink leading elsewhere)
      if (typeof b.project === "string" && !(await designWritable(config.workspaceDir, `${KANVAS_DIR}/${b.project}/kanvas.json`))) throw new FrameError("project");
      const out = await createFrame(config.workspaceDir, {
        ...(typeof b.project === "string" ? { project: b.project } : {}),
        ...(np && typeof np === "object" ? { newProject: { name: String(np.name ?? ""), kind: np.kind === "app" || np.kind === "graphic" ? np.kind : "web" } } : {}),
        target: b.target === "direction" ? "direction" : "page",
        ...(typeof b.dir === "string" ? { dir: b.dir } : {}),
        ...(typeof b.page === "string" ? { page: b.page } : {}),
        name: typeof b.name === "string" ? b.name : "",
        w: Number(b.w),
        h: Number(b.h),
        lang,
      });
      if (!(await designWritable(config.workspaceDir, out.path))) throw new FrameError("invalid");
      res.json({ ok: true, ...out });
    } catch (e) {
      const code = e instanceof FrameError ? e.code : "";
      const msg =
        code === "project"
          ? pick(lang, "Proyek desain itu tidak ditemukan.", "That design project was not found.")
          : code === "page"
            ? pick(lang, "Halaman itu tidak ditemukan.", "That page was not found.")
            : code === "dir"
              ? pick(lang, "Arah desain itu tidak ditemukan.", "That design direction was not found.")
              : pick(lang, `Gagal membuat bingkai: ${(e as Error)?.message ?? e}`, `Could not make the frame: ${(e as Error)?.message ?? e}`);
      res.status(code ? 400 : 500).json({ error: msg, code });
    }
  });

  /** A picture for a board (Tambah → Unggah gambar): saved next to the board in img/, returns its relative path */
  const rawAsset = express.raw({ type: () => true, limit: 15 * 1024 * 1024 });
  app.post("/api/kanvas/asset", rawAsset, async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const rel = String(req.query.path ?? "");
    if (!isBoardPath(rel) || !(await designWritable(config.workspaceDir, rel))) {
      res.status(400).json({ error: pick(lang, "Bukan papan Kanvas.", "Not a Kanvas board.") });
      return;
    }
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const head = data.subarray(0, 16);
    const ext =
      head[0] === 0x89 && head.toString("latin1", 1, 4) === "PNG"
        ? "png"
        : head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
          ? "jpg"
          : head.toString("latin1", 0, 4) === "GIF8"
            ? "gif"
            : head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP"
              ? "webp"
              : head.toString("latin1", 4, 12) === "ftypavif"
                ? "avif"
                : null;
    if (!ext) {
      res.status(400).json({ error: pick(lang, "Pilih gambar PNG, JPG, WebP, GIF, atau AVIF.", "Pick a PNG, JPG, WebP, GIF or AVIF picture.") });
      return;
    }
    try {
      const dir = path.join(config.workspaceDir, path.dirname(rel), "img");
      await mkdirAsync(dir, { recursive: true });
      const name = await assetName(dir, String(req.query.name ?? ""), ext);
      const relImg = `${path.posix.dirname(rel)}/img/${name}`;
      if (!(await designWritable(config.workspaceDir, relImg))) throw new Error("path");
      await writeFileAsync(path.join(dir, name), data);
      res.json({ ok: true, src: `img/${name}` });
    } catch (e) {
      res.status(500).json({ error: pick(lang, `Gagal menyimpan gambar: ${(e as Error)?.message ?? e}`, `Could not save the picture: ${(e as Error)?.message ?? e}`) });
    }
  });

  // ---------- Kanvas stage 6a: sticky notes, Pen strokes, moodboards ----------
  const notesError = (lang: UiLang | undefined, e: unknown): { status: number; error: string } => {
    if (e instanceof NotesError) {
      if (e.code === "project") return { status: 404, error: pick(lang, "Proyek Kanvas tidak ditemukan.", "Kanvas project not found.") };
      if (e.code === "image") return { status: 400, error: pick(lang, "Pilih gambar PNG, JPG, WebP, GIF, atau AVIF.", "Pick a PNG, JPG, WebP, GIF or AVIF picture.") };
      if (e.code === "moodboard") return { status: 400, error: pick(lang, "Paling banyak 20 moodboard per proyek.", "At most 20 moodboards per project.") };
      if (e.code === "url") return { status: 400, error: pick(lang, "Masukkan alamat website yang valid (misalnya https://linear.app).", "Enter a valid website address (for example https://linear.app).") };
      if (e.code === "blocked") return { status: 403, error: pick(lang, "Alamat lokal atau domain yang diblokir tidak bisa diambil.", "Local addresses or blocked domains cannot be fetched.") };
      if (e.code === "fetch") return { status: 502, error: pick(lang, "Website ini belum bisa diambil. Periksa alamatnya atau koneksi internet.", "Could not fetch this website. Check the address or internet connection.") };
      return { status: 413, error: pick(lang, "Catatan dan coretan terlalu banyak. Hapus sebagian dulu.", "Too many notes and strokes. Delete some first.") };
    }
    return { status: 500, error: pick(lang, `Gagal menyimpan: ${(e as Error)?.message ?? e}`, `Could not save: ${(e as Error)?.message ?? e}`) };
  };
  app.get("/api/kanvas/project-style", async (req: Request, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await readProjectStyle(config.workspaceDir, String(req.query.project ?? "")));
    } catch (e) {
      const { status, error } = notesError(reqLang(req), e);
      res.status(status).json({ error });
    }
  });
  app.post("/api/kanvas/project-style", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.json(await applyProjectStyle(config.workspaceDir, String(b.project ?? ""), b.style ?? {}));
    } catch (e) {
      const { status, error } = notesError(lang, e);
      res.status(status).json({ error });
    }
  });
  app.get("/api/kanvas/notes", async (req: Request, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await readNotes(config.workspaceDir, String(req.query.project ?? "")));
    } catch (e) {
      const { status, error } = notesError(reqLang(req), e);
      res.status(status).json({ error });
    }
  });
  app.put("/api/kanvas/notes", async (req: Request, res: Response) => {
    try {
      res.json(await writeNotes(config.workspaceDir, String(req.query.project ?? ""), req.body));
    } catch (e) {
      const { status, error } = notesError(reqLang(req), e);
      res.status(status).json({ error });
    }
  });
  app.post("/api/kanvas/moodboard", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.json(
        await addMoodboard(config.workspaceDir, {
          ...(typeof b.project === "string" ? { project: b.project } : {}),
          ...(typeof b.projectName === "string" ? { projectName: b.projectName } : {}),
          name: typeof b.name === "string" ? b.name : "",
          lang,
        })
      );
    } catch (e) {
      const { status, error } = notesError(lang, e);
      res.status(status).json({ error });
    }
  });
  app.post("/api/kanvas/moodboard/image", rawAsset, async (req: Request, res: Response) => {
    try {
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res.json({ src: await saveMoodImage(config.workspaceDir, String(req.query.project ?? ""), data, String(req.query.name ?? "")) });
    } catch (e) {
      const { status, error } = notesError(reqLang(req), e);
      res.status(status).json({ error });
    }
  });
  app.post("/api/kanvas/moodboard/url", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.json(
        await captureWebsiteReference(config.workspaceDir, {
          project: String(b.project ?? ""),
          moodboardId: String(b.moodboardId ?? ""),
          url: String(b.url ?? ""),
          lang,
        })
      );
    } catch (e) {
      const { status, error } = notesError(lang, e);
      res.status(status).json({ error });
    }
  });

  // ---------- Kanvas stage 6b: existing projects (dev server + preview proxy + direct edits to the source) ----------
  const devServers = new DevServers(config.workspaceDir);
  const devUndo = new Map<string, { file: string; before: string; after: string }[]>();
  const devProject = async (dir: unknown) => {
    const abs = await devDir(config.workspaceDir, String(dir ?? ""));
    const p = await inspectDevProject(config.workspaceDir, abs);
    if (!p) throw new DevError("project");
    return p;
  };
  const devFail = (res: Response, lang: UiLang | undefined, e: unknown) => {
    if (e instanceof DevError) {
      if (e.code === "node")
        return res.status(424).json({
          error: pick(lang, "Node.js belum terpasang di PC ini. Pasang dulu dari nodejs.org (versi LTS), lalu buka ulang Raffia.", "Node.js is not installed on this PC. Install it from nodejs.org (the LTS version), then reopen Raffia."),
          problem: "node",
        });
      return res.status(404).json({ error: pick(lang, "Proyek tidak ditemukan, atau bukan proyek Vite / Next.js / HTML.", "Project not found, or not a Vite / Next.js / HTML project.") });
    }
    if (e instanceof DevEditError) {
      const msg = {
        notfound: pick(lang, "Bagian ini tidak ketemu di file (mungkin filenya baru berubah). Pilih lagi.", "This part was not found in the file (it may have just changed). Pick it again."),
        dynamic: pick(lang, "Bagian ini diisi oleh kode, bukan teks atau kelas biasa. Ubah lewat chat: tekan Minta AI.", "This part comes from code, not plain text or classes. Change it through the chat: press Ask AI."),
        value: pick(lang, "Nilainya tidak valid.", "That value is not valid."),
        selfclosing: pick(lang, "Elemen ini tidak punya teks.", "This element has no text."),
      }[e.code];
      return res.status(422).json({ error: msg, code: e.code });
    }
    return res.status(500).json({ error: (e as Error)?.message ?? String(e) });
  };
  app.get("/api/kanvas/dev/projects", async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await findDevProjects(config.workspaceDir));
  });
  app.get("/api/kanvas/dev/status", async (req: Request, res: Response) => {
    try {
      const p = await devProject(req.query.dir);
      res.setHeader("Cache-Control", "no-store");
      res.json({ project: p, status: devServers.status(p.dir) });
    } catch (e) {
      devFail(res, reqLang(req), e);
    }
  });
  app.post("/api/kanvas/dev/start", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const p = await devProject(b.dir);
      const mode = normalizeAccessMode(b.mode);
      if (p.kind !== "static" && b.approved !== true) {
        // The first npm install is asked (minutes, internet), except in Full access; Baca saja asks for any command
        const policy = checkShellCommand(p.needsInstall ? "npm install" : "npm run dev", mode, config.workspaceDir);
        if ((p.needsInstall && mode !== "danger-full-access") || !policy.ok) {
          res.status(409).json({
            need: "approve",
            install: p.needsInstall,
            outside: !policy.ok,
            error: p.needsInstall
              ? pick(lang, "Proyek ini perlu npm install dulu (sekali saja). Bisa beberapa menit dan butuh internet.", "This project needs npm install first (once). It can take a few minutes and needs the internet.")
              : pick(lang, "Mode Baca saja: menjalankan proyek perlu izin sekali.", "Read-only mode: running the project needs a one-time permission."),
          });
          return;
        }
      }
      res.json({ project: p, status: await devServers.start(p, { install: true }) });
    } catch (e) {
      devFail(res, lang, e);
    }
  });
  app.post("/api/kanvas/dev/stop", async (req: Request, res: Response) => {
    try {
      const p = await devProject((req.body as Record<string, unknown> | undefined)?.dir);
      res.json({ ok: devServers.stop(p.dir) });
    } catch (e) {
      devFail(res, reqLang(req), e);
    }
  });
  app.get("/api/kanvas/dev/inspect", async (req: Request, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const p = await devProject(req.query.dir);
      const projAbs = path.resolve(config.workspaceDir, p.dir);
      const m = /^(.+):(\d+):(\d+)$/.exec(String(req.query.src ?? ""));
      if (!m) {
        res.json({ staticText: false });
        return;
      }
      const file = path.isAbsolute(m[1]!) ? path.resolve(m[1]!) : path.resolve(projAbs, m[1]!);
      const real = await fs.promises.realpath(file).catch(() => null);
      const realProj = await fs.promises.realpath(projAbs);
      if (!real || !real.startsWith(realProj + path.sep) || /[\\/]node_modules[\\/]/.test(real) || !/\.(jsx|tsx|js|ts)$/.test(real)) {
        res.json({ staticText: false });
        return;
      }
      const source = await fs.promises.readFile(real, "utf8");
      res.json(
        inspectDevElement(source, {
          line: Number(m[2]),
          col: Number(m[3]),
          tag: String(req.query.tag ?? ""),
          old: typeof req.query.text === "string" ? req.query.text : "",
        })
      );
    } catch {
      res.json({ staticText: false });
    }
  });
  app.post("/api/kanvas/dev/edit", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      if (normalizeAccessMode(b.mode) === "read-only") {
        res.status(403).json({ error: pick(lang, "Mode Baca saja tidak mengubah file. Ganti mode akses ke Workspace dulu.", "Read-only mode does not change files. Switch the access mode to Workspace first.") });
        return;
      }
      const p = await devProject(b.dir);
      const projAbs = path.resolve(config.workspaceDir, p.dir);
      const m = /^(.+):(\d+):(\d+)$/.exec(String(b.src ?? ""));
      const op = String(b.op) as DevEditOp;
      if (!m || !["text", "color", "background", "fontSize", "padding", "margin", "gap", "display", "move"].includes(op)) throw new DevEditError("value");
      const file = path.isAbsolute(m[1]!) ? path.resolve(m[1]!) : path.resolve(projAbs, m[1]!);
      const real = await fs.promises.realpath(file).catch(() => null);
      const realProj = await fs.promises.realpath(projAbs);
      if (!real || !real.startsWith(realProj + path.sep) || /[\\/]node_modules[\\/]/.test(real) || !/\.(jsx|tsx|js|ts)$/.test(real)) throw new DevEditError("notfound");
      const before = await fs.promises.readFile(real, "utf8");
      const detail = applyDevEditDetailed(before, {
        line: Number(m[2]),
        col: Number(m[3]),
        tag: String(b.tag ?? ""),
        op,
        value: String(b.value ?? ""),
        old: typeof b.old === "string" ? b.old : "",
        tailwind: p.tailwind,
      });
      const after = detail.code;
      if (after !== before) {
        await fs.promises.writeFile(real, after, "utf8");
        const stack = devUndo.get(p.dir) ?? [];
        stack.push({ file: real, before, after });
        devUndo.set(p.dir, stack.slice(-20));
      }
      const newSrc = detail.newPos ? `${m[1]!}:${detail.newPos.line}:${detail.newPos.col}` : undefined;
      res.json({
        changed: after !== before,
        file: path.relative(config.workspaceDir, real).split(path.sep).join("/"),
        undo: devUndo.get(p.dir)?.length ?? 0,
        ...(newSrc ? { newSrc } : {}),
      });
    } catch (e) {
      devFail(res, lang, e);
    }
  });
  app.post("/api/kanvas/dev/undo", async (req: Request, res: Response) => {
    try {
      const p = await devProject((req.body as Record<string, unknown> | undefined)?.dir);
      const stack = devUndo.get(p.dir) ?? [];
      const last = stack[stack.length - 1];
      if (last) {
        // Only when the file is still exactly as the edit left it (the AI or an editor may have changed it since)
        const now = await fs.promises.readFile(last.file, "utf8").catch(() => null);
        if (now !== last.after) {
          devUndo.delete(p.dir);
          res.status(409).json({
            error: pick(reqLang(req), "File sudah berubah lagi setelah itu (mungkin oleh AI atau editor), jadi tidak dibatalkan. Minta AI kalau perlu dikembalikan.", "The file changed again after that (maybe by the AI or an editor), so nothing was undone. Ask the AI if it needs to go back."),
            undo: 0,
          });
          return;
        }
        stack.pop();
        await fs.promises.writeFile(last.file, last.before, "utf8");
      }
      res.json({ undone: !!last, undo: stack.length });
    } catch (e) {
      devFail(res, reqLang(req), e);
    }
  });

  // ---------- Tool Confirmation ----------
  app.post("/api/confirm/:id", (req: Request, res: Response) => {
    const resolver = pendingConfirms.get(req.params.id);
    if (!resolver) {
      res.status(404).json({
        error: pick(reqLang(req), "Permintaan izin ini sudah kedaluwarsa atau tidak ditemukan.", "This approval request expired or was not found."),
      });
      return;
    }
    pendingConfirms.delete(req.params.id);
    const approved = req.body?.approved === true;
    resolver(approved, approved && req.body?.all === true, approved && req.body?.remember === true);
    res.json({ ok: true });
  });

  // "Approve all" off again: the reply's next approvals are asked as usual
  app.delete("/api/conversations/:id/auto-approve", (req: Request, res: Response) => {
    const run = runningChats.get(req.params.id);
    if (run) run.autoApprove = false;
    res.json({ ok: true, running: Boolean(run) });
  });

  // ---------- Summarize now (older messages → summary) ----------
  /** Who writes the summaries: Settings → "Model peringkas", else the chat's own model (sizes follow the chat's model) */
  const summarizer = (
    model: string,
    providerId: string | undefined,
    endpoint: LlmEndpoint | undefined
  ): { model: string; providerId: string | undefined; endpoint?: LlmEndpoint; chatModel: string } => {
    const a = getSettings().agent;
    if (a.compactModel && !deps.streamFn) {
      try {
        const pid = a.compactProviderId || undefined;
        return { model: a.compactModel, providerId: pid, endpoint: endpointOf(resolveProvider(store, pid)), chatModel: model };
      } catch {
        /* the chosen provider is gone: the chat's own model writes it */
      }
    } else if (a.compactModel) return { model: a.compactModel, providerId: a.compactProviderId || providerId, endpoint, chatModel: model };
    return { model, providerId, endpoint, chatModel: model };
  };

  /** Model used in Mode Rencana (#31): Settings → "Mode Rencana", else the chat's own model */
  const planner = (
    model: string,
    providerId: string,
    endpoint: LlmEndpoint | undefined
  ): { model: string; providerId: string; endpoint?: LlmEndpoint } => {
    const a = getSettings().agent;
    if (a.planModel && !deps.streamFn) {
      try {
        const pid = a.planProviderId || undefined;
        return { model: a.planModel, providerId: pid ?? "", endpoint: endpointOf(resolveProvider(store, pid)) };
      } catch {
        /* chosen plan provider is gone: fall back to chat model */
      }
    } else if (a.planModel) {
      return { model: a.planModel, providerId: a.planProviderId || providerId, endpoint };
    }
    return { model, providerId, endpoint };
  };

  // Pin a message: it always reaches the model, even after a summary or when old messages are left out
  app.post("/api/conversations/:id/messages/:mid/pin", (req: Request, res: Response) => {
    const ok = store.setMessagePinned(req.params.id, Number(req.params.mid), req.body?.pinned !== false);
    if (!ok) {
      res.status(404).json({ error: pick(reqLang(req), "Pesan tidak ditemukan.", "Message not found.") });
      return;
    }
    res.json({ ok: true });
  });

  // ---------- "Sesi terpisah": the session in its own git worktree ----------
  const worktreeConv = (req: Request, res: Response): Conversation | null => {
    const conv = store.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: pick(reqLang(req), "Sesi tidak ditemukan.", "Session not found.") });
      return null;
    }
    return conv;
  };
  const worktreeFail = (res: Response, e: unknown) =>
    res.status(e instanceof WorktreeError ? 400 : 500).json({ error: (e as Error)?.message ?? String(e) });
  app.get("/api/conversations/:id/worktree", async (req: Request, res: Response) => {
    const conv = worktreeConv(req, res);
    if (!conv) return;
    const body: WorktreeResponse = { conversation: conv, ...(conv.worktree ? await worktreeStatus(conv.worktree).catch(() => ({})) : {}) };
    res.json(body);
  });
  app.post("/api/conversations/:id/worktree", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const conv = worktreeConv(req, res);
    if (!conv) return;
    if (conv.worktree) {
      res.json({ conversation: conv } satisfies WorktreeResponse);
      return;
    }
    if (runningChats.has(conv.id)) {
      res.status(409).json({ error: pick(lang, "Sesi ini masih berjalan. Tunggu selesai atau hentikan dulu.", "This session is still running. Wait for it or stop it first.") });
      return;
    }
    try {
      const workDir = conv.workspaceDir && isDirectory(conv.workspaceDir) ? conv.workspaceDir : config.workspaceDir;
      const wt = await createWorktree(conv.id, workDir, config.worktreeDir, lang);
      store.setWorktree(conv.id, { ...wt, ...(conv.workspaceDir ? { prevDir: conv.workspaceDir } : {}) });
      res.json({ conversation: store.getConversation(conv.id)! } satisfies WorktreeResponse);
    } catch (e) {
      worktreeFail(res, e);
    }
  });
  app.post("/api/conversations/:id/worktree/merge", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const conv = worktreeConv(req, res);
    if (!conv) return;
    if (!conv.worktree) {
      res.status(400).json({ error: pick(lang, "Sesi ini tidak memakai sesi terpisah.", "This session doesn't use a separate worktree.") });
      return;
    }
    if (runningChats.has(conv.id)) {
      res.status(409).json({ error: pick(lang, "Sesi ini masih berjalan. Tunggu selesai atau hentikan dulu.", "This session is still running. Wait for it or stop it first.") });
      return;
    }
    try {
      const r = await mergeWorktree(conv.worktree, `Raffia: ${conv.title}`.slice(0, 200), lang);
      if (!r.conflicts) store.setWorktree(conv.id, null, conv.worktree.prevDir ?? null);
      res.json({ conversation: store.getConversation(conv.id)!, ...r } satisfies WorktreeResponse);
    } catch (e) {
      worktreeFail(res, e);
    }
  });
  app.delete("/api/conversations/:id/worktree", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const conv = worktreeConv(req, res);
    if (!conv) return;
    if (!conv.worktree) {
      res.json({ conversation: conv } satisfies WorktreeResponse);
      return;
    }
    if (runningChats.has(conv.id)) {
      res.status(409).json({ error: pick(lang, "Sesi ini masih berjalan. Tunggu selesai atau hentikan dulu.", "This session is still running. Wait for it or stop it first.") });
      return;
    }
    try {
      await removeWorktree(conv.worktree, "discard");
      store.setWorktree(conv.id, null, conv.worktree.prevDir ?? null);
      res.json({ conversation: store.getConversation(conv.id)! } satisfies WorktreeResponse);
    } catch (e) {
      worktreeFail(res, e);
    }
  });

  // /goal: "Lanjutkan" on a paused goal (new rounds + token budget), and stopping a goal
  app.post("/api/conversations/:id/goal/continue", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const conv = store.getConversation(req.params.id);
    if (!conv?.goal || conv.goal.status === "done") {
      res.status(404).json({ error: pick(lang, "Tidak ada target yang bisa dilanjutkan.", "There is no goal to continue.") });
      return;
    }
    const goal = resumeGoal(conv.goal, goalTokensUsed(conv.usage), getSettings().agent);
    store.setGoal(conv.id, goal);
    const body: GoalContinueResponse = { goal, prompt: resumePrompt(goal, lang) };
    res.json(body);
  });
  app.delete("/api/conversations/:id/goal", (req: Request, res: Response) => {
    const conv = store.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: pick(reqLang(req), "Sesi tidak ditemukan.", "Session not found.") });
      return;
    }
    store.setGoal(conv.id, null);
    res.json({ ok: true });
  });

  // "Ingat lagi semua": the summary goes away, the model sees every message word for word again
  app.post("/api/conversations/:id/uncompact", (req: Request, res: Response) => {
    const convId = req.params.id;
    if (!store.getConversation(convId)) {
      res.status(404).json({ error: pick(reqLang(req), "Percakapan tidak ditemukan.", "Conversation not found.") });
      return;
    }
    if (runningChats.has(convId)) {
      res.status(409).json({ error: pick(reqLang(req), "Sesi ini masih berjalan. Tunggu selesai atau hentikan dulu.", "This session is still running. Wait for it or stop it first.") });
      return;
    }
    store.clearSummary(convId);
    res.json({ ok: true });
  });

  app.post("/api/conversations/:id/compact", async (req: Request, res: Response) => {
    const convId = req.params.id;
    if (!store.getConversation(convId)) {
      res.status(404).json({ error: "Percakapan tidak ditemukan." });
      return;
    }
    if (runningChats.has(convId)) {
      res.status(409).json({ error: "Sesi ini masih menjalankan pesan sebelumnya. Tunggu selesai atau hentikan dulu." });
      return;
    }
    const providerId = String(req.body?.providerId ?? "").trim();
    const model = String(req.body?.model ?? "").trim() || (!providerId || providerId === ENV_PROVIDER_ID ? config.llmModel.trim() : "");
    if (!model) {
      res.status(400).json({ error: "Model LLM belum dipilih. Ketik/pilih model di composer atau set LLM_MODEL di file .env." });
      return;
    }
    let endpoint: { baseUrl: string; apiKey: string } | undefined;
    if (!deps.streamFn || providerId) {
      try {
        const resolved = resolveProvider(store, providerId);
        endpoint = endpointOf(resolved);
      } catch (e) {
        if (!deps.streamFn) {
          res.status(400).json({ error: (e as Error).message });
          return;
        }
      }
    }
    try {
      let usage: ConversationUsage | undefined;
      const sum = summarizer(model, providerId, endpoint);
      const r = await compactConversation({
        store,
        convId,
        model: sum.model,
        endpoint: sum.endpoint,
        chatModel: sum.chatModel,
        streamFn: deps.streamFn,
        settings: getSettings().agent,
        force: true,
        dropOnly: req.body?.mode === "drop",
        lang: reqLang(req),
        ...(tokenRatios.has(convId) ? { tokenRatio: tokenRatios.get(convId) } : {}),
        onUsage: (u) => (usage = store.addConversationUsage(convId, u, { model: sum.model, providerId: sum.providerId }) ?? usage),
      });
      const body: CompactResponse = {
        ...(r
          ? { compacted: true, fromTurnId: r.fromTurnId, summaryChars: r.summaryChars, count: r.count, ...(r.droppedAll ? { droppedAll: true } : {}), ...(r.error ? { error: r.error } : {}) }
          : { compacted: false }),
        ...(usage ? { usage } : {}),
      };
      res.json(body);
    } catch (e) {
      res.status(502).json({ error: pick(reqLang(req), `Gagal meringkas: ${(e as Error)?.message ?? e}`, `Could not summarize: ${(e as Error)?.message ?? e}`) });
    }
  });

  // ---------- "/btw": a side question (no tools, nothing saved, the running turn goes on) ----------
  app.post("/api/conversations/:id/btw", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const convId = req.params.id;
    if (!store.getConversation(convId)) {
      res.status(404).json({ error: pick(lang, "Percakapan tidak ditemukan.", "Conversation not found.") });
      return;
    }
    const body = (req.body ?? {}) as Partial<BtwRequest>;
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question) {
      res.status(400).json({ error: pick(lang, "Tulis pertanyaannya setelah /btw.", "Type your question after /btw.") });
      return;
    }
    const providerId = String(body.providerId ?? "").trim();
    const model = String(body.model ?? "").trim() || (!providerId || providerId === ENV_PROVIDER_ID ? config.llmModel.trim() : "");
    if (!model) {
      res.status(400).json({ error: pick(lang, "Model LLM belum dipilih. Pilih model di kolom chat dulu.", "No model selected. Pick a model in the chat box first.") });
      return;
    }
    let endpoint: { baseUrl: string; apiKey: string } | undefined;
    if (!deps.streamFn || providerId) {
      try {
        const resolved = resolveProvider(store, providerId);
        endpoint = endpointOf(resolved);
      } catch (e) {
        if (!deps.streamFn) {
          res.status(400).json({ error: localize((e as Error).message, lang) });
          return;
        }
      }
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    // Closing the box (or a new /btw) closes the connection: the model call stops too
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    const send = (e: BtwEvent) => {
      if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    try {
      const answer = await askBtw({
        store,
        convId,
        question,
        model,
        endpoint,
        streamFn: deps.streamFn,
        signal: abort.signal,
        settings: getSettings().agent,
        running: runningChats.has(convId),
        liveText: runningChats.get(convId)?.live,
        lang,
        onText: (text) => send({ type: "text", text }),
        // The tokens count toward the session's totals (the row under the chat box)
        onUsage: (u) => {
          const total = store.addConversationUsage(convId, u, { model, providerId });
          if (total) send({ type: "usage", total });
        },
      });
      if (abort.signal.aborted) return;
      if (!answer) send({ type: "error", message: pick(lang, "Model tidak memberi jawaban. Coba lagi.", "The model gave no answer. Try again.") });
      else send({ type: "done" });
    } catch (e) {
      if (!abort.signal.aborted) send({ type: "error", message: localize((e as Error)?.message ?? String(e), lang) });
    } finally {
      res.end();
    }
  });

  // ---------- Questions from the agent (ask_user) ----------
  app.post("/api/ask/:id", (req: Request, res: Response) => {
    const pending = pendingAsks.get(req.params.id);
    if (!pending) {
      res.status(404).json({ error: "Pertanyaan ini sudah kedaluwarsa atau sudah dijawab." });
      return;
    }
    pendingAsks.delete(req.params.id);
    const body = (req.body ?? {}) as AskResponse;
    pending.resolve(body.skipped ? null : normalizeAnswers(pending.questions, body.answers));
    res.json({ ok: true });
  });

  // ---------- Chat (SSE) ----------
  /** Longest unsaved reply text kept for "/btw" (the end is kept) */
  const LIVE_TEXT_MAX = 8_000;
  /** Saves each agent step (assistant text, tool call, tool result) of one chat. */
  const persistStep =
    (convId: string, onFinal?: (messageId: number) => void) =>
    (step: StepRecord) => {
      if (step.role === "user") {
        // A steering message read between two steps: stored as the user's message (marked, it is not a new turn)
        store.addMessage(convId, "user", step.content, null, null, null, null, JSON.stringify({ steered: true }));
      } else if (step.role === "assistant" && step.toolName) {
        store.addMessage(convId, "assistant", step.content, step.toolName, JSON.stringify(step.toolArgs ?? {}), null, step.toolCallId ?? null);
      } else if (step.role === "tool") {
        // Diffs are stored without the full file texts (hunks only)
        const metaObj = {
          ...(step.diffs?.length ? { diffs: step.diffs.map(lightDiff) } : {}),
          ...(step.outcome ? { outcome: step.outcome } : {}),
          ...(step.sub ? { sub: { steps: step.sub.steps, ...(step.sub.model ? { model: step.sub.model } : {}) } } : {}),
        };
        const meta = Object.keys(metaObj).length ? JSON.stringify(metaObj) : null;
        store.addMessage(convId, "tool", "", null, null, step.toolResult ?? "", step.toolCallId ?? null, meta);
      } else {
        const id = store.addMessage(convId, "assistant", step.content, null, null, null, null, step.limit ? limitMeta(step.limitDone) : null);
        onFinal?.(id);
      }
    };

  // ---------- Memory (Settings → Memori) ----------
  const memoryError = (res: Response, e: unknown) => {
    res.status(e instanceof MemoryError ? 400 : 500).json({ error: (e as Error)?.message ?? String(e) });
  };
  app.get("/api/memory", (_req: Request, res: Response) => {
    res.json(memoryState());
  });
  app.patch("/api/memory", (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      setMemoryConfig({
        ...(typeof b.enabled === "boolean" ? { enabled: b.enabled } : {}),
        ...(typeof b.autoSave === "boolean" ? { autoSave: b.autoSave } : {}),
      })
    );
  });
  app.post("/api/memory", (req: Request, res: Response) => {
    try {
      const { item, duplicate } = addMemory((req.body ?? {}).text, "user");
      res.status(duplicate ? 200 : 201).json(item);
    } catch (e) {
      memoryError(res, e);
    }
  });
  app.patch("/api/memory/:id", (req: Request, res: Response) => {
    try {
      res.json(updateMemory(req.params.id, (req.body ?? {}).text));
    } catch (e) {
      memoryError(res, e);
    }
  });
  app.delete("/api/memory/:id", (req: Request, res: Response) => {
    try {
      deleteMemory(req.params.id);
      res.status(204).end();
    } catch (e) {
      memoryError(res, e);
    }
  });
  app.delete("/api/memory", (_req: Request, res: Response) => {
    clearMemories();
    res.status(204).end();
  });

  // ---------- Scheduled tasks (Settings → Tugas terjadwal) ----------
  const runScheduled: ScheduleRunner = async (task, signal) => {
    let endpoint: { baseUrl: string; apiKey: string } | undefined;
    if (!deps.streamFn || task.providerId) {
      try {
        const r = resolveProvider(store, task.providerId);
        endpoint = endpointOf(r);
      } catch (e) {
        if (!deps.streamFn) throw e;
      }
    }
    const stamp = new Date().toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const folderId = task.folderId && store.listFolders().some((f) => f.id === task.folderId) ? task.folderId : null;
    await startBackground();
    const conv = store.createConversation(folderId, `⏰ ${task.name} · ${stamp}`.slice(0, 90), task.accessMode);
    const turnId = store.addMessage(conv.id, "user", task.prompt);
    let failure: string | null = null;
    const changedFiles = new Set<string>();
    let replyText = "";
    try {
      replyText = await runAgent({
        messages: store.getAgentMessages(conv.id),
        model: task.model,
        endpoint,
        mode: task.accessMode,
        workspaceDir: config.workspaceDir,
        signal,
        // Nobody is watching: anything that needs approval is refused, and the model is told so.
        confirm: async () => false,
        systemNote:
          `This is an unattended scheduled task ("${task.name}"), not a live chat: nobody can answer questions or approve actions right now ` +
          "(approval requests are refused automatically). Do the task with the tools you may use, then write the result as a clear, self-contained report. " +
          "If there are genuinely no findings, issues, or changes to report, end your reply with [NO_FINDINGS]. Do not ask follow-up questions.",
        chat: { model: task.model, providerId: task.providerId, folderId, conversationId: conv.id, scheduled: true },
        streamFn: deps.streamFn,
        onEvent: (e) => {
          if (e.type === "error") failure = e.message;
          else if (e.type === "usage") store.addConversationUsage(conv.id, e, { model: e.model ?? task.model, providerId: e.model ? (e.providerId ?? task.providerId) : task.providerId });
          else if (e.type === "tool_result" && e.diffs?.length) {
            for (const d of e.diffs) changedFiles.add(d.path);
            sharedEdits.note(conv.id, config.workspaceDir, e.diffs);
          }
        },
        resolveEndpoint: (id) => {
          const r = resolveProvider(store, id);
          return endpointOf(r);
        },
        onStep: persistStep(conv.id),
        checkpoint: (op) => recordCheckpoint(store, conv.id, turnId, op),
      });
    } catch (e) {
      failure = failure || ((e as Error)?.message ?? String(e));
    }
    const inboxItem = scheduleInbox.record({
      taskId: task.id,
      taskName: task.name,
      conversationId: conv.id,
      replyText: failure || replyText,
      changedFilesCount: changedFiles.size,
      hadError: Boolean(failure),
    });
    if (inboxItem.autoArchived) {
      store.updateConversation(conv.id, { silent: true });
    }
    if (failure) {
      store.addMessage(conv.id, "assistant", `⚠️ Tugas terjadwal gagal: ${failure}`);
      throw new Error(failure);
    }
    return { conversationId: conv.id };
  };
  if (deps.scheduler !== undefined) {
    setScheduler(deps.scheduler);
  } else {
    const sched = new Scheduler({ store, run: runScheduled });
    setScheduler(sched);
    sched.start();
  }
  // ---------- Settings → Data (backup & restore) ----------
  /** Everything that caches stored data reads it again after a restore. */
  const afterRestore = async (): Promise<{ missingPlugins: string[] }> => {
    loadSettings(store);
    setSearchStatusStore(store);
    setMemoryStore(store);
    setUpdateStore(store);
    setContextWindowStore(store);
    resetKeyPool();
    resetConfigUndo();
    setSshStore(store);
    scheduleInbox.load();
    getScheduler()?.reload();
    await mcp?.reload();
    if (plugins) await plugins.reloadAll();
    return { missingPlugins: plugins ? await plugins.missingPackages() : [] };
  };
  if (deps.backup === null) {
    setBackups(null);
  } else {
    const b = new BackupManager({
      store,
      skillsDir: () => getSkills().dir,
      dir: deps.backupDir ?? config.backupDir,
      appVersion: currentVersion(),
      onRestored: afterRestore,
    });
    setBackups(b);
    if (deps.store === undefined) b.start();
  }
  const backups = (): BackupManager => {
    const b = getBackups();
    if (!b) throw new BackupError("Backup tidak aktif.", 503);
    return b;
  };
  const backupError = (res: Response, e: unknown) => {
    if (!(e instanceof BackupError)) console.warn("[backup]", e);
    res.status(e instanceof BackupError ? e.status : 500).json({ error: (e as Error)?.message ?? String(e) });
  };
  const sendBackupFile = (res: Response, name: string, data: Buffer) => {
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("X-Backup-Name", name);
    res.setHeader("Cache-Control", "no-store");
    res.send(data);
  };
  const rawBackup = express.raw({ type: () => true, limit: "1gb" });
  const uploaded = (req: Request): Buffer => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new BackupError("File backup kosong.");
    return req.body;
  };
  /** The password of an encrypted upload travels in a header (URI-encoded), never in the URL. */
  const passwordHeader = (req: Request): string | undefined => {
    const v = req.header("X-Backup-Password");
    if (!v) return undefined;
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };

  app.get("/api/backup", async (_req: Request, res: Response) => {
    try {
      res.json(await backups().state());
    } catch (e) {
      backupError(res, e);
    }
  });
  app.patch("/api/backup", async (req: Request, res: Response) => {
    try {
      res.json(await backups().setConfig((req.body ?? {}) as Record<string, unknown>));
    } catch (e) {
      backupError(res, e);
    }
  });
  // Download a portable backup (POST: the password is in the body)
  app.post("/api/backup", async (req: Request, res: Response) => {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const { name, data } = await backups().download({
        includeSecrets: b.includeSecrets === true,
        password: typeof b.password === "string" ? b.password : undefined,
        ui: cleanUi(b.ui),
      });
      sendBackupFile(res, name, data);
    } catch (e) {
      backupError(res, e);
    }
  });
  app.post("/api/backup/local", async (req: Request, res: Response) => {
    try {
      res.status(201).json(await backups().createLocal("manual", cleanUi((req.body ?? {}).ui)));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.post("/api/backup/inspect", rawBackup, (req: Request, res: Response) => {
    try {
      res.json(inspectBackup(uploaded(req)));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.post("/api/backup/restore", rawBackup, async (req: Request, res: Response) => {
    try {
      res.json(await backups().restore(uploaded(req), passwordHeader(req)));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.get("/api/backup/files/:name", async (req: Request, res: Response) => {
    try {
      sendBackupFile(res, req.params.name, await backups().readLocal(req.params.name));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.post("/api/backup/files/:name/inspect", async (req: Request, res: Response) => {
    try {
      res.json(inspectBackup(await backups().readLocal(req.params.name)));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.post("/api/backup/files/:name/restore", async (req: Request, res: Response) => {
    try {
      const pw = (req.body ?? {}).password;
      res.json(await backups().restoreLocal(req.params.name, typeof pw === "string" ? pw : undefined));
    } catch (e) {
      backupError(res, e);
    }
  });
  app.delete("/api/backup/files/:name", async (req: Request, res: Response) => {
    try {
      await backups().deleteLocal(req.params.name);
      res.json({ ok: true });
    } catch (e) {
      backupError(res, e);
    }
  });

  const scheduleError = (res: Response, e: unknown) => {
    res.status(e instanceof ScheduleError ? e.status : 500).json({ error: (e as Error)?.message ?? String(e) });
  };
  const scheduler = () => {
    const s = getScheduler();
    if (!s) throw new ScheduleError("Penjadwal tidak aktif.", 503);
    return s;
  };
  app.get("/api/schedules", (_req: Request, res: Response) => {
    try {
      const s = scheduler();
      res.json(s.list().map((t) => ({ ...t, ...(s.isRunning(t.id) ? { lastStatus: "running" } : {}) })));
    } catch (e) {
      scheduleError(res, e);
    }
  });
  app.post("/api/schedules", (req: Request, res: Response) => {
    try {
      res.status(201).json(scheduler().create(req.body ?? {}));
    } catch (e) {
      scheduleError(res, e);
    }
  });
  app.patch("/api/schedules/:id", (req: Request, res: Response) => {
    try {
      res.json(scheduler().update(req.params.id, req.body ?? {}));
    } catch (e) {
      scheduleError(res, e);
    }
  });
  app.delete("/api/schedules/:id", (req: Request, res: Response) => {
    try {
      scheduler().remove(req.params.id);
      res.status(204).end();
    } catch (e) {
      scheduleError(res, e);
    }
  });
  app.post("/api/schedules/:id/run", (req: Request, res: Response) => {
    try {
      const s = scheduler();
      void s.runNow(req.params.id);
      res.status(202).json(s.get(req.params.id));
    } catch (e) {
      scheduleError(res, e);
    }
  });

  // ---------- #5 Scheduled task result inbox ----------
  app.get("/api/schedules/inbox", (_req: Request, res: Response) => {
    res.json(scheduleInbox.list());
  });

  app.post("/api/schedules/inbox/:id/action", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const action = String(req.body?.action ?? "");
    if (!["accept", "revise", "discard", "archive"].includes(action)) {
      res.status(400).json({ error: pick(lang, "Aksi tidak dikenal.", "Unknown action.") });
      return;
    }
    const feedback = typeof req.body?.feedback === "string" ? req.body.feedback.trim() : "";
    try {
      const item = scheduleInbox.act(
        req.params.id,
        action as "accept" | "revise" | "discard" | "archive",
        feedback,
        lang
      );
      if (action === "discard") {
        // Discarding stops any running turn and removes the generated scheduled conversation so unwanted runs don't clutter history
        const conv = store.getConversation(item.conversationId);
        if (conv) {
          const running = runningChats.get(conv.id);
          if (running) {
            running.abort();
            await Promise.race([running.done, new Promise((r) => setTimeout(r, 3_000))]);
          }
          store.deleteConversation(conv.id);
        }
      } else if (action === "revise" && feedback && req.body?.runFollowUp !== false) {
        const task = getScheduler()?.get(item.taskId);
        const conv = store.getConversation(item.conversationId);
        let fallbackModel = "";
        if (!task && conv) {
          for (const r of store.getMessageRows(conv.id).reverse()) {
            if (r.role === "assistant" && r.tool_meta) {
              try {
                const parsed = JSON.parse(r.tool_meta) as { replyModel?: string };
                if (parsed.replyModel) {
                  fallbackModel = parsed.replyModel;
                  break;
                }
              } catch {
                /* ignore */
              }
            }
          }
        }
        const revModel = task?.model || (typeof req.body?.model === "string" ? req.body.model.trim() : "") || fallbackModel;
        const revProviderId = task?.providerId ?? (typeof req.body?.providerId === "string" ? req.body.providerId : undefined);
        const revName = task?.name ?? item.taskName;
        if (conv && revModel && !runningChats.has(conv.id)) {
          store.updateConversation(conv.id, { silent: false });
          const ac = new AbortController();
          let finishRev = () => {};
          const revRunning = {
            signal: ac.signal,
            done: new Promise<void>((r) => (finishRev = r)),
            steer: [] as string[],
            autoApprove: false,
            live: "",
            workDir: conv.workspaceDir || config.workspaceDir,
            editedFiles: new Set<string>(),
            abort: () => ac.abort(),
          };
          runningChats.set(conv.id, revRunning);
          void (async () => {
            const startedAt = Date.now();
            let finalId: number | undefined;
            try {
              let endpoint: { baseUrl: string; apiKey: string } | undefined;
              if (!deps.streamFn || revProviderId) {
                try {
                  endpoint = endpointOf(resolveProvider(store, revProviderId));
                } catch {
                  /* fallback */
                }
              }
              const revTurn = store.addMessage(conv.id, "user", feedback);
              const changed = new Set<string>();
              let errMsgText: string | null = null;
              const reply = await runAgent({
                messages: store.getAgentMessages(conv.id),
                model: revModel,
                endpoint,
                mode: conv.accessMode ?? task?.accessMode ?? "workspace-write",
                workspaceDir: conv.workspaceDir || config.workspaceDir,
                signal: ac.signal,
                ...(conv.sshTargetId ? { sshTargetId: conv.sshTargetId } : {}),
                confirm: async () => false,
                systemNote: `Follow-up revision requested by the user on scheduled task "${revName}". Apply the requested changes clearly.`,
                chat: { model: revModel, providerId: revProviderId, folderId: conv.folderId, conversationId: conv.id, scheduled: true },
                streamFn: deps.streamFn,
                resolveEndpoint: (id) => endpointOf(resolveProvider(store, id)),
                onEvent: (ev) => {
                  if (ev.type === "error") errMsgText = ev.message;
                  else if (ev.type === "usage") store.addConversationUsage(conv.id, ev, { model: ev.model ?? revModel, providerId: ev.model ? (ev.providerId ?? revProviderId) : revProviderId });
                  else if (ev.type === "tool_result" && ev.diffs?.length) {
                    for (const d of ev.diffs) {
                      changed.add(d.path);
                      revRunning.editedFiles.add(d.path);
                    }
                  }
                },
                onStep: persistStep(conv.id, (id) => (finalId = id)),
                checkpoint: (op) => recordCheckpoint(store, conv.id, revTurn, op),
              });
              if (finalId !== undefined) {
                store.mergeMessageMeta(finalId, { workedMs: Math.max(0, Date.now() - startedAt), replyModel: revModel });
              } else if (errMsgText) {
                store.addMessage(conv.id, "assistant", `⚠️ ${errMsgText}`);
              }
              const revItem = scheduleInbox.record({
                taskId: item.taskId,
                taskName: `${revName} (revisi)`,
                conversationId: conv.id,
                replyText: errMsgText || reply,
                changedFilesCount: changed.size,
                hadError: Boolean(errMsgText),
              });
              if (revItem.autoArchived) store.updateConversation(conv.id, { silent: true });
            } catch {
              /* recorded if reached */
            } finally {
              runningChats.delete(conv.id);
              finishRev();
            }
          })();
        }
      }
      res.json(item);
    } catch (e) {
      res.status(404).json({ error: (e as Error).message });
    }
  });

  // ---------- #9 Remote SSH server targets & background jobs ----------
  app.get("/api/ssh/targets", (_req: Request, res: Response) => {
    res.json(listSshTargets(store));
  });

  app.post("/api/ssh/targets", (req: Request, res: Response) => {
    const lang = reqLang(req);
    try {
      res.status(201).json(saveSshTarget(store, req.body ?? {}, undefined, lang));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.patch("/api/ssh/targets/:id", (req: Request, res: Response) => {
    const lang = reqLang(req);
    const existing = getSshTarget(store, req.params.id);
    if (!existing) {
      res.status(404).json({ error: pick(lang, "Server SSH tidak ditemukan.", "SSH server not found.") });
      return;
    }
    try {
      res.json(saveSshTarget(store, { ...existing, ...(req.body ?? {}) }, req.params.id, lang));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/ssh/targets/:id", (req: Request, res: Response) => {
    deleteSshTarget(store, req.params.id);
    res.status(204).end();
  });

  app.post("/api/ssh/targets/:id/test", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const target = getSshTarget(store, req.params.id);
    if (!target) {
      res.status(404).json({ error: pick(lang, "Server SSH tidak ditemukan.", "SSH server not found.") });
      return;
    }
    res.json(await testSshTarget(target, lang));
  });

  app.get("/api/ssh/jobs", (_req: Request, res: Response) => {
    res.json(listStoredSshJobs(store));
  });

  app.get("/api/ssh/jobs/:jobId", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    try {
      res.json(await checkSshJob(store, req.params.jobId, lang));
    } catch (e) {
      res.status(404).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/ssh/jobs/:jobId", (req: Request, res: Response) => {
    deleteSshJob(store, req.params.jobId);
    res.status(204).end();
  });

  app.delete("/api/ssh/jobs", (_req: Request, res: Response) => {
    deleteSshJob(store);
    res.status(204).end();
  });

  // ---------- #17 External Claude Code & Cursor skill/MCP discovery ----------
  app.get("/api/discovery/external", async (_req: Request, res: Response) => {
    const installedSkills = (await getSkills().list().catch(() => [])).map((s) => s.id);
    const existingMcp = mcp ? mcp.state().servers.map((s) => s.name) : [];
    res.json(
      discoverExternalConfigs({
        workspaceDir: config.workspaceDir,
        installedSkillIds: installedSkills,
        existingMcpNames: existingMcp,
      })
    );
  });

  app.post("/api/discovery/import-skill", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    const id = String(req.body?.id ?? "").trim();
    if (!id) {
      res.status(400).json({ error: pick(lang, "id wajib diisi.", "id is required.") });
      return;
    }
    try {
      res.json(await importDiscoveredSkill(id, { workspaceDir: config.workspaceDir, skills: getSkills(), lang }));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/discovery/import-mcp", async (req: Request, res: Response) => {
    const lang = reqLang(req);
    if (!mcp) {
      res.status(503).json({ error: pick(lang, "MCP tidak aktif.", "MCP is disabled.") });
      return;
    }
    const id = String(req.body?.id ?? "").trim();
    if (!id) {
      res.status(400).json({ error: pick(lang, "id wajib diisi.", "id is required.") });
      return;
    }
    try {
      res.json(await importDiscoveredMcp(id, { workspaceDir: config.workspaceDir, mcp, lang }));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---------- App updates (desktop: GitHub Releases) ----------
  app.get("/api/update", async (req: Request, res: Response) => {
    try {
      res.json(req.query.check === "1" ? await checkForUpdate({ force: true, fetchImpl: deps.fetchImpl }) : updateInfo());
    } catch (e) {
      res.status(500).json({ error: (e as Error)?.message ?? String(e) });
    }
  });
  app.patch("/api/update", async (req: Request, res: Response) => {
    try {
      const b = (req.body ?? {}) as Record<string, unknown>;
      setUpdateConfig({
        ...(typeof b.autoCheck === "boolean" ? { autoCheck: b.autoCheck } : {}),
        ...(typeof b.autoInstall === "boolean" ? { autoInstall: b.autoInstall } : {}),
        ...(typeof b.repo === "string" ? { repo: b.repo } : {}),
        ...(b.token === null || typeof b.token === "string" ? { token: b.token as string | null } : {}),
      });
      res.json(await checkForUpdate({ force: true, fetchImpl: deps.fetchImpl }));
    } catch (e) {
      res.status(400).json({ error: (e as Error)?.message ?? String(e) });
    }
  });

  // Desktop shell only (in-app updates): repo, resolved GitHub token, "install automatically".
  // Unknown to everyone else: answers 404 without the per-launch key.
  app.get("/api/desktop/update-feed", async (req: Request, res: Response) => {
    if (!desktopKeyMatches(req.header("X-Raffia-Desktop-Key"))) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(await desktopFeed());
  });

  // Desktop shell only: is an agent working? "Restart now" (update) and Quit wait for / ask about it.
  app.get("/api/desktop/busy", (req: Request, res: Response) => {
    if (!desktopKeyMatches(req.header("X-Raffia-Desktop-Key"))) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const chats = runningChats.size;
    const checks = runningChecks.size;
    const schedules = getScheduler()?.busy() ? 1 : 0;
    const out: DesktopBusy = { busy: chats + checks + schedules > 0, chats, checks, schedules };
    res.json(out);
  });

  app.post("/api/chat", async (req: Request, res: Response) => {
    // "Worked for …" under the reply: from the request to the end of the turn
    const turnStartedAt = Date.now();
    const body = (req.body ?? {}) as ChatRequest;
    const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];

    if (!rawMessage && attachments.length === 0 && !body.retryTurn && !body.codeReview) {
      res.status(400).json({ error: "Pesan kosong." });
      return;
    }

    // One turn at a time per session (two tabs / PC + phone would interleave the history). A turn that was just
    // stopped is still winding down for a moment: wait for it before refusing.
    const convKey = typeof body.conversationId === "string" ? body.conversationId : "";
    if (convKey && runningChats.has(convKey)) {
      // The stop of the previous turn may still be on its way (closed connection not noticed yet): give it 1 s
      // to arrive, then up to 5 s to wind down.
      const started = Date.now();
      for (;;) {
        const cur = runningChats.get(convKey);
        if (!cur) break;
        const waited = Date.now() - started;
        if (waited > 5_000 || (!cur.signal.aborted && waited > 1_000)) break;
        await Promise.race([cur.done, new Promise((r) => setTimeout(r, 100))]);
      }
      // Everything from here to registering the turn is synchronous, so no other request can slip in between.
      if (runningChats.has(convKey)) {
        res.status(409).json({ error: "Sesi ini masih menjalankan pesan sebelumnya. Tunggu selesai atau hentikan dulu." });
        return;
      }
    }

    // Editing a sent message: the turn it replaces must be one of this session's own turns
    const editTurnId = body.edit ? turnParam(body.edit.turnId) : undefined;
    if (body.edit) {
      const rows = convKey && editTurnId ? store.getMessageRows(convKey) : [];
      if (!rows.some((r) => r.id === editTurnId && isTurnStart(r))) {
        res.status(404).json({ error: pick(reqLang(req), "Pesan yang mau diedit tidak ditemukan. Muat ulang chat lalu coba lagi.", "The message to edit was not found. Reload the chat and try again.") });
        return;
      }
    }

    // Retrying one reply with another model (#30): keeps the user message and archives the previous reply version
    const retryTurnId = !body.edit && body.retryTurn ? turnParam(body.retryTurn.turnId) : undefined;
    const retryUserRow =
      body.retryTurn && convKey && retryTurnId
        ? store.getMessageRows(convKey).find((r) => r.id === retryTurnId && isTurnStart(r))
        : undefined;
    if (body.retryTurn && !retryUserRow) {
      res.status(404).json({ error: pick(reqLang(req), "Jawaban yang mau diulang tidak ditemukan. Muat ulang chat lalu coba lagi.", "The reply to retry was not found. Reload the chat and try again.") });
      return;
    }

    // Code editors (ACP) send their project folder: it must be an existing absolute folder on this PC
    let requestedDir: string | null = null;
    if (typeof body.workspaceDir === "string" && body.workspaceDir.trim()) {
      const raw = body.workspaceDir.trim();
      if (!path.isAbsolute(raw) || !isDirectory(raw)) {
        res.status(400).json({ error: pick(reqLang(req), `Folder proyek tidak ditemukan: ${raw}`, `Project folder not found: ${raw}`) });
        return;
      }
      requestedDir = path.resolve(raw);
    }

    const providerId = (body.providerId ?? "").trim();
    const effectiveModel =
      (body.model ?? "").trim() || (!providerId || providerId === ENV_PROVIDER_ID ? config.llmModel.trim() : "");
    if (!effectiveModel) {
      res.status(400).json({
        error:
          "Model LLM belum dipilih. Ketik/pilih model di composer atau set LLM_MODEL di file .env.",
      });
      return;
    }

    let endpoint: { baseUrl: string; apiKey: string } | undefined;
    if (!deps.streamFn || providerId) {
      try {
        const resolved = resolveProvider(store, providerId);
        endpoint = endpointOf(resolved);
      } catch (e) {
        // Keep the old .env behaviour for streamFn mocks; real requests fail early with a clear message.
        if (!deps.streamFn) {
          res.status(400).json({ error: (e as Error).message });
          return;
        }
      }
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const abortController = new AbortController();
    let runningId: string | null = null;
    let finishTurn = () => {};
    res.on("close", () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const lang = reqLang(req);
    const send = (e: ChatEvent) => {
      if (res.writableEnded) return;
      if (lang !== "id") {
        if (e.type === "confirm_request" && e.reason) e = { ...e, reason: localize(e.reason, lang) };
        else if (e.type === "error") e = { ...e, message: localize(e.message, lang) };
      }
      res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    };

    try {
      const ALLOWED_IMG_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
      const userImages: { mimeType: string; data: string }[] = [];
      for (const a of attachments) {
        if (!Array.isArray(a?.images)) continue;
        for (const img of a.images) {
          if (userImages.length >= 8) break;
          if (
            img &&
            typeof img.mimeType === "string" &&
            ALLOWED_IMG_MIMES.has(img.mimeType) &&
            typeof img.data === "string" &&
            img.data.length > 0 &&
            img.data.length <= 2_500_000
          ) {
            userImages.push({ mimeType: img.mimeType, data: img.data });
          }
        }
      }
      const attachmentBlock = attachments.length
        ? "\n\n" +
          attachments
            .map((a) => {
              if (a.kind === "video" && a.images?.length) {
                const dur = typeof a.durationSec === "number" && a.durationSec > 0 ? `, ${Math.round(a.durationSec)}s` : "";
                return `--- Video: ${a.name} (${a.images.length} frames extracted${dur}) ---`;
              }
              if (a.kind === "image" && a.images?.length) {
                return `--- Image: ${a.name} ---`;
              }
              return `--- File: ${a.name} ---\n${String(a.content ?? "").slice(0, 12_000)}`;
            })
            .join("\n\n")
        : "";
      const defaultPrompt = body.codeReview
        ? pick(lang, "Periksa perubahan yang belum di-commit sebelum selesai.", "Review uncommitted changes before finishing.")
        : "";
      const composedUserMessage = retryUserRow
        ? retryUserRow.content
        : (rawMessage || defaultPrompt || `${pick(lang, "Lampiran", "Attachments")}: ${attachments.map((a) => a.name).join(", ")}`) + attachmentBlock;
      const titleSeed = (rawMessage || defaultPrompt || attachments[0]?.name || pick(lang, "Percakapan baru", "New conversation")).slice(0, 48);

      const accessMode = normalizeAccessMode(body.accessMode, body.trusted);
      const requestedSsh =
        body.sshTargetId !== undefined
          ? typeof body.sshTargetId === "string" && body.sshTargetId.trim()
            ? body.sshTargetId.trim()
            : null
          : undefined;
      let conv = body.conversationId ? store.getConversation(body.conversationId) : undefined;
      if (!conv) {
        // An unknown UUID keeps its id: code editors (ACP) pick the session id before the first message
        const initialSsh = requestedSsh !== undefined ? requestedSsh : getDefaultSshTarget(store)?.id ?? null;
        conv = store.createConversation(body.folderId ?? null, titleSeed, accessMode, requestedDir, body.conversationId, initialSsh);
      } else {
        const retitle = NEW_CHAT_TITLES.has(conv.title) && store.getMessageRows(conv.id).length === 0;
        const moveDir = requestedDir !== null && conv.workspaceDir !== requestedDir;
        const moveSsh = requestedSsh !== undefined && (conv.sshTargetId ?? null) !== requestedSsh;
        const unSilence = Boolean(conv.silent);
        const nextAccess = body.codeReview ? (conv.accessMode ?? accessMode) : accessMode;
        if (retitle || conv.accessMode !== nextAccess || moveDir || moveSsh || unSilence) {
          conv =
            store.updateConversation(conv.id, {
              ...(retitle ? { title: titleSeed } : {}),
              accessMode: nextAccess,
              ...(moveDir ? { workspaceDir: requestedDir } : {}),
              ...(moveSsh ? { sshTargetId: requestedSsh } : {}),
              ...(unSilence ? { silent: false } : {}),
            }) ?? conv;
        }
      }

      send({ type: "conversation", conversation: conv });

      // A session started from a code editor keeps working in its project folder (also when continued in the app)
      const workDir = conv.workspaceDir || config.workspaceDir;
      if (conv.workspaceDir && !isDirectory(conv.workspaceDir)) {
        send({
          type: "error",
          message: pick(
            lang,
            `Folder proyek sesi ini tidak ada lagi: ${conv.workspaceDir}. Buka lagi proyeknya di editor, atau mulai sesi baru.`,
            `This session's project folder no longer exists: ${conv.workspaceDir}. Reopen the project in the editor, or start a new session.`
          ),
        });
        return;
      }

      const running = {
        signal: abortController.signal,
        done: new Promise<void>((r) => (finishTurn = r)),
        steer: [] as string[],
        autoApprove: false,
        live: "",
        workDir,
        editedFiles: new Set<string>(),
        abort: () => {
          send({ type: "notice", code: "pc_stopped" });
          abortController.abort();
        },
      };
      const priorAltReplies: AltReply[] = [];
      if (editTurnId) {
        // The session counts as busy while the old part is taken away (restoring files takes a moment)
        runningId = conv.id;
        runningChats.set(conv.id, running);
        const cut = await restoreFrom(store, conv.id, editTurnId, { truncate: true, files: body.edit?.restoreFiles === true, lang });
        if (!cut.truncated) throw new Error(pick(lang, "Pesan yang mau diedit tidak ditemukan.", "The message to edit was not found."));
        send({ type: "edit", restored: cut.restored, failed: cut.failed });
      } else if (retryTurnId && retryUserRow) {
        runningId = conv.id;
        runningChats.set(conv.id, running);
        const prevMsgs = store.getDisplayMessages(conv.id);
        const uIdx = prevMsgs.findIndex((m) => m.role === "user" && m.turnId === retryTurnId);
        if (uIdx >= 0) {
          let prevReply = undefined as (typeof prevMsgs)[number] | undefined;
          for (let j = uIdx + 1; j < prevMsgs.length; j++) {
            const m = prevMsgs[j]!;
            if (m.role === "user" && !m.steered) break;
            if (m.role === "assistant") prevReply = m;
          }
          if (prevReply?.altReplies?.length) priorAltReplies.push(...prevReply.altReplies);
          if (prevReply && prevReply.content.trim()) {
            priorAltReplies.push({
              model: prevReply.replyModel || config.llmModel || "model",
              content: prevReply.content,
              ...(prevReply.workedMs !== undefined ? { workedMs: prevReply.workedMs } : {}),
              createdAt: Date.now(),
            });
          }
        }
        const cut = await restoreFrom(store, conv.id, retryTurnId, { truncate: true, files: true, lang });
        if (!cut.truncated) throw new Error(pick(lang, "Jawaban yang mau diulang tidak ditemukan.", "The reply to retry was not found."));
      }
      const userMeta = retryUserRow
        ? (retryUserRow.tool_meta ?? null)
        : userImages.length > 0
          ? JSON.stringify({ images: userImages })
          : null;
      const turnId = store.addMessage(conv.id, "user", composedUserMessage, null, null, null, null, userMeta);
      if (retryUserRow?.pinned) store.setMessagePinned(conv.id, turnId, true);
      // /goal: this message starts a goal; the session keeps going until the checker agrees (or a limit stops it)
      const goalText = typeof body.goal?.text === "string" ? body.goal.text.trim() : "";
      if (goalText) {
        const g = startGoal(goalText, body.goal?.check === true, turnId, goalTokensUsed(conv.usage), getSettings().agent);
        store.setGoal(conv.id, g);
        send({ type: "goal", goal: g });
      }
      // A new message moves the chat on: the last restore can no longer be undone.
      // An edit is the exception: its "Undo" brings the old part back until the next message.
      if (editTurnId) store.markRestoreUndoEdit(conv.id, turnId);
      else store.clearRestoreUndo(conv.id);
      send({ type: "turn", turnId });
      runningId = conv.id;
      runningChats.set(conv.id, running);
      // Near the context limit: summarize the older turns first, in pieces. If that fails, the older part not yet
      // summarized is left out with a marker (setting compactDropOnFail), or the chat goes on as it is.
      const sum = summarizer(effectiveModel, providerId, endpoint);
      const compactOpts: CompactOptions = {
        store,
        convId: conv.id,
        model: sum.model,
        endpoint: sum.endpoint,
        chatModel: sum.chatModel,
        streamFn: deps.streamFn,
        signal: abortController.signal,
        settings: getSettings().agent,
        overheadTokens: requestOverheadTokens(),
        lang,
        ...(tokenRatios.has(conv.id) ? { tokenRatio: tokenRatios.get(conv.id) } : {}),
        onUsage: (u) => send({ type: "usage", ...u, total: store.addConversationUsage(conv.id, u, { model: sum.model, providerId: sum.providerId }) }),
        onProgress: (p) => send({ type: "compact", status: "progress", done: p.done, total: p.total }),
      };
      const agentSettings = getSettings().agent;
      if (agentSettings.compactAsk && agentSettings.autoCompact && shouldCompact(compactOpts)) {
        // "Tanya dulu": nothing is summarized or left out yet; the app offers it (old tool output is still trimmed)
        send({ type: "compact", status: "ask" });
      } else if (shouldCompact(compactOpts)) {
        send({ type: "compact", status: "start" });
        try {
          const r = await compactConversation(compactOpts);
          send(
            r
              ? {
                  type: "compact",
                  status: "done",
                  fromTurnId: r.fromTurnId,
                  summaryChars: r.summaryChars,
                  ...(r.dropped ? { dropped: r.dropped } : {}),
                  ...(r.error ? { message: r.error } : {}),
                  count: r.count,
                  ...(r.droppedAll ? { droppedAll: true } : {}),
                }
              : { type: "compact", status: "skipped" }
          );
        } catch (e) {
          if (abortController.signal.aborted) throw e;
          send({ type: "compact", status: "failed", message: (e as Error)?.message ?? String(e) });
        }
      }
      const history = store.getAgentMessages(conv.id);
      if (userImages.length > 0 && history.length > 0) {
        const last = history[history.length - 1]!;
        if (last.role === "user") {
          history[history.length - 1] = { ...last, images: userImages };
        }
      }
      const storedSummary = store.getSummary(conv.id)?.content;
      // Pinned messages from before the summary stay with the model word for word
      const pins = storedSummary ? pinnedPrompt(store.pinnedBeforeSummary(conv.id)) : "";
      const summary = storedSummary && pins ? `${storedSummary}\n\n${pins}` : storedSummary;

      const confirm = (
        tool: string,
        action: string,
        args: Record<string, unknown>,
        reason?: string,
        extra?: { diffs?: FileDiff[]; remember?: ConfirmRemember; yesNo?: boolean; onExpire?: () => void; always?: boolean }
      ): Promise<boolean> => {
        // "Approve all" was chosen earlier in this reply: no need to ask again (risky PC steps still ask)
        if (running.autoApprove && !extra?.always && !abortController.signal.aborted) {
          send({ type: "confirm_auto", tool, action });
          return Promise.resolve(true);
        }
        const id = randomUUID();
        send({
          type: "confirm_request",
          id,
          tool,
          action,
          args,
          ...(reason ? { reason } : {}),
          ...(extra?.diffs?.length ? { diffs: extra.diffs } : {}),
          ...(extra?.remember?.site ? { remember: extra.remember.site } : {}),
          ...(extra?.yesNo ? { yesNo: true } : {}),
        });
        return new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            pendingConfirms.delete(id);
            // Not answered in time: the card goes away (answering it later would do nothing)
            send({ type: "confirm_expired", id });
            extra?.onExpire?.();
            resolve(false);
          }, CONFIRM_TIMEOUT_MS);

          pendingConfirms.set(id, (approved, all, remember) => {
            clearTimeout(timer);
            if (all) running.autoApprove = true;
            if (remember) extra?.remember?.onRemember();
            resolve(approved);
          });

          abortController.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              pendingConfirms.delete(id);
              resolve(false);
            },
            { once: true }
          );
        });
      };

      const ask = (questions: AskQuestion[]): Promise<AskAnswer[] | null> => {
        const id = randomUUID();
        send({ type: "ask_request", id, questions });
        return new Promise((resolve) => {
          const done = (answers: AskAnswer[] | null) => {
            clearTimeout(timer);
            pendingAsks.delete(id);
            resolve(answers);
          };
          const timer = setTimeout(() => done(null), ASK_TIMEOUT_MS);
          pendingAsks.set(id, { questions, resolve: done });
          abortController.signal.addEventListener("abort", () => done(null), { once: true });
        });
      };

      // Time spent waiting for the user (approvals, questions) is not "work"
      let waitedMs = 0;
      const timed =
        <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
        async (...a: A): Promise<R> => {
          const t0 = Date.now();
          try {
            return await fn(...a);
          } finally {
            waitedMs += Date.now() - t0;
          }
        };

      const convId = conv.id;
      const planMode = body.plan === true;
      // Mode Rencana (#31): uses its own configured model when set (unless explicitly retrying with a chosen model)
      const activeRun =
        planMode && !retryTurnId
          ? planner(effectiveModel, providerId, endpoint)
          : { model: effectiveModel, providerId, endpoint };

      // Dedicated AI self-review pass (#7: /periksa · /review)
      let reviewNote = "";
      if (body.codeReview) {
        const prep = await prepareCodeReview(workDir, lang);
        if (prep.status !== "ready") {
          const workedMs = Math.max(0, Date.now() - turnStartedAt);
          const id = store.addMessage(convId, "assistant", prep.message);
          store.mergeMessageMeta(id, {
            workedMs,
            replyModel: activeRun.model,
            ...(priorAltReplies.length ? { altReplies: priorAltReplies } : {}),
          });
          send({ type: "message_start" });
          send({ type: "token", text: prep.message });
          send({ type: "message_end" });
          send({ type: "reply_meta", replyModel: activeRun.model, ...(priorAltReplies.length ? { altReplies: priorAltReplies } : {}) });
          send({ type: "worked", ms: workedMs });
          return;
        }
        reviewNote = prep.prompt;
      }

      // Result files (right panel + chips under the reply): only for the workspace the panel shows
      const watchFiles = path.resolve(workDir) === path.resolve(config.workspaceDir);
      const edited = new Set<string>();
      const turnSteps: StepRecord[] = [];
      let finalId: number | undefined;
      let thoughtMs = 0;
      const sharedFiles: SharedFileWarning[] = [];
      const onEvent = (e: ChatEvent) => {
        if (e.type === "thought") thoughtMs += e.ms;
        if (e.type === "tool_result") {
          for (const d of e.diffs ?? []) {
            const abs = d.kind === "move" ? d.newAbsPath : d.kind === "delete" ? undefined : d.absPath;
            if (abs) {
              const rel = path.relative(workDir, abs);
              if (watchFiles) edited.add(rel);
              running.editedFiles.add(rel.split(path.sep).join("/"));
            }
          }
        }
        // The reply being written (not saved until the step ends): "/btw" can read it
        if (e.type === "token") running.live = (running.live + e.text).slice(-LIVE_TEXT_MAX);
        else if (e.type === "message_start") running.live = "";
        // Token use: saved on the session, the client gets the new totals
        if (e.type === "usage") {
          // A subagent on its own model is counted under that model on the usage page
          send({ ...e, total: store.addConversationUsage(convId, e, { model: e.model ?? activeRun.model, providerId: e.model ? (e.providerId ?? activeRun.providerId) : activeRun.providerId }) });
          return;
        }
        // Another chat changed the same file shortly before: a warning under this reply
        if (e.type === "tool_result" && e.diffs?.length) {
          const found = sharedEdits.note(convId, workDir, e.diffs);
          if (found.length) {
            for (const f of found) if (!sharedFiles.some((x) => x.path === f.path)) sharedFiles.push(f);
            send({ type: "shared_files", files: [...sharedFiles] });
          }
        }
        send(e);
      };
      // Files mentioned with @ go along with this turn (current contents), so the model needn't look them up first
      const mentionSource = retryUserRow ? composedUserMessage : rawMessage;
      const mentions = mentionSource.includes("@") ? await resolveMentions(workDir, mentionSource, lang).catch(() => null) : null;
      // Jadikan website / Jadikan aplikasi (Kanvas): what was made / chosen goes along as a note for the model
      const build = sanitizeBuild(body.kanvasBuild);
      const activeGoal = store.getConversation(conv.id)?.goal;
      const systemNote = [mentions?.note, build ? kanvasBuildNote(build) : "", activeGoal?.status === "running" ? goalPrompt(activeGoal) : "", reviewNote]
        .filter(Boolean)
        .join("\n\n");
      const planTasks = planMode || body.codeReview ? null : sanitizeTasks(body.planTasks);
      // Desain mode (Kanvas): the chosen libraries are made ready offline in desain/_lib first
      const designOpts = planMode || planTasks || body.codeReview ? null : sanitizeDesign(body.design);
      const design = designOpts
        ? {
            options: designOpts,
            libs: await ensureKanvasLibs(workDir, libsFor(designOpts), { cacheDir: config.kanvasLibDir, signal: abortController.signal }).catch(() => ({})),
            ensure: (libs: KanvasLib[]) => ensureKanvasLibs(workDir, libs, { cacheDir: config.kanvasLibDir, signal: abortController.signal }),
            projects: (await listKanvasProjects(workDir).catch(() => [])).map((p) => p.slug),
          }
        : null;
      // After the library copies above: they are not results of this turn
      const before: Map<string, FileStamp> | null = watchFiles ? await snapshotFiles(workDir).catch(() => null) : null;
      let planDone = planTasks ? planTasks.map(() => false) : [];
      // A chat sent right after start-up: the plugin tools (browser) are loaded first
      await startBackground();
      if (planTasks) send({ type: "plan_progress", tasks: planTasks, done: planDone });
      await runAgent({
        ...(planMode ? { plan: true } : {}),
        ...(body.codeReview ? { readOnlyTools: true } : {}),
        ...(design ? { design } : {}),
        ...(planTasks
          ? {
              planTasks,
              onPlanProgress: (done: boolean[]) => {
                planDone = done;
                send({ type: "plan_progress", tasks: planTasks, done });
              },
            }
          : {}),
        ...(systemNote ? { systemNote } : {}),
        ...(isThinkingLevel(body.thinking) && body.thinking !== "auto" ? { thinking: body.thinking } : {}),
        ...(conv.sshTargetId ? { sshTargetId: conv.sshTargetId } : {}),
        messages: history,
        model: activeRun.model,
        endpoint: activeRun.endpoint,
        mode: body.codeReview ? "read-only" : accessMode,
        workspaceDir: workDir,
        signal: abortController.signal,
        confirm: timed(confirm),
        ask: timed(ask),
        summary,
        streamFn: deps.streamFn,
        onEvent,
        chat: { model: activeRun.model, providerId: activeRun.providerId, folderId: conv.folderId, conversationId: convId },
        lang,
        ...(tokenRatios.has(convId) ? { tokenRatio: tokenRatios.get(convId) } : {}),
        onTokenRatio: (r) => tokenRatios.set(convId, r),
        onMasked: (masked) => {
          for (const m of masked) store.maskInConversation(convId, m.find, m.hint);
        },
        onStep: (step) => {
          // Saved now, so no longer "being written"
          running.live = "";
          turnSteps.push(step);
          persistStep(convId, (id) => (finalId = id))(step);
        },
        takeSteering: () => running.steer.splice(0),
        checkpoint: (op) => recordCheckpoint(store, convId, turnId, op),
        // Subagents with their own provider (Settings → Plugins → Agent loop)
        resolveEndpoint: (id) => {
          if (deps.streamFn && !id) return undefined;
          const r = resolveProvider(store, id);
          return endpointOf(r);
        },
      });
      // Post-edit automatic rules (#6) + verification summary (#29)
      const touched = store.listCheckpoints(convId, turnId).filter((r) => r.turn_id === turnId);
      const checkItems = extractAgentChecks(turnSteps, lang);
      const preAfter = watchFiles && before ? await snapshotFiles(workDir).catch(() => null) : null;
      const preFiles = watchFiles ? await resultFiles(workDir, before, preAfter, edited) : [];
      const didEditFiles = touched.length > 0 || preFiles.length > 0 || running.editedFiles.size > 0;
      const postAgent = getSettings().agent;
      if (didEditFiles && accessMode !== "read-only" && !body.codeReview && !planMode && !abortController.signal.aborted) {
        if (postAgent.afterEditCommand.trim()) {
          const hook = await runAfterEditHook(postAgent.afterEditCommand, workDir, { signal: abortController.signal, lang });
          if (hook) checkItems.push(hook);
        }
        if (postAgent.afterEditTest && !abortController.signal.aborted) {
          const cmd = resolveCheckCommand(store, conv.folderId, workDir);
          if (cmd) {
            const tr = await runCheck(cmd.command, workDir, { shell: getSettings().shell, signal: abortController.signal, lang });
            if (!tr.cancelled) {
              checkItems.push({
                command: cmd.command,
                status: tr.ok ? "passed" : "failed",
                exitCode: tr.exitCode,
                durationMs: tr.durationMs,
                ...(tr.output ? { output: tr.output.slice(0, 3000) } : {}),
                origin: "auto",
              });
            }
          }
        }
      }

      const workedMs = Math.max(0, Date.now() - turnStartedAt - waitedMs);
      const after =
        didEditFiles && postAgent.afterEditCommand.trim() && watchFiles && before
          ? await snapshotFiles(workDir).catch(() => preAfter)
          : preAfter;
      const files = after !== preAfter && watchFiles ? await resultFiles(workDir, before, after, edited) : preFiles;
      // Net change per file for the Ringkasan card: before the turn (checkpoints / folder scan) vs now
      const changes = touched.length || files.length ? await turnFileChanges(touched, workDir, before, after, files).catch(() => null) : null;
      const filesChanged = Boolean(files.length || changes?.length || touched.length);
      const suggestedCmd = filesChanged ? resolveCheckCommand(store, conv.folderId, workDir)?.command ?? null : null;
      const checks = buildTurnChecks(checkItems, filesChanged, suggestedCmd);

      if (finalId !== undefined)
        store.mergeMessageMeta(finalId, {
          workedMs,
          replyModel: activeRun.model,
          ...(priorAltReplies.length ? { altReplies: priorAltReplies } : {}),
          ...(thoughtMs >= 1000 ? { thoughtMs } : {}),
          ...(planTasks ? { planProgress: { tasks: planTasks, done: planDone } } : {}),
          ...(sharedFiles.length ? { sharedFiles } : {}),
          ...(files.length ? { files } : {}),
          ...(changes ? { fileChanges: changes } : {}),
          ...(checks ? { checks } : {}),
        });
      send({ type: "reply_meta", replyModel: activeRun.model, ...(priorAltReplies.length ? { altReplies: priorAltReplies } : {}) });
      send({ type: "worked", ms: workedMs });
      if (files.length || changes) {
        send({ type: "files", files, ...(changes ? { changes } : {}) });
      }
      if (checks) {
        send({ type: "checks", checks });
      }
      // /goal: the separate checker reads the round; not done → the app sends the next round
      const goalNow = store.getConversation(convId)?.goal;
      if (goalNow?.status === "running" && !abortController.signal.aborted) {
        send({ type: "goal", goal: goalNow, checking: true });
        let test: GoalCheckInput["test"] = null;
        if (goalNow.check) {
          const cmd = resolveCheckCommand(store, conv.folderId, workDir);
          if (cmd) {
            const r = await runCheck(cmd.command, workDir, { shell: getSettings().shell, signal: abortController.signal, lang });
            if (!r.cancelled) test = { command: cmd.command, ok: r.ok, exitCode: r.exitCode, output: r.output };
          }
        }
        if (!abortController.signal.aborted) {
          let next: GoalState;
          let note: string | undefined;
          try {
            const verdict = await checkGoal({
              store,
              convId,
              goal: goalNow,
              model: effectiveModel,
              endpoint,
              streamFn: deps.streamFn,
              signal: abortController.signal,
              settings: getSettings().agent,
              test,
              lang,
              onUsage: (u) => send({ type: "usage", ...u, total: store.addConversationUsage(convId, u, { model: effectiveModel, providerId }) }),
            });
            const used = goalTokensUsed(store.getConversation(convId)?.usage);
            next = afterCheck(goalNow, verdict, used, test);
            if (next.status === "paused") note = pauseReason(next, used, lang);
          } catch (e) {
            if (abortController.signal.aborted) throw e;
            note = pick(lang, `Pemeriksa gagal: ${(e as Error)?.message ?? e}`, `The checker failed: ${(e as Error)?.message ?? e}`);
            next = { ...goalNow, status: "paused", verdict: note, updatedAt: Date.now() };
          }
          store.setGoal(convId, next);
          send({ type: "goal", goal: next, ...(note ? { note } : {}), ...(next.status === "running" ? { prompt: nextRoundPrompt(next, lang) } : {}) });
        }
      }
    } catch (e: unknown) {
      if (!abortController.signal.aborted) {
        const message = (e as Error)?.message ?? String(e);
        // "maximum context length is 131072 tokens": the model's size is remembered for next time
        learnFromError(effectiveModel, message);
        send({ type: "error", message });
      }
    } finally {
      // Stopped in the middle of a goal: it pauses ("Lanjutkan" goes on from here)
      if (abortController.signal.aborted && runningId) {
        const g = store.getConversation(runningId)?.goal;
        if (g?.status === "running") store.setGoal(runningId, { ...g, status: "paused", verdict: pick(lang, "Dihentikan.", "Stopped."), updatedAt: Date.now() });
      }
      if (runningId) {
        runningChats.delete(runningId);
        endPcControl(runningId);
      }
      finishTurn();
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // ---------- Built Web / PWA Static Hosting (for single-port LAN / Tailscale mode) ----------
  const indexHtml = path.join(config.webDistDir, "index.html");
  if (existsSync(indexHtml)) {
    // Hashed files: compressed and kept by the browser; index.html / sw.js: always checked (static_assets.ts)
    app.use(compressedAssets(config.webDistDir));
    app.use(
      express.static(config.webDistDir, {
        setHeaders: (res, file) => {
          const cc = cacheControlFor(file);
          if (cc) res.setHeader("Cache-Control", cc);
        },
      })
    );
    app.get("*", (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith("/api")) {
        next();
        return;
      }
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    });
  }

  // ---------- Review panel (right panel → File → Berubah) ----------
  app.get("/api/review", async (_req: Request, res: Response) => {
    res.json(await getReview(config.workspaceDir));
  });
  app.post("/api/review/revert", async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as { path?: unknown; hunk?: unknown; lines?: unknown };
    const hunk = typeof b.hunk === "number" && Number.isInteger(b.hunk) && b.hunk >= 0 ? b.hunk : undefined;
    const lines = Array.isArray(b.lines) ? b.lines.map(String) : undefined;
    res.json(await revertChange(config.workspaceDir, { path: String(b.path ?? ""), hunk, lines }, reqLang(req)));
  });
  app.post("/api/review/commit", async (req: Request, res: Response) => {
    res.json(await commitAll(config.workspaceDir, String(req.body?.message ?? "").slice(0, 5000), reqLang(req)));
  });
  app.post("/api/review/push", async (req: Request, res: Response) => {
    res.json(await pushBranch(config.workspaceDir, reqLang(req)));
  });
  app.post("/api/review/pr", async (req: Request, res: Response) => {
    res.json(await createPr(config.workspaceDir, reqLang(req)));
  });

  // ---------- Built-in terminal (right panel → Terminal) ----------
  const termGuard = (req: Request, res: Response): TerminalManager | null => {
    if (!terminals) {
      res.status(404).json({ error: pick(reqLang(req), "Terminal bawaan tidak tersedia.", "The built-in terminal is not available."), code: "terminal_unavailable" });
      return null;
    }
    return terminals;
  };
  const termMissing = (req: Request, res: Response) =>
    res.status(404).json({ error: pick(reqLang(req), "Terminal ini sudah ditutup.", "This terminal was closed."), code: "terminal_missing" });
  app.get("/api/terminals", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (m) res.json({ terminals: m.list(), pty: Boolean(loadPty()) });
  });
  app.post("/api/terminals", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    try {
      res.json(m.create({ cols: Number(req.body?.cols) || undefined, rows: Number(req.body?.rows) || undefined }));
    } catch {
      res.status(409).json({ error: pick(reqLang(req), "Terminal sudah terlalu banyak. Tutup salah satu dulu.", "Too many terminals. Close one first.") });
    }
  });
  app.post("/api/terminals/:id/input", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    const data = String(req.body?.data ?? "").slice(0, 100_000);
    if (!m.write(String(req.params.id), data)) termMissing(req, res);
    else res.json({ ok: true });
  });
  app.post("/api/terminals/:id/resize", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    m.resize(String(req.params.id), Number(req.body?.cols), Number(req.body?.rows));
    res.json({ ok: true });
  });
  app.post("/api/terminals/:id/restart", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    const info = m.restart(String(req.params.id));
    if (!info) termMissing(req, res);
    else res.json(info);
  });
  app.delete("/api/terminals/:id", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    m.close(String(req.params.id));
    res.json({ ok: true });
  });
  app.get("/api/terminals/:id/stream", (req: Request, res: Response) => {
    const m = termGuard(req, res);
    if (!m) return;
    const id = String(req.params.id);
    if (!m.ensureRunning(id)) {
      termMissing(req, res);
      return;
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const off = m.subscribe(id, (e) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
      if (e.type === "closed") res.end();
    });
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n");
    }, 25_000);
    res.on("close", () => {
      clearInterval(ping);
      off?.();
    });
  });

  // Unknown API routes and failures answer JSON (the UI shows `error`), never Express's HTML page.
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Endpoint API tidak ditemukan." });
  });
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    // Body-parser errors happen before the language middleware: localize here as well (English is left as is).
    res.status(errorStatus(err)).json({ error: localize(errorMessage(err), reqLang(req)) });
  });

  return app;
}

/**
 * Express 4 does not catch rejected promises from async route handlers: without this a single failing `await`
 * becomes an unhandled rejection that kills the whole server. Route handlers are wrapped so rejections and throws
 * reach the JSON error handler instead.
 */
export function catchAsyncErrors(app: express.Express): void {
  const wrap = (fn: unknown): unknown => {
    if (typeof fn !== "function" || fn.length === 4) return fn;
    const handler = fn as (req: Request, res: Response, next: NextFunction) => unknown;
    return (req: Request, res: Response, next: NextFunction) => {
      try {
        const out = handler(req, res, next);
        if (out && typeof (out as Promise<unknown>).catch === "function") (out as Promise<unknown>).catch(next);
      } catch (e) {
        next(e);
      }
    };
  };
  const target = app as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const method of ["get", "post", "put", "patch", "delete", "all"]) {
    const original = target[method]!.bind(app);
    // `app.get("setting")` (one argument) reads a setting: left untouched.
    target[method] = (...args: unknown[]) => (args.length < 2 ? original(...args) : original(...args.map(wrap)));
  }
}

function errorStatus(err: unknown): number {
  const status = (err as { status?: unknown; statusCode?: unknown } | null)?.status ?? (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" && status >= 400 && status < 600 ? status : 500;
}

function errorMessage(err: unknown): string {
  const type = (err as { type?: unknown } | null)?.type;
  if (type === "entity.parse.failed") return "Isi permintaan bukan JSON yang valid.";
  if (type === "entity.too.large") return "Isi permintaan terlalu besar.";
  const message = err instanceof Error ? err.message : String(err ?? "");
  console.error("Raffia server error:", err);
  return message ? `Terjadi kesalahan di server: ${message}` : "Terjadi kesalahan di server.";
}

/** Rough size of the system prompt (instructions, memories, skills list) */
const SYSTEM_PROMPT_CHARS = 5_000;

/** Rough size of what every request carries besides the messages (system prompt, tool list). */
function requestOverheadTokens(): number {
  return tokensOf(JSON.stringify(getToolSchemas()).length + SYSTEM_PROMPT_CHARS);
}
