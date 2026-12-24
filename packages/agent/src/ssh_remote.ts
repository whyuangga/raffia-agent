import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { SshJobInfo, SshTarget, SshTargetInput, SshTestResult, ToolResult, UiLang } from "@raffia/shared";
import { contextMode } from "./access.js";
import type { RaffiaStore } from "./db.js";
import { pick } from "./i18n.js";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";

/**
 * #9 Bekerja di server lain lewat SSH (Remote server execution over SSH).
 *
 * - Runs commands & file tasks on another machine over standard OpenSSH (`ssh`), useful on low-spec laptops.
 * - Supports detached background jobs (`nohup` under `~/.raffia-remote/`) that keep running even when the laptop
 *   lid is closed or Wi-Fi disconnects; Raffia checks their PID, exit code, and output log upon reconnection.
 * - Strict argument validation prevents OpenSSH flag/ProxyCommand injection.
 */

const TARGETS_KEY = "ssh_targets";
const JOBS_KEY = "ssh_jobs";
const MAX_TARGETS = 20;
const MAX_JOBS = 40;
const MAX_OUT = 24_000;

const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,252}$/;
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

export type SshRunner = (
  args: string[],
  opts: { timeoutMs?: number; signal?: AbortSignal }
) => Promise<{ code: number; stdout: string; stderr: string }>;

const defaultSshRunner: SshRunner = (args, opts) =>
  new Promise((resolve) => {
    const child = execFile(
      "ssh",
      args,
      {
        timeout: opts.timeoutMs ?? 60_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const exit = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
        resolve({
          code: exit,
          stdout: String(stdout ?? ""),
          stderr: err && !stderr ? String(err.message ?? "") : String(stderr ?? ""),
        });
      }
    );
    if (opts.signal) {
      const onAbort = () => child.kill();
      if (opts.signal.aborted) child.kill();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }
  });

let activeRunner: SshRunner = defaultSshRunner;
let sshStore: RaffiaStore | null = null;

export function setSshRunnerForTests(fn: SshRunner | null): void {
  activeRunner = fn ?? defaultSshRunner;
}

export function setSshStore(s: RaffiaStore | null): void {
  sshStore = s;
}

export function sshToolEnabled(): boolean {
  return Boolean(sshStore && listSshTargets(sshStore).length > 0);
}

export function sshPrompt(sessionTargetId?: string | null): string {
  if (!sshStore) return "";
  const active = (sessionTargetId ? getSshTarget(sshStore, sessionTargetId) : undefined) ?? getDefaultSshTarget(sshStore);
  if (!active) return "";
  return (
    `Remote SSH server active for this session: ${active.name} (${active.user}@${active.host}:${active.port}, path ${active.remotePath}). ` +
    "Run shell commands, builds, tests, and remote file work on this server with ssh_exec. For heavy/long tasks (builds, training, servers), " +
    "pass background=true so the work keeps running on the remote machine even if the user closes their laptop."
  );
}

/** Single-quote POSIX shell escaping */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function validateSshInput(input: SshTargetInput, lang?: UiLang): Omit<SshTarget, "id"> {
  const host = String(input.host ?? "").trim();
  const user = String(input.user ?? "").trim();
  const name = String(input.name ?? "").trim() || (user ? `${user}@${host}` : host);
  const remotePath = String(input.remotePath ?? "").trim() || "~";
  const port = input.port === undefined ? 22 : Math.round(Number(input.port));
  const keyPath = typeof input.keyPath === "string" && input.keyPath.trim() ? input.keyPath.trim() : undefined;

  if (!host || host.startsWith("-") || !HOST_RE.test(host)) {
    throw new Error(pick(lang, "Alamat host SSH tidak valid.", "Invalid SSH host address."));
  }
  if (!user || user.startsWith("-") || !USER_RE.test(user)) {
    throw new Error(pick(lang, "Nama user SSH tidak valid.", "Invalid SSH username."));
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(pick(lang, "Port SSH harus 1–65535.", "SSH port must be between 1 and 65535."));
  }
  if (keyPath && (keyPath.startsWith("-") || /[\r\n\0]/.test(keyPath))) {
    throw new Error(pick(lang, "Path kunci SSH tidak valid.", "Invalid SSH key path."));
  }
  if (/[\r\n\0]/.test(remotePath)) {
    throw new Error(pick(lang, "Path folder di server tidak valid.", "Invalid remote folder path."));
  }
  return {
    name: name.slice(0, 80),
    host,
    user,
    port,
    remotePath,
    ...(keyPath ? { keyPath } : {}),
    ...(input.isDefault ? { isDefault: true } : {}),
  };
}

export function buildSshArgs(target: SshTarget, remoteCmd: string, connectTimeoutSec = 10): string[] {
  const args: string[] = [
    "-o",
    "BatchMode=yes",
    "-o",
    `ConnectTimeout=${connectTimeoutSec}`,
    "-o",
    "ServerAliveInterval=15",
    "-p",
    String(target.port || 22),
  ];
  if (target.keyPath) {
    args.push("-i", target.keyPath);
  }
  args.push("--", `${target.user}@${target.host}`, remoteCmd);
  return args;
}

function remoteCdExpr(remotePath: string): string {
  const p = remotePath.trim();
  if (!p || p === "~") return "cd ~";
  if (p.startsWith("~/")) return `cd ~/${shQuote(p.slice(2))}`;
  return `cd ${shQuote(p)}`;
}

export function listSshTargets(store: RaffiaStore): SshTarget[] {
  const raw = store.getSetting(TARGETS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as SshTarget[];
    return Array.isArray(parsed) ? parsed.filter((t) => t && typeof t.id === "string" && typeof t.host === "string") : [];
  } catch {
    return [];
  }
}

export function getSshTarget(store: RaffiaStore, id: string | null | undefined): SshTarget | undefined {
  if (!id) return undefined;
  return listSshTargets(store).find((t) => t.id === id);
}

export function getDefaultSshTarget(store: RaffiaStore): SshTarget | undefined {
  return listSshTargets(store).find((t) => t.isDefault);
}

export function saveSshTarget(store: RaffiaStore, input: SshTargetInput, existingId?: string, lang?: UiLang): SshTarget {
  const clean = validateSshInput(input, lang);
  const all = listSshTargets(store);
  const idx = existingId ? all.findIndex((t) => t.id === existingId) : -1;
  if (idx < 0 && all.length >= MAX_TARGETS) {
    throw new Error(pick(lang, `Maksimal ${MAX_TARGETS} server SSH.`, `At most ${MAX_TARGETS} SSH servers.`));
  }
  const saved: SshTarget = { id: existingId && idx >= 0 ? existingId : randomBytes(6).toString("hex"), ...clean };
  if (saved.isDefault) {
    for (const t of all) t.isDefault = false;
  }
  if (idx >= 0) all[idx] = saved;
  else all.push(saved);
  store.setSetting(TARGETS_KEY, JSON.stringify(all));
  return saved;
}

export function deleteSshTarget(store: RaffiaStore, id: string): boolean {
  const all = listSshTargets(store);
  const next = all.filter((t) => t.id !== id);
  if (next.length === all.length) return false;
  store.setSetting(TARGETS_KEY, JSON.stringify(next));
  return true;
}

export async function testSshTarget(target: SshTarget, lang?: UiLang, runner: SshRunner = activeRunner): Promise<SshTestResult> {
  const start = Date.now();
  const cmd = `mkdir -p ${target.remotePath === "~" ? "~" : target.remotePath.startsWith("~/") ? `~/${shQuote(target.remotePath.slice(2))}` : shQuote(target.remotePath)} && ${remoteCdExpr(target.remotePath)} && uname -sr && pwd`;
  const res = await runner(buildSshArgs(target, cmd, 8), { timeoutMs: 12_000 });
  const latencyMs = Date.now() - start;
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 240);
    return {
      ok: false,
      latencyMs,
      message: pick(
        lang,
        `Gagal tersambung ke ${target.user}@${target.host}${detail ? `: ${detail}` : ""}`,
        `Could not connect to ${target.user}@${target.host}${detail ? `: ${detail}` : ""}`
      ),
    };
  }
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
  const remoteOs = lines[0] ?? "SSH OK";
  return {
    ok: true,
    latencyMs,
    remoteOs,
    message: pick(
      lang,
      `Tersambung ke ${target.user}@${target.host} (${remoteOs}, ${latencyMs} ms).`,
      `Connected to ${target.user}@${target.host} (${remoteOs}, ${latencyMs} ms).`
    ),
  };
}

export async function runSshCommand(
  target: SshTarget,
  command: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; runner?: SshRunner; lang?: UiLang } = {}
): Promise<{ exitCode: number; output: string }> {
  const remote = `${remoteCdExpr(target.remotePath)} && ${command}`;
  const res = await (opts.runner ?? activeRunner)(buildSshArgs(target, remote, 10), {
    timeoutMs: opts.timeoutMs ?? 120_000,
    signal: opts.signal,
  });
  const combined = [res.stdout, res.stderr].filter(Boolean).join(res.stdout && res.stderr ? "\n" : "");
  const trimmed =
    combined.length > MAX_OUT
      ? `${combined.slice(0, MAX_OUT)}\n${pick(opts.lang, "… [output dipotong]", "… [output truncated]")}`
      : combined;
  return { exitCode: res.code, output: trimmed };
}

interface StoredJob {
  id: string;
  targetId: string;
  command: string;
  pid?: number;
  startedAt: number;
  running?: boolean;
  exitCode?: number | null;
  outputTail?: string;
}

function loadJobs(store: RaffiaStore): StoredJob[] {
  const raw = store.getSetting(JOBS_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as StoredJob[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveJobs(store: RaffiaStore, jobs: StoredJob[]): void {
  store.setSetting(JOBS_KEY, JSON.stringify(jobs.slice(0, MAX_JOBS)));
}

/**
 * Starts a detached job on the remote server via `nohup` so closing the laptop lid or losing Wi-Fi
 * will NOT terminate the build/script. Logs and exit code stay under `~/.raffia-remote/<id>.*`.
 */
export async function startSshDetachedJob(
  store: RaffiaStore,
  target: SshTarget,
  command: string,
  lang?: UiLang,
  runner: SshRunner = activeRunner
): Promise<SshJobInfo> {
  const id = randomBytes(5).toString("hex");
  const dir = "$HOME/.raffia-remote";
  const inner = `${remoteCdExpr(target.remotePath)} && (${command}); echo $? > "${dir}/${id}.exit"`;
  const launch = `mkdir -p "${dir}" && nohup sh -c ${shQuote(inner)} </dev/null >"${dir}/${id}.log" 2>&1 & pid=$!; echo "$pid" > "${dir}/${id}.pid"; echo "$pid"`;
  const res = await runner(buildSshArgs(target, launch, 10), { timeoutMs: 20_000 });
  if (res.code !== 0) {
    throw new Error(
      pick(
        lang,
        `Gagal memulai tugas latar di ${target.name}: ${(res.stderr || res.stdout).trim().slice(0, 200)}`,
        `Failed to start background job on ${target.name}: ${(res.stderr || res.stdout).trim().slice(0, 200)}`
      )
    );
  }
  const pid = Number.parseInt(res.stdout.trim().split(/\s+/).pop() ?? "", 10);
  const startedAt = Date.now();
  const jobs = loadJobs(store);
  jobs.unshift({ id, targetId: target.id, command: command.slice(0, 400), ...(Number.isFinite(pid) ? { pid } : {}), startedAt });
  saveJobs(store, jobs);
  return {
    id,
    targetId: target.id,
    command,
    ...(Number.isFinite(pid) ? { pid } : {}),
    startedAt,
    running: true,
  };
}

export async function checkSshJob(
  store: RaffiaStore,
  jobId: string,
  lang?: UiLang,
  runner: SshRunner = activeRunner
): Promise<SshJobInfo> {
  const cleanId = jobId.replace(/[^a-f0-9]/gi, "");
  const job = loadJobs(store).find((j) => j.id === cleanId);
  if (!job) {
    throw new Error(pick(lang, `Tugas SSH ${jobId} tidak ditemukan.`, `SSH job ${jobId} not found.`));
  }
  const target = getSshTarget(store, job.targetId);
  if (!target) {
    throw new Error(pick(lang, "Server SSH untuk tugas ini sudah dihapus.", "The SSH server for this job was removed."));
  }
  const dir = "$HOME/.raffia-remote";
  const probe = `pid=$(cat "${dir}/${cleanId}.pid" 2>/dev/null || true); ` +
    `if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then state=RUNNING; else state=DONE; fi; ` +
    `ec=$(cat "${dir}/${cleanId}.exit" 2>/dev/null || true); ` +
    `echo "__STATE__:$state:$ec"; tail -c 8000 "${dir}/${cleanId}.log" 2>/dev/null || true`;
  const res = await runner(buildSshArgs(target, probe, 10), { timeoutMs: 15_000 });
  if (res.code !== 0) {
    throw new Error(
      pick(
        lang,
        `Gagal mengecek tugas SSH: ${(res.stderr || res.stdout).trim().slice(0, 200)}`,
        `Failed to check SSH job: ${(res.stderr || res.stdout).trim().slice(0, 200)}`
      )
    );
  }
  const nl = res.stdout.indexOf("\n");
  const head = nl >= 0 ? res.stdout.slice(0, nl) : res.stdout;
  const tail = nl >= 0 ? res.stdout.slice(nl + 1) : "";
  const m = /^__STATE__:(RUNNING|DONE):(.*)$/.exec(head.trim());
  const running = m?.[1] === "RUNNING";
  const exitRaw = m?.[2]?.trim() ?? "";
  const exitCode = exitRaw !== "" && !Number.isNaN(Number(exitRaw)) ? Number(exitRaw) : null;
  const outputTail = tail.trim();
  const updatedJobs = loadJobs(store).map((j) =>
    j.id === job.id ? { ...j, running, exitCode, outputTail: outputTail.slice(-4000) } : j
  );
  saveJobs(store, updatedJobs);
  return {
    id: job.id,
    targetId: job.targetId,
    command: job.command,
    ...(job.pid ? { pid: job.pid } : {}),
    startedAt: job.startedAt,
    running,
    exitCode,
    outputTail,
  };
}

export function listStoredSshJobs(store: RaffiaStore): SshJobInfo[] {
  return loadJobs(store).map((j) => ({
    id: j.id,
    targetId: j.targetId,
    command: j.command,
    ...(j.pid ? { pid: j.pid } : {}),
    startedAt: j.startedAt,
    running: j.running !== undefined ? j.running : true,
    ...(j.exitCode !== undefined ? { exitCode: j.exitCode } : {}),
    ...(j.outputTail !== undefined ? { outputTail: j.outputTail } : {}),
  }));
}

/** Removes a single tracked SSH background job, or clears all finished jobs when `jobId` is omitted. */
export function deleteSshJob(store: RaffiaStore, jobId?: string): void {
  const jobs = loadJobs(store);
  const kept = jobId ? jobs.filter((j) => j.id !== jobId) : jobs.filter((j) => j.running !== false);
  saveJobs(store, kept);
}

export const sshToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "ssh_exec",
      description:
        "Jalankan perintah di server lain lewat SSH (#9). Pakai `background: true` untuk pekerjaan panjang (build besar, training, server) supaya tetap berjalan di server walau laptop ditutup.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Perintah shell yang dijalankan di folder proyek server SSH" },
          target_id: { type: "string", description: "ID server SSH (kosong = pakai server sesi ini atau server utama)" },
          background: { type: "boolean", description: "true = jalankan terlepas (nohup) supaya tetap jalan walau laptop ditutup" },
          job_id: { type: "string", description: "Isi untuk mengecek status & log tugas latar yang sudah dimulai sebelumnya" },
        },
      },
    },
  },
];

export async function runSshTool(
  storeOrNull: RaffiaStore | null,
  args: Record<string, unknown>,
  ctx: ToolContext,
  sessionTargetId?: string | null
): Promise<ToolResult> {
  const store = storeOrNull ?? sshStore;
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  if (!store) {
    return { output: L("Penyimpanan SSH belum siap.", "SSH store is not initialized.") };
  }
  const convTargetId =
    sessionTargetId !== undefined && sessionTargetId !== null
      ? sessionTargetId
      : ctx.sshTargetId
        ? ctx.sshTargetId
        : ctx.chat?.conversationId
          ? store.getConversation(ctx.chat.conversationId)?.sshTargetId
          : null;
  const jobId = typeof args.job_id === "string" ? args.job_id.trim() : "";
  if (jobId) {
    try {
      const info = await checkSshJob(store, jobId, ctx.lang);
      const statusText = info.running
        ? L("masih berjalan di server", "still running on the server")
        : L(`selesai (kode keluar ${info.exitCode ?? "?"})`, `finished (exit code ${info.exitCode ?? "?"})`);
      return {
        output: `[SSH job ${info.id}] ${statusText}\n${info.outputTail || L("(belum ada output)", "(no output yet)")}`,
      };
    } catch (e) {
      return { output: (e as Error).message };
    }
  }

  const argTarget =
    typeof args.target_id === "string" && args.target_id.trim()
      ? args.target_id.trim()
      : typeof args.target === "string" && args.target.trim()
        ? args.target.trim()
        : "";
  const targetId = argTarget || convTargetId;
  const target = (targetId ? getSshTarget(store, targetId) : undefined) ?? getDefaultSshTarget(store) ?? listSshTargets(store)[0];
  if (!target) {
    return {
      output: L(
        "Belum ada server SSH yang diatur. Tambahkan dulu di Settings → Server SSH.",
        "No SSH server is configured yet. Add one in Settings → SSH Server."
      ),
    };
  }
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) {
    return { output: L("Isi `command` atau `job_id`.", "Provide `command` or `job_id`.") };
  }

  const mode = contextMode(ctx);
  if (mode !== "danger-full-access") {
    if (!ctx.confirm) {
      return { output: L("Perintah SSH diblokir di mode ini tanpa konfirmasi.", "SSH command requires confirmation in this mode.") };
    }
    const ok = await ctx.confirm(
      "ssh_exec",
      "exec",
      { command, target: `${target.user}@${target.host}` },
      L(`Jalankan perintah di server SSH ${target.name} (${target.user}@${target.host})`, `Run command on SSH server ${target.name} (${target.user}@${target.host})`)
    );
    if (!ok) return { output: L("Dibatalkan oleh pengguna.", "Cancelled by user.") };
  }

  try {
    if (args.background === true) {
      const job = await startSshDetachedJob(store, target, command, ctx.lang);
      return {
        output: L(
          `Tugas dimulai di latar belakang pada ${target.name} (ID: ${job.id}${job.pid ? `, PID ${job.pid}` : ""}). Pekerjaan tetap berjalan di server walau laptop ditutup. Cek kapan saja dengan ssh_exec(job_id="${job.id}").`,
          `Background job started on ${target.name} (ID: ${job.id}${job.pid ? `, PID ${job.pid}` : ""}). It keeps running on the server even if you close your laptop. Check anytime with ssh_exec(job_id="${job.id}").`
        ),
      };
    }
    const res = await runSshCommand(target, command, { signal: ctx.signal, lang: ctx.lang });
    return {
      output: `[${target.user}@${target.host}:${target.remotePath} · exit ${res.exitCode}]\n${res.output || L("(tanpa output)", "(no output)")}`,
    };
  } catch (e) {
    return { output: (e as Error).message };
  }
}
