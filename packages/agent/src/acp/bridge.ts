/**
 * Raffia as an ACP agent (Agent Client Protocol — Zed, JetBrains, …).
 *
 * The editor talks ACP to this bridge; the bridge drives the Raffia server that is already running:
 * - an ACP session = a Raffia conversation (same id), created on its first prompt with the editor's project
 *   folder as workspace, so it also appears in the app's sidebar and can be continued there
 * - session modes = Raffia access modes (Read-only / Workspace / Full access)
 * - config option "model" = the models of Settings → Models
 * - Raffia's approval cards become the editor's permission prompts (`session/request_permission`)
 * - tools, MCP servers, skills and memory are Raffia's own (the editor's MCP servers are not used)
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  ACCESS_MODES,
  hunksToTexts,
  type AccessMode,
  type AskAnswer,
  type Attachment,
  type ChatEvent,
  type ChatMessage,
  type Conversation,
  type FileDiff,
} from "@raffia/shared";
import { pick, type UiLang } from "../i18n.js";
import { RaffiaHttpError, type RaffiaApi } from "./client.js";
import { RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND, RpcError, type RpcPeer } from "./rpc.js";

export const ACP_PROTOCOL_VERSION = 1;

/** Choices remembered between editor sessions (desktop: <data>/acp.json). */
export interface AcpPrefs {
  mode?: AccessMode;
  providerId?: string;
  model?: string;
}

export interface PrefsStore {
  load(): AcpPrefs;
  save(p: AcpPrefs): void;
}

export const memoryPrefs = (initial: AcpPrefs = {}): PrefsStore => {
  let p = { ...initial };
  return { load: () => ({ ...p }), save: (n) => (p = { ...n }) };
};

export interface BridgeOptions {
  version: string;
  lang: UiLang;
  prefs?: PrefsStore;
  /** Called before a session starts: make sure Raffia runs (desktop: start it in the tray) */
  ensureServer?: () => Promise<void>;
  log?: (msg: string) => void;
  platform?: NodeJS.Platform;
}

interface ModelChoice {
  value: string;
  providerId: string;
  providerName: string;
  model: string;
}

interface Running {
  abort: AbortController;
  cancelled: boolean;
}

interface Session {
  id: string;
  cwd: string;
  mode: AccessMode;
  providerId: string;
  model: string;
  title?: string;
  running?: Running;
}

const MODE_NAMES: Record<AccessMode, string> = {
  "read-only": "Read-only",
  "workspace-write": "Workspace",
  "danger-full-access": "Full access",
};

const MAX_TOOL_OUTPUT = 6000;

const isMode = (v: unknown): v is AccessMode => typeof v === "string" && (ACCESS_MODES as string[]).includes(v);
const modelValue = (providerId: string, model: string) => `${providerId}::${model}`;

function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new RpcError(RPC_INVALID_PARAMS, `${what}: params must be an object`);
  return v as Record<string, unknown>;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new RpcError(RPC_INVALID_PARAMS, `${what} is required`);
  return v;
}

function clip(text: string, max = MAX_TOOL_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

function uriToPath(uri: string): string {
  if (uri.startsWith("file:")) {
    try {
      return fileURLToPath(uri);
    } catch {
      return uri;
    }
  }
  return uri;
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const lib = platform === "win32" ? path.win32 : path.posix;
  const norm = (p: string) => {
    const r = lib.resolve(p).replace(/[\\/]+$/, "");
    return platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

type AcpToolKind = "read" | "edit" | "delete" | "move" | "search" | "execute" | "fetch" | "other";

/** ACP `diff` content blocks of a tool's file changes (full texts when Raffia sent them, else excerpts from the hunks). */
export function diffContent(diffs: FileDiff[] | undefined): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const d of diffs ?? []) {
    if (d.kind === "move" && !d.hunks.length) continue;
    const abs = d.kind === "move" ? (d.newAbsPath ?? d.absPath) : d.absPath;
    if (d.newText !== undefined) {
      out.push({ type: "diff", path: abs, oldText: d.oldText ?? null, newText: d.newText });
    } else if (d.hunks.length) {
      const t = hunksToTexts(d.hunks);
      out.push({ type: "diff", path: abs, oldText: d.kind === "create" ? null : t.oldText, newText: t.newText });
    }
  }
  return out;
}

/** Editor card title, kind and file location of a Raffia tool call. */
export function describeTool(
  name: string,
  args: Record<string, unknown>,
  cwd: string,
  lang: UiLang
): { title: string; kind: AcpToolKind; locations?: { path: string }[] } {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  const at = (p: string) => (p ? { locations: [{ path: path.resolve(cwd, p) }] } : {});
  switch (name) {
    case "edit_file":
      return { title: pick(lang, `Edit ${s("path") || "file"}`, `Edit ${s("path") || "file"}`), kind: "edit", ...at(s("path")) };
    case "write_file":
      return { title: pick(lang, `Tulis ${s("path") || "file"}`, `Write ${s("path") || "file"}`), kind: "edit", ...at(s("path")) };
    case "delete_file":
      return { title: pick(lang, `Hapus ${s("path") || "file"}`, `Delete ${s("path") || "file"}`), kind: "delete", ...at(s("path")) };
    case "move_file":
      return { title: pick(lang, `Pindahkan ${s("from")} → ${s("to")}`, `Move ${s("from")} → ${s("to")}`), kind: "move", ...at(s("to")) };
    case "shell":
      return { title: clip(s("command") || "shell", 200), kind: "execute" };
    case "read_file": {
      const p = s("path");
      return {
        title: pick(lang, `Baca ${p || "file"}`, `Read ${p || "file"}`),
        kind: "read",
        ...(p ? { locations: [{ path: path.resolve(cwd, p) }] } : {}),
      };
    }
    case "search_files":
      return { title: pick(lang, `Cari “${s("pattern")}”`, `Search “${s("pattern")}”`), kind: "search" };
    case "web_search":
      return { title: pick(lang, `Cari di web: ${s("query")}`, `Web search: ${s("query")}`), kind: "fetch" };
    case "web_fetch":
      return { title: pick(lang, `Buka ${s("url")}`, `Fetch ${s("url")}`), kind: "fetch" };
    default:
      return { title: name, kind: "other" };
  }
}

export class RaffiaAcpAgent {
  private readonly sessions = new Map<string, Session>();
  private readonly prefs: PrefsStore;
  private readonly lang: UiLang;
  private readonly log: (msg: string) => void;
  private seq = 0;

  constructor(
    private readonly peer: RpcPeer,
    private readonly api: RaffiaApi,
    private readonly opts: BridgeOptions
  ) {
    this.prefs = opts.prefs ?? memoryPrefs();
    this.lang = opts.lang;
    this.log = opts.log ?? (() => {});
  }

  // ---------- dispatch ----------

  async handle(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize();
      case "authenticate":
        return {};
      case "session/new":
        return this.newSession(obj(params, method));
      case "session/load":
        return this.loadSession(obj(params, method), true);
      case "session/resume":
        return this.loadSession(obj(params, method), false);
      case "session/list":
        return this.listSessions((params ?? {}) as Record<string, unknown>);
      case "session/close":
        return this.closeSession(obj(params, method));
      case "session/set_mode":
        return this.setMode(obj(params, method));
      case "session/set_config_option":
        return this.setConfigOption(obj(params, method));
      case "session/prompt":
        return this.prompt(obj(params, method));
      default:
        throw new RpcError(RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  notification(method: string, params: unknown): void {
    if (method === "session/cancel") {
      const id = (params as { sessionId?: unknown } | null)?.sessionId;
      const s = typeof id === "string" ? this.sessions.get(id) : undefined;
      if (s?.running) {
        s.running.cancelled = true;
        s.running.abort.abort();
      }
    }
  }

  /** The editor closed the connection: stop every running turn. */
  shutdown(): void {
    for (const s of this.sessions.values()) s.running?.abort.abort();
  }

  // ---------- protocol ----------

  private initialize() {
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { list: {}, close: {}, resume: {} },
      },
      authMethods: [],
      agentInfo: { name: "raffia-agent", title: "Raffia Agent", version: this.opts.version },
    };
  }

  private async ready(): Promise<void> {
    try {
      if (this.opts.ensureServer) await this.opts.ensureServer();
      await this.api.check();
    } catch (e) {
      throw new RpcError(-32000, (e as Error).message);
    }
  }

  private async newSession(p: Record<string, unknown>) {
    const cwd = str(p.cwd, "cwd");
    if (!path.isAbsolute(cwd)) throw new RpcError(RPC_INVALID_PARAMS, "cwd must be an absolute path");
    await this.ready();
    this.noteMcp(p.mcpServers);
    const prefs = this.prefs.load();
    const choices = await this.modelChoices();
    const pickModel = this.defaultModel(choices, prefs);
    const s: Session = {
      id: randomUUID(),
      cwd,
      mode: isMode(prefs.mode) ? prefs.mode : "workspace-write",
      providerId: pickModel?.providerId ?? "",
      model: pickModel?.model ?? "",
    };
    this.sessions.set(s.id, s);
    return { sessionId: s.id, modes: this.modeState(s), configOptions: this.configOptions(s, choices) };
  }

  /** `session/load` (replays the history) and `session/resume` (continues without it) */
  private async loadSession(p: Record<string, unknown>, replay: boolean) {
    const id = str(p.sessionId, "sessionId");
    const cwd = str(p.cwd, "cwd");
    if (!path.isAbsolute(cwd)) throw new RpcError(RPC_INVALID_PARAMS, "cwd must be an absolute path");
    await this.ready();
    this.noteMcp(p.mcpServers);
    const prefs = this.prefs.load();
    const choices = await this.modelChoices();
    const conv = (await this.api.conversations()).find((c) => c.id === id);
    const fallback = this.defaultModel(choices, prefs);
    const existing = this.sessions.get(id);
    const s: Session = {
      id,
      cwd,
      mode: isMode(conv?.accessMode) ? conv.accessMode : existing?.mode ?? (isMode(prefs.mode) ? prefs.mode : "workspace-write"),
      providerId: existing?.providerId ?? fallback?.providerId ?? "",
      model: existing?.model ?? fallback?.model ?? "",
      title: conv?.title,
    };
    this.sessions.set(id, s);
    // History first, then the answer (ACP: the client shows the replayed conversation before it continues)
    if (conv && replay) await this.replay(s, await this.api.messages(id));
    return { modes: this.modeState(s), configOptions: this.configOptions(s, choices) };
  }

  private async listSessions(p: Record<string, unknown>) {
    await this.ready();
    const cwd = typeof p.cwd === "string" && p.cwd.trim() ? p.cwd : null;
    const platform = this.opts.platform ?? process.platform;
    const sessions = (await this.api.conversations())
      .map((c) => ({ c, dir: c.worktree ? c.worktree.prevDir : c.workspaceDir }))
      .filter((x): x is { c: Conversation; dir: string } => Boolean(x.dir))
      .filter(({ dir }) => !cwd || samePath(dir, cwd, platform))
      .slice(0, 200)
      .map(({ c, dir }) => ({ sessionId: c.id, cwd: dir, title: c.title, updatedAt: new Date(c.updatedAt).toISOString() }));
    return { sessions };
  }

  private closeSession(p: Record<string, unknown>) {
    const id = str(p.sessionId, "sessionId");
    this.sessions.get(id)?.running?.abort.abort();
    this.sessions.delete(id);
    return {};
  }

  private async setMode(p: Record<string, unknown>) {
    const s = this.session(p.sessionId);
    if (!isMode(p.modeId)) throw new RpcError(RPC_INVALID_PARAMS, `Unknown mode: ${String(p.modeId)}`);
    await this.applyMode(s, p.modeId);
    this.update(s.id, { sessionUpdate: "config_option_update", configOptions: this.configOptions(s, await this.modelChoices()) });
    return {};
  }

  private async setConfigOption(p: Record<string, unknown>) {
    const s = this.session(p.sessionId);
    const value = typeof p.value === "string" ? p.value : "";
    const choices = await this.modelChoices();
    if (p.configId === "mode") {
      if (!isMode(value)) throw new RpcError(RPC_INVALID_PARAMS, `Unknown mode: ${value}`);
      await this.applyMode(s, value);
      this.update(s.id, { sessionUpdate: "current_mode_update", currentModeId: s.mode });
    } else if (p.configId === "model") {
      const c = choices.find((x) => x.value === value);
      if (!c) throw new RpcError(RPC_INVALID_PARAMS, `Unknown model: ${value}`);
      s.providerId = c.providerId;
      s.model = c.model;
      this.prefs.save({ ...this.prefs.load(), providerId: c.providerId, model: c.model });
    } else {
      throw new RpcError(RPC_INVALID_PARAMS, `Unknown config option: ${String(p.configId)}`);
    }
    return { configOptions: this.configOptions(s, choices) };
  }

  private async prompt(p: Record<string, unknown>) {
    const s = this.session(p.sessionId);
    if (s.running) throw new RpcError(-32000, pick(this.lang, "Raffia masih mengerjakan pesan sebelumnya.", "Raffia is still working on the previous message."));
    const { message, attachments } = this.composePrompt(Array.isArray(p.prompt) ? p.prompt : []);
    if (!message.trim() && !attachments.length) return { stopReason: "end_turn" };

    if (!s.model) {
      // Settings → Models may have changed since the session started
      const c = this.defaultModel(await this.modelChoices().catch(() => []), this.prefs.load());
      if (c) {
        s.providerId = c.providerId;
        s.model = c.model;
      }
    }
    if (!s.model) {
      this.say(
        s.id,
        pick(
          this.lang,
          "Belum ada model AI. Buka Raffia → Settings → Models, tambahkan provider (mis. Gemini atau Groq, gratis), lalu kirim pesan lagi.",
          "No AI model yet. Open Raffia → Settings → Models, add a provider (e.g. Gemini or Groq, free), then send the message again."
        )
      );
      return { stopReason: "end_turn" };
    }

    const running: Running = { abort: new AbortController(), cancelled: false };
    s.running = running;
    const turn = ++this.seq;
    const open: { id: string; name: string; asked: boolean }[] = [];
    const byCallId = new Map<string, string>();
    let n = 0;
    const approvals: Promise<void>[] = [];

    const onEvent = (e: ChatEvent) => {
      switch (e.type) {
        case "conversation":
          if (e.conversation.title && e.conversation.title !== s.title) {
            s.title = e.conversation.title;
            this.update(s.id, { sessionUpdate: "session_info_update", title: s.title, updatedAt: new Date(e.conversation.updatedAt).toISOString() });
          }
          break;
        case "token":
          if (e.text) this.say(s.id, e.text);
          break;
        case "tool_call": {
          const id = `t${turn}-${++n}`;
          if (e.callId) byCallId.set(e.callId, id);
          open.push({ id, name: e.name, asked: false });
          const d = describeTool(e.name, e.args, s.cwd, this.lang);
          this.update(s.id, { sessionUpdate: "tool_call", toolCallId: id, title: d.title, kind: d.kind, status: "in_progress", rawInput: e.args, ...(d.locations ? { locations: d.locations } : {}) });
          break;
        }
        case "tool_result": {
          let id = e.callId ? byCallId.get(e.callId) : undefined;
          const idx = id ? open.findIndex((o) => o.id === id) : open.findIndex((o) => o.name === e.name);
          if (idx >= 0) {
            id = open[idx].id;
            open.splice(idx, 1);
          }
          if (!id) break;
          const text = e.name === "shell" ? `\`\`\`\n${clip(e.output)}\n\`\`\`` : clip(e.output);
          const diffs = diffContent(e.diffs);
          this.update(s.id, {
            sessionUpdate: "tool_call_update",
            toolCallId: id,
            status: "completed",
            // A file change shows as the editor's diff view; other tools as text
            content: diffs.length ? diffs : e.output.trim() ? [{ type: "content", content: { type: "text", text } }] : [],
            rawOutput: { output: clip(e.output) },
          });
          break;
        }
        case "confirm_request":
          approvals.push(this.askPermission(s, e, open, turn));
          break;
        case "ask_request":
          approvals.push(this.askQuestions(s, e, turn));
          break;
        case "compact":
          if (e.status === "done") this.say(s.id, pick(this.lang, "📝 Percakapan sebelumnya diringkas supaya muat di context model.\n\n", "📝 Earlier conversation summarized to fit the model's context.\n\n"));
          break;
        case "error":
          this.say(s.id, `\n\n⚠️ ${e.message}`);
          break;
        default:
          break;
      }
    };

    try {
      await this.api.chat(
        {
          message,
          attachments,
          conversationId: s.id,
          providerId: s.providerId,
          model: s.model,
          accessMode: s.mode,
          workspaceDir: s.cwd,
        },
        running.abort.signal,
        onEvent
      );
    } catch (e) {
      if (!running.cancelled) {
        const msg = e instanceof RaffiaHttpError ? e.message : (e as Error)?.message ?? String(e);
        this.say(s.id, `⚠️ ${msg}`);
      }
    } finally {
      s.running = undefined;
    }
    await Promise.allSettled(approvals);
    return { stopReason: running.cancelled ? "cancelled" : "end_turn" };
  }

  // ---------- helpers ----------

  private session(id: unknown): Session {
    const s = typeof id === "string" ? this.sessions.get(id) : undefined;
    if (!s) throw new RpcError(RPC_INVALID_PARAMS, `Session not found: ${String(id)}`);
    return s;
  }

  private update(sessionId: string, update: Record<string, unknown>): void {
    this.peer.notify("session/update", { sessionId, update });
  }

  private say(sessionId: string, text: string): void {
    this.update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }

  private noteMcp(servers: unknown): void {
    if (Array.isArray(servers) && servers.length) {
      this.log(`ACP: ${servers.length} MCP server(s) from the editor are not used; Raffia uses its own (Settings → MCP).`);
    }
  }

  private async applyMode(s: Session, mode: AccessMode): Promise<void> {
    s.mode = mode;
    this.prefs.save({ ...this.prefs.load(), mode });
    await this.api.patchConversation(s.id, { accessMode: mode }).catch(() => null);
  }

  private async modelChoices(): Promise<ModelChoice[]> {
    const providers = await this.api.providers();
    const out: ModelChoice[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (m.trim()) out.push({ value: modelValue(p.id, m), providerId: p.id, providerName: p.name, model: m });
      }
    }
    return out;
  }

  private defaultModel(choices: ModelChoice[], prefs: AcpPrefs): ModelChoice | undefined {
    return choices.find((c) => c.providerId === prefs.providerId && c.model === prefs.model) ?? choices[0];
  }

  private modeState(s: Session) {
    return {
      currentModeId: s.mode,
      availableModes: ACCESS_MODES.map((m) => ({ id: m, name: MODE_NAMES[m], description: this.modeDescription(m) })),
    };
  }

  private modeDescription(m: AccessMode): string {
    switch (m) {
      case "read-only":
        return pick(this.lang, "Baca & cari file; shell hanya untuk perintah baca", "Read & search files; shell only for read commands");
      case "workspace-write":
        return pick(this.lang, "Shell boleh mengubah file di dalam folder proyek saja", "Shell may change files inside the project folder only");
      default:
        return pick(this.lang, "Shell tanpa batas folder (perintah destruktif tetap diblokir)", "Shell without folder limits (destructive commands stay blocked)");
    }
  }

  private configOptions(s: Session, choices: ModelChoice[]) {
    const options: Record<string, unknown>[] = [
      {
        id: "mode",
        name: pick(this.lang, "Mode akses", "Access mode"),
        category: "mode",
        type: "select",
        currentValue: s.mode,
        options: ACCESS_MODES.map((m) => ({ value: m, name: MODE_NAMES[m], description: this.modeDescription(m) })),
      },
    ];
    if (choices.length) {
      const providers = [...new Set(choices.map((c) => c.providerId))];
      const current = choices.find((c) => c.providerId === s.providerId && c.model === s.model) ?? choices[0];
      options.push({
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: current.value,
        options:
          providers.length > 1
            ? providers.map((pid) => {
                const of = choices.filter((c) => c.providerId === pid);
                return { group: pid, name: of[0].providerName, options: of.map((c) => ({ value: c.value, name: c.model })) };
              })
            : choices.map((c) => ({ value: c.value, name: c.model, description: c.providerName })),
      });
    }
    return options;
  }

  private composePrompt(blocks: unknown[]): { message: string; attachments: Attachment[] } {
    const parts: string[] = [];
    const links: string[] = [];
    const attachments: Attachment[] = [];
    for (const raw of blocks) {
      const b = (raw ?? {}) as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
      else if (b.type === "resource_link" && typeof b.uri === "string") links.push(uriToPath(b.uri));
      else if (b.type === "resource") {
        const r = (b.resource ?? {}) as { uri?: string; text?: string };
        const where = typeof r.uri === "string" ? uriToPath(r.uri) : "";
        if (typeof r.text === "string") attachments.push({ name: where || "context", content: r.text });
        else if (where) links.push(where);
      }
    }
    let message = parts.join("\n\n").trim();
    if (links.length) {
      message += `${message ? "\n\n" : ""}${pick(this.lang, "File yang dirujuk:", "Referenced files:")}\n${links.map((l) => `- ${l}`).join("\n")}`;
    }
    return { message, attachments };
  }

  private async askPermission(s: Session, e: Extract<ChatEvent, { type: "confirm_request" }>, open: { id: string; name: string; asked: boolean }[], turn: number): Promise<void> {
    let call = [...open].reverse().find((o) => o.name === e.tool && !o.asked);
    const d = describeTool(e.tool, e.args, s.cwd, this.lang);
    if (!call) {
      // Approval without an announced tool call (e.g. a plugin step): show it as its own card
      call = { id: `t${turn}-c${++this.seq}`, name: e.tool, asked: true };
      this.update(s.id, { sessionUpdate: "tool_call", toolCallId: call.id, title: d.title, kind: d.kind, status: "pending", rawInput: e.args });
    }
    call.asked = true;
    const why = [e.reason, e.action && e.action !== e.tool ? e.action : ""].filter(Boolean).join("\n\n");
    let approved = false;
    try {
      const res = (await this.peer.request("session/request_permission", {
        sessionId: s.id,
        toolCall: {
          toolCallId: call.id,
          title: d.title,
          kind: d.kind,
          status: "pending",
          rawInput: e.args,
          ...(why || e.diffs?.length
            ? { content: [...(why ? [{ type: "content", content: { type: "text", text: why } }] : []), ...diffContent(e.diffs)] }
            : {}),
        },
        options: [
          { optionId: "allow", name: pick(this.lang, "Izinkan", "Allow"), kind: "allow_once" },
          { optionId: "reject", name: pick(this.lang, "Tolak", "Deny"), kind: "reject_once" },
        ],
      })) as { outcome?: { outcome?: string; optionId?: string } } | null;
      approved = res?.outcome?.outcome === "selected" && res.outcome.optionId === "allow";
    } catch {
      approved = false;
    }
    if (!(await this.api.confirm(e.id, approved)) && approved) {
      this.say(s.id, `\n\n${pick(this.lang, "⚠️ Izin terlambat: kartu izin Raffia sudah kedaluwarsa (60 detik), jadi langkah ini dilewati.", "⚠️ Too late: Raffia's approval card expired (60 seconds), so this step was skipped.")}\n\n`);
    }
  }

  /**
   * ask_user in a code editor: ACP has no question cards, so each question becomes a permission prompt whose
   * options are the choices (one pick per question; "Skip" lets the agent decide).
   */
  private async askQuestions(s: Session, e: Extract<ChatEvent, { type: "ask_request" }>, turn: number): Promise<void> {
    const answers: AskAnswer[] = [];
    let skipped = true;
    for (const q of e.questions) {
      const callId = `t${turn}-q${++this.seq}`;
      const title = q.question;
      this.update(s.id, { sessionUpdate: "tool_call", toolCallId: callId, title, kind: "think", status: "pending", rawInput: q });
      let picked: string | undefined;
      try {
        const res = (await this.peer.request("session/request_permission", {
          sessionId: s.id,
          toolCall: {
            toolCallId: callId,
            title,
            kind: "think",
            status: "pending",
            rawInput: q,
            content: [
              {
                type: "content",
                content: { type: "text", text: q.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""}`).join("\n") },
              },
            ],
          },
          options: [
            ...q.options.map((o, i) => ({ optionId: `o${i}`, name: o.label, kind: "allow_once" })),
            { optionId: "skip", name: pick(this.lang, "Lewati", "Skip"), kind: "reject_once" },
          ],
        })) as { outcome?: { outcome?: string; optionId?: string } } | null;
        if (res?.outcome?.outcome === "selected") {
          const m = /^o(\d+)$/.exec(res.outcome.optionId ?? "");
          picked = m ? q.options[Number(m[1])]?.label : undefined;
        }
      } catch {
        picked = undefined;
      }
      if (picked) skipped = false;
      answers.push({ id: q.id, selected: picked ? [picked] : [] });
      this.update(s.id, {
        sessionUpdate: "tool_call_update",
        toolCallId: callId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: picked ?? pick(this.lang, "(dilewati)", "(skipped)") } }],
      });
    }
    await this.api.answer(e.id, skipped ? { skipped: true } : { answers });
  }

  private async replay(s: Session, messages: ChatMessage[]): Promise<void> {
    let n = 0;
    for (const m of messages) {
      if (m.role === "user") {
        this.update(s.id, { sessionUpdate: "user_message_chunk", content: { type: "text", text: m.content } });
        continue;
      }
      if (m.role !== "assistant") continue;
      for (const a of m.activities ?? []) {
        const id = `h-${++n}`;
        const d = describeTool(a.name, a.args, s.cwd, this.lang);
        const out = a.output ?? "";
        this.update(s.id, {
          sessionUpdate: "tool_call",
          toolCallId: id,
          title: d.title,
          kind: d.kind,
          status: "completed",
          rawInput: a.args,
          ...(a.diffs?.length
            ? { content: diffContent(a.diffs) }
            : out.trim()
              ? { content: [{ type: "content", content: { type: "text", text: a.name === "shell" ? `\`\`\`\n${clip(out)}\n\`\`\`` : clip(out) } }] }
              : {}),
        });
      }
      if (m.content) this.say(s.id, m.content);
    }
  }
}
