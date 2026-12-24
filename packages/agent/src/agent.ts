import { randomUUID } from "node:crypto";
import { clampRatio, estimateMessageTokens, summaryPrompt, tokensOf, trimBudget, trimToolOutput } from "./compact.js";
import type { AccessMode, AgentLoopSettings, ChatEvent, ChatMessage, FileDiff, ThinkingLevel, ToolOutcome, ToolResult, UiLang } from "@raffia/shared";
import { streamChat, toOpenAIMessages, type LlmEndpoint, type StreamChatFn, type StreamYield } from "./llm.js";
import { availableToolNames, getToolSchemas, isConcurrencySafe, runTool, type ToolContext } from "./tools.js";
import { getSkills } from "./skills.js";
import { getSettings, modelSupportsVision } from "./settings.js";
import { contextMode, modePrompt } from "./access.js";
import { resolveShell, shellPrompt } from "./shells.js";
import { terminalsPrompt } from "./terminal_tool.js";
import { sshPrompt } from "./ssh_remote.js";
import { config } from "./config.js";
import { memoryPrompt } from "./memory.js";
import { loadProjectInstructions } from "./instructions.js";
import { externalTools } from "./external_tools.js";
import { pick } from "./i18n.js";
import { getMcp } from "./mcp.js";
import { PLAN_PROGRESS_TOOL, PLAN_TOOL } from "@raffia/shared";
import {
  PLAN_ALLOWED,
  PLAN_TOOL_SCHEMA,
  PROGRESS_TOOL_SCHEMA,
  blockedInPlan,
  continuePlanPrompt,
  executePrompt,
  parsePlan,
  planModePrompt,
  tickTasks,
} from "./plan.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { DESIGN_CHECK_TOOL, KANVAS_DIR } from "@raffia/shared";
import { DESIGN_ALLOWED, DESIGN_CHECK_SCHEMA, KANVAS_AGENT_HINT, blockedInDesign, designModePrompt, libsReferenced, type DesignRun } from "./kanvas.js";
import type { KanvasLib } from "./kanvas_lib.js";
import { designCheckTool } from "./kanvas_shot.js";
import { MOODBOARD_SCHEMA, MOODBOARD_TOOL, moodboardTool } from "./kanvas_notes.js";
import { SUBAGENT_TOOL } from "@raffia/shared";
import { SUBAGENT_EXCLUDED, SUBAGENT_READ_TOOLS, SUBAGENT_SCHEMA, runSubagent } from "./subagent.js";
import type { MaskedSecret, SubagentProgress } from "@raffia/shared";
import { maskKey } from "./providers.js";

/** The text with each secret replaced by its masked hint */
export function maskText(text: string, masked: MaskedSecret[]): string {
  let out = text;
  for (const m of masked) if (m.find) out = out.split(m.find).join(m.hint);
  return out;
}

/** Strings anywhere inside a value (tool arguments) masked */
export function maskDeep(v: unknown, masked: MaskedSecret[]): unknown {
  if (typeof v === "string") return maskText(v, masked);
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, masked));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x, masked)]));
  return v;
}

export interface StepRecord {
  /** "user": a steering message read between two steps ("Arahkan sekarang") */
  role: "assistant" | "tool" | "user";
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: string;
  toolCallId?: string;
  /** Files the tool changed (edit tools), stored for the diff view */
  diffs?: FileDiff[];
  /** Tool step: not a plain success ("Tidak jadi dipasang") */
  outcome?: ToolOutcome;
  /** Final reply written because the tool-step limit was reached */
  limit?: boolean;
  /** subagent tool step: its step count + model */
  sub?: SubagentProgress;
  /** limit: the model said the whole request was finished anyway */
  limitDone?: boolean;
}

export interface RunOptions {
  messages: ChatMessage[];
  model: string;
  /** Provider endpoint; omitted = .env (LLM_BASE_URL / LLM_API_KEY) */
  endpoint?: LlmEndpoint;
  /** Workspace access mode (default workspace-write) */
  mode?: AccessMode;
  /** @deprecated legacy trust toggle (true → workspace-write, false → read-only) */
  trusted?: boolean;
  workspaceDir?: string;
  signal?: AbortSignal;
  confirm?: ToolContext["confirm"];
  /** Questions to the user (ask_user); omitted = nobody to ask */
  ask?: ToolContext["ask"];
  streamFn?: StreamChatFn;
  /** Extra system context for this run (e.g. "this is an unattended scheduled task") */
  systemNote?: string;
  /** Real tokens per estimated token of this chat (from earlier replies); 1 = unknown. Corrects the trimming budget. */
  tokenRatio?: number;
  /** The provider reported real token counts: the new ratio (real / estimated) */
  onTokenRatio?: (ratio: number) => void;
  /** An API key typed in chat was saved by a tool: the caller masks it in storage too */
  onMasked?: (masked: MaskedSecret[]) => void;
  /** Summary of the older messages of this chat (they are not in `messages`) */
  summary?: string;
  /** Chat details tools may need (e.g. schedule_task copies the model) */
  chat?: ToolContext["chat"];
  /** Agent-loop settings; omitted = Settings → Plugins → Agent loop */
  settings?: AgentLoopSettings;
  /** UI language for messages Raffia writes itself (default Indonesian) */
  lang?: UiLang;
  /** Undo points for the edit tools (see checkpoints.ts) */
  checkpoint?: ToolContext["checkpoint"];
  /** Plan mode: research only (read/search/web/ask) + propose_plan; every other tool is refused */
  plan?: boolean;
  /** Dedicated read-only pass (e.g. /periksa code review): offers only looking tools and refuses edits/shell */
  readOnlyTools?: boolean;
  /** Carry out an approved plan: these tasks are ticked off with update_plan */
  planTasks?: string[];
  /** Desain mode (Kanvas): design prompt, writes only in desain/<project>/, design_check; ignored with plan/planTasks */
  design?: Omit<DesignRun, "vision">;
  /** #9: SSH target profile id attached to this conversation */
  sshTargetId?: string | null;
  /** How hard a reasoning model thinks (absent/"auto" = the provider's default) */
  thinking?: ThinkingLevel;
  /**
   * Messages the user sent while the agent works ("Arahkan sekarang"), taken (and removed) before each model call.
   * Each one joins the history as a user message, so the next step already follows it.
   */
  takeSteering?: () => string[];
  /** This run is a subagent (see subagent.ts): read-only = looking tools only; never offered the subagent tool */
  subagent?: { readOnly: boolean };
  /** Endpoint of a saved provider (subagents with their own provider) */
  resolveEndpoint?: (providerId: string) => LlmEndpoint | undefined;
  /** The ticked tasks changed (planTasks runs) */
  onPlanProgress?: (done: boolean[]) => void;
  onEvent: (e: ChatEvent) => void;
  onStep?: (step: StepRecord) => void;
}

interface PendingCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Assistant text streamed before the tool calls (attached to the first call) */
  text: string;
  result?: ToolResult;
}

export const LIMIT_PROMPT = (n: number) =>
  `[Raffia] Batas ${n} langkah tool untuk jawaban ini sudah tercapai. Jangan memanggil tool lagi. ` +
  "Tulis jawaban akhir sekarang berdasarkan hasil yang sudah ada, dan sebutkan singkat apa yang belum selesai " +
  "(pengguna bisa meminta lanjut). " +
  "End your answer with exactly one marker on the last line: [[DONE]] if the user's whole request is finished, " +
  "or [[NOT_DONE]] if work remains. If you are not sure everything is finished and checked, write [[NOT_DONE]].";

/** Status marker the model ends its step-limit answer with (see LIMIT_PROMPT). */
const STATUS_MARKER = /\[\[\s*(NOT[ _-]?DONE|DONE)\s*\]\]/gi;
/** Longest partial marker that may sit at the end of the streamed text ("[[ NOT_DONE ]" …). */
const MARKER_HOLD = 24;

/**
 * Strips the [[DONE]] / [[NOT_DONE]] marker from a streamed answer. Text is passed on as it arrives, except the
 * last few characters (a marker may be split over chunks); `end()` flushes the rest.
 * `done` is true only when the model said [[DONE]] (last marker wins); no marker = not known to be done.
 */
export class StatusMarkerFilter {
  private pending = "";
  done = false;
  push(chunk: string): string {
    this.pending = this.strip(this.pending + chunk);
    const cut = Math.max(0, this.pending.length - MARKER_HOLD);
    const out = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return out;
  }
  end(): string {
    const out = this.strip(this.pending).trimEnd();
    this.pending = "";
    return out;
  }
  private strip(text: string): string {
    return text.replace(STATUS_MARKER, (_m, kind: string) => {
      this.done = !/^not/i.test(kind);
      return "";
    });
  }
}

/** Run `fn` over items with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** Local date/time line, so "besok jam 7" and scheduled tasks resolve correctly. */
export function nowPrompt(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][now.getDay()];
  const off = -now.getTimezoneOffset();
  const tz = `UTC${off >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `Current local time (user's machine): ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}, ${day} (${tz}).`;
}

export async function runAgent(opts: RunOptions): Promise<string> {
  const turnId = randomUUID();
  try {
    return await runAgentTurn(opts, turnId);
  } finally {
    // Plugins clean up after the reply (e.g. the browser closes the tabs the agent opened)
    externalTools.endTurn(turnId);
  }
}

async function runAgentTurn(opts: RunOptions, turnId: string): Promise<string> {
  const {
    messages,
    model,
    endpoint,
    workspaceDir,
    signal,
    confirm,
    streamFn = streamChat,
    onEvent,
    onStep,
  } = opts;
  const s = opts.settings ?? getSettings().agent;
  const vision = modelSupportsVision(model, s);
  const sampling = { temperature: s.temperature, maxTokens: s.maxTokens, ...(opts.thinking ? { thinking: opts.thinking } : {}) };
  /** "This model doesn't take a thinking level" is told once per reply, not on every tool step */
  let toldThinking = false;
  /** The key in use is told when it changes (once per key per reply) */
  const toldKeys = new Set<string>();
  const notice = (n: StreamYield["notice"], label?: string) => {
    if (n === "thinking_unsupported" && !toldThinking) {
      toldThinking = true;
      onEvent({ type: "notice", code: n });
    } else if (n === "key_switched" && label && !toldKeys.has(label)) {
      toldKeys.add(label);
      onEvent({ type: "notice", code: "key_switched", label });
    }
  };
  const mode = contextMode(opts);
  const root = workspaceDir ?? config.workspaceDir;
  const design: DesignRun | null = opts.design && !opts.plan && !opts.planTasks?.length ? { ...opts.design, libs: { ...opts.design.libs }, vision } : null;
  const skillsIndex = await getSkills().prompt(availableToolNames());
  const memory = memoryPrompt();
  // AGENTS.md / CLAUDE.md / … of the workspace (the chat shows which files were followed)
  const project = loadProjectInstructions(root);
  if (project.files.length) onEvent({ type: "instructions", files: project.files });
  const systemExtra = [
    modePrompt(mode, workspaceDir ?? config.workspaceDir),
    project.prompt,
    shellPrompt(resolveShell(getSettings().shell)),
    // Plan / Desain / read-only review mode and subagents don't offer the terminal tool
    opts.plan || opts.readOnlyTools || design || opts.subagent ? "" : terminalsPrompt(),
    opts.plan || opts.readOnlyTools || design || opts.subagent ? "" : sshPrompt(opts.sshTargetId),
    skillsIndex,
    memory,
    getMcp()?.prompt() ?? "",
    nowPrompt(),
    opts.summary ? summaryPrompt(opts.summary) : "",
    opts.systemNote ?? "",
    opts.plan ? planModePrompt() : opts.planTasks?.length ? executePrompt(opts.planTasks) : "",
    design ? designModePrompt(design) : existsSync(path.join(root, KANVAS_DIR)) ? KANVAS_AGENT_HINT : "",
  ]
    .filter(Boolean)
    .join("\n");
  // A long tool loop may outgrow the context window: old tool output is trimmed for the model (not in storage)
  // Plan mode offers only the looking tools + propose_plan; carrying out a plan adds update_plan
  const planTasks = !opts.plan && opts.planTasks?.length ? opts.planTasks : undefined;
  let planDone = planTasks ? planTasks.map(() => false) : [];
  /** "Izinkan subagen" (read live: turning it off removes the tool from the next step on) */
  const subagentsOn = () => !opts.subagent && (opts.settings ?? getSettings().agent).subagents;
  const toolSchemas = () =>
    opts.subagent
      ? getToolSchemas().filter((t) => (opts.subagent!.readOnly ? SUBAGENT_READ_TOOLS.has(t.function.name) : !SUBAGENT_EXCLUDED.has(t.function.name)))
      : opts.plan
        ? [...getToolSchemas().filter((t) => PLAN_ALLOWED.has(t.function.name)), PLAN_TOOL_SCHEMA]
        : opts.readOnlyTools
          ? getToolSchemas().filter((t) => PLAN_ALLOWED.has(t.function.name))
          : design
            ? [...getToolSchemas().filter((t) => DESIGN_ALLOWED.has(t.function.name)), DESIGN_CHECK_SCHEMA, MOODBOARD_SCHEMA]
            : [...getToolSchemas(), ...(planTasks ? [PROGRESS_TOOL_SCHEMA] : []), ...(subagentsOn() ? [SUBAGENT_SCHEMA] : [])];
  const fixedTokens = tokensOf(systemExtra.length + 6_000) + tokensOf(JSON.stringify(toolSchemas()).length);
  // The ~4 characters per token guess is corrected with the provider's real counts (code and Indonesian text
  // often take more tokens than that), so trimming starts before the request really outgrows the window.
  let ratio = clampRatio(opts.tokenRatio);
  /** Estimated tokens of the latest request (to compare with the provider's count) */
  let sentEstimate = 0;
  const toModel = (h: ChatMessage[]) => {
    const trimmed = trimToolOutput(h, Math.max(1_000, Math.floor(trimBudget(s, opts.model) / ratio) - fixedTokens), opts.lang);
    sentEstimate = estimateMessageTokens(trimmed) + fixedTokens;
    const userImgCount = trimmed.reduce((n, m) => n + (m.role === "user" ? (m.images?.length ?? 0) : 0), 0);
    const allowUserVision = userImgCount > 0 && s.vision !== "never";
    return toOpenAIMessages(trimmed, {
      vision: vision || allowUserVision,
      maxImages: Math.max(s.maxImages, Math.min(8, userImgCount)),
      systemExtra,
    });
  };
  const calibrate = (u: { input: number; estimated?: boolean }) => {
    if (u.estimated || !(u.input > 0) || sentEstimate < 2_000) return;
    ratio = clampRatio(u.input / sentEstimate);
    opts.onTokenRatio?.(ratio);
  };

  onEvent({ type: "message_start" });

  const history: ChatMessage[] = [...messages];
  /** Plan runs: asked once to finish the open tasks; the text written before that joins the final reply */
  let nudgedPlan = false;
  let carry = "";

  /** Steering messages that arrived meanwhile: into the history (and storage), shown as the user's messages */
  const takeSteering = (): boolean => {
    const texts = (opts.takeSteering?.() ?? []).map((x) => x.trim()).filter(Boolean);
    for (const text of texts) {
      history.push({ role: "user", content: text });
      onStep?.({ role: "user", content: text });
      onEvent({ type: "steered", text });
    }
    return texts.length > 0;
  };

  /** One tool call with the optional per-tool timeout (paused while waiting for the user's approval). */
  const execute = async (call: PendingCall): Promise<ToolResult> => {
    // Plan mode is enforced here, before any tool runs (not only asked of the model)
    if (opts.plan) {
      if (call.name === PLAN_TOOL) {
        const plan = parsePlan(call.args, opts.lang);
        if ("error" in plan) return { output: plan.error };
        call.args = { ...plan };
        return {
          output: pick(
            opts.lang,
            `Rencana (${plan.tasks.length} tugas) ditampilkan ke pengguna. Tunggu persetujuannya; jangan mulai bekerja.`,
            `The plan (${plan.tasks.length} tasks) is shown to the user. Wait for approval; don't start the work.`
          ),
        };
      }
      if (!PLAN_ALLOWED.has(call.name)) return { output: blockedInPlan(call.name, opts.lang) };
    }
    if (opts.readOnlyTools && !PLAN_ALLOWED.has(call.name)) {
      return { output: blockedInPlan(call.name, opts.lang) };
    }
    // Desain mode: only looking + writing inside desain/<project>/ (checked before any tool runs)
    if (design) {
      if (call.name === DESIGN_CHECK_TOOL) return designCheckTool(call.args, root, opts.lang);
      if (call.name === MOODBOARD_TOOL) return moodboardTool(call.args, root, vision, opts.lang);
      const refused = await blockedInDesign(call.name, call.args, root, opts.lang);
      if (refused) return { output: refused };
      // A design file that uses a library not fetched yet ("auto" libraries): fetch it first, so the board works
      if ((call.name === "write_file" || call.name === "edit_file") && design.ensure) {
        const wanted = libsReferenced(JSON.stringify(call.args)).filter((l) => design.libs[l] === undefined);
        if (wanted.length) {
          const ready = await design.ensure(wanted).catch(() => ({}) as Partial<Record<KanvasLib, boolean>>);
          for (const l of wanted) design.libs[l] = ready[l] ?? false;
        }
      }
    }
    // Subagent runs: only their tools (checked before any tool runs)
    if (opts.subagent && (opts.subagent.readOnly ? !SUBAGENT_READ_TOOLS.has(call.name) : SUBAGENT_EXCLUDED.has(call.name))) {
      return { output: pick(opts.lang, `Tool ${call.name} tidak tersedia untuk subagen.`, `The ${call.name} tool isn't available to subagents.`) };
    }
    if (call.name === SUBAGENT_TOOL && !opts.subagent && !opts.plan && !design) {
      return runSubagent({
        args: call.args,
        callId: call.id,
        settings: opts.settings ?? getSettings().agent,
        model,
        endpoint,
        resolveEndpoint: opts.resolveEndpoint,
        mode,
        lang: opts.lang,
        signal,
        onEvent,
        run: (o) =>
          runAgent({
            messages: o.messages,
            model: o.model,
            endpoint: o.endpoint,
            mode: o.mode,
            workspaceDir,
            signal: o.signal,
            settings: o.settings,
            systemNote: o.systemNote,
            lang: o.lang,
            subagent: o.subagent,
            streamFn,
            onEvent: o.onEvent,
            chat: opts.chat,
            ...(o.allowConfirm ? { confirm, checkpoint: opts.checkpoint } : {}),
          }),
      });
    }
    if (planTasks && call.name === PLAN_PROGRESS_TOOL) {
      const r = tickTasks(planDone, planTasks, call.args, opts.lang);
      planDone = r.done;
      opts.onPlanProgress?.(planDone);
      return { output: r.output };
    }
    if (!s.toolTimeoutMs) return runTool(call.name, call.args, { mode, workspaceDir, signal, confirm, ask: opts.ask, chat: opts.chat, lang: opts.lang, checkpoint: opts.checkpoint, turnId });
    const ac = new AbortController();
    const sig = signal ? AbortSignal.any([signal, ac.signal]) : ac.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fire: (r: ToolResult) => void = () => undefined;
    const timeout = new Promise<ToolResult>((resolve) => (fire = resolve));
    const arm = () => {
      timer = setTimeout(() => {
        ac.abort();
        const secs = Math.round(s.toolTimeoutMs / 1000);
        fire({ output: pick(opts.lang, `Tool ${call.name} dihentikan: melewati batas waktu ${secs} detik.`, `Tool ${call.name} stopped: exceeded the ${secs} s time limit.`) });
      }, s.toolTimeoutMs);
    };
    const pausingConfirm: ToolContext["confirm"] = confirm
      ? async (...a) => {
          clearTimeout(timer);
          try {
            return await confirm(...a);
          } finally {
            arm();
          }
        }
      : undefined;
    // Waiting for the user's answer does not count against the tool time limit either
    const pausingAsk: ToolContext["ask"] = opts.ask
      ? async (q) => {
          clearTimeout(timer);
          try {
            return await opts.ask!(q);
          } finally {
            arm();
          }
        }
      : undefined;
    arm();
    try {
      return await Promise.race([
        runTool(call.name, call.args, {
          mode,
          workspaceDir,
          signal: sig,
          confirm: pausingConfirm,
          ask: pausingAsk,
          chat: opts.chat,
          lang: opts.lang,
          checkpoint: opts.checkpoint,
          turnId,
          sshTargetId: opts.sshTargetId,
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const run = async (call: PendingCall, announce = true) => {
    if (announce) onEvent({ type: "tool_call", name: call.name, args: call.args, callId: call.id });
    let result: ToolResult;
    try {
      result = await execute(call);
    } catch (e) {
      result = { output: `Tool ${call.name} gagal: ${(e as Error)?.message ?? String(e)}` };
    }
    // The live picture (browser) goes to the right panel only: not to the model, not into the saved chat
    if (result.view) {
      const { view, ...rest } = result;
      onEvent({ type: "browser_view", tool: call.name, ...view });
      result = rest;
    }
    // An API key typed in chat was saved: masked in the tool call, the chat history and (by the server) storage
    let masked: MaskedSecret[] | undefined;
    if (result.secrets?.length) {
      const { secrets, ...rest } = result;
      masked = secrets.filter((x) => x.trim().length >= 8).map((x) => ({ find: x, hint: maskKey(x) }));
      result = rest;
      if (masked.length) {
        call.args = maskDeep(call.args, masked) as Record<string, unknown>;
        for (const m of history) if (m.role === "user") m.content = maskText(m.content, masked);
        opts.onMasked?.(masked);
      } else masked = undefined;
    }
    call.result = result;
    onEvent({
      type: "tool_result",
      name: call.name,
      output: result.output,
      callId: call.id,
      ...(result.images?.length ? { images: result.images.length } : {}),
      ...(result.diffs?.length ? { diffs: result.diffs } : {}),
      ...(result.outcome ? { outcome: result.outcome } : {}),
      ...(result.sub ? { sub: result.sub } : {}),
      ...(result.config ? { config: result.config } : {}),
      ...(masked ? { masked } : {}),
    });
  };

  for (let turn = 0; turn < s.maxSteps; turn++) {
    let text = "";
    const toolCalls: { name: string; args: Record<string, unknown> }[] = [];
    // Not after Stop: the app puts unread steering back in its queue, so taking it here would send it twice
    if (turn > 0 && !signal?.aborted) takeSteering();

    const stream = streamFn(toModel(history), toolSchemas(), model, signal, endpoint, sampling);
    for await (const chunk of stream) {
      if (chunk.type === "text" && chunk.text) {
        text += chunk.text;
        onEvent({ type: "token", text: chunk.text });
      } else if (chunk.type === "tool_call" && chunk.name) {
        toolCalls.push({ name: chunk.name, args: chunk.args ?? {} });
      } else if (chunk.type === "usage" && chunk.usage) {
        calibrate(chunk.usage);
        onEvent({ type: "usage", ...chunk.usage });
      } else if (chunk.type === "notice") notice(chunk.notice, chunk.label);
      else if (chunk.type === "thought" && typeof chunk.ms === "number") onEvent({ type: "thought", ms: Math.max(0, Math.round(chunk.ms)) });
    }

    if (toolCalls.length === 0) {
      history.push({ role: "assistant", content: text });
      // Carrying out a plan with tasks still open: asked once to go on until it's done ("Setujui dan lanjutkan")
      const open = planTasks ? planDone.map((d, i) => (d ? 0 : i + 1)).filter(Boolean) : [];
      if (open.length && !nudgedPlan && !signal?.aborted && turn < s.maxSteps - 1) {
        nudgedPlan = true;
        history.push({ role: "user", content: continuePlanPrompt(open) });
        // Kept and shown together with the rest of this reply
        carry += text ? `${text}\n\n` : "";
        if (text) onEvent({ type: "token", text: "\n\n" });
        continue;
      }
      onStep?.({ role: "assistant", content: carry + text });
      // A steering message came in while this answer was being written: go on with it instead of stopping
      if (!signal?.aborted && takeSteering()) {
        carry = "";
        continue;
      }
      onEvent({ type: "message_end" });
      return carry + text;
    }

    const calls: PendingCall[] = toolCalls.map((tc, i) => ({
      id: randomUUID(),
      name: tc.name,
      args: tc.args,
      text: i === 0 ? text : "",
    }));

    // Consecutive concurrency-safe calls run together; everything else keeps the model's order.
    for (let i = 0; i < calls.length; ) {
      if (signal?.aborted) break;
      const safe = (c: PendingCall) => s.parallelTools && isConcurrencySafe(c.name, c.args);
      if (safe(calls[i]) && s.maxParallel > 1) {
        let j = i;
        while (j < calls.length && safe(calls[j])) j++;
        const batch = calls.slice(i, j);
        for (const c of batch) onEvent({ type: "tool_call", name: c.name, args: c.args, callId: c.id });
        await pool(batch, s.maxParallel, (c) => run(c, false));
        i = j;
      } else {
        await run(calls[i]);
        i++;
      }
    }

    for (const c of calls) {
      const result = c.result ?? { output: "Dibatalkan." };
      history.push({ role: "assistant", content: c.text, toolCall: { name: c.name, args: c.args }, toolCallId: c.id });
      history.push({
        role: "tool",
        content: "",
        toolResult: result.output,
        toolCallId: c.id,
        ...(vision && result.images?.length ? { images: result.images } : {}),
      });
      onStep?.({ role: "assistant", content: c.text, toolName: c.name, toolArgs: c.args, toolCallId: c.id });
      onStep?.({ role: "tool", content: "", toolResult: result.output, toolCallId: c.id, ...(result.diffs?.length ? { diffs: result.diffs } : {}), ...(result.outcome ? { outcome: result.outcome } : {}), ...(result.sub ? { sub: result.sub } : {}) });
    }
    if (signal?.aborted) break;
  }

  // Step limit reached (or aborted).
  let finalText = "";
  let finished = false;
  if (!signal?.aborted) {
    if (s.onLimit === "summarize") {
      const stream = streamFn(
        toModel([...history, { role: "user", content: LIMIT_PROMPT(s.maxSteps) }]),
        [],
        model,
        signal,
        endpoint,
        sampling
      );
      const filter = new StatusMarkerFilter();
      const emit = (text: string) => {
        if (!text) return;
        finalText += text;
        onEvent({ type: "token", text });
      };
      for await (const chunk of stream) {
        if (chunk.type === "text" && chunk.text) emit(filter.push(chunk.text));
        else if (chunk.type === "usage" && chunk.usage) {
          calibrate(chunk.usage);
          onEvent({ type: "usage", ...chunk.usage });
        }
        else if (chunk.type === "notice") notice(chunk.notice, chunk.label);
      }
      emit(filter.end());
      finalText = finalText.trimEnd();
      // The model says the whole request is finished: only a quiet "Continue" link in the UI
      finished = filter.done && finalText.trim().length > 0;
    }
    if (!finalText.trim()) {
      finalText =
        opts.lang === "en"
          ? `⚠️ Stopped: the limit of ${s.maxSteps} tool steps was reached. Press "Continue" (or ask it to continue) to go on, or raise the limit in Settings → Plugins → Agent loop.`
          : `⚠️ Berhenti: batas ${s.maxSteps} langkah tool tercapai. Klik "Lanjutkan" (atau minta "lanjutkan") untuk meneruskan, atau naikkan batasnya di Settings → Plugins → Agent loop.`;
      onEvent({ type: "token", text: finalText });
    }
    onStep?.({ role: "assistant", content: carry + finalText, limit: true, ...(finished ? { limitDone: true } : {}) });
    onEvent({ type: "limit", steps: s.maxSteps, ...(finished ? { done: true } : {}) });
  }
  onEvent({ type: "message_end" });
  return finalText;
}
