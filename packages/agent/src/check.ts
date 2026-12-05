import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import type { CheckSource, ShellSettings } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { killTree, resolveShell, spawnInShell } from "./shells.js";
import { headTail } from "./shell.js";
import type { UiLang } from "@raffia/shared";

/**
 * "Cek sekarang": after the agent changed files, the user runs the project's tests with one click.
 * The command is typed per workspace (workspace menu) or guessed from the project files.
 */

/** Settings key: { [folderId | "default"]: command } — included in backups like every setting */
const COMMANDS_KEY = "check_commands";
export const CHECK_COMMAND_MAX = 500;
export const CHECK_TIMEOUT_MS = 10 * 60_000;
export const CHECK_OUTPUT_MAX = 8_000;

const keyOf = (folderId: string | null | undefined) => folderId || "default";

function readCommands(store: RaffiaStore): Record<string, string> {
  try {
    const v = JSON.parse(store.getSetting(COMMANDS_KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== ""));
  } catch {
    return {};
  }
}

/** The command typed for a workspace ("" = none) */
export function getCheckCommand(store: RaffiaStore, folderId: string | null | undefined): string {
  return readCommands(store)[keyOf(folderId)] ?? "";
}

/** "" removes it (back to the guess) */
export function setCheckCommand(store: RaffiaStore, folderId: string | null | undefined, command: string): string {
  const all = readCommands(store);
  const clean = command.replace(/[\r\n]+/g, " ").trim().slice(0, CHECK_COMMAND_MAX);
  if (clean) all[keyOf(folderId)] = clean;
  else delete all[keyOf(folderId)];
  store.setSetting(COMMANDS_KEY, JSON.stringify(all));
  return clean;
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const readText = (p: string): string => {
  try {
    return statSync(p).size > 2_000_000 ? "" : readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const readJson = (p: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(readText(p)) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** npm's placeholder from `npm init`: not a real test script */
const NPM_PLACEHOLDER = /no test specified/i;

/** The usual test command of the project in `dir`, or null when nothing is recognised. */
export function guessCheckCommand(dir: string, platform: NodeJS.Platform = process.platform): string | null {
  const at = (name: string) => path.join(dir, name);

  const pkg = readJson(at("package.json"));
  const scripts = pkg?.scripts && typeof pkg.scripts === "object" ? (pkg.scripts as Record<string, unknown>) : null;
  const test = typeof scripts?.test === "string" ? scripts.test.trim() : "";
  if (test && !NPM_PLACEHOLDER.test(test)) {
    if (isFile(at("bun.lockb")) || isFile(at("bun.lock"))) return "bun run test";
    if (isFile(at("pnpm-lock.yaml"))) return "pnpm test";
    if (isFile(at("yarn.lock"))) return "yarn test";
    return "npm test";
  }
  if (isFile(at("deno.json")) || isFile(at("deno.jsonc"))) return "deno test";
  if (isFile(at("Cargo.toml"))) return "cargo test";
  if (isFile(at("go.mod"))) return "go test ./...";

  const pyproject = readText(at("pyproject.toml"));
  const python =
    isFile(at("pytest.ini")) ||
    isFile(at("tox.ini")) ||
    isFile(at("conftest.py")) ||
    /pytest/.test(pyproject) ||
    /\[tool:pytest\]/.test(readText(at("setup.cfg"))) ||
    ((pyproject !== "" || isFile(at("setup.py")) || isFile(at("requirements.txt"))) && isDir(at("tests")));
  if (python) return "pytest";

  const composer = readJson(at("composer.json"));
  if (composer?.scripts && typeof composer.scripts === "object" && "test" in (composer.scripts as object)) return "composer test";
  if (isFile(at("pom.xml"))) return "mvn test";
  if (isFile(at("gradlew")) || isFile(at("gradlew.bat"))) return platform === "win32" ? "gradlew.bat test" : "./gradlew test";
  const makefile = ["Makefile", "makefile", "GNUmakefile"].map(at).find(isFile);
  if (makefile && /^test\s*:/m.test(readText(makefile))) return "make test";
  return null;
}

/** The command for a workspace + where it comes from (null = nothing to run) */
export function resolveCheckCommand(
  store: RaffiaStore,
  folderId: string | null | undefined,
  dir: string
): { command: string; source: CheckSource } | null {
  const custom = getCheckCommand(store, folderId);
  if (custom) return { command: custom, source: "custom" };
  const guessed = existsSync(dir) ? guessCheckCommand(dir) : null;
  return guessed ? { command: guessed, source: "guess" } : null;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

export interface RunCheckResult {
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  timedOut: boolean;
  cancelled: boolean;
}

/** Runs the test command in the user's shell (Settings → Shell), non-interactively, and keeps the output. */
export function runCheck(
  command: string,
  cwd: string,
  opts: { shell: Pick<ShellSettings, "shell" | "shellPath">; signal?: AbortSignal; timeoutMs?: number; lang?: UiLang }
): Promise<RunCheckResult> {
  const sh = resolveShell(opts.shell);
  const timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS;
  const started = Date.now();
  // Large outputs: keep a generous head and the latest tail (test runners print the failures last)
  const HEAD = 200_000;
  let head = "";
  let tail = "";
  let dropped = false;
  const push = (d: string) => {
    if (head.length < HEAD) {
      const room = HEAD - head.length;
      head += d.slice(0, room);
      d = d.slice(room);
    }
    if (!d) return;
    tail += d;
    if (tail.length > HEAD) {
      tail = tail.slice(-HEAD);
      dropped = true;
    }
  };

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const isWin = process.platform === "win32";
    let child: ChildProcess;
    const finish = (code: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      let text = stripAnsi(head + (dropped ? "\n…\n" : "") + tail).replace(/\r\n?/g, "\n").trim();
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        text = `Error: ${missing ? `shell ${sh.label} (${sh.path})` : error.message}${text ? `\n${text}` : ""}`;
      }
      const cancelled = Boolean(opts.signal?.aborted) && !timedOut;
      resolve({
        ok: !error && !timedOut && !cancelled && code === 0,
        exitCode: error || timedOut ? null : code,
        durationMs: Date.now() - started,
        output: headTail(text, CHECK_OUTPUT_MAX, opts.lang),
        timedOut,
        cancelled,
      });
    };
    const kill = () => {
      if (!child) return;
      killTree(child, "SIGTERM");
      if (!isWin) setTimeout(() => killTree(child, "SIGKILL"), 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    try {
      child = spawnInShell(sh, command, {
        cwd,
        detached: !isWin, // own process group so the whole tree can be killed
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        // Test runners: run once (no watch mode), no colours, no prompts
        env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", npm_config_color: "false" },
      });
    } catch (e) {
      finish(null, e as Error);
      return;
    }
    if (opts.signal?.aborted) kill();
    else opts.signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.setEncoding("utf8").on("data", push);
    child.stderr?.setEncoding("utf8").on("data", push);
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}
