/**
 * Verification summary card (#29) + post-edit automatic rules (#6).
 * Tracks build/test/lint/typecheck commands run during a file-editing turn, marks checks stale when
 * files are modified again afterwards, and runs optional post-edit commands/tests automatically.
 */
import type { TurnCheckItem, TurnChecks, UiLang } from "@raffia/shared";
import type { StepRecord } from "./agent.js";
import { headTail, matchesExtraBlock } from "./shell.js";
import { runCheck } from "./check.js";
import { getSettings } from "./settings.js";
import { pick } from "./i18n.js";

const CHECK_CMD_RE = new RegExp(
  [
    "\\b(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:test|t|build|typecheck|lint|check|verify|ci)\\b",
    "\\bnpx\\s+(?:--no-install\\s+)?(?:vitest|jest|tsc|eslint|biome|playwright|mocha|ava|tap|c8)\\b",
    "\\b(?:vitest|jest|pytest|phpunit|rspec|mocha|cargo\\s+(?:test|check|build|clippy)|go\\s+(?:test|build|vet)|deno\\s+(?:test|check|lint)|composer\\s+test)\\b",
    "\\bpython\\d*(?:\\.\\d+)?\\s+-m\\s+(?:pytest|unittest|mypy|flake8|ruff)\\b",
    "\\b(?:mvn\\s+(?:test|compile|verify|package)|(?:\\./)?gradlew(?:\\.bat)?\\s+(?:test|check|build|assemble\\w*)|make\\s+(?:test|check|build)|ruff\\s+check|mypy|tsc)\\b",
  ].join("|"),
  "i"
);

const EDIT_TOOLS = new Set(["write_file", "edit_file", "multi_edit", "delete_file", "move_file"]);

/** Basic destructive check for user-configured post-edit hooks (defense in depth) */
const HOOK_DESTRUCTIVE = /\b(rm\s+-rf\s+(\/|~|\$HOME)|mkfs|Format-Volume|Clear-Disk|shutdown|reboot)\b/i;

export function isCheckLikeCommand(command: string): boolean {
  const c = command.trim();
  if (!c) return false;
  return CHECK_CMD_RE.test(c);
}

export function parseShellStepResult(output: string): { status: "passed" | "failed"; exitCode: number | null } | null {
  const text = output.trim();
  if (/\[(?:dibatalkan|cancelled)\]\s*$/i.test(text)) return null;
  const exitMatch = /\[exit\s+(-?\d+)(?:\s*·\s*[\d.]+s)?\](?:\s*$|\n)/i.exec(text);
  if (exitMatch) {
    const code = Number(exitMatch[1]);
    return { status: code === 0 ? "passed" : "failed", exitCode: code };
  }
  if (/\[(?:dihentikan:\s*melewati batas waktu|stopped:\s*exceeded the)/i.test(text)) {
    return { status: "failed", exitCode: null };
  }
  if (/^Error:\s/i.test(text)) {
    return { status: "failed", exitCode: null };
  }
  return { status: "passed", exitCode: 0 };
}

/**
 * Extracts build/test commands executed by the agent during a turn, marking any check `stale: true`
 * if a subsequent tool step modified files after that check ran.
 */
export function extractAgentChecks(steps: readonly StepRecord[], lang?: UiLang): TurnCheckItem[] {
  const items: TurnCheckItem[] = [];
  // Pair assistant tool calls with their tool results in order
  const pendingByCall = new Map<string, { name: string; args: Record<string, unknown> }>();
  let lastAnon: { name: string; args: Record<string, unknown> } | null = null;

  for (const s of steps) {
    if (s.role === "assistant" && s.toolName) {
      const entry = { name: s.toolName, args: s.toolArgs ?? {} };
      if (s.toolCallId) pendingByCall.set(s.toolCallId, entry);
      lastAnon = entry;
      continue;
    }
    if (s.role !== "tool") continue;
    const call = (s.toolCallId ? pendingByCall.get(s.toolCallId) : undefined) ?? lastAnon;
    if (s.toolCallId) pendingByCall.delete(s.toolCallId);
    lastAnon = null;
    if (!call) continue;
    if (s.outcome === "declined" || s.outcome === "expired" || s.outcome === "stopped") continue;

    const editedHere = EDIT_TOOLS.has(call.name) || Boolean(s.diffs && s.diffs.length > 0);
    if (editedHere && items.length > 0) {
      for (const prev of items) prev.stale = true;
    }

    if (call.name === "shell") {
      const cmd = typeof call.args.command === "string" ? call.args.command.trim() : "";
      if (cmd && isCheckLikeCommand(cmd)) {
        const parsed = parseShellStepResult(s.toolResult ?? "");
        if (parsed) {
          const out = headTail((s.toolResult ?? "").trim(), 2000, lang);
          const emptyNote = pick(lang, "(tidak ada output)", "(no output)");
          // Deduplicate consecutive identical command runs if earlier one is superseded
          items.push({
            command: cmd.slice(0, 240),
            status: parsed.status,
            exitCode: parsed.exitCode,
            ...(out && out !== emptyNote ? { output: out } : {}),
            origin: "agent",
          });
        }
      }
    }
  }
  return items;
}

/** Runs the user's configured `afterEditCommand` (#6), returning a `TurnCheckItem` (or null if skipped/cancelled). */
export async function runAfterEditHook(
  command: string,
  workDir: string,
  opts: { signal?: AbortSignal; lang?: UiLang }
): Promise<TurnCheckItem | null> {
  const clean = command.trim();
  if (!clean) return null;
  const shellSettings = getSettings().shell;
  if (HOOK_DESTRUCTIVE.test(clean) || matchesExtraBlock(clean, shellSettings.blockedPatterns)) {
    return {
      command: clean.slice(0, 240),
      status: "failed",
      exitCode: null,
      output: "Blocked by shell safety rules.",
      origin: "auto",
    };
  }
  const r = await runCheck(clean, workDir, {
    shell: shellSettings,
    signal: opts.signal,
    timeoutMs: Math.min(shellSettings.timeoutMs || 60_000, 5 * 60_000),
    lang: opts.lang,
  });
  if (r.cancelled) return null;
  return {
    command: clean.slice(0, 240),
    status: r.ok ? "passed" : "failed",
    exitCode: r.exitCode,
    durationMs: r.durationMs,
    ...(r.output ? { output: headTail(r.output, 3000, opts.lang) } : {}),
    origin: "auto",
  };
}

/**
 * Builds the final `TurnChecks` summary for a reply that changed files:
 * includes agent-run build/test steps, auto post-edit hooks (#6), and an `"unchecked"` entry when no
 * fresh check ran after the last edit (#29).
 */
export function buildTurnChecks(
  items: TurnCheckItem[],
  filesChanged: boolean,
  suggestedCommand?: string | null
): TurnChecks | null {
  if (!filesChanged && items.length === 0) return null;
  const next = items.map((x) => ({ ...x }));
  const hasFreshCheck = next.some((x) => !x.stale && (x.status === "passed" || x.status === "failed"));
  if (filesChanged && !hasFreshCheck) {
    next.push({
      command: (suggestedCommand ?? "").trim(),
      status: "unchecked",
    });
  }
  return {
    items: next,
    ...(suggestedCommand ? { suggestedCommand } : {}),
    updatedAt: Date.now(),
  };
}

/** Marks all passed/failed items in `checks` as `stale: true` (used when later edits modify files). */
export function markChecksStale(checks: TurnChecks): TurnChecks {
  let changed = false;
  const items = checks.items.map((it) => {
    if ((it.status === "passed" || it.status === "failed") && !it.stale) {
      changed = true;
      return { ...it, stale: true };
    }
    return it;
  });
  return changed ? { ...checks, items } : checks;
}
