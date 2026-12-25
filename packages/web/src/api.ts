import { Capacitor } from "@capacitor/core";
import type {
  UsageReport,
  ChatSearchResponse,
  GoalContinueResponse,
  WorktreeResponse,
  GoalStart,
  ContextWindowInfo,
  BackupConfig,
  BackupFileInfo,
  BackupInspectResult,
  CheckCommandInfo,
  CheckResult,
  BackupRestoreResult,
  BackupState,
  McpCatalogItem,
  McpConnectResult,
  McpImportResult,
  McpRegistryResult,
  McpServerInfo,
  McpServerInput,
  McpState,
  McpTemplate,
  NetworkInfo,
  MemoryConfigPatch,
  MemoryItem,
  MemoryState,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduleInboxAction,
  ScheduleInboxItem,
  SshJobInfo,
  SshTarget,
  SshTargetInput,
  SshTestResult,
  ExternalDiscoveryResult,
  PluginPanelInfo,
  UpdateInfo,
  AccessMode,
  ShellChoice,
  ShellsInfo,
  ShellTestResult,
  Attachment,
  BuiltinSettingsPatch,
  BuiltinSettingsPublic,
  ChangedFile,
  WorkspaceChanges,
  ReviewActionResult,
  ReviewRevertRequest,
  ReviewState,
  TerminalEvent,
  TerminalInfo,
  ChatEvent,
  BtwEvent,
  BtwRequest,
  ChatMessage,
  Conversation,
  Folder,
  HealthStatus,
  InstalledPlugin,
  InstalledSkill,
  PluginSearchResult,
  SkillCreateRequest,
  SkillDetail,
  SkillInstallResult,
  SkillPreview,
  ProviderInfo,
  ProviderInput,
  ProviderTestRequest,
  ProviderTestResult,
  PublicConfig,
  TranscribeResponse,
  WebSearchProvider,
  WebSearchResponse,
  WebSearchStatus,
  PcStatus,
  WorkspaceEntry,
  WorkspaceMatch,
  CheckpointTurn,
  RestorePreview,
  RestoreResult,
  RestoreUndoInfo,
  UndoRestoreResult,
  WorkspaceFileContent,
  WorkspaceWriteRequest,
  WorkspaceWriteResult,
  LocalServerInfo,
  AskResponse,
  CompactResponse,
  WorkspacePreview,
  KanvasDevProject,
  KanvasDevStatus,
  KanvasNotes,
  KanvasProject,
  KanvasProjectStyle,
  KanvasSiteResult,
  DesignOptions,
  KanvasBuild,
  ThinkingLevel,
} from "@raffia/shared";
import { DEVICE_ONLY_UI_KEYS } from "@raffia/shared";
import { getLang, t } from "./i18n";
import { isPhoneApp, mobileUpdateInfo, setMobileUpdateConfig } from "./mobileUpdate";

const SERVER_URL_KEY = "raffia.serverUrl";
const AUTH_TOKEN_KEY = "raffia.authToken";

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export function normalizeServerUrl(raw: string): string {
  let trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/api")) {
    trimmed = trimmed.slice(0, -4);
  }
  return trimmed;
}

export function getServerUrl(): string {
  return normalizeServerUrl(localStorage.getItem(SERVER_URL_KEY) ?? "");
}

export function getAuthToken(): string {
  return (localStorage.getItem(AUTH_TOKEN_KEY) ?? "").trim();
}

export function saveConnectionSettings(serverUrl: string, authToken: string): void {
  localStorage.setItem(SERVER_URL_KEY, normalizeServerUrl(serverUrl));
  localStorage.setItem(AUTH_TOKEN_KEY, authToken.trim());
}

function buildUrl(apiPath: string, overrideBase?: string): string {
  const base = overrideBase !== undefined ? normalizeServerUrl(overrideBase) : getServerUrl();
  return base ? `${base}${apiPath}` : apiPath;
}

function buildHeaders(extra?: Record<string, string>, overrideToken?: string): Record<string, string> {
  // UI language → server messages (errors, approval cards, statuses). Accept-Language is a
  // CORS-safelisted header, so older servers without the i18n change keep working.
  const headers: Record<string, string> = { "Accept-Language": getLang(), ...(extra ?? {}) };
  const token = overrideToken !== undefined ? overrideToken.trim() : getAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function apiFetch(apiPath: string, init: RequestInit = {}): Promise<Response> {
  const headers = buildHeaders(init.headers as Record<string, string> | undefined);
  return fetch(buildUrl(apiPath), { ...init, headers });
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs?: number;
  authRequired?: boolean;
  config?: PublicConfig;
  error?: string;
}

export async function testServerConnection(
  candidateUrl: string,
  candidateToken: string
): Promise<ConnectionTestResult> {
  const norm = normalizeServerUrl(candidateUrl);
  if (isNativeApp() && !norm) {
    return {
      ok: false,
      error: t("Masukkan URL server PC (cth: http://192.168.1.10:3000)."),
    };
  }

  const start = performance.now();
  const timeout = AbortSignal.timeout(6000);
  try {
    const healthRes = await fetch(buildUrl("/api/health", norm), { signal: timeout });
    if (!healthRes.ok) {
      return { ok: false, error: t("HTTP {status} dari server", { status: healthRes.status }) };
    }
    const health = (await healthRes.json()) as HealthStatus;

    const cfgRes = await fetch(buildUrl("/api/config", norm), {
      headers: buildHeaders(undefined, candidateToken),
      signal: timeout,
    });
    if (cfgRes.status === 401) {
      return {
        ok: false,
        authRequired: true,
        error: t("Server membutuhkan Access Token (RAFFIA_AUTH_TOKEN)."),
      };
    }
    if (!cfgRes.ok) {
      return { ok: false, error: t("Gagal memuat config ({status})", { status: cfgRes.status }) };
    }
    const cfg = (await cfgRes.json()) as PublicConfig;
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - start),
      authRequired: health.authRequired,
      config: cfg,
    };
  } catch (e: unknown) {
    return {
      ok: false,
      error: t("Tidak terjangkau: {error}", { error: (e as Error)?.message ?? String(e) }),
    };
  }
}

export const getPublicConfig = () => apiFetch("/api/config").then(json<PublicConfig>);

export const listFolders = () => apiFetch("/api/folders").then(json<Folder[]>);
export const createFolder = (name: string) =>
  apiFetch("/api/folders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  }).then(json<Folder>);
export const renameFolder = (id: string, name: string) =>
  apiFetch(`/api/folders/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  }).then(json<{ ok: boolean }>);
export const pinFolder = (id: string, pinned: boolean) =>
  apiFetch(`/api/folders/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pinned }),
  }).then(json<{ ok: boolean; folder: Folder }>);
export const deleteFolder = (id: string) =>
  apiFetch(`/api/folders/${id}`, { method: "DELETE" }).then(json<{ ok: boolean }>);

export const listConversations = (folderId: string | null = null) =>
  apiFetch(`/api/conversations${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`).then(
    json<Conversation[]>
  );
export const createConversation = (folderId: string | null, title?: string) =>
  apiFetch("/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderId, title }),
  }).then(json<Conversation>);
/**
 * "Arahkan sekarang": hands a message to the agent working on this session (read before its next step).
 * "not-running" = the turn already ended, so the app sends it as an ordinary message instead.
 */
export async function steerConversation(id: string, message: string): Promise<"ok" | "not-running"> {
  const res = await apiFetch(`/api/conversations/${id}/steer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  if (res.status === 409) return "not-running";
  await json<{ ok: true }>(res);
  return "ok";
}

export const updateConversation = (
  id: string,
  patch: { title?: string; folderId?: string | null; pinned?: boolean; sshTargetId?: string | null }
) =>
  apiFetch(`/api/conversations/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).then(json<Conversation>);
export const deleteConversation = (id: string) =>
  apiFetch(`/api/conversations/${id}`, { method: "DELETE" }).then(json<{ ok: boolean }>);
export const getConversationMessages = (id: string) =>
  apiFetch(`/api/conversations/${id}/messages`).then(json<ChatMessage[]>);

export const forkConversation = (id: string, upToTurn?: number, upToTurnId?: number) =>
  apiFetch(`/api/conversations/${id}/fork`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ upToTurn, upToTurnId }),
  }).then(json<Conversation>);

export const compactConversation = (id: string, model: string, providerId?: string, mode?: "drop") =>
  apiFetch(`/api/conversations/${id}/compact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, providerId, ...(mode ? { mode } : {}) }),
  }).then(json<CompactResponse>);
/** "Sesi terpisah": the session's git worktree (status / make / merge back / discard) */
export const getWorktree = (convId: string) => apiFetch(`/api/conversations/${convId}/worktree`).then(json<WorktreeResponse>);
export const createWorktree = (convId: string) => apiFetch(`/api/conversations/${convId}/worktree`, jsonBody("POST", {})).then(json<WorktreeResponse>);
export const mergeWorktree = (convId: string) => apiFetch(`/api/conversations/${convId}/worktree/merge`, jsonBody("POST", {})).then(json<WorktreeResponse>);
export const discardWorktree = (convId: string) => apiFetch(`/api/conversations/${convId}/worktree`, { method: "DELETE" }).then(json<WorktreeResponse>);
/** /goal: go on with a paused goal (returns the message for the next round) / stop it */
export const continueGoal = (convId: string) => apiFetch(`/api/conversations/${convId}/goal/continue`, jsonBody("POST", {})).then(json<GoalContinueResponse>);
export const stopGoal = (convId: string) => apiFetch(`/api/conversations/${convId}/goal`, { method: "DELETE" }).then(json<{ ok: boolean }>);
/** "Ingat lagi semua": the model sees every message of the chat word for word again */
export const uncompactConversation = (id: string) => apiFetch(`/api/conversations/${id}/uncompact`, jsonBody("POST", {})).then(json<{ ok: boolean }>);
/** Pin a message so the model always keeps it (also after a summary) */
export const pinMessage = (convId: string, messageId: number, pinned: boolean) =>
  apiFetch(`/api/conversations/${convId}/messages/${messageId}/pin`, jsonBody("POST", { pinned })).then(json<{ ok: boolean }>);
/** The chosen model's context window (for the ring in the composer) */
export const getContextWindow = (model: string) => apiFetch(`/api/context-window?model=${encodeURIComponent(model)}`).then(json<ContextWindowInfo>);

export const getCheckpoints = (id: string) =>
  apiFetch(`/api/conversations/${id}/checkpoints`).then(json<CheckpointTurn[]>);
export const getRestorePreview = (id: string, turnId: number) =>
  apiFetch(`/api/conversations/${id}/checkpoints/${turnId}`).then(json<RestorePreview>);
export const restoreCheckpoint = (id: string, turnId: number, truncate: boolean) =>
  apiFetch(`/api/conversations/${id}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId, truncate }),
  }).then(json<RestoreResult>);

export const getRestoreUndo = (id: string) =>
  apiFetch(`/api/conversations/${id}/restore-undo`).then(json<RestoreUndoInfo>);
export const undoRestore = (id: string) =>
  apiFetch(`/api/conversations/${id}/restore-undo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then(
    json<UndoRestoreResult>
  );

export const listWorkspaceTree = (path = "") =>
  apiFetch(`/api/workspace/tree?path=${encodeURIComponent(path)}`).then(json<WorkspaceEntry[]>);
/** Files and folders for the @ picker in the chat box */
export const findWorkspaceFiles = (q: string, conversationId?: string) =>
  apiFetch(`/api/workspace/find?q=${encodeURIComponent(q)}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ""}`).then(
    json<WorkspaceMatch[]>
  );
/** git status of the work folder (`repo: false` = not a git repo / no git: there is no "changed" list) */
export const listChangedFiles = () =>
  apiFetch("/api/workspace/changed?detail=1")
    .then(json<WorkspaceChanges | ChangedFile[]>)
    // An older Raffia server sends the plain list
    .then((r): WorkspaceChanges => (Array.isArray(r) ? { repo: true, files: r } : r));
export const readWorkspaceFile = (path: string, conversationId?: string) =>
  apiFetch(
    `/api/workspace/file?path=${encodeURIComponent(path)}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ""}`
  ).then(json<WorkspaceFileContent>);

export async function writeWorkspaceFile(req: WorkspaceWriteRequest): Promise<WorkspaceWriteResult> {
  const res = await apiFetch("/api/workspace/file", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<WorkspaceWriteResult>;
  if (!res.ok) {
    return {
      ok: false,
      code: body.code,
      hash: body.hash,
      error: body.error ?? `${res.status} ${res.statusText}`,
    };
  }
  return body as WorkspaceWriteResult;
}
/** The file's bytes (pictures, downloads): fetched with the token, shown through an object URL */
export const readWorkspaceRaw = (path: string) =>
  apiFetch(`/api/workspace/raw?path=${encodeURIComponent(path)}`).then(async (res) => {
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
    }
    return res.blob();
  });

let previewBase: { server: string; base: string } | null = null;
/** Absolute URL of a workspace file in the live website preview (the URL carries the server's preview key). */
export async function workspacePreviewUrl(path: string): Promise<string> {
  const server = getServerUrl();
  if (!previewBase || previewBase.server !== server) {
    const { base } = await apiFetch("/api/workspace/preview").then(json<WorkspacePreview>);
    previewBase = { server, base };
  }
  const rel = path.split("/").map(encodeURIComponent).join("/");
  return buildUrl(`${previewBase.base}${rel}`);
}
// ---------- Kanvas (design mode) ----------
export const listKanvasProjects = () => apiFetch("/api/kanvas/projects").then(json<KanvasProject[]>);

/** A direct edit of a board (the server changes the HTML file in place), or undo of the last one */
export type KanvasEdit =
  | { op: "text"; id: number; tag: string; text: string }
  | { op: "style"; id: number; tag: string; styles: Record<string, string | null> }
  | { op: "delete" | "duplicate"; id: number; tag: string }
  | { op: "move"; id: number; tag: string; before?: number; after?: number }
  | { op: "reorder"; id: number; tag: string; dir: -1 | 1 }
  | { op: "height"; id: number; tag: string; mode: "auto" | "full" | "fixed"; px?: number }
  | { op: "space"; after?: number; px: number; name: string }
  | { op: "insert"; kind: string; into: number; intoTag?: string; x: number; y: number; w?: number; h?: number; relative?: boolean; theme: Record<string, string>; src?: string }
  | { op: "block"; kind: string; before?: number; after?: number; theme: Record<string, string> }
  | { op: "place"; id: number; tag: string; x: number; y: number; w?: number; h?: number; cross?: boolean }
  | { op: "anim"; id: number; tag: string; value: string | null }
  | { op: "scroll"; id: number; tag: string; value: string | null }
  | { op: "cross"; id: number; tag: string; on: boolean }
  | { op: "flow"; mode: "off" | "solid" | "gradient"; a?: string; b?: string }
  | { op: "recolor"; from: string; to: string };

/** Bingkai: a new empty board (new page in a direction, new direction of a page, or a new project) */
export interface KanvasFrameRequest {
  project?: string;
  newProject?: { name: string; kind: "web" | "app" | "graphic" };
  target: "page" | "direction";
  dir?: string;
  page?: string;
  name: string;
  w: number;
  h: number;
}

export async function createKanvasFrame(req: KanvasFrameRequest): Promise<{ path: string; slug: string }> {
  const res = await apiFetch("/api/kanvas/frame", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  return { path: String(body.path), slug: String(body.slug) };
}

/** A picture saved next to a board (img/<name>); returns the path to use in the board (img/<name>) */
export async function uploadKanvasAsset(boardPath: string, file: File): Promise<string> {
  const q = new URLSearchParams({ path: boardPath, name: file.name });
  const res = await apiFetch(`/api/kanvas/asset?${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  return String(body.src);
}

export class KanvasEditError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

export async function editKanvasBoard(path: string, edit: KanvasEdit | "undo"): Promise<{ select: number | null; undo: number; updatedAt: number; changed: boolean }> {
  const res = await apiFetch("/api/kanvas/edit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(edit === "undo" ? { path, undo: true } : { path, edit }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new KanvasEditError(body?.error ?? `${res.status} ${res.statusText}`, body?.code);
  return { select: typeof body.select === "number" ? body.select : null, undo: Number(body.undo) || 0, updatedAt: Number(body.updatedAt) || Date.now(), changed: body.changed !== false };
}

export type KanvasExportFormat = "png" | "jpg" | "pdf" | "svg";
export type KanvasFrame = "hp" | "laptop";

/** What to download from a board (see GET /api/kanvas/export) */
export interface KanvasExportOptions {
  device: "pc" | "tablet" | "hp";
  /** Graphic boards: their exact size */
  w?: number;
  h?: number;
  part: "page" | "screen" | "section" | "part";
  section?: number;
  id?: number;
  tag?: string;
  format: KanvasExportFormat;
  scale: 1 | 2 | 3;
  transparent: boolean;
  frame?: KanvasFrame;
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function failOf(res: Response): Promise<Error> {
  const body = await res.json().catch(() => ({}));
  return new Error(body?.error ?? `${res.status} ${res.statusText}`);
}

/** A board (or its first screen / a section / a picked part) made by the server in a headless browser, saved as a file. Returns the sharpness used. */
export async function downloadKanvas(path: string, o: KanvasExportOptions, fileName: string): Promise<number> {
  const q = new URLSearchParams({ path, device: o.device, part: o.part, format: o.format, scale: String(o.scale) });
  if (o.w && o.h) {
    q.set("w", String(o.w));
    q.set("h", String(o.h));
  }
  if (o.part === "section" && o.section !== undefined) q.set("section", String(o.section));
  if (o.part === "part" && o.id !== undefined) {
    q.set("id", String(o.id));
    q.set("tag", o.tag ?? "");
  }
  if (o.transparent) q.set("transparent", "1");
  if (o.frame) q.set("frame", o.frame);
  const res = await apiFetch(`/api/kanvas/export?${q}`);
  if (!res.ok) throw await failOf(res);
  saveBlob(await res.blob(), fileName);
  return Number(res.headers.get("X-Kanvas-Scale")) || o.scale;
}

/** Several boards in one ZIP. Returns the sharpness used (the lowest of the boards). */
export async function downloadKanvasZip(
  boards: { path: string; name: string; w?: number; h?: number }[],
  o: Omit<KanvasExportOptions, "part" | "section" | "id" | "tag" | "w" | "h"> & { part: "page" | "screen" },
  fileName: string
): Promise<number> {
  const res = await apiFetch("/api/kanvas/export-zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ boards, ...o }),
  });
  if (!res.ok) throw await failOf(res);
  saveBlob(await res.blob(), fileName);
  return Number(res.headers.get("X-Kanvas-Scale")) || o.scale;
}

export interface KanvasRecordOptions {
  device: "pc" | "tablet" | "hp";
  /** Graphic boards: their exact size */
  w?: number;
  h?: number;
  format: "gif" | "mp4";
  seconds: number;
  speed: number;
  size: "s" | "m" | "l";
  scroll: boolean;
}

/**
 * GIF / MP4 of a board: the server records it in the background, `onProgress` gets the frames done, and the file is
 * saved when it is ready. Aborting the signal stops the recording. Returns the video codec (MP4) when known.
 */
export async function recordKanvas(
  path: string,
  o: KanvasRecordOptions,
  fileName: string,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal
): Promise<string | null> {
  const start = await apiFetch("/api/kanvas/record", jsonBody("POST", { path, ...o }));
  if (!start.ok) throw await failOf(start);
  const { id, total } = (await start.json()) as { id: string; total: number };
  const cancel = () => void apiFetch(`/api/kanvas/record/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    onProgress(0, total);
    for (;;) {
      await new Promise((ok) => setTimeout(ok, 600));
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
      const res = await apiFetch(`/api/kanvas/record/${encodeURIComponent(id)}`);
      if (!res.ok) throw await failOf(res);
      const st = (await res.json()) as { state: string; done: number; total: number; error?: string };
      onProgress(st.done, st.total);
      if (st.state === "error") throw new Error(st.error ?? "error");
      if (st.state === "done") break;
    }
    const file = await apiFetch(`/api/kanvas/record/${encodeURIComponent(id)}/file`);
    if (!file.ok) throw await failOf(file);
    saveBlob(await file.blob(), fileName);
    return file.headers.get("X-Kanvas-Codec");
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/** Kanvas stage 6b: existing projects of the work folder (Vite / Next.js / HTML) */
export async function listDevProjects(): Promise<KanvasDevProject[]> {
  const res = await apiFetch("/api/kanvas/dev/projects");
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as KanvasDevProject[];
}

export type DevState = { project: KanvasDevProject; status: KanvasDevStatus | null };

export async function devStatus(dir: string): Promise<DevState> {
  const res = await apiFetch(`/api/kanvas/dev/status?dir=${encodeURIComponent(dir)}`);
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as DevState;
}

/** Thrown when the server wants a yes first (npm install, or Baca saja mode) */
export class DevApproval extends Error {
  constructor(
    message: string,
    public install: boolean,
    public outside: boolean
  ) {
    super(message);
  }
}

export async function startDev(dir: string, mode: AccessMode, approved = false): Promise<DevState> {
  const res = await apiFetch("/api/kanvas/dev/start", jsonBody("POST", { dir, mode, approved }));
  if (res.status === 409) {
    const b = (await res.json().catch(() => ({}))) as { error?: string; install?: boolean; outside?: boolean };
    throw new DevApproval(b.error ?? "", !!b.install, !!b.outside);
  }
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as DevState;
}

export async function stopDev(dir: string): Promise<void> {
  const res = await apiFetch("/api/kanvas/dev/stop", jsonBody("POST", { dir }));
  if (!res.ok) throw await failOf(res);
}

export type DevEditOp = "text" | "color" | "background" | "fontSize" | "padding" | "margin" | "gap" | "display" | "move";

export interface DevEdit {
  dir: string;
  src: string;
  tag: string;
  op: DevEditOp;
  value: string;
  old?: string;
  mode: AccessMode;
}

export async function devInspect(params: { dir: string; src: string; tag: string; text: string }): Promise<{ staticText: boolean }> {
  const q = new URLSearchParams(params);
  const res = await apiFetch(`/api/kanvas/dev/inspect?${q}`);
  if (!res.ok) return { staticText: false };
  return (await res.json()) as { staticText: boolean };
}

export async function devEdit(e: DevEdit): Promise<{ changed: boolean; file: string; undo: number; newSrc?: string }> {
  const res = await apiFetch("/api/kanvas/dev/edit", jsonBody("POST", e));
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as { changed: boolean; file: string; undo: number; newSrc?: string };
}

export async function devUndo(dir: string): Promise<{ undone: boolean; undo: number }> {
  const res = await apiFetch("/api/kanvas/dev/undo", jsonBody("POST", { dir }));
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as { undone: boolean; undo: number };
}

/** Sticky notes, Pen strokes and moodboards of a project (stage 6a) */
export async function getKanvasNotes(project: string): Promise<KanvasNotes> {
  const res = await apiFetch(`/api/kanvas/notes?project=${encodeURIComponent(project)}`);
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as KanvasNotes;
}

export async function saveKanvasNotes(project: string, notes: KanvasNotes): Promise<void> {
  const res = await apiFetch(`/api/kanvas/notes?project=${encodeURIComponent(project)}`, jsonBody("PUT", notes));
  if (!res.ok) throw await failOf(res);
}

/** A new moodboard in a project, or in a new project (`projectName`) */
export async function createKanvasMoodboard(body: { project?: string; projectName?: string; name: string }): Promise<{ slug: string; id: string }> {
  const res = await apiFetch("/api/kanvas/moodboard", jsonBody("POST", body));
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as { slug: string; id: string };
}

/** A picture for a moodboard: saved in desain/<project>/moodboard/, returns its workspace path */
export async function uploadMoodImage(project: string, file: Blob, name: string): Promise<string> {
  const q = new URLSearchParams({ project, name });
  const res = await apiFetch(`/api/kanvas/moodboard/image?${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
  if (!res.ok) throw await failOf(res);
  return String(((await res.json()) as { src?: string }).src ?? "");
}

/** Captures screenshot/OG preview, colours, and fonts from a website URL onto a moodboard */
export async function captureMoodboardUrl(body: {
  project: string;
  moodboardId: string;
  url: string;
}): Promise<{ notes: KanvasNotes; host: string; title: string; colors: string[]; fonts: string[]; image: string | null }> {
  const res = await apiFetch("/api/kanvas/moodboard/url", jsonBody("POST", body));
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as { notes: KanvasNotes; host: string; title: string; colors: string[]; fonts: string[]; image: string | null };
}

/** Project-wide theme (colours, fonts, corner radius) applied across all boards of desain/<project>/ */
export async function getKanvasProjectStyle(project: string): Promise<KanvasProjectStyle> {
  const res = await apiFetch(`/api/kanvas/project-style?project=${encodeURIComponent(project)}`);
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as KanvasProjectStyle;
}

export async function saveKanvasProjectStyle(project: string, style: KanvasProjectStyle): Promise<{ style: KanvasProjectStyle; updatedBoards: number }> {
  const res = await apiFetch("/api/kanvas/project-style", jsonBody("POST", { project, style }));
  if (!res.ok) throw await failOf(res);
  return (await res.json()) as { style: KanvasProjectStyle; updatedBoards: number };
}

/** Salin kode: a section's HTML with the CSS that styles it, ready to paste */
export async function kanvasSectionCode(path: string, id: number, tag: string): Promise<string> {
  const q = new URLSearchParams({ path, id: String(id), tag });
  const res = await apiFetch(`/api/kanvas/code?${q}`);
  if (!res.ok) throw await failOf(res);
  const body = (await res.json()) as { text?: string };
  return String(body.text ?? "");
}

/** Jadikan website failed: `code` "exists" = the folder already has files (send again with overwrite) */
export class SiteBuildError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

/** Jadikan website: the server copies the chosen board of each page into a website folder */
export async function buildKanvasSite(body: { project: string; pages: string[]; target: "html" | "vite"; dir: string; overwrite?: boolean }): Promise<KanvasSiteResult> {
  const res = await apiFetch("/api/kanvas/site", jsonBody("POST", body));
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new SiteBuildError(b.error ?? `${res.status} ${res.statusText}`, b.code);
  }
  return (await res.json()) as KanvasSiteResult;
}

/** The server restarted (new preview key): ask again next time */
export function forgetPreviewBase(): void {
  previewBase = null;
}

/** `all`: "Approve all" — this one and every later approval until the reply ends; `remember`: "Always allow on <site>" */
export const respondConfirmation = (id: string, approved: boolean, all = false, remember = false) =>
  apiFetch(`/api/confirm/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved, ...(all ? { all } : {}), ...(remember ? { remember } : {}) }),
  }).then(json<{ ok: boolean }>);

/** Turn "Approve all" off again: the reply's next approvals are asked as usual */
export const cancelAutoApprove = (conversationId: string) =>
  apiFetch(`/api/conversations/${conversationId}/auto-approve`, { method: "DELETE" }).then(json<{ ok: boolean }>);

/** "Cek sekarang": runs the project's tests for this session (aborting the request stops them) */
export const runCheck = (conversationId: string, signal?: AbortSignal, fromCard?: boolean) =>
  apiFetch(`/api/conversations/${conversationId}/check`, {
    method: "POST",
    ...(fromCard ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fromCard: true }) } : {}),
    signal,
  }).then(json<CheckResult>);
/** The test command of a workspace (null = the Default workspace) and what Raffia would guess */
export const getCheckCommand = (folderId: string | null) =>
  apiFetch(`/api/check-command${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`).then(json<CheckCommandInfo>);
/** "" = back to the guess */
export const setCheckCommand = (folderId: string | null, command: string) =>
  apiFetch("/api/check-command", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderId, command }),
  }).then(json<CheckCommandInfo>);

/** Answer (or skip) the agent's ask_user questions. */
export const respondAsk = (id: string, body: AskResponse) =>
  apiFetch(`/api/ask/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(json<{ ok: boolean }>);

// ---------- Settings → Models ----------
const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const listProviders = () => apiFetch("/api/providers").then(json<ProviderInfo[]>);
export const discoverLocalServers = (opts: { host?: string; scanLan?: boolean } = {}) => {
  const q = new URLSearchParams();
  if (opts.host?.trim()) q.set("host", opts.host.trim());
  if (opts.scanLan) q.set("scanLan", "1");
  const qs = q.toString();
  return apiFetch(`/api/providers/local${qs ? `?${qs}` : ""}`).then(json<LocalServerInfo[]>);
};
/** Sidebar search: messages in every session that have the words */
export const searchChats = (q: string, signal?: AbortSignal) =>
  apiFetch(`/api/search?q=${encodeURIComponent(q)}`, { signal }).then(json<ChatSearchResponse>);
/** Settings → Pemakaian: tokens per day and model over the last `days` days */
export const getUsage = (days: number) => apiFetch(`/api/usage?days=${days}`).then(json<UsageReport>);
export const createProvider = (input: ProviderInput) =>
  apiFetch("/api/providers", jsonBody("POST", input)).then(json<ProviderInfo>);
export const updateProvider = (id: string, input: ProviderInput) =>
  apiFetch(`/api/providers/${encodeURIComponent(id)}`, jsonBody("PATCH", input)).then(json<ProviderInfo>);
export const deleteProvider = (id: string) =>
  apiFetch(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" }).then(json<{ ok: boolean }>);
export const testProvider = (req: ProviderTestRequest) =>
  apiFetch("/api/providers/test", jsonBody("POST", req)).then(json<ProviderTestResult>);

// ---------- Settings → Plugins ----------
const pluginPath = (name: string) => `/api/plugins/${name.split("/").map(encodeURIComponent).join("/")}`;
export const listPlugins = () => apiFetch("/api/plugins").then(json<InstalledPlugin[]>);
export const searchPlugins = (q: string, from = 0, source: "npm" | "github" = "npm") =>
  apiFetch(`/api/plugins/search?q=${encodeURIComponent(q)}&from=${from}&source=${source}`).then(
    json<PluginSearchResult>
  );
/** spec: npm name, GitHub repo/URL (owner/repo[/subdir][#ref]), or absolute local folder path */
export const installPlugin = (spec: string) =>
  apiFetch("/api/plugins", jsonBody("POST", { spec })).then(json<InstalledPlugin>);
export const refreshPlugin = (name: string) =>
  apiFetch(`${pluginPath(name)}/refresh`, jsonBody("POST", {})).then(json<InstalledPlugin>);
export const updatePlugin = (name: string, patch: { enabled?: boolean; config?: Record<string, unknown> }) =>
  apiFetch(pluginPath(name), jsonBody("PATCH", patch)).then(json<InstalledPlugin>);
export const uninstallPlugin = (name: string) =>
  apiFetch(pluginPath(name), { method: "DELETE" }).then(json<{ ok: boolean }>);

// ---------- Settings → MCP servers ----------
/** Base URL this browser reaches the Raffia server at — the OAuth sign-in comes back here. */
export const mcpRedirectBase = () => getServerUrl() || window.location.origin;
const mcpPath = (id: string) => `/api/mcp/${encodeURIComponent(id)}`;
export const listMcp = () => apiFetch("/api/mcp").then(json<McpState>);
export const getMcpCatalog = () => apiFetch("/api/mcp/catalog").then(json<McpCatalogItem[]>);
export const searchMcpRegistry = (q: string, cursor?: string) =>
  apiFetch(`/api/mcp/registry?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`).then(json<McpRegistryResult>);
export const addMcpServer = (
  body: { server: McpServerInput } | { catalogId: string; values?: Record<string, string>; name?: string } | { template: McpTemplate; values?: Record<string, string>; name?: string }
) => apiFetch("/api/mcp", jsonBody("POST", { ...body, redirectBase: mcpRedirectBase() })).then(json<McpConnectResult>);
export const updateMcpServer = (id: string, patch: McpServerInput) =>
  apiFetch(mcpPath(id), jsonBody("PATCH", { ...patch, redirectBase: mcpRedirectBase() })).then(json<McpConnectResult>);
export const connectMcpServer = (id: string) =>
  apiFetch(`${mcpPath(id)}/connect`, jsonBody("POST", { redirectBase: mcpRedirectBase() })).then(json<McpConnectResult>);
export const logoutMcpServer = (id: string) => apiFetch(`${mcpPath(id)}/logout`, jsonBody("POST", {})).then(json<McpServerInfo>);
export const removeMcpServer = async (id: string) => {
  const res = await apiFetch(mcpPath(id), { method: "DELETE" });
  if (!res.ok) await json(res);
};
export const importMcpConfig = (text: string) => apiFetch("/api/mcp/import", jsonBody("POST", { text })).then(json<McpImportResult>);
export const exportMcpConfig = (secrets = false) =>
  apiFetch(`/api/mcp/export${secrets ? "?secrets=1" : ""}`).then(json<{ mcpServers: Record<string, unknown> }>);

// ---------- Settings → Skills ----------
const skillPath = (id: string) => `/api/skills/${id.split("/").map(encodeURIComponent).join("/")}`;
export const listSkills = () => apiFetch("/api/skills").then(json<InstalledSkill[]>);
export const getSkill = (id: string) => apiFetch(skillPath(id)).then(json<SkillDetail>);
export const previewSkills = (spec: string) =>
  apiFetch("/api/skills/preview", jsonBody("POST", { spec })).then(json<SkillPreview>);
export const installSkills = (spec: string, paths?: string[]) =>
  apiFetch("/api/skills", jsonBody("POST", { spec, paths })).then(json<SkillInstallResult>);
export const createSkill = (req: SkillCreateRequest) =>
  apiFetch("/api/skills/create", jsonBody("POST", req)).then(json<InstalledSkill>);
export const updateSkill = (id: string, patch: { enabled?: boolean; content?: string }) =>
  apiFetch(skillPath(id), jsonBody("PATCH", patch)).then(json<InstalledSkill>);
export const refreshSkill = (id: string) =>
  apiFetch(`${skillPath(id)}/refresh`, jsonBody("POST", {})).then(json<InstalledSkill>);
export const uninstallSkill = (id: string) =>
  apiFetch(skillPath(id), { method: "DELETE" }).then(json<{ ok: boolean }>);

// Voice input: recorded audio → text (Groq Whisper on the server; the key never reaches the browser)
export const transcribeAudio = (audio: Blob) =>
  apiFetch("/api/transcribe", {
    method: "POST",
    headers: { "Content-Type": audio.type || "audio/webm" },
    body: audio,
  }).then(json<TranscribeResponse>);

// Settings → Plugins → built-in plugin settings
export const getBuiltinSettings = () => apiFetch("/api/settings/builtin").then(json<BuiltinSettingsPublic>);
export const updateBuiltinSettings = (patch: BuiltinSettingsPatch) =>
  apiFetch("/api/settings/builtin", jsonBody("PATCH", patch)).then(json<BuiltinSettingsPublic>);
export const getShells = (rescan = false) =>
  apiFetch(`/api/settings/shells${rescan ? "?rescan=1" : ""}`).then(json<ShellsInfo>);
export const testShellChoice = (shell: ShellChoice, shellPath: string) =>
  apiFetch("/api/settings/shells/test", jsonBody("POST", { shell, shellPath })).then(json<ShellTestResult>);
export const testWebSearch = (query: string, provider?: WebSearchProvider) =>
  apiFetch("/api/settings/web-search/test", jsonBody("POST", { query, provider })).then(json<WebSearchResponse>);

export const getWebSearchStatus = (refresh = false) =>
  apiFetch(`/api/settings/web-search/status${refresh ? "?refresh=1" : ""}`).then(json<WebSearchStatus>);

/** Settings → Plugins → Kendali PC: Windows + winget available? */
export const getPcStatus = () => apiFetch("/api/pc/status").then(json<PcStatus>);

export const clearWebSearchCooldown = (provider?: WebSearchProvider) =>
  apiFetch(`/api/settings/web-search/cooldown${provider ? `?provider=${provider}` : ""}`, { method: "DELETE" }).then(
    json<WebSearchStatus>
  );

export interface ChatOptions {
  message: string;
  model: string;
  providerId?: string;
  conversationId?: string;
  folderId?: string | null;
  accessMode: AccessMode;
  attachments?: Attachment[];
  /** Plan mode: research + propose a plan, nothing is changed */
  plan?: boolean;
  /** Carry out an approved plan (its tasks get ticked off) */
  planTasks?: string[];
  /** Desain mode (Kanvas) */
  design?: DesignOptions;
  /** Kanvas Jadikan website / aplikasi: a note for the model */
  kanvasBuild?: KanvasBuild;
  /** How hard a reasoning model thinks; absent = the provider's default */
  thinking?: ThinkingLevel;
  /** Re-run a single turn with another model without changing the chat's active model (#30) */
  retryTurn?: { turnId: number };
  /** Dedicated read-only AI review pass over uncommitted git changes (#7) */
  codeReview?: boolean;
  /** /goal: this message starts a goal */
  goal?: GoalStart;
  /** #9: SSH target profile id */
  sshTargetId?: string | null;
  signal?: AbortSignal;
}

export async function* streamChat(opts: ChatOptions): AsyncGenerator<ChatEvent> {
  const { signal, ...payload } = opts;
  const res = await apiFetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error ?? `HTTP ${res.status}: ${res.statusText}`);
  }
  if (!res.body) {
    throw new Error(t("Response stream kosong"));
  }

  yield* readSse<ChatEvent>(res.body);
}

/** The JSON events of a server-sent event stream (frames that aren't JSON objects with a `type` are skipped). */
async function* readSse<T extends { type: string }>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";

    for (const block of blocks) {
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (!dataLines.length) continue;
      const rawJson = dataLines.join("\n").trim();
      if (!rawJson || rawJson === "{}") continue;
      try {
        const parsed = JSON.parse(rawJson) as T;
        if (parsed && typeof parsed === "object" && "type" in parsed) {
          yield parsed;
        }
      } catch {
        // skip malformed frame
      }
    }
  }
}

/**
 * "/btw": a side question about a session, answered without tools and not saved in the chat. Works while the
 * agent is still answering. Closing (abort) stops the model call.
 */
export async function* streamBtw(conversationId: string, req: BtwRequest, signal?: AbortSignal): AsyncGenerator<BtwEvent> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/btw`, {
    ...jsonBody("POST", req),
    signal,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    // A PC server from before /btw answers 404 without a message
    if (res.status === 404 && !errBody?.error) throw new Error(t("Raffia di PC belum mendukung /btw. Perbarui aplikasinya di PC dulu."));
    throw new Error(errBody?.error ?? `HTTP ${res.status}: ${res.statusText}`);
  }
  if (!res.body) throw new Error(t("Response stream kosong"));
  yield* readSse<BtwEvent>(res.body);
}

async function noContent(res: Response): Promise<void> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  }
}

// ---------- Settings → Memori ----------
// Settings → Data (backup & restore)
/** raffia.* preferences of this browser (the server connection and per-device switches stay put). */
export function uiPrefs(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("raffia.") || DEVICE_ONLY_UI_KEYS.includes(k)) continue;
      const v = localStorage.getItem(k);
      if (v !== null && v.length <= 100_000) out[k] = v;
    }
  } catch {
    /* storage blocked */
  }
  return out;
}

export function applyUiPrefs(prefs: Record<string, string>): void {
  for (const [k, v] of Object.entries(prefs)) {
    if (!k.startsWith("raffia.") || DEVICE_ONLY_UI_KEYS.includes(k)) continue;
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage full / blocked */
    }
  }
}

async function backupBlob(res: Response): Promise<{ name: string; blob: Blob }> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  }
  const name = res.headers.get("X-Backup-Name") || /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] || "raffia.raffia-backup";
  return { name, blob: await res.blob() };
}

const octet = (file: Blob, extra: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/octet-stream", ...extra },
  body: file,
});

export const getBackupState = () => apiFetch("/api/backup").then(json<BackupState>);
export const setBackupConfig = (patch: Partial<BackupConfig>) => apiFetch("/api/backup", jsonBody("PATCH", patch)).then(json<BackupState>);
export const downloadBackup = (o: { includeSecrets: boolean; password?: string }) =>
  apiFetch("/api/backup", jsonBody("POST", { ...o, ui: uiPrefs() })).then(backupBlob);
export const createLocalBackup = () => apiFetch("/api/backup/local", jsonBody("POST", { ui: uiPrefs() })).then(json<BackupFileInfo>);
export const inspectBackupFile = (file: Blob) => apiFetch("/api/backup/inspect", octet(file)).then(json<BackupInspectResult>);
export const restoreBackupFile = (file: Blob, password?: string) =>
  apiFetch("/api/backup/restore", octet(file, password ? { "X-Backup-Password": encodeURIComponent(password) } : {})).then(json<BackupRestoreResult>);
export const fetchLocalBackup = (name: string) => apiFetch(`/api/backup/files/${encodeURIComponent(name)}`).then(backupBlob);
export const inspectLocalBackup = (name: string) =>
  apiFetch(`/api/backup/files/${encodeURIComponent(name)}/inspect`, { method: "POST" }).then(json<BackupInspectResult>);
export const restoreLocalBackup = (name: string) =>
  apiFetch(`/api/backup/files/${encodeURIComponent(name)}/restore`, jsonBody("POST", {})).then(json<BackupRestoreResult>);
export const deleteLocalBackup = (name: string) =>
  apiFetch(`/api/backup/files/${encodeURIComponent(name)}`, { method: "DELETE" }).then(json<{ ok: true }>);

export const getMemory = () => apiFetch("/api/memory").then(json<MemoryState>);
export const setMemoryConfig = (patch: MemoryConfigPatch) => apiFetch("/api/memory", jsonBody("PATCH", patch)).then(json<MemoryState>);
export const addMemory = (text: string) => apiFetch("/api/memory", jsonBody("POST", { text })).then(json<MemoryItem>);
export const updateMemory = (id: string, text: string) =>
  apiFetch(`/api/memory/${encodeURIComponent(id)}`, jsonBody("PATCH", { text })).then(json<MemoryItem>);
export const deleteMemory = (id: string) => apiFetch(`/api/memory/${encodeURIComponent(id)}`, { method: "DELETE" }).then(noContent);
export const clearMemory = () => apiFetch("/api/memory", { method: "DELETE" }).then(noContent);

// ---------- Settings → Tugas terjadwal ----------
export const listSchedules = () => apiFetch("/api/schedules").then(json<ScheduledTask[]>);
export const createSchedule = (input: ScheduledTaskInput) => apiFetch("/api/schedules", jsonBody("POST", input)).then(json<ScheduledTask>);
export const updateSchedule = (id: string, patch: Partial<ScheduledTaskInput>) =>
  apiFetch(`/api/schedules/${encodeURIComponent(id)}`, jsonBody("PATCH", patch)).then(json<ScheduledTask>);
export const deleteSchedule = (id: string) => apiFetch(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }).then(noContent);
export const runSchedule = (id: string) =>
  apiFetch(`/api/schedules/${encodeURIComponent(id)}/run`, { method: "POST" }).then(json<ScheduledTask>);

// ---------- App updates ----------
/** Settings → Phone access: this PC's addresses + Tailscale status */
export const getNetworkInfo = (refresh = false) => apiFetch(`/api/network${refresh ? "?refresh=1" : ""}`).then(json<NetworkInfo>);
/** The phone app checks GitHub itself for its own APK (no PC needed); desktop / browser ask the server. */
export const getUpdateInfo = (check = false) =>
  isPhoneApp() ? mobileUpdateInfo(check) : apiFetch(`/api/update${check ? "?check=1" : ""}`).then(json<UpdateInfo>);
export const setUpdateConfig = (patch: { autoCheck?: boolean; autoInstall?: boolean; repo?: string; token?: string | null }) =>
  isPhoneApp() ? setMobileUpdateConfig(patch) : apiFetch("/api/update", jsonBody("PATCH", patch)).then(json<UpdateInfo>);

// ---------- Review panel (right panel → File → Berubah) ----------
/** A PC server from before the review panel answers 404 */
const reviewJson = async <T,>(res: Response): Promise<T> => {
  if (res.status === 404) throw new Error(t("Raffia di PC belum mendukung panel tinjau. Perbarui aplikasinya di PC dulu."));
  return json<T>(res);
};
export const getReview = () => apiFetch("/api/review").then(reviewJson<ReviewState>);
export const revertReview = (req: ReviewRevertRequest) => apiFetch("/api/review/revert", jsonBody("POST", req)).then(reviewJson<ReviewActionResult>);
export const commitReview = (message: string) => apiFetch("/api/review/commit", jsonBody("POST", { message })).then(reviewJson<ReviewActionResult>);
export const pushReview = () => apiFetch("/api/review/push", { method: "POST" }).then(reviewJson<ReviewActionResult>);
export const prReview = () => apiFetch("/api/review/pr", { method: "POST" }).then(reviewJson<ReviewActionResult>);

// ---------- Built-in terminal (right panel → Terminal) ----------
/** A PC server from before the terminal answers 404 without the terminal's own `code` */
const termJson = async <T,>(res: Response): Promise<T> => {
  if (res.status === 404) {
    const body = (await res
      .clone()
      .json()
      .catch(() => ({}))) as { code?: unknown; error?: unknown };
    if (typeof body.code !== "string") throw new Error(t("Raffia di PC belum mendukung terminal bawaan. Perbarui aplikasinya di PC dulu."));
    throw Object.assign(new Error(typeof body.error === "string" ? body.error : `HTTP 404`), { status: 404, code: body.code });
  }
  return json<T>(res);
};
const termPath = (id: string) => `/api/terminals/${encodeURIComponent(id)}`;
export const listTerminals = () => apiFetch("/api/terminals").then(termJson<{ terminals: TerminalInfo[]; pty: boolean }>);
export const createTerminal = (size: { cols: number; rows: number }) => apiFetch("/api/terminals", jsonBody("POST", size)).then(termJson<TerminalInfo>);
export const terminalInput = (id: string, data: string) => apiFetch(`${termPath(id)}/input`, jsonBody("POST", { data })).then(termJson<{ ok: boolean }>);
export const resizeTerminal = (id: string, cols: number, rows: number) =>
  apiFetch(`${termPath(id)}/resize`, jsonBody("POST", { cols, rows })).then(termJson<{ ok: boolean }>);
export const restartTerminal = (id: string) => apiFetch(`${termPath(id)}/restart`, { method: "POST" }).then(termJson<TerminalInfo>);
export const closeTerminal = (id: string) => apiFetch(termPath(id), { method: "DELETE" }).then(termJson<{ ok: boolean }>);
/** Output so far, then live output (ends when the terminal is closed or the signal aborts) */
export async function* streamTerminal(id: string, signal: AbortSignal): AsyncGenerator<TerminalEvent> {
  const res = await apiFetch(`${termPath(id)}/stream`, { signal });
  if (!res.ok || !res.body) {
    await termJson(res);
    throw new Error(`HTTP ${res.status}`);
  }
  yield* readSse<TerminalEvent>(res.body);
}

// ---------- #5 Scheduled task result inbox ----------
export const listScheduleInbox = () => apiFetch("/api/schedules/inbox").then(json<ScheduleInboxItem[]>);
export const actScheduleInbox = (id: string, action: ScheduleInboxAction, feedback?: string, runFollowUp = true) =>
  apiFetch(`/api/schedules/inbox/${encodeURIComponent(id)}/action`, jsonBody("POST", { action, feedback, runFollowUp })).then(json<ScheduleInboxItem>);

// ---------- #9 Remote SSH server targets & background jobs ----------
export const listSshTargets = () => apiFetch("/api/ssh/targets").then(json<SshTarget[]>);
export const createSshTarget = (input: SshTargetInput) => apiFetch("/api/ssh/targets", jsonBody("POST", input)).then(json<SshTarget>);
export const updateSshTarget = (id: string, input: Partial<SshTargetInput>) =>
  apiFetch(`/api/ssh/targets/${encodeURIComponent(id)}`, jsonBody("PATCH", input)).then(json<SshTarget>);
export const deleteSshTarget = (id: string) => apiFetch(`/api/ssh/targets/${encodeURIComponent(id)}`, { method: "DELETE" }).then(() => undefined);
export const testSshTargetApi = (id: string) => apiFetch(`/api/ssh/targets/${encodeURIComponent(id)}/test`, { method: "POST" }).then(json<SshTestResult>);
export const listSshJobs = () => apiFetch("/api/ssh/jobs").then(json<SshJobInfo[]>);
export const getSshJobStatus = (jobId: string) => apiFetch(`/api/ssh/jobs/${encodeURIComponent(jobId)}`).then(json<SshJobInfo>);
export const deleteSshJobApi = (jobId: string) =>
  apiFetch(`/api/ssh/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }).then(() => undefined);
export const clearFinishedSshJobs = () => apiFetch("/api/ssh/jobs", { method: "DELETE" }).then(() => undefined);

// ---------- #17 Auto-discovered external Claude Code & Cursor skills/MCP ----------
export const getExternalDiscovery = () => apiFetch("/api/discovery/external").then(json<ExternalDiscoveryResult>);
export const importExternalSkill = (id: string) =>
  apiFetch("/api/discovery/import-skill", jsonBody("POST", { id })).then(json<{ importedId: string }>);
export const importExternalMcp = (id: string) =>
  apiFetch("/api/discovery/import-mcp", jsonBody("POST", { id })).then(json<{ serverId: string; name: string }>);

// ---------- #22 Custom plugin panels ----------
export const listPluginPanels = () => apiFetch("/api/plugins/panels").then(json<PluginPanelInfo[]>);
export const renderPluginPanel = (panelId: string, conversationId?: string) =>
  apiFetch(
    `/api/plugins/panels/${encodeURIComponent(panelId)}/render${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ""}`
  ).then(json<{ html: string }>);
export const dispatchPluginPanelAction = (
  panelId: string,
  action: string,
  payload: Record<string, unknown>,
  conversationId?: string
) =>
  apiFetch(`/api/plugins/panels/${encodeURIComponent(panelId)}/action`, jsonBody("POST", { action, payload, conversationId })).then(
    json<{ result: unknown }>
  );

