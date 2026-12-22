/**
 * /goal (plan item 28): Raffia keeps working until a separate checker agrees the goal is reached.
 *
 * One round = one reply of the agent + one check. The checker is a separate model call without tools that reads
 * the goal, what happened since it started, and (optionally) the result of the workspace's test command, and
 * answers done / not done + what is missing. Not done → the app sends the next round with what is missing.
 * Limits: rounds (Settings → Agent loop) and tokens; at a limit (or Stop) the goal pauses and "Lanjutkan" goes on
 * where it was (the state is saved on the session).
 */
import type { AgentLoopSettings, CallUsage, GoalState, UiLang } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { buildTranscript } from "./compact.js";
import { streamChat, type LlmEndpoint, type StreamChatFn } from "./llm.js";
import { pick } from "./i18n.js";

export const GOAL_TEXT_MAX = 4_000;
/** The transcript the checker reads (characters) */
const CHECK_TRANSCRIPT_CHARS = 40_000;
const CHECK_OUTPUT_CHARS = 4_000;

const totalTokens = (u: { input: number; output: number } | undefined) => (u ? u.input + u.output : 0);

export function startGoal(text: string, check: boolean, startId: number, usedTokens: number, s: AgentLoopSettings, now = Date.now()): GoalState {
  return {
    text: text.trim().slice(0, GOAL_TEXT_MAX),
    check,
    status: "running",
    rounds: 0,
    maxRounds: s.goalMaxRounds,
    tokensAtStart: usedTokens,
    maxTokens: s.goalMaxTokens,
    startId,
    startedAt: now,
    updatedAt: now,
  };
}

/** For the agent's system prompt while a goal runs */
export function goalPrompt(g: GoalState): string {
  return (
    "## Goal mode (/goal)\n" +
    `The user set this goal: ${g.text}\n` +
    "Keep working until it is fully reached; do not stop at a plan or a partial result and do not ask for confirmation unless truly blocked. " +
    "After each reply a separate checker reviews the work" +
    (g.check ? " and runs the project's tests" : "") +
    " and tells you what is still missing." +
    (g.missing ? `\nThe checker's last note: ${g.missing}` : "")
  );
}

export const GOAL_CHECK_PROMPT =
  "You are an independent, strict reviewer. Decide whether the user's goal has been fully reached, based only on the conversation " +
  "(the agent's replies and its tool calls/results) and the test result if given. Claims without evidence do not count. " +
  "Failing tests mean not done. Reply with JSON only, no other text: " +
  '{"done": true or false, "reason": "one or two short sentences", "missing": "what is still missing or wrong (empty when done)"}. ' +
  "Write reason and missing in the language of the goal.";

export interface GoalVerdict {
  done: boolean;
  reason: string;
  missing: string;
}

/** The checker's answer: JSON (also inside a code fence or with text around it); else a best guess from the words */
export function parseVerdict(text: string): GoalVerdict | null {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const j = JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof j.done === "boolean" || typeof j.done === "string") {
        return {
          done: j.done === true || j.done === "true",
          reason: typeof j.reason === "string" ? j.reason.trim().slice(0, 600) : "",
          missing: typeof j.missing === "string" ? j.missing.trim().slice(0, 1_000) : "",
        };
      }
    } catch {
      /* not JSON: below */
    }
  }
  const m = /"?done"?\s*[:=]\s*(true|false)/i.exec(clean);
  if (m) return { done: m[1].toLowerCase() === "true", reason: clean.slice(0, 300), missing: "" };
  return null;
}

export interface GoalCheckInput {
  store: RaffiaStore;
  convId: string;
  goal: GoalState;
  model: string;
  endpoint?: LlmEndpoint;
  streamFn?: StreamChatFn;
  signal?: AbortSignal;
  settings: AgentLoopSettings;
  /** The test command result, when the goal runs it */
  test?: { command: string; ok: boolean; exitCode: number | null; output: string } | null;
  onUsage?: (u: CallUsage) => void;
  lang?: UiLang;
}

/** One check: a model call without tools. Throws when the model fails or answers something unreadable. */
export async function checkGoal(o: GoalCheckInput): Promise<GoalVerdict> {
  const rows = o.store.getMessageRows(o.convId).filter((r) => r.id >= o.goal.startId);
  const transcript = rows.length ? buildTranscript(rows, CHECK_TRANSCRIPT_CHARS) : "(nothing yet)";
  const test = o.test
    ? `\n\nTest command: ${o.test.command}\nResult: ${o.test.ok ? "passed" : `FAILED (exit ${o.test.exitCode ?? "?"})`}\nOutput (end):\n${o.test.output.slice(-CHECK_OUTPUT_CHARS)}`
    : "";
  const streamFn = o.streamFn ?? streamChat;
  let text = "";
  let done = "";
  const stream = streamFn(
    [
      { role: "system", content: GOAL_CHECK_PROMPT },
      { role: "user", content: `Goal:\n${o.goal.text}\n\nConversation since the goal was set:\n${transcript}${test}` },
    ],
    [],
    o.model,
    o.signal,
    o.endpoint,
    { temperature: o.settings.temperature, maxTokens: null }
  );
  for await (const chunk of stream) {
    if (chunk.type === "text" && chunk.text) text += chunk.text;
    else if (chunk.type === "done" && chunk.text) done = chunk.text;
    else if (chunk.type === "usage" && chunk.usage) o.onUsage?.(chunk.usage);
  }
  const verdict = parseVerdict(text || done);
  if (!verdict) throw new Error(pick(o.lang, "jawaban pemeriksa tidak bisa dibaca", "the checker's answer could not be read"));
  // Failing tests are never "done", whatever the model says
  if (o.test && !o.test.ok && verdict.done) {
    return { done: false, reason: verdict.reason, missing: verdict.missing || pick(o.lang, `Tes masih gagal (${o.test.command}).`, `The tests still fail (${o.test.command}).`) };
  }
  return verdict;
}

/** The state after a check: done, another round, or paused at a limit */
export function afterCheck(g: GoalState, v: GoalVerdict, usedTokens: number, test: GoalCheckInput["test"], now = Date.now()): GoalState {
  const rounds = g.rounds + 1;
  const base: GoalState = {
    ...g,
    rounds,
    verdict: v.reason || undefined,
    missing: v.done ? undefined : v.missing || v.reason || undefined,
    ...(test ? { checkCommand: test.command, checkOk: test.ok } : {}),
    updatedAt: now,
  };
  if (v.done) return { ...base, status: "done" };
  const overRounds = rounds >= g.maxRounds;
  const overTokens = g.maxTokens !== null && usedTokens - g.tokensAtStart >= g.maxTokens;
  return { ...base, status: overRounds || overTokens ? "paused" : "running" };
}

/** Why a goal paused (for the bar under the chat) */
export function pauseReason(g: GoalState, usedTokens: number, lang?: UiLang): string {
  if (g.maxTokens !== null && usedTokens - g.tokensAtStart >= g.maxTokens) return pick(lang, "Batas token target tercapai.", "The goal's token limit was reached.");
  if (g.rounds >= g.maxRounds) return pick(lang, `Batas ${g.maxRounds} putaran tercapai.`, `The limit of ${g.maxRounds} rounds was reached.`);
  return pick(lang, "Dihentikan.", "Stopped.");
}

/** The message that starts the next round */
export function nextRoundPrompt(g: GoalState, lang?: UiLang): string {
  const missing = g.missing ? `\n${pick(lang, "Yang masih kurang", "Still missing")}: ${g.missing}` : "";
  return `🎯 ${pick(lang, `Pemeriksa: target belum tercapai (putaran ${g.rounds}/${g.maxRounds}).`, `Checker: the goal is not reached yet (round ${g.rounds}/${g.maxRounds}).`)}${missing}\n${pick(lang, "Lanjutkan sampai selesai.", "Keep going until it's done.")}`;
}

/** The message after "Lanjutkan" on a paused goal */
export function resumePrompt(g: GoalState, lang?: UiLang): string {
  const missing = g.missing ? `\n${pick(lang, "Yang masih kurang", "Still missing")}: ${g.missing}` : "";
  return `🎯 ${pick(lang, "Lanjutkan target", "Continue the goal")}: ${g.text}${missing}`;
}

/** "Lanjutkan" on a paused goal: new rounds and a new token budget from now on */
export function resumeGoal(g: GoalState, usedTokens: number, s: AgentLoopSettings, now = Date.now()): GoalState {
  return { ...g, status: "running", rounds: 0, maxRounds: s.goalMaxRounds, tokensAtStart: usedTokens, maxTokens: s.goalMaxTokens, updatedAt: now };
}

export { totalTokens as goalTokensUsed };
