/**
 * Plan mode: the agent first researches (read / search / web / ask) and proposes a plan with a task list;
 * nothing is changed until the user presses "Jalankan". Then the approved tasks are ticked off one by one.
 *
 * The limits are enforced here, by the app, not just asked of the model: in Plan mode only the tools in
 * PLAN_ALLOWED (+ propose_plan) are offered, and any other call is refused before it runs.
 */
import { PLAN_PROGRESS_TOOL, PLAN_TOOL, type ProposedPlan, type UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";
import type { ToolSchema } from "./llm.js";

/** Tools that only look: allowed while planning. Everything else (write/edit/delete/move, shell, memory, MCP, plugins…) is blocked. */
export const PLAN_ALLOWED = new Set(["read_file", "search_files", "web_search", "web_fetch", "ask_user", "list_skills", "use_skill", "list_tasks", "search_chats"]);

export const MAX_PLAN_TASKS = 30;
const MAX_TASK_CHARS = 300;
const MAX_ITEMS = 20;

export const PLAN_TOOL_SCHEMA: ToolSchema = {
  type: "function",
  function: {
    name: PLAN_TOOL,
    description:
      "Plan mode: present your plan to the user once your research is done. The user reviews it, may edit the tasks, " +
      "and presses Run; nothing may be changed before that. Write it in the user's language. Call it once per reply " +
      "(call it again in a later reply to revise the plan after feedback).",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "2-4 sentences: what will be done and how." },
        files: { type: "array", items: { type: "string" }, description: "Files that will be created, changed or deleted." },
        notes: { type: "array", items: { type: "string" }, description: "Risks, assumptions or things to watch out for (optional)." },
        tasks: {
          type: "array",
          items: { type: "string" },
          description: `Ordered, concrete tasks (verb + object, one line each, at most ${MAX_PLAN_TASKS}).`,
        },
      },
      required: ["summary", "tasks"],
    },
  },
};

export const PROGRESS_TOOL_SCHEMA: ToolSchema = {
  type: "function",
  function: {
    name: PLAN_PROGRESS_TOOL,
    description:
      "Carrying out an approved plan: tick off tasks as soon as they are finished (1-based task numbers). " +
      "Call it right after finishing each task, before starting the next one.",
    parameters: {
      type: "object",
      properties: { done: { type: "array", items: { type: "integer" }, description: "Numbers of the tasks finished so far." } },
      required: ["done"],
    },
  },
};

const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function list(v: unknown, max: number, chars: number): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => clean(x, chars)).filter(Boolean).slice(0, max);
}

/** Task list from a client or the model: trimmed, without empty lines, capped. null = not a usable list. */
export function sanitizeTasks(v: unknown): string[] | null {
  const tasks = list(v, MAX_PLAN_TASKS, MAX_TASK_CHARS);
  return tasks.length ? tasks : null;
}

/** propose_plan arguments → a plan, or an error message for the model. */
export function parsePlan(args: Record<string, unknown>, lang?: UiLang): ProposedPlan | { error: string } {
  const tasks = sanitizeTasks(args.tasks);
  const summary = clean(args.summary, 2_000);
  if (!tasks || !summary) {
    return { error: pick(lang, "Rencana belum lengkap: isi `summary` dan minimal satu `tasks`.", "The plan is incomplete: fill in `summary` and at least one item in `tasks`.") };
  }
  const files = list(args.files, MAX_ITEMS, 300);
  const notes = list(args.notes, MAX_ITEMS, 500);
  return { summary, tasks, ...(files.length ? { files } : {}), ...(notes.length ? { notes } : {}) };
}

/** System note while planning (model-only). */
export function planModePrompt(): string {
  return [
    "PLAN MODE is on. Do not change anything: writing, editing, deleting or moving files, shell commands, memory and",
    "external tools are blocked by the app. Research only (read files, search, web, ask the user when the request is",
    `unclear), then call ${PLAN_TOOL} once with your plan. After that, reply with one short sentence asking the user to`,
    "review the plan and press Run (or tell you what to change). Do not repeat the plan in the reply text.",
  ].join(" ");
}

/** System note while carrying out an approved plan (model-only). */
export function executePrompt(tasks: string[]): string {
  return [
    "The user approved this plan and pressed Run. Carry it out now, task by task, in order:",
    ...tasks.map((x, i) => `${i + 1}. ${x}`),
    `After finishing each task, call ${PLAN_PROGRESS_TOOL} with the numbers of all tasks finished so far.`,
    "Keep going until every task is finished and ticked; don't stop halfway to ask for permission (the user already approved the plan).",
    "If a task turns out to be impossible or unnecessary, say so in your final answer instead of ticking it.",
  ].join("\n");
}

/** Said once when a plan run tries to stop with tasks still open (model-only). */
export function continuePlanPrompt(open: number[]): string {
  return (
    `[Raffia] Task${open.length > 1 ? "s" : ""} ${open.join(", ")} of the approved plan ${open.length > 1 ? "are" : "is"} not ticked yet. ` +
    `If ${open.length > 1 ? "they still need" : "it still needs"} doing, continue now and call ${PLAN_PROGRESS_TOOL} as you finish. ` +
    "If a task was already done, tick it. If it can't or needn't be done, say so in one or two sentences and stop."
  );
}

/** update_plan: ticks the given task numbers (keeps earlier ticks). Returns the new state + a short note for the model. */
export function tickTasks(done: boolean[], tasks: string[], args: Record<string, unknown>, lang?: UiLang): { done: boolean[]; output: string } {
  const next = [...done];
  const raw = Array.isArray(args.done) ? args.done : args.task !== undefined ? [args.task] : [];
  for (const n of raw) {
    const i = Math.trunc(Number(n)) - 1;
    if (i >= 0 && i < next.length) next[i] = true;
  }
  const count = next.filter(Boolean).length;
  const left = next.findIndex((d) => !d);
  const output =
    left < 0
      ? pick(lang, `Semua ${count} tugas selesai.`, `All ${count} tasks done.`)
      : pick(lang, `${count}/${next.length} tugas selesai. Berikutnya: ${left + 1}. ${tasks[left]}`, `${count}/${next.length} tasks done. Next: ${left + 1}. ${tasks[left]}`);
  return { done: next, output };
}

/** Refusal for a tool that is not allowed while planning. */
export function blockedInPlan(name: string, lang?: UiLang): string {
  return pick(
    lang,
    `Diblokir: mode Rencana aktif, jadi ${name} tidak boleh dipakai. Selesaikan riset, lalu ajukan rencana dengan ${PLAN_TOOL}.`,
    `Blocked: Plan mode is on, so ${name} can't be used. Finish your research, then propose the plan with ${PLAN_TOOL}.`
  );
}
