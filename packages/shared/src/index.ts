// Shared types between the Raffia backend (agent) and frontend (web / mobile).
import type { FileDiff } from "./diff.js";
import type { ThinkingLevel } from "./thinking.js";

export * from "./diff.js";
export * from "./thinking.js";
export * from "./term_screen.js";
export * from "./local_models.js";

export type Role = "user" | "assistant" | "tool";

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  // when role === "assistant" and the model requested a tool
  toolCall?: ToolCall;
  // when role === "tool" (result of a tool call)
  toolResult?: string;
  // id linking an assistant tool_call with its tool result message
  toolCallId?: string;
  // images for vision models (in-memory only, never persisted): e.g. a browser screenshot
  images?: ToolImage[];
  // concise list of tools executed during this assistant turn (for activity line)
  activities?: ToolActivity[];
  /** role === "user": the stored message id (identifies the turn for "Restore") */
  turnId?: number;
  /** The messages before this one were summarized (length of the summary in characters); the model sees the summary instead */
  compactedBefore?: number;
  /** compactedBefore: summarizing failed, so some older messages were left out of the model's memory */
  compactDropped?: boolean;
  /** compactedBefore: how many stored messages the model no longer sees word for word */
  compactCount?: number;
  /** compactedBefore: they were left out on purpose (mode "Buang yang lama"), not summarized */
  compactDroppedAll?: boolean;
  /** role === "user": pinned, so the model always keeps it, even after a summary */
  pinned?: boolean;
  /** role === "assistant": the reply ended because the tool-step limit was reached (shows the "Continue" button) */
  stoppedAtLimit?: boolean;
  /** stoppedAtLimit: the model said the whole request was finished anyway (a quiet "Continue" link instead of the button) */
  limitDone?: boolean;
  /** role === "assistant": files this reply created or changed (workspace-relative, newest first) — chips that open them */
  files?: string[];
  /**
   * role === "assistant": the net change of each file this reply touched (state before the reply vs after it), for
   * the "Ringkasan" card. Files created and removed again, or put back as they were, are left out. Line counts are
   * absent when they cannot be known (binary/big files, or a file changed by a shell command).
   */
  fileChanges?: FileChange[];
  /** role === "assistant": how long the agent worked on this reply in ms (time spent waiting for the user's answers not counted) */
  workedMs?: number;
  /** role === "assistant": how long the model thought before answering, summed over its steps (ms) — "Berpikir 5 dtk" */
  thoughtMs?: number;
  /** role === "assistant": the approved plan this reply carried out, with the tasks ticked off so far (Plan mode) */
  planProgress?: PlanProgress;
  /** role === "assistant": files this reply changed that another chat changed shortly before */
  sharedFiles?: SharedFileWarning[];
  /** role === "assistant": build/test commands run in or after this file-changing reply (#29) */
  checks?: TurnChecks;
  /** role === "assistant": model id that wrote this reply */
  replyModel?: string;
  /** role === "assistant": older reply versions when retried with another model (#30) */
  altReplies?: AltReply[];
  /** role === "user": sent with "Arahkan sekarang" while the agent was working; it read it between two steps */
  steered?: boolean;
}

/** One older version of an assistant reply kept when the turn was retried with another model (#30). */
export interface AltReply {
  model: string;
  providerId?: string;
  content: string;
  workedMs?: number;
  createdAt: number;
}

export type TurnCheckStatus = "passed" | "failed" | "unchecked";

export interface TurnCheckItem {
  command: string;
  status: TurnCheckStatus;
  exitCode?: number | null;
  durationMs?: number;
  output?: string;
  /** Files were modified after this command ran, so the result may no longer match */
  stale?: boolean;
  /** "agent" = run by AI tool step, "auto" = post-edit hook (#6), "manual" = Cek sekarang */
  origin?: "agent" | "auto" | "manual";
}

export interface TurnChecks {
  items: TurnCheckItem[];
  /** Workspace's check command when files changed and no build/test command ran yet */
  suggestedCommand?: string;
  updatedAt?: number;
}

/** One file's net change over a reply (see ChatMessage.fileChanges). */
export interface FileChange {
  /** Workspace-relative POSIX path (absolute when outside the work folder); the new path after a move */
  path: string;
  kind: "create" | "edit" | "delete";
  /** The old path when the file was moved/renamed during the reply */
  from?: string;
  added?: number;
  removed?: number;
}

/** GET /api/workspace/changed?detail=1 */
export interface WorkspaceChanges {
  /** false = the work folder is not a git repo (or git is missing): there is no "changed" list */
  repo: boolean;
  files: ChangedFile[];
}

// ---------- Review panel (right panel → File → Berubah): git changes, revert, commit, push, PR ----------

/** One changed file of the work folder, against the last commit (GET /api/review) */
export interface ReviewFile extends FileDiff {
  /** git status code: "M", "A", "D", "R", "??" (new, not tracked yet) */
  status: string;
  /** Binary or too big: no line view (can still be reverted as a whole) */
  binary?: boolean;
}

/** GET /api/review */
export interface ReviewState {
  /** false = not a git repo (or git missing) */
  repo: boolean;
  /** git is not installed */
  noGit?: boolean;
  /** Current branch ("" = detached / no commit yet) */
  branch: string;
  /** The branch has no commit yet */
  noCommit?: boolean;
  /** Has a remote called origin (push / PR possible) */
  remote: boolean;
  /** Commits not pushed yet (null = no upstream branch) */
  ahead: number | null;
  files: ReviewFile[];
  /** Some files were left out (very many changes) */
  truncated?: boolean;
  /** The GitHub CLI (gh) is installed: "Buat PR" can run directly */
  gh: boolean;
}

/** POST /api/review/revert: one hunk (index into the file's hunks, as returned by GET /api/review) or the whole file */
export interface ReviewRevertRequest {
  path: string;
  /** Omitted = the whole file */
  hunk?: number;
  /** The hunk's lines as the panel saw them (the server refuses when the file changed since) */
  lines?: string[];
}

/** POST /api/review/commit|push|pr */
export interface ReviewActionResult {
  ok: boolean;
  /** git / gh output (shown when something failed) */
  output: string;
  /** PR address (pr) */
  url?: string;
}

// ---------- Built-in terminal (right panel → Terminal) ----------

export interface TerminalInfo {
  id: string;
  /** "Terminal 1", or the title the program set */
  title: string;
  cwd: string;
  /** Shell name, e.g. "PowerShell 7" */
  shell: string;
  /** The shell process is running */
  running: boolean;
  /** Real terminal (pty): interactive programs and prompts work. false = simple mode (line input) */
  pty: boolean;
  /** Brought back from the last app start (old output above; the shell starts again on first use) */
  restored?: boolean;
  exitCode?: number | null;
  createdAt: number;
}

/** GET /api/terminals/:id/stream (server-sent events) */
export type TerminalEvent =
  | { type: "snapshot"; info: TerminalInfo; data: string }
  | { type: "output"; data: string }
  | { type: "info"; info: TerminalInfo }
  | { type: "closed" };

/** Messages waiting per session: the queue in the app, and steering messages not read yet on the server */
export const MAX_PENDING_MESSAGES = 5;

/** POST /api/conversations/:id/steer: a message for the agent that is working on this session right now */
export interface SteerRequest {
  message: string;
}

/** Plan mode: the plan the agent proposes (read-only research first, nothing changed yet). */
export interface ProposedPlan {
  summary: string;
  /** Files the work will touch */
  files?: string[];
  /** Things to watch out for */
  notes?: string[];
  tasks: string[];
}

/** An approved plan being carried out: `done[i]` = task i is finished. */
export interface PlanProgress {
  tasks: string[];
  done: boolean[];
}

/** Tool names of the Plan-mode tools (handled by the agent loop itself). */
export const PLAN_TOOL = "propose_plan";
export const PLAN_PROGRESS_TOOL = "update_plan";

/** Subagent tool: the main agent hands one task to a helper agent that works on its own and reports back. */
export const SUBAGENT_TOOL = "subagent";

/** Live progress of a subagent (on its row in the chat). */
export interface SubagentProgress {
  /** Tool steps it took so far */
  steps: number;
  /** What it does right now (tool name + short detail) */
  current?: string;
  /** Model it runs on */
  model?: string;
}

/** Another chat changed the same file recently (warning under the reply) */
export interface SharedFileWarning {
  /** Workspace-relative path */
  path: string;
  conversationId: string;
  title: string;
  /** When the other chat changed it */
  at: number;
}

/**
 * How a tool call ended when it is not a plain success, for the step label ("Tidak jadi dipasang: VLC"):
 * declined = the user said no · expired = the approval card was not answered in time · failed = it did not work ·
 * unchanged = nothing to do (e.g. already installed).
 */
/** stopped: Kendali PC stopped because the user took over (moved the mouse) or pressed the stop shortcut */
export type ToolOutcome = "declined" | "expired" | "failed" | "unchanged" | "stopped";

export interface ToolActivity {
  name: string;
  args: Record<string, unknown>;
  output?: string;
  outcome?: ToolOutcome;
  status: "running" | "done";
  // wall-clock duration of the tool call in milliseconds (when known)
  durationMs?: number;
  // files changed by this tool call (edit tools), shown as a diff
  diffs?: FileDiff[];
  /** subagent: live progress */
  sub?: SubagentProgress;
}

/**
 * Workspace access mode (same vocabulary as DeepSeek Harness sandbox modes), enforced by Raffia's own
 * command policy — commands still run in the user's own shell:
 * - read-only: read/search files; shell only for commands Raffia can classify as read-only
 * - workspace-write: shell may change files only inside the workspace folder
 * - danger-full-access: no path policy (destructive-command guard + Settings → Shell still apply)
 * Anything outside the policy asks the user for a one-time approval.
 */
export type AccessMode = "read-only" | "workspace-write" | "danger-full-access";

export const ACCESS_MODES: AccessMode[] = ["read-only", "workspace-write", "danger-full-access"];

export const DEFAULT_ACCESS_MODE: AccessMode = "workspace-write";

export interface Conversation {
  id: string;
  folderId: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Access mode last used in this session (null = default) */
  accessMode?: AccessMode | null;
  /** Project folder of a session started from a code editor (ACP); null/absent = the app's work folder */
  workspaceDir?: string | null;
  /** Tokens this session used so far (the row under the chat box); absent until the first reply */
  usage?: ConversationUsage;
  /** When the session was pinned to the top of its workspace (absent = not pinned) */
  pinnedAt?: number | null;
  /** /goal: the target this session works toward (absent = none) */
  goal?: GoalState;
  /** "Sesi terpisah": the session works in its own git worktree (absent = the shared work folder) */
  worktree?: WorktreeInfo;
  /** #9: SSH target profile id when this session runs on a remote machine */
  sshTargetId?: string | null;
  /** #5: Auto-archived scheduled run with no findings (does not trigger unread badge / toast) */
  silent?: boolean;
}

/** /goal: Raffia keeps working until a separate checker agrees the goal is reached (or a limit stops it) */
export interface GoalState {
  text: string;
  /** Run the workspace's test command ("Perintah tes") as part of every check */
  check: boolean;
  status: "running" | "done" | "paused" | "stopped";
  /** Rounds since the start / the last "Lanjutkan" (one reply + one check) */
  rounds: number;
  maxRounds: number;
  /** Session tokens when the goal (or the last "Lanjutkan") started, and the limit for it (null = none) */
  tokensAtStart: number;
  maxTokens: number | null;
  /** First stored message of the goal (the checker reads from here) */
  startId: number;
  /** The checker's last word: why it is (not) done, and what is still missing */
  verdict?: string;
  missing?: string;
  /** The last test command run by the checker */
  checkCommand?: string;
  checkOk?: boolean;
  startedAt: number;
  updatedAt: number;
}

/** Start a goal with a chat message (ChatRequest.goal) */
export interface GoalStart {
  text: string;
  check?: boolean;
}

/** POST /api/conversations/:id/goal/continue */
export interface GoalContinueResponse {
  goal: GoalState;
  /** The message to send for the next round */
  prompt: string;
}

/** A session working in its own git worktree (branch raffia/<name>, folder <repo>/.raffia/worktrees/<name>) */
export interface WorktreeInfo {
  /** Absolute folder of the worktree */
  path: string;
  branch: string;
  /** The branch it was made from (and is merged back into) */
  baseBranch: string;
  /** The main repository folder */
  repoDir: string;
  /** The session's own project folder before (code editor sessions); back to it after merging / discarding */
  prevDir?: string;
}

/** /api/conversations/:id/worktree (GET status, POST create, POST …/merge, DELETE discard) */
export interface WorktreeResponse {
  conversation: Conversation;
  /** Files changed in the worktree, commits ahead of the base branch (GET) */
  changed?: number;
  ahead?: number;
  /** Merge: commits brought in; conflicts = nothing was merged, these files clash */
  merged?: number;
  conflicts?: string[];
}

/** Token use of one model call, as the provider reports it (or estimated from the text length). */
export interface CallUsage {
  input: number;
  output: number;
  /** Input tokens served from the provider's prompt cache; absent when the provider doesn't say */
  cached?: number;
  /** Output tokens per second of this call (absent for very short answers) */
  tps?: number;
  /** The provider sent no token counts: the numbers are estimates */
  estimated?: boolean;
}

/** Totals of a session's model calls. */
export interface ConversationUsage {
  input: number;
  output: number;
  /** Cached input tokens, out of `cacheBase` (input of the calls whose provider reports caching) */
  cached: number;
  cacheBase: number;
  calls: number;
  /** Speed of the latest answer long enough to measure */
  tps?: number;
  /** Some calls were estimated (the provider sent no token counts) */
  estimated?: boolean;
}

/** Adds one call to a session's totals. */
export function addUsage(total: ConversationUsage | undefined, u: CallUsage): ConversationUsage {
  const t = total ?? { input: 0, output: 0, cached: 0, cacheBase: 0, calls: 0 };
  const known = typeof u.cached === "number";
  return {
    input: t.input + u.input,
    output: t.output + u.output,
    cached: t.cached + (known ? Math.min(u.cached!, u.input) : 0),
    cacheBase: t.cacheBase + (known ? u.input : 0),
    calls: t.calls + 1,
    ...(u.tps !== undefined ? { tps: u.tps } : t.tps !== undefined ? { tps: t.tps } : {}),
    ...(t.estimated || u.estimated ? { estimated: true } : {}),
  };
}

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
  /** When the workspace was pinned to the top of the list (absent = not pinned) */
  pinnedAt?: number | null;
}

/** Base64 image returned by a tool (e.g. browser screenshot), sent to vision-capable models. */
export interface ToolImage {
  mimeType: string;
  data: string;
}

export interface ToolResult {
  output: string;
  images?: ToolImage[];
  /** Files this call changed (edit tools) */
  diffs?: FileDiff[];
  /** Not a plain success (see ToolOutcome) */
  outcome?: ToolOutcome;
  /** A live picture of what a tool works on (the browser page) for the right panel; never sent to the model */
  view?: ToolView;
  /** subagent: how many steps it took and on which model (shown on its row) */
  sub?: SubagentProgress;
  /** Settings changed from chat (manage_provider / change_setting): what the app applies or loads again */
  config?: ConfigEffect;
  /** Secrets the tool saved (an API key typed in chat): masked in the chat from now on. Server-side only. */
  secrets?: string[];
}

/** A setting kept in the app (browser), changed from chat */
export type ClientSettingChange =
  | { key: "model"; providerId: string; model: string }
  | { key: "language"; value: UiLang | "auto" }
  | { key: "theme"; value: "light" | "dark" }
  | { key: "accessMode"; value: AccessMode }
  /** Open result files in the right panel automatically */
  | { key: "autoOpen"; value: boolean }
  /** Notifications when a reply is done / Raffia waits */
  | { key: "notify"; value: boolean };

export interface ConfigEffect {
  /** Lists the app loads again */
  refresh?: ("providers" | "settings" | "config")[];
  /** App-side settings to apply */
  client?: ClientSettingChange[];
}

/** A secret masked in the chat: the text `find` becomes `hint` */
export interface MaskedSecret {
  find: string;
  hint: string;
}

/** Live picture of the page the browser tool works on ("Tonton langsung") */
export interface ToolView {
  /** base64 JPEG */
  data: string;
  mimeType: string;
  /** e.g. "di chatgpt.com · klik “Kirim”" */
  caption: string;
  url: string;
}

/** "Selalu izinkan di <site>" offered on an approval (browser plugin) */
export interface ConfirmRemember {
  site: string;
  /** Called when the user picks it */
  onRemember: () => void;
}

export interface Attachment {
  name: string;
  content: string;
  /** #21: text file (default), attached image, or short video whose frames were extracted */
  kind?: "text" | "image" | "video";
  /** #21: base64 keyframes extracted from a short video/screen recording or attached image */
  images?: ToolImage[];
  /** #21: video duration in seconds */
  durationSec?: number;
}

// ---------- Checkpoints (undo file changes of a turn) ----------
/** A chat turn whose edit tools changed files (GET /api/conversations/:id/checkpoints). */
export interface CheckpointTurn {
  /** Row id of the turn's user message */
  turnId: number;
  /** 0-based index of the turn among the user messages (same numbering as fork) */
  turnIndex: number;
  /** Files changed by the edit tools in this turn */
  files: number;
}

export type RestoreAction = "restore" | "recreate" | "delete" | "move-back" | "skip";

export interface RestoreFile {
  /** Path as shown (relative to the workspace when inside it) */
  path: string;
  /** move-back: where the file/folder is now */
  from?: string;
  action: RestoreAction;
  /** The file was changed after Raffia's last edit (by you, the shell, or another program) */
  conflict: boolean;
  /** Why it cannot be restored (action = skip) */
  reason?: string;
}

/** What "Restore" will do to the files changed from a turn onwards. */
export interface RestorePreview {
  turnId: number;
  files: RestoreFile[];
  /** Shell commands run from this turn onwards (their changes are not undone) */
  shell: number;
}

export interface RestoreResult {
  restored: number;
  failed: { path: string; error: string }[];
  /** The chat was cut back to before this turn */
  truncated: boolean;
  /** The user message of the removed turn (to put back into the composer) */
  prompt?: string;
}

/** GET /api/conversations/:id/restore-undo: can the last "Restore" be undone, and what would it do. */
export interface RestoreUndoInfo {
  available: boolean;
  /** What undoing does to each file (same format as the restore preview) */
  files: RestoreFile[];
  /** The chat messages the restore removed come back too */
  chat: boolean;
  /** The removed turn's message (the app clears it from the composer when the chat comes back) */
  prompt?: string;
  createdAt?: number;
  /** It was a message edit: undoing also removes the edited message and its reply */
  edited?: boolean;
}

export interface UndoRestoreResult {
  restored: number;
  failed: { path: string; error: string }[];
  chatRestored: boolean;
  prompt?: string;
}

// ---------- Questions from the agent (ask_user tool → choice cards) ----------
export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  /** "q1", "q2", … */
  id: string;
  question: string;
  options: AskOption[];
  /** Several options may be picked */
  multiple?: boolean;
  /** A "write your own" answer is offered (default true) */
  allowCustom?: boolean;
}

export interface AskAnswer {
  id: string;
  /** Labels of the picked options */
  selected: string[];
  /** The user's own answer (when allowed) */
  custom?: string;
}

/** POST /api/ask/:id */
export interface AskResponse {
  answers?: AskAnswer[];
  /** The user chose "Skip": the agent decides on its own */
  skipped?: boolean;
}

/** POST /api/conversations/:id/compact ("Summarize now") */
export interface CompactResponse {
  compacted: boolean;
  fromTurnId?: number;
  summaryChars?: number;
  /** Messages the model no longer sees word for word */
  count?: number;
  /** Left out without a summary (mode "drop") */
  droppedAll?: boolean;
  /** Only part of the older messages could be summarized: why the rest failed */
  error?: string;
  /** The session's token totals including the summary call */
  usage?: ConversationUsage;
}

/** POST /api/conversations/:id/btw ("/btw": a side question, answered without tools and not saved) */
export interface BtwRequest {
  question: string;
  model?: string;
  providerId?: string;
}

/** SSE events streamed from POST /api/conversations/:id/btw */
export type BtwEvent =
  /** The answer so far (the whole text, not a piece) */
  | { type: "text"; text: string }
  /** The session's token totals including this call */
  | { type: "usage"; total: ConversationUsage }
  | { type: "done" }
  | { type: "error"; message: string };

// SSE events streamed from POST /api/chat
export type ChatEvent =
  /** /goal: the state after a turn (checking = the checker is reading it now); prompt = send it for the next round */
  | { type: "goal"; goal: GoalState; checking?: boolean; prompt?: string; note?: string }
  | { type: "conversation"; conversation: Conversation }
  /** The user message was saved: its id identifies this turn (restore points) */
  | { type: "turn"; turnId: number }
  /** A message edit cut the chat back (and restored `restored` files when asked to; `failed` could not be) */
  | { type: "edit"; restored: number; failed: { path: string; error: string }[] }
  | { type: "message_start" }
  | { type: "token"; text: string }
  | { type: "tool_call"; name: string; args: Record<string, unknown>; callId?: string }
  | { type: "tool_result"; name: string; output: string; callId?: string; images?: number; diffs?: FileDiff[]; outcome?: ToolOutcome; sub?: SubagentProgress; config?: ConfigEffect; masked?: MaskedSecret[] }
  | {
      type: "confirm_request";
      id: string;
      tool: string;
      action: string;
      args: Record<string, unknown>;
      /** Human-readable approval prompt (e.g. from a DSH plugin's `ask` decision) */
      reason?: string;
      /** File changes waiting for this approval (edit tools) */
      diffs?: FileDiff[];
      /** The site "Selalu izinkan di …" would trust (answer with remember: true) */
      remember?: string;
      /** A plain yes/no question ("Pasang VLC? Ya / Tidak") instead of Deny · Allow · Approve all */
      yesNo?: boolean;
    }
  /** The browser tool's live picture of the page (right panel → Browser) */
  | ({ type: "browser_view"; tool: string } & ToolView)
  /** Approved without asking: the user chose "Approve all" earlier in this reply */
  | { type: "confirm_auto"; tool: string; action: string }
  /** An approval card was not answered in time (60 s): the app hides it, the tool already got "no" */
  | { type: "confirm_expired"; id: string }
  /** Older messages are being summarized (near the context limit) / were summarized */
  | {
      type: "compact";
      /** ask: near the limit with "Tanya dulu" on: nothing done yet, the app offers "Ringkas sekarang" */
      status: "start" | "progress" | "done" | "skipped" | "failed" | "ask";
      /** done: stored id of the first user message still sent word for word */
      fromTurnId?: number;
      summaryChars?: number;
      /** progress: pieces summarized so far / in total */
      done?: number;
      total?: number;
      /** done: older messages left out because summarizing them failed */
      dropped?: number;
      /** done: messages the model no longer sees word for word (still stored and searchable) */
      count?: number;
      /** done: the older messages were left out on purpose (mode "drop"), not summarized */
      droppedAll?: boolean;
      /** failed, or done with `dropped` / only partly: why summarizing failed */
      message?: string;
    }
  /** The agent asks the user (ask_user): answered with POST /api/ask/:id */
  | { type: "ask_request"; id: string; questions: AskQuestion[] }
  /** The tool-step limit was reached: the reply stops here and the UI offers "Continue" */
  | { type: "limit"; steps: number; /** the model said the request is finished anyway */ done?: boolean }
  | { type: "message_end" }
  /** One model call finished: its token use (the row under the chat box adds it up) */
  | ({
      type: "usage";
      /** the session's totals after this call (set by the server) */
      total?: ConversationUsage;
      /** A subagent's call on its own model (absent = the chat's model) */
      model?: string;
      providerId?: string;
    } & CallUsage)
  /** A subagent (subagent tool, `callId`) took a step */
  | ({ type: "subagent_progress"; callId: string } & SubagentProgress)
  /** Files this reply changed that another chat changed shortly before (or is changing now) */
  | { type: "shared_files"; files: SharedFileWarning[] }
  /** After the reply: files the turn created or changed (workspace-relative, newest first); the panel may open one */
  | { type: "files"; files: string[]; changes?: FileChange[] }
  /** After the reply: how long the agent worked on it (ms, waiting for the user's answers not counted) */
  | { type: "worked"; ms: number }
  /** One model call thought before it answered (reasoning models): for how long, in ms */
  | { type: "thought"; ms: number }
  /** Carrying out an approved plan: the tasks with what's done so far (sent at the start and after each tick) */
  | ({ type: "plan_progress" } & PlanProgress)
  /** A steering message ("Arahkan sekarang") was read by the agent: it shows as the user's message from here on */
  | { type: "steered"; text: string }
  /** The model rejected the chosen thinking level: the reply was asked again without it */
  /** pc_stopped: Kendali PC was stopped with the shortcut (Ctrl+Alt+Shift+Backspace) or POST /api/pc/stop */
  | { type: "notice"; code: "thinking_unsupported" | "pc_stopped" }
  /** A key hit its limit or was refused: the same model goes on with the provider's next key */
  | { type: "notice"; code: "key_switched"; label: string }
  /** Project instruction files of the workspace (AGENTS.md, CLAUDE.md, …) followed in this reply */
  | { type: "instructions"; files: string[] }
  /** Build/test check summary for a file-changing reply (#29 / #6) */
  | { type: "checks"; checks: TurnChecks }
  /** Model & older reply versions for this reply (#30 / #31) */
  | { type: "reply_meta"; replyModel: string; altReplies?: AltReply[] }
  | { type: "error"; message: string };

/** Search over all sessions (sidebar search): one message that has the words */
export interface ChatSearchHit {
  conversationId: string;
  title: string;
  folderId: string | null;
  messageId: number;
  role: "user" | "assistant";
  /** A short piece of the message around the first match */
  snippet: string;
  createdAt: number;
}

export interface ChatSearchResponse {
  hits: ChatSearchHit[];
}

// Accent theme identifiers (Primal pink default, Abyssal red, Chaos blue)
export type AccentTheme = "abyssal" | "primal" | "chaos";

export interface HealthStatus {
  ok: boolean;
  authRequired: boolean;
  version: string;
  /** Process id of the agent */
  pid?: number;
}

// ---------- Phone access / Tailscale (GET /api/network) ----------
/** One address a phone can use to reach this server. */
export interface NetworkAddress {
  /** tailscale = Tailscale IP (works anywhere), tailscale-dns = MagicDNS name, lan = same Wi-Fi/LAN */
  kind: "tailscale" | "tailscale-dns" | "lan";
  host: string;
  /** http://host:port (no trailing slash) */
  url: string;
  /** Network adapter name (e.g. "Wi-Fi", "tailscale0"); absent for the MagicDNS name */
  iface?: string;
}

export interface TailscaleInfo {
  /** The Tailscale app / CLI / network adapter exists on this PC */
  installed: boolean;
  /** Logged in and connected (has a 100.x address) */
  running: boolean;
  /** Raw backend state from `tailscale status` (Running, Stopped, NeedsLogin, …) when the CLI answered */
  state?: string;
  /** Tailscale IPv4 of this PC (100.64.0.0/10) */
  ip?: string;
  /** MagicDNS name, e.g. my-pc.tail1234.ts.net */
  dnsName?: string;
}

export interface NetworkInfo {
  port: number;
  /** Interface the server listens on (0.0.0.0 = every network, 127.0.0.1 = this PC only) */
  bind: string;
  /** Other devices can connect (bound beyond loopback) */
  reachable: boolean;
  authRequired: boolean;
  /** Best first: Tailscale IP, MagicDNS name, then Wi-Fi/LAN */
  addresses: NetworkAddress[];
  tailscale: TailscaleInfo;
}

// Safe runtime configuration exposed by GET /api/config (never contains secrets)
export interface PublicConfig {
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
  cdpTarget: string;
  workspaceName: string;
  authRequired: boolean;
  // host name of the machine running the agent (shown in the composer chips)
  hostName: string;
  // approximate context window of the configured model, used for the usage ring
  contextWindow: number;
  // false when the server runs with RAFFIA_DISABLE_PLUGINS
  pluginsEnabled?: boolean;
  // false when the server runs with RAFFIA_DISABLE_MCP
  mcpEnabled?: boolean;
  /** Tokens the enabled MCP tools add to every request (shown in the context ring) */
  mcpTokens?: number;
  /** Tokens the system prompt and the built-in tools add to every request (shown in the context ring) */
  baseTokens?: number;
  // "groq" when a Groq API key is set (mic records audio → POST /api/transcribe), else "browser" (Web Speech API)
  voice?: "groq" | "browser";
  /** Settings → Agent loop → "Cek tes" is on: replies that changed files get a "Cek sekarang" button */
  testCheck?: boolean;
  /** Separate model configured for Mode Rencana (#31); absent / "" = follow the chat's model */
  planModel?: string;
}

// ---------- "Cek sekarang": the project's tests after the agent changed files ----------

/** Where the test command comes from: typed in the workspace menu, or guessed from the project files */
export type CheckSource = "custom" | "guess";

/** GET /api/check-command?folderId= (folderId absent = the Default workspace) */
export interface CheckCommandInfo {
  /** Command typed for this workspace ("" = none: the guess is used) */
  custom: string;
  /** What Raffia would run without one (npm test, pytest, cargo test, go test, …); null = nothing recognised */
  guessed: string | null;
}

/** POST /api/conversations/:id/check */
export type CheckResult =
  | { status: "none" }
  | {
      status: "done";
      command: string;
      source: CheckSource;
      ok: boolean;
      /** null when it was stopped (time limit) or could not start */
      exitCode: number | null;
      durationMs: number;
      /** stdout + stderr, ANSI colours removed; long output keeps its beginning and end */
      output: string;
      timedOut?: boolean;
    };

// Workspace file browser (right panel)
/** A file or folder offered by the @ picker in the chat box (folders end with "/") */
export interface WorkspaceMatch {
  path: string;
  type: "dir" | "file";
}

export interface WorkspaceEntry {
  name: string;
  // path relative to the workspace root, using forward slashes
  path: string;
  type: "dir" | "file";
  size?: number;
}

export interface ChangedFile {
  path: string;
  // git porcelain status code, e.g. "M", "A", "D", "??"
  status: string;
}

/** GET /api/workspace/preview: base URL of the live website preview (`<base><path>`) */
export interface WorkspacePreview {
  base: string;
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  truncated: boolean;
  binary: boolean;
  /** SHA-256 hex of the file on disk (present when !truncated && !binary) for conflict checks (#23) */
  hash?: string;
  mtimeMs?: number;
  /** An active AI turn is currently running in this workspace or touched this file (#23) */
  aiEditing?: boolean;
}

export interface WorkspaceWriteRequest {
  path: string;
  content: string;
  /** Optimistic concurrency token from WorkspaceFileContent.hash (#23) */
  expectedHash?: string;
  /** Save even when expectedHash no longer matches the file on disk */
  force?: boolean;
  conversationId?: string;
}

export interface WorkspaceWriteResult {
  ok: boolean;
  path?: string;
  hash?: string;
  mtimeMs?: number;
  /** "changed": file on disk changed since expectedHash; "ai_busy": an AI turn is actively editing it */
  code?: "changed" | "ai_busy";
  error?: string;
}

// Request body for POST /api/chat
export interface ChatRequest {
  message: string;
  model?: string;
  // Provider id from Settings → Models; empty/undefined = .env provider ("env")
  providerId?: string;
  conversationId?: string;
  folderId?: string | null;
  /** Workspace access mode; default workspace-write */
  accessMode?: AccessMode;
  /** #9: SSH target profile id for this conversation */
  sshTargetId?: string | null;
  /** @deprecated pre-1.x clients: true → workspace-write, false → read-only */
  trusted?: boolean;
  attachments?: Attachment[];
  /**
   * Absolute project folder to work in (code editors over ACP). Saved on the conversation, so later turns
   * (also from the app) keep using it. Absent = the conversation's folder, else the app's work folder.
   */
  workspaceDir?: string;
  /** Plan mode: only research (read/search/web/ask) and propose a plan; nothing is changed */
  plan?: boolean;
  /** Carry out an approved plan: its tasks (ticked off one by one while the agent works) */
  planTasks?: string[];
  /** Design mode (Kanvas): the agent designs in desain/<project>/ only; ignored together with plan/planTasks */
  design?: DesignOptions;
  /** Kanvas Jadikan website / Jadikan aplikasi: what was made / chosen, sent to the model as a note for this turn */
  kanvasBuild?: KanvasBuild;
  /** How hard a reasoning model thinks; absent/"auto" = the provider's default (nothing is sent) */
  thinking?: ThinkingLevel;
  /**
   * Edit a sent message: the chat is cut back to before turn `turnId` (its stored user message id) and this
   * message is sent in its place. `restoreFiles` also undoes the file changes made since then. The old part
   * can be brought back with "Undo" (restore-undo) until the next message.
   */
  edit?: { turnId: number; restoreFiles?: boolean };
  /**
   * Re-run turn `turnId` with `model` / `providerId` without changing the chat's active model (#30);
   * the previous reply version is kept in `altReplies`.
   */
  retryTurn?: { turnId: number };
  /** Dedicated read-only review pass over uncommitted git changes (#7: /periksa · /review) */
  codeReview?: boolean;
  /** /goal: this message starts a goal (the session keeps going until the checker agrees it is reached) */
  goal?: GoalStart;
}

// ---------- Settings → Models (LLM providers) ----------

/** Built-in preset ids for "Add provider"; "custom" for "Add a custom provider"; "env" = .env. */
export type ProviderKind = "env" | "custom" | string;

export type ProviderStatus = "ok" | "error" | "unknown";

/** Provider as returned to the client — the API key is NEVER included. */
export interface ProviderInfo {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  hasApiKey: boolean;
  /** Masked hint such as "sk-…a1b2" */
  apiKeyHint: string;
  /** Name of the main key ("" = Key 1) */
  apiKeyLabel?: string;
  /** Extra API keys for the same models (masked); used when a key is limited or refused, or in turns */
  extraKeys?: ProviderKeyInfo[];
  /** "order": the next key only when one is limited/refused · "round": the keys take turns */
  keyMode?: ProviderKeyMode;
  models: string[];
  /** Subset of `models` detected as not supporting tool / function calling (#25) */
  noTools?: string[];
  enabled: boolean;
  /** "env" provider is configured in .env and cannot be edited/deleted from the UI */
  readOnly: boolean;
  status: ProviderStatus;
  statusMessage?: string;
  checkedAt?: number;
}

export type ProviderKeyMode = "order" | "round";
/** At most this many keys per provider (the main key included) */
export const MAX_PROVIDER_KEYS = 20;

export interface ProviderKeyInfo {
  id: string;
  label: string;
  /** Masked, e.g. "sk-…a1b2" */
  hint: string;
}

/** One extra key in a save: with `id` and no `key` = keep that saved key (label may change) */
export interface ProviderKeyInput {
  id?: string;
  label?: string;
  key?: string;
}

export interface ProviderInput {
  name?: string;
  kind?: ProviderKind;
  baseUrl?: string;
  /** undefined = keep existing key, "" = clear key */
  apiKey?: string;
  apiKeyLabel?: string;
  /** The full list of extra keys (replaces the saved list); undefined = keep */
  extraKeys?: ProviderKeyInput[];
  keyMode?: ProviderKeyMode;
  models?: string[];
  enabled?: boolean;
}

export interface ProviderTestRequest {
  /** Test a saved provider (uses its stored key unless apiKey is given) */
  providerId?: string;
  baseUrl?: string;
  apiKey?: string;
  /** Test one saved extra key of the provider */
  keyId?: string;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs?: number;
  models: string[];
  noTools?: string[];
  error?: string;
}

// ---------- Settings → Plugins (DeepSeek Harness / DSH plugins) ----------

export type PluginState =
  | "active" // apply() ran; tools registered
  | "pending" // waiting for DSH services Raffia does not provide
  | "failed" // import/apply threw
  | "disabled"
  | "invalid"; // not a DSH bundle (no dsh.bundle.patch)

export interface PluginToolInfo {
  name: string;
  description: string;
  /** true when a built-in or another plugin already owns this name (tool skipped) */
  conflict?: boolean;
}

/** Where a plugin was installed from. */
/** "builtin" = pre-built plugin shipped with Raffia (cannot be uninstalled). */
export type PluginSource = "npm" | "github" | "local" | "builtin";

export interface InstalledPlugin {
  name: string;
  source: PluginSource;
  /** What the user typed: npm spec, GitHub repo spec, or absolute local path */
  sourceSpec: string;
  /** GitHub: short commit SHA currently checked out */
  sourceRef?: string;
  version: string;
  description: string;
  homepage?: string;
  enabled: boolean;
  state: PluginState;
  error?: string;
  /** DSH services this plugin injects that Raffia does not provide */
  missingServices: string[];
  tools: PluginToolInfo[];
  config: Record<string, unknown>;
  installedAt: number;
}

export interface PluginSearchItem {
  source: Exclude<PluginSource, "local" | "builtin">;
  /** What to POST to /api/plugins to install this item */
  installSpec: string;
  name: string;
  version: string;
  description: string;
  keywords: string[];
  date?: string;
  publisher?: string;
  weeklyDownloads?: number;
  stars?: number;
  /** npm page or GitHub repo page */
  npmUrl: string;
  repositoryUrl?: string;
  homepage?: string;
  installed: boolean;
}

export interface PluginSearchResult {
  total: number;
  items: PluginSearchItem[];
  /** e.g. GitHub's unauthenticated search rate limit */
  notice?: string;
}

export interface PluginInstallRequest {
  /**
   * npm: `dsh-hello-tool`, `@scope/name@1.2.0`
   * GitHub: `owner/repo`, `github:owner/repo#tag`, `https://github.com/owner/repo/tree/main/packages/x`
   * Local: `/abs/path/to/plugin`, `~/dev/my-plugin`, `file:/abs/path`
   */
  spec: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  /** false for local servers (Ollama, LM Studio) */
  keyRequired: boolean;
  /** Where the user gets an API key */
  keyUrl?: string;
  /** Short hint shown in the preset list */
  hint: string;
}

/** OpenAI-compatible endpoints offered by "Add provider". */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyRequired: true, keyUrl: "https://openrouter.ai/keys", hint: "Ratusan model, satu API key" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", keyRequired: true, keyUrl: "https://platform.openai.com/api-keys", hint: "GPT-4o, GPT-4.1, o-series" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", keyRequired: true, keyUrl: "https://platform.deepseek.com/api_keys", hint: "deepseek-chat, deepseek-reasoner" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", keyRequired: true, keyUrl: "https://console.anthropic.com/settings/keys", hint: "Claude via endpoint OpenAI-compatible" },
  { id: "gemini", name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyRequired: true, keyUrl: "https://aistudio.google.com/apikey", hint: "Gemini via endpoint OpenAI-compatible" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyRequired: true, keyUrl: "https://console.groq.com/keys", hint: "Inference sangat cepat" },
  { id: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", keyRequired: true, keyUrl: "https://console.mistral.ai/api-keys", hint: "Mistral, Codestral" },
  { id: "xai", name: "xAI", baseUrl: "https://api.x.ai/v1", keyRequired: true, keyUrl: "https://console.x.ai", hint: "Grok" },
  { id: "together", name: "Together AI", baseUrl: "https://api.together.xyz/v1", keyRequired: true, keyUrl: "https://api.together.ai/settings/api-keys", hint: "Model open-source populer" },
  { id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", keyRequired: false, hint: "Model lokal di mesin agent" },
  { id: "lmstudio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", keyRequired: false, hint: "Server lokal LM Studio" },
];

// ---------- Settings → Skills (Agent Skills, SKILL.md format — agentskills.io) ----------

/**
 * Where a skill came from.
 * builtin = shipped with Raffia · user = written in Raffia · github = fetched from a repo · local = copied from a folder
 */
export type SkillSource = "builtin" | "user" | "github" | "local";

export interface SkillFileInfo {
  /** Path relative to the skill folder, "/" separated */
  path: string;
  /** Bytes (unknown for files not downloaded yet in a preview) */
  size?: number;
  /** Executable helper (scripts/…, *.py, *.sh, *.js, …) — only ever run through the shell tool */
  script?: boolean;
}

export interface InstalledSkill {
  /** Unique id `<namespace>/<name>`, e.g. `anthropics/frontend-design` */
  id: string;
  name: string;
  namespace: string;
  description: string;
  source: SkillSource;
  /** GitHub: owner/repo/path[#ref] · local: absolute folder path */
  sourceSpec?: string;
  /** GitHub: short commit SHA */
  sourceRef?: string;
  enabled: boolean;
  /** Tool names from the `requires` frontmatter that are not available right now */
  missingTools: string[];
  /** Agent sees it in its skill index (enabled and nothing missing) */
  active: boolean;
  license?: string;
  files: SkillFileInfo[];
  installedAt: number;
  updatedAt: number;
}

export interface SkillDetail extends InstalledSkill {
  /** Full SKILL.md (frontmatter + body) */
  content: string;
  /** Absolute folder on the agent machine */
  dir: string;
}

/** One SKILL.md found in a source, before installing. */
export interface SkillCandidate {
  /** Folder inside the source, relative ("" = the source root itself) */
  path: string;
  name: string;
  description: string;
  /** Id it would get when installed */
  id: string;
  installed: boolean;
  files: SkillFileInfo[];
  /** SKILL.md text (truncated for very large files) */
  content?: string;
  license?: string;
  warnings: string[];
}

export interface SkillPreview {
  /** Canonical spec, e.g. `anthropics/skills/skills/pdf` */
  spec: string;
  source: Exclude<SkillSource, "builtin" | "user">;
  sourceRef?: string;
  candidates: SkillCandidate[];
  /** No SKILL.md found: GitHub skill links listed in the README (awesome lists, catalogs) */
  catalog?: { title: string; url: string; description: string }[];
}

export interface SkillInstallRequest {
  /** GitHub URL / owner/repo[/path][#ref] / local folder */
  spec: string;
  /** Candidate paths to install (default: all found, max 30) */
  paths?: string[];
}

export interface SkillInstallResult {
  installed: InstalledSkill[];
  /** Candidates that were not installed, with the reason */
  skipped: { path: string; reason: string }[];
}

export interface SkillCreateRequest {
  name: string;
  description: string;
  /** Markdown instructions (without frontmatter) */
  body: string;
}

// ---------- Settings → Plugins → built-in plugin settings ----------

export type WebSearchProvider = "duckduckgo" | "parallel" | "keenable" | "brave" | "tavily" | "exa" | "searxng";

export interface WebSettings {
  /** Preferred search provider */
  searchProvider: WebSearchProvider;
  /** Try the other configured providers when the preferred one fails */
  fallback: boolean;
  maxResults: number;
  /** Region / language, DuckDuckGo style (e.g. "id-id", "us-en", "wt-wt" = no region) */
  region: string;
  safeSearch: "off" | "moderate" | "strict";
  /** Hosts (and subdomains) removed from results and refused by web_fetch */
  blockedDomains: string[];
  /** Base URL of a SearXNG instance with format=json enabled */
  searxngUrl: string;
  fetchTimeoutMs: number;
  fetchMaxChars: number;
  /** web_fetch: when the direct request fails (blocked, JS-only page, PDF), read the page through Parallel's free MCP */
  fetchFallback: boolean;
}

export interface WebSettingsPublic extends WebSettings {
  hasBraveKey: boolean;
  braveKeyHint: string;
  hasTavilyKey: boolean;
  tavilyKeyHint: string;
  /** Parallel works without a key (free MCP); a key switches to the paid Search API */
  hasParallelKey: boolean;
  parallelKeyHint: string;
  /** Keenable works without a key (public pool, limited per IP); a key gives 100,000 free requests a month */
  hasKeenableKey: boolean;
  keenableKeyHint: string;
  hasExaKey: boolean;
  exaKeyHint: string;
}

export interface WebSettingsPatch extends Partial<WebSettings> {
  /** New key; null or "" clears it; omitted keeps the stored one */
  braveApiKey?: string | null;
  tavilyApiKey?: string | null;
  parallelApiKey?: string | null;
  keenableApiKey?: string | null;
  exaApiKey?: string | null;
}

export interface ShellSettings {
  timeoutMs: number;
  /** Max characters returned to the model (head + tail are kept) */
  maxOutputChars: number;
  /** Extra blocked patterns (regex, or plain text when not a valid regex) on top of the built-in list */
  blockedPatterns: string[];
  /** Ask for approval before every command, whatever the access mode */
  confirmEach: boolean;
  /** Ask for approval (with a diff preview) before the edit tools change a file, whatever the access mode */
  confirmEdits: boolean;
  /** Which shell runs commands; "auto" picks the best one found on the server machine */
  shell: ShellChoice;
  /** Executable for shell = "custom" */
  shellPath: string;
}

/**
 * Shell templates for Settings → Shell.
 * auto: Windows → PowerShell 7 (pwsh) → Windows PowerShell → cmd; macOS/Linux → $SHELL (bash/zsh) → bash → sh.
 * system: Node's default (cmd.exe on Windows, /bin/sh elsewhere).
 */
export type ShellChoice =
  | "auto"
  | "system"
  | "pwsh"
  | "powershell"
  | "cmd"
  | "git-bash"
  | "bash"
  | "zsh"
  | "sh"
  | "custom";

export const SHELL_CHOICES: ShellChoice[] = ["auto", "system", "pwsh", "powershell", "cmd", "git-bash", "bash", "zsh", "sh", "custom"];

/** Syntax family of a shell — used by the access-mode policy and the system prompt */
export type ShellDialect = "posix" | "powershell" | "cmd";

export interface ShellOptionInfo {
  id: ShellChoice;
  label: string;
  hint: string;
  dialect: ShellDialect | null;
  /** Resolved executable on the server machine (null = not found / not applicable) */
  path: string | null;
  available: boolean;
}

export interface ShellsInfo {
  platform: string;
  options: ShellOptionInfo[];
  /** What "auto" currently resolves to */
  auto: { id: ShellChoice; label: string; path: string; dialect: ShellDialect };
  /** What the saved setting resolves to right now */
  active: { id: ShellChoice; label: string; path: string; dialect: ShellDialect; fallback?: string };
}

export interface ShellTestResult {
  ok: boolean;
  label: string;
  path: string;
  output: string;
  ms: number;
}

export type VisionMode = "auto" | "always" | "never";

export interface AgentLoopSettings {
  /** Max model ↔ tool rounds per answer */
  maxSteps: number;
  /** What happens when maxSteps is reached */
  onLimit: "summarize" | "stop";
  /** Run concurrency-safe (read-only) tool calls of one turn at the same time */
  parallelTools: boolean;
  maxParallel: number;
  /** Per tool call; 0 = no limit beyond the tool's own */
  toolTimeoutMs: number;
  /** null = provider default */
  temperature: number | null;
  maxTokens: number | null;
  /** Send tool images (browser screenshots) to the model */
  vision: VisionMode;
  /** Extra model ids/patterns treated as vision-capable in "auto" mode */
  visionModels: string[];
  /** Keep at most this many recent tool images in the request */
  maxImages: number;
  /** Summarize older messages automatically when the chat nears the context limit */
  autoCompact: boolean;
  /** Context use (% of the window) that triggers the summary / trimming of old tool output */
  compactAt: number;
  /** Summarizing failed: leave the rest of the older messages out of the model's memory (with a marker).
   *  Kept in step with compactMode ("summarize_drop" = true). */
  compactDropOnFail: boolean;
  /** "Percakapan panjang": summarize the older messages, leave them out (free, no model call), or summarize and
   *  leave out what could not be summarized */
  compactMode: CompactMode;
  /** Newest turns that always stay word for word; 0 = automatic (about 30% of the window) */
  compactKeepTurns: number;
  /** Ask before the older messages are summarized / left out (a card with "Ringkas sekarang") instead of doing it */
  compactAsk: boolean;
  /** Provider + model that writes the summaries; "" = the chat's own model (a cheaper one saves cost) */
  compactProviderId: string;
  compactModel: string;
  /** Context window in tokens for every model; null = automatic per model (provider list, known models, errors) */
  contextWindow: number | null;
  /** /goal: rounds (a reply + the checker) before it stops and offers "Lanjutkan" */
  goalMaxRounds: number;
  /** /goal: tokens one goal may use in total before it stops (null = no limit) */
  goalMaxTokens: number | null;
  /** "Cek sekarang" under a reply that changed files: runs the project's tests; a failure goes back to the agent */
  testCheck: boolean;
  /** Shell command run automatically in the workspace after an AI reply changes files (#6; "" = off) */
  afterEditCommand: string;
  /** Run the workspace's test command automatically after an AI reply changes files (#6) */
  afterEditTest: boolean;
  /** Provider + model used in Mode Rencana (#31; "" = follow the chat's model) */
  planProviderId: string;
  planModel: string;
  /** "Izinkan subagen": the agent may hand tasks to subagents (off = no subagent tool, running ones stop) */
  subagents: boolean;
  /** Subagents may change files / run commands (following the chat's access mode); off = read-only */
  subagentEdits: boolean;
  /** Provider + model of the subagents; "" = the chat's own model */
  subagentProviderId: string;
  subagentModel: string;
  /** Max tool steps of one subagent */
  subagentMaxSteps: number;
}

export const COMPACT_MODES = ["summarize", "drop", "summarize_drop"] as const;
export type CompactMode = (typeof COMPACT_MODES)[number];

/** Where a model's context window comes from (Settings, .env, the provider/an error, the built-in list, fallback) */
export interface ContextWindowInfo {
  tokens: number;
  source: "settings" | "env" | "provider" | "known" | "default";
}

// ---------- voice input (speech → text in the composer) ----------

export const VOICE_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"] as const;
export type VoiceModel = (typeof VOICE_MODELS)[number];

export interface VoiceSettings {
  /** Groq Whisper model used when a Groq API key is set */
  model: VoiceModel;
  /** ISO-639-1 language hint ("id", "en", …); "" = auto-detect */
  language: string;
  /** Custom vocabulary (names, projects, jargon) sent to Whisper as a prompt so they are spelled right */
  vocabulary: string[];
}

export interface VoiceSettingsPublic extends VoiceSettings {
  hasGroqKey: boolean;
  groqKeyHint: string;
}

export interface VoiceSettingsPatch extends Partial<VoiceSettings> {
  /** New key; null or "" clears it; omitted keeps the stored one */
  groqApiKey?: string | null;
}

export interface TranscribeResponse {
  text: string;
}

// ---------- Kendali PC (find, install and open apps; Windows first) ----------

export interface PcSettings {
  /** The agent may find, install and open apps (off by default) */
  enabled: boolean;
  /** Ask "Pasang …? Ya / Tidak" before every install, also in Full access (the other modes always ask) */
  askInstall: boolean;
  /** Tahap 3: the agent may also read and operate other apps' windows (click, type, shortcuts). Off by default. */
  control: boolean;
  /** Which control steps ask first: every step, or only risky ones (send, delete, pay, Enter, close…). Risky steps always ask. */
  askSteps: PcAskSteps;
  /** Apps the agent may never read or operate: process names or words in the window title (bank apps, password managers) */
  blockedApps: string[];
  /** Tahap 3b "Tonton langsung": a small picture of the window being operated in the right panel (never sent to the model). On by default. */
  liveView: boolean;
  /** Tahap 4 "Cadangan screenshot": models that see images may get a picture of the window (numbered boxes + grid) and click at x/y. On by default. */
  screenshots: boolean;
}

export type PcAskSteps = "every" | "risky";

/** GET /api/pc/status */
export interface PcStatus {
  /** Node's process.platform of the PC running Raffia */
  platform: string;
  /** Kendali PC works on this OS (Windows for now) */
  supported: boolean;
  /** winget (Windows Package Manager) answers */
  winget: boolean;
  wingetVersion?: string;
}

export interface BuiltinSettings {
  web: WebSettings;
  shell: ShellSettings;
  agent: AgentLoopSettings;
  voice: VoiceSettings;
  pc: PcSettings;
}

export interface BuiltinSettingsPublic {
  web: WebSettingsPublic;
  shell: ShellSettings;
  agent: AgentLoopSettings;
  voice: VoiceSettingsPublic;
  /** supported: Kendali PC works on the OS running Raffia (Windows for now) */
  pc: PcSettings & { supported: boolean };
  defaults: BuiltinSettings;
}

export interface BuiltinSettingsPatch {
  web?: WebSettingsPatch;
  shell?: Partial<ShellSettings>;
  agent?: Partial<AgentLoopSettings>;
  voice?: VoiceSettingsPatch;
  pc?: Partial<PcSettings>;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  query: string;
  provider: WebSearchProvider | null;
  results: WebSearchResult[];
  /** Providers tried in order, with the error when one failed */
  tried: { provider: WebSearchProvider; error?: string; ms: number }[];
  /** Providers moved to the back of the line because they failed recently */
  coolingDown?: WebSearchCooldown[];
}

export interface WebSearchCooldown {
  provider: WebSearchProvider;
  /** Epoch ms */
  until: number;
  reason: string;
}

/** Per-provider health, shown in Settings → Pencarian & ambil web. */
export interface WebSearchProviderStatus {
  provider: WebSearchProvider;
  /** Has the key / URL it needs (DuckDuckGo, Parallel and Keenable always do) */
  configured: boolean;
  cooldown: WebSearchCooldown | null;
  /**
   * Requests this calendar month (UTC), counted by Raffia. `keyed`: Parallel / Keenable searches that went through
   * the API key. `costUsd`: what the provider reported the searches cost (Exa `costDollars`).
   */
  usage: { month: string; ok: number; failed: number; keyed?: number; costUsd?: number };
  /** Quota left / total, when the provider reports it (Brave: response headers, Tavily: GET /usage, Keenable: `usage` in keyed responses) */
  remaining: number | null;
  limit: number | null;
  /** When the quota figure was last read (ms epoch) */
  quotaAt: number | null;
  lastError: string | null;
  /** Parallel / Keenable: the API key is paused (credit used up, limit, bad key) and the free keyless route is used meanwhile */
  keyPaused?: { until: number; reason: string } | null;
}

export interface WebSearchStatus {
  providers: WebSearchProviderStatus[];
}

// ---------- Memory (cross-chat) ----------

export interface MemoryItem {
  id: string;
  text: string;
  /** "chat" = saved by the agent, "user" = typed in Settings */
  source: "chat" | "user";
  createdAt: number;
  updatedAt: number;
}

export interface MemoryState {
  /** Memories are sent to the model and the memory tool is available */
  enabled: boolean;
  /** The agent may save durable facts on its own (off = only when the user asks "ingat …") */
  autoSave: boolean;
  items: MemoryItem[];
}

export interface MemoryConfigPatch {
  enabled?: boolean;
  autoSave?: boolean;
}

// ---------- Scheduled tasks ----------

export type ScheduleWhen =
  /** Every day (or only on `days`, 0 = Sunday … 6 = Saturday) at HH:MM local time */
  | { kind: "daily"; time: string; days: number[] }
  /** Every N minutes (min 15) */
  | { kind: "interval"; minutes: number }
  /** Once, at a local date-time "YYYY-MM-DDTHH:MM" */
  | { kind: "once"; at: string };

export const DAY_NAMES_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
export const DAY_NAMES_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** UI language. Indonesian is the source language; English is a full translation. */
export type UiLang = "id" | "en";
export const UI_LANGS: UiLang[] = ["id", "en"];

/** "id-ID,id;q=0.9" → "id"; "en-GB" → "en"; anything else → undefined. */
export function parseUiLang(raw: string | null | undefined): UiLang | undefined {
  for (const part of String(raw ?? "").split(",")) {
    const tag = part.split(";")[0].trim().toLowerCase();
    if (tag === "id" || tag.startsWith("id-") || tag === "in" || tag.startsWith("in-")) return "id";
    if (tag === "en" || tag.startsWith("en-")) return "en";
  }
  return undefined;
}

export function dayNames(lang: UiLang = "id"): string[] {
  return lang === "en" ? DAY_NAMES_EN : DAY_NAMES_ID;
}

/**
 * id: "tiap hari jam 07:00", "tiap Jumat jam 16:00", "tiap 2 jam", "sekali, 2026-12-03 09:00"
 * en: "every day at 07:00", "every Friday at 16:00", "every 2 hours", "once, 2026-12-03 09:00"
 */
export function describeWhen(w: ScheduleWhen, lang: UiLang = "id"): string {
  const en = lang === "en";
  if (w.kind === "interval") {
    if (w.minutes % 60 === 0) {
      const h = w.minutes / 60;
      return en ? (h === 1 ? "every hour" : `every ${h} hours`) : `tiap ${h} jam`;
    }
    return en ? `every ${w.minutes} minutes` : `tiap ${w.minutes} menit`;
  }
  if (w.kind === "once") return `${en ? "once" : "sekali"}, ${w.at.replace("T", " ")}`;
  const days = [...w.days].sort();
  const names = dayNames(lang);
  const which =
    days.length === 0 || days.length === 7
      ? en ? "every day" : "tiap hari"
      : days.join() === "1,2,3,4,5"
        ? en ? "every Monday–Friday" : "tiap Senin–Jumat"
        : `${en ? "every" : "tiap"} ${days.map((d) => names[d]).join(", ")}`;
  return en ? `${which} at ${w.time}` : `${which} jam ${w.time}`;
}

export interface ScheduledTask {
  id: string;
  name: string;
  /** Message sent to the agent on every run */
  prompt: string;
  when: ScheduleWhen;
  model: string;
  /** Settings → Models provider id ("" = .env) */
  providerId: string;
  accessMode: AccessMode;
  /** Workspace folder for the result chats (null = default) */
  folderId: string | null;
  enabled: boolean;
  createdAt: number;
  /** Epoch ms of the next run (null = finished / disabled) */
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: "ok" | "error" | "running" | null;
  lastError: string | null;
  /** Chat created by the last run */
  lastConversationId: string | null;
  runCount: number;
}

export interface ScheduledTaskInput {
  name: string;
  prompt: string;
  when: ScheduleWhen;
  model: string;
  providerId?: string;
  accessMode?: AccessMode;
  folderId?: string | null;
  enabled?: boolean;
}

// ---------- App updates ----------

export interface UpdateInfo {
  /** Installed desktop version; null when not running the desktop app (web / dev) */
  current: string | null;
  latest: string | null;
  available: boolean;
  /** Release page */
  url: string | null;
  /** Installer asset download link */
  downloadUrl: string | null;
  notes: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  error: string | null;
  /** A GitHub token is stored (needed while the repo is private) */
  hasToken: boolean;
  autoCheck: boolean;
  /** Desktop: download new versions in the background and offer "Restart now" (default on) */
  autoInstall: boolean;
  repo: string;
}

/**
 * In-app updates of the desktop app (Electron main process, electron-updater), exposed to the
 * desktop window as `window.raffiaDesktop.update`. Not available in a browser / the phone app.
 */
export type DesktopUpdateStage = "unsupported" | "off" | "idle" | "checking" | "latest" | "downloading" | "ready" | "error";
/** Why in-app updates are not available: dev build, a .deb install (needs root: update with the new .deb), other OS */
export type DesktopUpdateUnsupported = "dev" | "deb" | "platform";
export type DesktopUpdateError = "auth" | "not-found" | "network" | "other";

export interface DesktopUpdateState {
  stage: DesktopUpdateStage;
  unsupported?: DesktopUpdateUnsupported;
  /** Installed version */
  current: string;
  /** Version being downloaded / ready to install */
  version: string | null;
  /** Download progress 0–100 while downloading */
  percent: number | null;
  error: DesktopUpdateError | null;
  /** Technical detail of the error (English, from electron-updater) */
  errorDetail: string | null;
  checkedAt: number | null;
  /** "Restart now" was pressed while an agent was working: it installs once every agent is done */
  waiting?: boolean;
  /** The installer is starting (Raffia closes in a moment) */
  installing?: boolean;
}

/** What the agent is doing right now (desktop shell only: update/quit wait for it). */
export interface DesktopBusy {
  busy: boolean;
  /** Sessions with a turn in progress (chat, phone, code editor) */
  chats: number;
  /** "Check now" test runs in progress */
  checks: number;
  /** A scheduled task is running or waiting in line */
  schedules: number;
}

/** Start-up time and memory of the desktop app (Settings → General → Performance). */
export interface DesktopPerf {
  /** From launching Raffia until the window showed the app (ms); null while it is still starting */
  openMs: number | null;
  /** Part of that: until the agent server answered (ms) */
  serverMs: number | null;
  /** Memory of all Raffia processes together (MB) */
  memoryMb: number;
  /** Per part (MB): app = main process + tray, window = the UI, server = the agent, other = GPU and helpers */
  parts: { app: number; window: number; server: number; other: number };
}

// ---------- MCP (Model Context Protocol) servers ----------

/** http = Streamable HTTP (current spec), sse = legacy HTTP+SSE, stdio = a local command */
export type McpTransport = "http" | "sse" | "stdio";
export const MCP_TRANSPORTS: McpTransport[] = ["http", "sse", "stdio"];

/**
 * When a server's tools need the user's approval:
 * - mode: follow the chat's access mode (Full access runs everything; Read-only / Workspace ask before tools that can change something)
 * - always: always show the approval card
 * - never: never ask (trusted server)
 */
export type McpApproval = "mode" | "always" | "never";
export const MCP_APPROVALS: McpApproval[] = ["mode", "always", "never"];
/** Per-tool override of the server rule */
export type McpToolApproval = "default" | "ask" | "auto";
export const MCP_TOOL_APPROVALS: McpToolApproval[] = ["default", "ask", "auto"];

export type McpStatus = "disabled" | "idle" | "connecting" | "connected" | "needs_auth" | "error";

/** A header or environment variable. Secret values are never sent back to the browser (`value` = "", `set` = true). */
export interface McpKeyValue {
  name: string;
  value: string;
  secret?: boolean;
  /** Public view only: a secret value is stored */
  set?: boolean;
}

export interface McpToolInfo {
  /** Tool name on the MCP server */
  name: string;
  /** Name the model calls (mcp__<server>__<tool>) */
  callName: string;
  title?: string;
  description: string;
  enabled: boolean;
  approval: McpToolApproval;
  /** annotations.readOnlyHint */
  readOnly: boolean;
  /** annotations.destructiveHint */
  destructive: boolean;
  /** Rough size of the tool definition in the prompt (~4 chars per token) */
  tokens: number;
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: McpTransport;
  url: string;
  command: string;
  args: string[];
  cwd: string;
  headers: McpKeyValue[];
  env: McpKeyValue[];
  enabled: boolean;
  approval: McpApproval;
  /** Added from the built-in catalog (id) or the MCP Registry (server name) */
  catalogId?: string;
  registryName?: string;
  description?: string;
  homepage?: string;
  createdAt: number;
  status: McpStatus;
  error?: string;
  /** Last lines the local process printed (stdio), for troubleshooting */
  stderr?: string;
  serverName?: string;
  serverVersion?: string;
  /** Signed in with OAuth (tokens stored on the Raffia server) */
  oauth: boolean;
  tools: McpToolInfo[];
  /** Tokens of the enabled tools (what this server adds to every request) */
  tokens: number;
  connectedAt?: number;
}

export interface McpServerInput {
  name?: string;
  transport?: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  headers?: McpKeyValue[];
  env?: McpKeyValue[];
  enabled?: boolean;
  approval?: McpApproval;
  tools?: Record<string, { enabled?: boolean; approval?: McpToolApproval }>;
  catalogId?: string;
  registryName?: string;
  description?: string;
  homepage?: string;
}

/** A value the user fills in when adding a server from the catalog / registry. */
export interface McpTemplateField {
  key: string;
  /** header / env: sets that header or variable; arg: replaces {key} in the args (or url) */
  kind: "header" | "env" | "arg";
  /** Header or variable name */
  name: string;
  label: string;
  labelEn?: string;
  placeholder?: string;
  /** e.g. "Bearer {value}" (default "{value}") */
  template?: string;
  secret?: boolean;
  required?: boolean;
  /** Pre-filled value; "{workspace}" = the Raffia workspace folder */
  default?: string;
  helpUrl?: string;
}

/** How to create a server (built-in catalog item or MCP Registry entry). */
export interface McpTemplate {
  name: string;
  transport: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
  /** Fixed headers / env (no user input) */
  headers?: McpKeyValue[];
  env?: McpKeyValue[];
  fields?: McpTemplateField[];
  description?: string;
  homepage?: string;
  catalogId?: string;
  registryName?: string;
}

export type McpCatalogAuth = "oauth" | "token" | "optional" | "none";

export interface McpCatalogItem extends McpTemplate {
  id: string;
  category: "design" | "work" | "dev" | "docs" | "local";
  description: string;
  descriptionEn: string;
  auth: McpCatalogAuth;
  /** Short extra note (requirements) */
  note?: string;
  noteEn?: string;
  /** Brand colour for the letter badge */
  color: string;
  /** Already configured */
  added: boolean;
}

export interface McpRegistryItem {
  /** Registry server name, e.g. com.notion/mcp */
  id: string;
  title: string;
  description: string;
  version: string;
  websiteUrl?: string;
  repositoryUrl?: string;
  /** null = cannot be added automatically (see `reason`) */
  template: McpTemplate | null;
  reason?: string;
  /** e.g. needs Node.js (npx), Python (uvx) or Docker */
  runtime?: "node" | "python" | "docker";
  added: boolean;
}

export interface McpRegistryResult {
  items: McpRegistryItem[];
  nextCursor?: string;
  error?: string;
}

export interface McpState {
  /** false when the server runs with RAFFIA_DISABLE_MCP */
  enabled: boolean;
  servers: McpServerInfo[];
  /** Tokens all enabled tools add to every request */
  tokens: number;
}

export interface McpConnectResult {
  server: McpServerInfo;
  /** Open this page to sign in (OAuth) */
  authUrl?: string;
}

export interface McpImportResult {
  added: string[];
  skipped: { name: string; reason: string }[];
}

// ---------- Backup & restore (Settings → Data) ----------

/** What a backup holds (counts only, readable without the password). */
export interface BackupSummary {
  folders: number;
  conversations: number;
  messages: number;
  providers: number;
  plugins: number;
  mcpServers: number;
  memories: number;
  schedules: number;
  skills: number;
  /** UI preferences of the browser that made it (theme, accent, language, …) */
  uiPrefs: number;
}

/** auto = scheduled, manual = "Backup now" on this PC, pre-restore = safety copy made right before a restore */
export type BackupKind = "auto" | "manual" | "pre-restore";
export type BackupFrequency = "daily" | "weekly";
export const BACKUP_FREQUENCIES: BackupFrequency[] = ["daily", "weekly"];
/** Browser preferences that belong to one device: never put in a backup, never overwritten by a restore. */
export const DEVICE_ONLY_UI_KEYS: readonly string[] = ["raffia.serverUrl", "raffia.authToken", "raffia.voice.pttSend"];

/** A backup file in the local backup folder */
export interface BackupFileInfo {
  name: string;
  kind: BackupKind;
  size: number;
  createdAt: number;
}

export interface BackupConfig {
  /** Scheduled local backups */
  auto: boolean;
  frequency: BackupFrequency;
  /** Scheduled backups kept (older ones are deleted) */
  keep: number;
}

export interface BackupState {
  config: BackupConfig;
  /** Local folder (on the PC running Raffia) */
  dir: string;
  lastAutoAt: number | null;
  nextAutoAt: number | null;
  lastError: string | null;
  files: BackupFileInfo[];
}

/** Body of POST /api/backup (download) — the file comes back as application/octet-stream */
export interface BackupDownloadRequest {
  /** Include API keys, tokens and MCP sign-ins (requires a password, the file is then encrypted) */
  includeSecrets?: boolean;
  password?: string;
  /** raffia.* localStorage preferences of this browser */
  ui?: Record<string, string>;
}

/** Answer of POST /api/backup/inspect */
export interface BackupInspectResult {
  createdAt: number;
  appVersion: string | null;
  kind: BackupKind | "download";
  includesSecrets: boolean;
  encrypted: boolean;
  summary: BackupSummary;
}

export interface BackupRestoreResult {
  ok: true;
  summary: BackupSummary;
  /** Safety copy written right before the restore */
  safetyBackup: string | null;
  /** The backup had no keys: the ones already on this PC were kept where they matched */
  keptSecrets: number;
  /** Plugins that are in the backup but not installed here (reinstall from Settings → Plugins) */
  missingPlugins: string[];
  /** UI preferences to apply in this browser */
  ui: Record<string, string>;
}

// ---------- Kanvas (design mode) ----------

/** Folder (inside the work folder) every Kanvas project lives in */
export const KANVAS_DIR = "desain";
/** Tool the agent checks its design with (screenshot of a board; vision models only) */
export const DESIGN_CHECK_TOOL = "design_check";

/** What the chat box sends in Desain mode ("auto" = the AI chooses, and asks with option cards when unsure) */
export type DesignKind = "auto" | "web" | "app" | "graphic";
export type DesignTech = "auto" | "html" | "react";
export type DesignLib = "gsap" | "three" | "lenis" | "tailwind";
export const DESIGN_LIBS: readonly DesignLib[] = ["gsap", "three", "lenis", "tailwind"];

export interface DesignOptions {
  /** Website / Aplikasi (app screens with sample data) / Grafis; "auto" = the AI guesses from the request */
  kind: DesignKind;
  tech: DesignTech;
  /** Chosen libraries, or "auto": the AI uses what fits (downloaded the first time a design refers to it) */
  libs: DesignLib[] | "auto";
  /** Number of directions to make (arah-a, arah-b, arah-c) */
  variants: 1 | 3;
  /** Graphic size in px (Grafis): e.g. 1080×1080 for an Instagram post; absent = the AI picks a fitting size */
  size?: { w: number; h: number; label?: string };
}

/** One board (papan) on a Kanvas page: an HTML file of the project */
export interface KanvasBoard {
  /** Workspace path of the HTML file (forward slashes) */
  path: string;
  title: string;
  /** Fixed size (graphics); absent = website/app board that grows with its content */
  w?: number;
  h?: number;
  /** Newest change of the board's folder (ms): a new value reloads the board */
  updatedAt?: number;
}

export interface KanvasPage {
  name: string;
  boards: KanvasBoard[];
}

/** Jadikan website: the website folder Raffia just made; Jadikan aplikasi: the app to plan (Rencana) and build */
export type KanvasBuild =
  | { kind: "site"; dir: string; target: "html" | "vite"; /** Page files */ pages: string[]; /** Their boards */ boards: string[] }
  | {
      kind: "app";
      project: string;
      dir: string;
      /** Boards of the app screens, in order */
      screens: string[];
      db: "supabase" | "sqlite" | "none";
      auth: "email" | "google" | "both" | "none";
      pay: "stripe" | "none";
      /** Put it online on Vercel */
      deploy: boolean;
    };

/** POST /api/kanvas/site: the website folder made from the boards */
export interface KanvasSiteResult {
  dir: string;
  target: "html" | "vite";
  pages: { file: string; from: string }[];
  files: string[];
  libs: string[];
}

// ---------- Kanvas stage 6a: sticky notes, Pen strokes, moodboards ----------

export type KanvasNoteColor = "yellow" | "pink" | "green" | "blue" | "purple";
export const KANVAS_NOTE_COLORS: readonly KanvasNoteColor[] = ["yellow", "pink", "green", "blue", "purple"];

/** A sticky note (Catatan tempel) on a page or moodboard (canvas px) */
export interface KanvasNote {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: KanvasNoteColor;
}

/** A Pen stroke (canvas px, flat x,y list) */
export interface KanvasStroke {
  id: string;
  points: number[];
  color: string;
  width: number;
}

/** Something on a moodboard: a picture (workspace path), a colour swatch or a text label */
export interface KanvasMoodItem {
  id: string;
  kind: "image" | "color" | "text";
  x: number;
  y: number;
  w: number;
  h: number;
  /** image: workspace path (desain/<project>/moodboard/…) */
  src?: string;
  /** color: #rrggbb */
  color?: string;
  /** text / caption */
  text?: string;
}

/** What is drawn over one page (or on one moodboard) */
export interface KanvasSheet {
  notes: KanvasNote[];
  strokes: KanvasStroke[];
  /** Moodboards only */
  items?: KanvasMoodItem[];
}

export interface KanvasMoodboard {
  id: string;
  name: string;
  sheet: KanvasSheet;
}

/** desain/<project>/.kanvas/catatan.json (GET / PUT /api/kanvas/notes) */
export interface KanvasNotes {
  /** Per page (its file name, e.g. index.html) */
  pages: Record<string, KanvasSheet>;
  moodboards: KanvasMoodboard[];
}

/** A project in desain/<slug>/ (from its kanvas.json, else found from its files) */
/** Kanvas stage 6b: an existing project of the work folder that the Kanvas can open */
export interface KanvasDevProject {
  /** Folder, relative to the work folder ("." = the work folder itself) */
  dir: string;
  name: string;
  kind: "vite" | "next" | "static";
  /** "React + Vite", "Next.js", "HTML", … */
  label: string;
  /** node_modules is missing: npm install first */
  needsInstall: boolean;
  tailwind: boolean;
  /** npm script that starts it ("dev" / "start"; null for plain HTML) */
  script: "dev" | "start" | null;
}

export interface KanvasDevStatus {
  dir: string;
  state: "installing" | "starting" | "running" | "error" | "stopped";
  /** Preview address (Raffia's local proxy); null for plain HTML (shown through the workspace preview) */
  url: string | null;
  devPort?: number;
  /** Clicks lead to file:line (Vite projects with the .raffia config) */
  markers: boolean;
  kind: KanvasDevProject["kind"];
  problem?: "node" | "install" | "deps" | "env" | "port" | "timeout" | "crash";
  /** Last lines of the output */
  log?: string;
}

export interface KanvasProjectStyle {
  /** Primary brand / button colour (#rrggbb) */
  primary?: string;
  /** Secondary accent / link colour (#rrggbb) */
  accent?: string;
  /** Page background colour (#rrggbb) */
  bg?: string;
  /** Body text colour (#rrggbb) */
  text?: string;
  /** Heading font family name (e.g. "Playfair Display", "Plus Jakarta Sans") */
  headingFont?: string;
  /** Body font family name (e.g. "Inter", "DM Sans") */
  bodyFont?: string;
  /** Corner radius preset across buttons, inputs, cards ("0px" | "6px" | "12px" | "20px" | "999px") */
  radius?: string;
}

export interface KanvasLayerNode {
  kv: number;
  tag: string;
  label: string;
  hidden: boolean;
  section?: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  children?: KanvasLayerNode[];
}

export interface KanvasDevLayerNode {
  src: string;
  tag: string;
  label: string;
  hidden: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  children?: KanvasDevLayerNode[];
}

export interface KanvasProject {
  /** Folder name under desain/ */
  slug: string;
  name: string;
  kind: Exclude<DesignKind, "auto">;
  tech: Exclude<DesignTech, "auto">;
  pages: KanvasPage[];
  /** Newest file change in the project (ms), for sorting and reloading */
  updatedAt: number;
  /** Stage 6a: the project's moodboards (id + name) */
  moodboards?: { id: string; name: string }[];
  /** Project-wide theme (colours, font pairing, corner radius) applied across all boards */
  style?: KanvasProjectStyle;
}

// ---------- Usage page (Settings → Pemakaian, GET /api/usage) ----------

export interface UsageDay {
  /** YYYY-MM-DD (local time of the PC) */
  day: string;
  input: number;
  output: number;
  calls: number;
}

export interface UsageModel {
  providerId: string;
  /** Provider name ("" when the provider was deleted) */
  providerName: string;
  model: string;
  input: number;
  output: number;
  cached: number;
  cacheBase: number;
  calls: number;
  /** Some calls of this model were estimated (the provider sent no token counts) */
  estimated?: boolean;
}

export interface UsageReport {
  /** Every day of the range (days without use have zeros) */
  days: UsageDay[];
  /** Per model, most tokens first */
  models: UsageModel[];
  total: { input: number; output: number; cached: number; cacheBase: number; calls: number };
}

// ---------- #5 Scheduled task result inbox (GET /api/schedules/inbox) ----------

export type ScheduleInboxStatus = "pending" | "accepted" | "revised" | "discarded" | "archived";

export interface ScheduleInboxItem {
  id: string;
  taskId: string;
  taskName: string;
  conversationId: string;
  createdAt: number;
  status: ScheduleInboxStatus;
  /** True when Raffia auto-archived because the run reported no findings & changed no files */
  autoArchived?: boolean;
  summary: string;
  changedFilesCount: number;
  hadError?: boolean;
  revisionNote?: string;
}

export type ScheduleInboxAction = "accept" | "revise" | "discard" | "archive";

// ---------- #8 Customizable keyboard shortcuts ----------

export type ShortcutActionId =
  | "quickLauncher"
  | "newChat"
  | "searchChat"
  | "splitChat"
  | "toggleSidebar"
  | "toggleRightPanel"
  | "openSettings"
  | "cycleMode"
  | "voicePtt";

export type ShortcutMap = Record<ShortcutActionId, string>;

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  quickLauncher: "Ctrl+Shift+Space",
  newChat: "Ctrl+Shift+O",
  searchChat: "Ctrl+F",
  splitChat: "Ctrl+\\",
  toggleSidebar: "Ctrl+B",
  toggleRightPanel: "Ctrl+J",
  openSettings: "Ctrl+,",
  cycleMode: "Shift+Tab",
  voicePtt: "Ctrl+Space",
};

// ---------- #9 Remote SSH server targets ----------

export interface SshTarget {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  remotePath: string;
  keyPath?: string;
  /** Default target for new chats when enabled */
  isDefault?: boolean;
}

export interface SshTargetInput {
  name: string;
  host: string;
  user: string;
  port?: number;
  remotePath: string;
  keyPath?: string;
  isDefault?: boolean;
}

export interface SshTestResult {
  ok: boolean;
  message: string;
  remoteOs?: string;
  latencyMs?: number;
}

export interface SshJobInfo {
  id: string;
  targetId: string;
  command: string;
  pid?: number;
  startedAt: number;
  running: boolean;
  outputTail?: string;
  exitCode?: number | null;
}

// ---------- #17 Auto-discovered external Claude Code / Cursor skills & MCP ----------

export type ExternalOrigin = "claude-code" | "cursor" | "claude-desktop" | "agents";

export interface DiscoveredExternalSkill {
  id: string;
  name: string;
  description: string;
  origin: ExternalOrigin;
  scope: "global" | "workspace";
  dir: string;
  alreadyInstalled: boolean;
}

export interface DiscoveredExternalMcp {
  id: string;
  name: string;
  origin: ExternalOrigin;
  scope: "global" | "workspace";
  transport: McpTransport;
  summary: string;
  configPath: string;
  alreadyAdded: boolean;
}

export interface ExternalDiscoveryResult {
  skills: DiscoveredExternalSkill[];
  mcpServers: DiscoveredExternalMcp[];
}

// ---------- #22 Custom plugin panels ----------

export interface PluginPanelInfo {
  id: string;
  pluginName: string;
  title: string;
  description?: string;
  icon?: string;
}

