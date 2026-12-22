/**
 * Subagents: the main agent hands one well-described task to a helper agent ("subagent" tool). The helper works on
 * its own (its own steps, a fresh context with only the task), and only its final report goes back to the main
 * agent, so a big search or a side job doesn't fill the chat's context. Several subagents can run at the same time
 * (read-only ones run in parallel like the other looking tools).
 *
 * Settings → Plugins → Agent loop → Subagen:
 * - "Izinkan subagen" (default on): off = the tool is not offered and running subagents stop right away
 * - read-only by default; "boleh mengubah file" lets them edit / run commands following the chat's access mode
 *   (with the same approvals)
 * - their own provider + model, or the chat's model
 */
import type { AccessMode, AgentLoopSettings, ChatEvent, SubagentProgress, ToolResult, UiLang } from "@raffia/shared";
import { SUBAGENT_TOOL } from "@raffia/shared";
import type { LlmEndpoint, ToolSchema } from "./llm.js";
import { pick } from "./i18n.js";

/** Tools a read-only subagent gets (looking only; shell only runs commands that change nothing, nobody to ask) */
export const SUBAGENT_READ_TOOLS = new Set(["read_file", "search_files", "web_search", "web_fetch", "shell", "list_skills", "use_skill", "search_chats"]);

/** Tools a subagent never gets (even with edits allowed): no nested subagents, no shared terminals, nobody to ask */
export const SUBAGENT_EXCLUDED = new Set([SUBAGENT_TOOL, "terminal", "ask_user", "schedule_task", "manage_provider", "change_setting"]);

/** Longest report handed back to the main agent */
const MAX_REPORT = 12_000;

export const SUBAGENT_SCHEMA: ToolSchema = {
  type: "function",
  function: {
    name: SUBAGENT_TOOL,
    description:
      "Hand one self-contained task to a subagent: a helper agent that works on its own with a fresh context and " +
      "returns only a final report. Use it for side work that would otherwise fill this chat with tool output " +
      "(searching a large codebase, reading many files or web pages, comparing options, checking something), or to " +
      "run several independent investigations at once (call it several times in one step; they run in parallel). " +
      "The subagent can't see this chat and can't ask the user: put everything it needs in `task` (goal, paths, " +
      "what to look for, what the report should contain). Don't use it for small things you can do in one or two " +
      "steps. Subagents are read-only unless the user allowed edits in Settings.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name of the task shown to the user (3–6 words, user's language)" },
        task: { type: "string", description: "The full instructions for the subagent" },
      },
      required: ["title", "task"],
    },
  },
};

/** System note of a subagent run (model-only). */
export function subagentPrompt(readOnly: boolean): string {
  return [
    "You are a SUBAGENT of Raffia: the main agent handed you the task in the user message. Work on it on your own;",
    "you can't ask the user or the main agent anything. Use your tools to investigate.",
    readOnly
      ? "You are read-only: don't try to change files or run commands that change anything."
      : "You may change files and run commands when the task needs it.",
    "When done, write your final answer as a concise report for the main agent: what you found or did, with exact",
    "file paths, line numbers, names and facts it needs. No greetings, no questions back.",
  ].join(" ");
}

/** Running subagents, so "Izinkan subagen" off can stop them */
const running = new Set<AbortController>();

/** Stops every running subagent (the user turned "Izinkan subagen" off). Returns how many were stopped. */
export function stopAllSubagents(): number {
  const n = running.size;
  for (const ac of running) ac.abort(new Error("subagents_disabled"));
  running.clear();
  return n;
}

export function runningSubagents(): number {
  return running.size;
}

/** A short "what it does now" for the subagent's row: "read_file src/app.ts" */
export function stepHint(name: string, args: Record<string, unknown>): string {
  const first = ["path", "pattern", "query", "url", "command", "name"].map((k) => args[k]).find((v) => typeof v === "string" && v.trim());
  const detail = typeof first === "string" ? first.replace(/\s+/g, " ").trim() : "";
  return detail ? `${name} ${detail.length > 60 ? `${detail.slice(0, 59)}…` : detail}` : name;
}

/** What a subagent run needs from the main run */
export interface SubagentRun {
  args: Record<string, unknown>;
  callId: string;
  settings: AgentLoopSettings;
  /** The chat's model + endpoint */
  model: string;
  endpoint?: LlmEndpoint;
  /** Endpoint of the subagent's own provider (throws when it doesn't exist any more) */
  resolveEndpoint?: (providerId: string) => LlmEndpoint | undefined;
  /** The chat's access mode */
  mode: AccessMode;
  lang?: UiLang;
  signal?: AbortSignal;
  /** Main run's event sink: progress + the subagent's token use go there */
  onEvent: (e: ChatEvent) => void;
  /** Runs the agent loop (runAgent; passed in to keep the modules apart) */
  run: (o: SubagentLoopOptions) => Promise<string>;
}

/** The options a subagent loop gets (a subset of RunOptions) */
export interface SubagentLoopOptions {
  messages: { role: "user"; content: string }[];
  model: string;
  endpoint?: LlmEndpoint;
  mode: AccessMode;
  signal: AbortSignal;
  settings: AgentLoopSettings;
  systemNote: string;
  lang?: UiLang;
  subagent: { readOnly: boolean };
  onEvent: (e: ChatEvent) => void;
  /** Approvals: only with edits allowed */
  allowConfirm: boolean;
}

export async function runSubagent(r: SubagentRun): Promise<ToolResult> {
  const L = (id: string, en: string) => pick(r.lang, id, en);
  const s = r.settings;
  if (!s.subagents) return { output: L("Subagen dimatikan di Settings (Izinkan subagen).", "Subagents are turned off in Settings (Allow subagents)."), outcome: "declined" };
  const task = typeof r.args.task === "string" ? r.args.task.trim() : "";
  const title = (typeof r.args.title === "string" ? r.args.title.trim() : "").slice(0, 80) || L("Subagen", "Subagent");
  if (!task) return { output: L("task kosong: tulis instruksi lengkap untuk subagen.", "Empty task: write the full instructions for the subagent.") };

  let model = r.model;
  let endpoint = r.endpoint;
  if (s.subagentModel.trim()) {
    model = s.subagentModel.trim();
    if (s.subagentProviderId.trim()) {
      try {
        endpoint = r.resolveEndpoint?.(s.subagentProviderId.trim()) ?? endpoint;
      } catch (e) {
        return {
          output: L(
            `Provider subagen tidak bisa dipakai: ${(e as Error)?.message ?? e}. Atur ulang di Settings → Plugins → Agent loop.`,
            `The subagents' provider can't be used: ${(e as Error)?.message ?? e}. Set it again in Settings → Plugins → Agent loop.`
          ),
          outcome: "failed",
        };
      }
    }
  }
  const readOnly = !s.subagentEdits;
  const ac = new AbortController();
  const signal = r.signal ? AbortSignal.any([r.signal, ac.signal]) : ac.signal;
  running.add(ac);
  const progress: SubagentProgress = { steps: 0, model };
  const report = (current?: string) => r.onEvent({ type: "subagent_progress", callId: r.callId, ...progress, ...(current ? { current } : {}) });
  report();
  let text = "";
  try {
    text = await r.run({
      messages: [{ role: "user", content: task }],
      model,
      endpoint,
      mode: readOnly ? "read-only" : r.mode,
      signal,
      settings: { ...s, maxSteps: s.subagentMaxSteps, onLimit: "summarize" },
      systemNote: subagentPrompt(readOnly),
      lang: r.lang,
      subagent: { readOnly },
      allowConfirm: !readOnly,
      onEvent: (e) => {
        if (e.type === "tool_call") {
          progress.steps++;
          report(stepHint(e.name, e.args ?? {}));
        } else if (e.type === "usage") {
          // Its token use counts for the chat (and the usage page), under its own model
          r.onEvent({ ...e, ...(model !== r.model ? { model, ...(s.subagentProviderId ? { providerId: s.subagentProviderId } : {}) } : {}) });
        } else if (e.type === "confirm_request" || e.type === "confirm_auto" || e.type === "confirm_expired") {
          // Approvals of a subagent with edits allowed show like the main agent's
          r.onEvent(e);
        }
      },
    });
  } catch (e) {
    if (ac.signal.aborted) return { output: L("Subagen dihentikan: Izinkan subagen dimatikan.", "Subagent stopped: Allow subagents was turned off."), outcome: "stopped", sub: progress };
    if (r.signal?.aborted) return { output: L("Dibatalkan.", "Cancelled."), outcome: "stopped", sub: progress };
    return { output: L(`Subagen gagal: ${(e as Error)?.message ?? e}`, `Subagent failed: ${(e as Error)?.message ?? e}`), outcome: "failed", sub: progress };
  } finally {
    running.delete(ac);
  }
  if (ac.signal.aborted) return { output: L("Subagen dihentikan: Izinkan subagen dimatikan.", "Subagent stopped: Allow subagents was turned off."), outcome: "stopped", sub: progress };
  const body = text.trim() || L("(subagen tidak menulis laporan)", "(the subagent wrote no report)");
  const clipped = body.length > MAX_REPORT ? `${body.slice(0, MAX_REPORT)}\n…` : body;
  return {
    output: `[${L("Laporan subagen", "Subagent report")} · ${title} · ${progress.steps} ${L("langkah", "steps")} · ${model}]\n\n${clipped}`,
    sub: progress,
  };
}
