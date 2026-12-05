import { randomBytes } from "node:crypto";
import { describeWhen, type AccessMode, type ScheduledTask, type ScheduledTaskInput, type ScheduleWhen, type ToolResult, type UiLang } from "@raffia/shared";
import { contextMode, MODE_LABEL, normalizeAccessMode } from "./access.js";
import type { RaffiaStore } from "./db.js";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { errMsg, pick } from "./i18n.js";

/**
 * Scheduled tasks: a prompt the agent runs on its own ("tiap pagi jam 7 ringkas berita teknologi").
 * Each run becomes a new chat. Times are the server's local time (the desktop app = the user's PC).
 * Stored in the settings table (key "schedules"); the server ticks every 30 s while it is running.
 * Runs missed while Raffia was off are caught up once if they are less than CATCH_UP_MS late.
 */

const STORE_KEY = "schedules";
export const MAX_TASKS = 50;
export const MIN_INTERVAL_MINUTES = 15;
const CATCH_UP_MS = 12 * 60 * 60 * 1000;
const RUN_TIMEOUT_MS = 15 * 60 * 1000;

export class ScheduleError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- time

const pad = (n: number) => String(n).padStart(2, "0");

function parseTime(t: unknown): { h: number; m: number } | null {
  const x = /^(\d{1,2})[:.](\d{2})$/.exec(String(t ?? "").trim());
  if (!x) return null;
  const h = Number(x[1]);
  const m = Number(x[2]);
  return h < 24 && m < 60 ? { h, m } : null;
}

function parseLocal(at: unknown): number | null {
  const x = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})$/.exec(String(at ?? "").trim());
  if (!x) return null;
  const d = new Date(Number(x[1]), Number(x[2]) - 1, Number(x[3]), Number(x[4]), Number(x[5]), 0, 0);
  return Number.isNaN(d.getTime()) || d.getMonth() !== Number(x[2]) - 1 ? null : d.getTime();
}

export function localDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Next run strictly after `after` (null = never again). */
export function nextRun(when: ScheduleWhen, after: number): number | null {
  if (when.kind === "interval") return after + when.minutes * 60_000;
  if (when.kind === "once") {
    const t = parseLocal(when.at);
    return t !== null && t > after ? t : null;
  }
  const tm = parseTime(when.time);
  if (!tm) return null;
  const d = new Date(after);
  d.setHours(tm.h, tm.m, 0, 0);
  for (let i = 0; i < 8; i++) {
    if (d.getTime() > after && (when.days.length === 0 || when.days.includes(d.getDay()))) return d.getTime();
    d.setDate(d.getDate() + 1);
    d.setHours(tm.h, tm.m, 0, 0);
  }
  return null;
}

export { describeWhen };

export function normalizeWhen(v: unknown): ScheduleWhen {
  const x = (v ?? {}) as Record<string, unknown>;
  if (x.kind === "interval") {
    const minutes = Math.round(Number(x.minutes));
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES) {
      throw new ScheduleError(`Interval minimal ${MIN_INTERVAL_MINUTES} menit.`);
    }
    return { kind: "interval", minutes: Math.min(minutes, 60 * 24 * 31) };
  }
  if (x.kind === "once") {
    const t = parseLocal(x.at);
    if (t === null) throw new ScheduleError("Waktu harus berformat YYYY-MM-DDTHH:MM (waktu lokal).");
    return { kind: "once", at: localDateTime(t) };
  }
  if (x.kind === "daily") {
    const tm = parseTime(x.time);
    if (!tm) throw new ScheduleError("Jam harus berformat HH:MM, mis. 07:00.");
    const days = Array.isArray(x.days)
      ? [...new Set(x.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
      : [];
    return { kind: "daily", time: `${pad(tm.h)}:${pad(tm.m)}`, days: days.length === 7 ? [] : days };
  }
  throw new ScheduleError("Jadwal tidak valid (daily, interval, atau once).");
}

// ---------------------------------------------------------------- scheduler

export type ScheduleRunner = (task: ScheduledTask, signal: AbortSignal) => Promise<{ conversationId: string }>;

export interface SchedulerOptions {
  store?: RaffiaStore | null;
  run: ScheduleRunner;
  now?: () => number;
  /** Called after every run (ok or error) */
  onRun?: (task: ScheduledTask) => void;
}

export class Scheduler {
  private tasks: ScheduledTask[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private queue: string[] = [];
  private active: { id: string; abort: AbortController } | null = null;
  private draining: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: SchedulerOptions) {
    this.now = opts.now ?? Date.now;
    this.load();
  }

  private load(): void {
    this.tasks = [];
    const raw = this.opts.store?.getSetting(STORE_KEY);
    if (!raw) return;
    try {
      const arr = JSON.parse(raw) as ScheduledTask[];
      if (!Array.isArray(arr)) return;
      for (const t of arr) {
        if (!t || typeof t.id !== "string") continue;
        // A run that was in progress when Raffia stopped
        if (t.lastStatus === "running") Object.assign(t, { lastStatus: "error", lastError: "Terputus: Raffia berhenti saat tugas berjalan." });
        this.tasks.push(t);
      }
    } catch {
      /* corrupt: start empty */
    }
  }

  private save(): void {
    this.opts.store?.setSetting(STORE_KEY, JSON.stringify(this.tasks));
  }

  list(): ScheduledTask[] {
    return this.tasks.map((t) => ({ ...t }));
  }

  get(id: string): ScheduledTask | undefined {
    const t = this.tasks.find((x) => x.id === id);
    return t ? { ...t } : undefined;
  }

  private find(id: string): ScheduledTask {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new ScheduleError(`Tugas ${id} tidak ada.`, 404);
    return t;
  }

  create(input: ScheduledTaskInput): ScheduledTask {
    if (this.tasks.length >= MAX_TASKS) throw new ScheduleError(`Maksimal ${MAX_TASKS} tugas terjadwal.`);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) throw new ScheduleError("Isi perintah tugas kosong.");
    const model = String(input.model ?? "").trim();
    if (!model) throw new ScheduleError("Pilih model untuk tugas ini.");
    const when = normalizeWhen(input.when);
    const now = this.now();
    const enabled = input.enabled !== false;
    const nextRunAt = enabled ? nextRun(when, now) : null;
    if (enabled && nextRunAt === null) throw new ScheduleError("Waktu itu sudah lewat.");
    let id = randomBytes(4).toString("hex").slice(0, 6);
    while (this.tasks.some((t) => t.id === id)) id = randomBytes(4).toString("hex").slice(0, 6);
    const task: ScheduledTask = {
      id,
      name: String(input.name ?? "").trim().slice(0, 80) || prompt.slice(0, 48),
      prompt: prompt.slice(0, 4000),
      when,
      model,
      providerId: String(input.providerId ?? "").trim(),
      accessMode: normalizeAccessMode(input.accessMode),
      folderId: input.folderId ?? null,
      enabled,
      createdAt: now,
      nextRunAt,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      lastConversationId: null,
      runCount: 0,
    };
    this.tasks.push(task);
    this.save();
    return { ...task };
  }

  update(id: string, patch: Partial<ScheduledTaskInput>): ScheduledTask {
    const t = this.find(id);
    const next = { ...t };
    if (patch.name !== undefined) next.name = String(patch.name).trim().slice(0, 80) || t.name;
    if (patch.prompt !== undefined) {
      const p = String(patch.prompt).trim();
      if (!p) throw new ScheduleError("Isi perintah tugas kosong.");
      next.prompt = p.slice(0, 4000);
    }
    if (patch.model !== undefined) {
      const m = String(patch.model).trim();
      if (!m) throw new ScheduleError("Pilih model untuk tugas ini.");
      next.model = m;
    }
    if (patch.providerId !== undefined) next.providerId = String(patch.providerId ?? "").trim();
    if (patch.accessMode !== undefined) next.accessMode = normalizeAccessMode(patch.accessMode);
    if (patch.folderId !== undefined) next.folderId = patch.folderId ?? null;
    if (patch.when !== undefined) next.when = normalizeWhen(patch.when);
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.when !== undefined || patch.enabled !== undefined) {
      next.nextRunAt = next.enabled ? nextRun(next.when, this.now()) : null;
      if (next.enabled && next.nextRunAt === null) throw new ScheduleError("Waktu itu sudah lewat.");
    }
    Object.assign(t, next);
    this.save();
    return { ...t };
  }

  remove(id: string): ScheduledTask {
    const t = this.find(id);
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.queue = this.queue.filter((q) => q !== id);
    if (this.active?.id === id) this.active.abort.abort();
    this.save();
    return t;
  }

  /** Queue a run right away (does not change the schedule). */
  runNow(id: string): Promise<void> {
    this.find(id);
    return this.enqueue(id);
  }

  /** A task is running or waiting in line (updates wait for it). */
  busy(): boolean {
    return this.active !== null || this.queue.length > 0;
  }

  isRunning(id: string): boolean {
    return this.active?.id === id || this.queue.includes(id);
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.active?.abort.abort();
  }

  /** Re-read the stored tasks (after a backup restore). A run in progress is stopped. */
  reload(): void {
    this.active?.abort.abort();
    this.queue = [];
    this.load();
  }

  /** Queue every task that is due; returns when the queue is empty. */
  async tick(): Promise<void> {
    const now = this.now();
    let changed = false;
    for (const t of this.tasks) {
      if (!t.enabled || t.nextRunAt === null || t.nextRunAt > now) continue;
      const late = now - t.nextRunAt;
      if (late <= CATCH_UP_MS) {
        void this.enqueue(t.id);
      } else {
        t.lastStatus = "error";
        t.lastError = `Terlewat (${localDateTime(t.nextRunAt).replace("T", " ")}) karena Raffia tidak menyala.`;
      }
      t.nextRunAt = nextRun(t.when, now);
      if (t.nextRunAt === null) t.enabled = false;
      changed = true;
    }
    if (changed) this.save();
    await this.draining;
  }

  private enqueue(id: string): Promise<void> {
    if (!this.isRunning(id)) this.queue.push(id);
    if (!this.draining) {
      this.draining = this.drain().finally(() => {
        this.draining = null;
      });
    }
    return this.draining;
  }

  /** One run at a time (kind to slow PCs and rate-limited free models). */
  private async drain(): Promise<void> {
    while (this.queue.length) {
      const id = this.queue.shift()!;
      const t = this.tasks.find((x) => x.id === id);
      if (!t) continue;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error("timeout")), RUN_TIMEOUT_MS);
      this.active = { id, abort };
      t.lastStatus = "running";
      t.lastError = null;
      t.lastRunAt = this.now();
      this.save();
      try {
        const r = await this.opts.run({ ...t }, abort.signal);
        t.lastConversationId = r.conversationId;
        if (abort.signal.aborted) throw new Error(`Dihentikan setelah ${RUN_TIMEOUT_MS / 60_000} menit.`);
        t.lastStatus = "ok";
      } catch (e) {
        t.lastStatus = "error";
        t.lastError = abort.signal.aborted ? `Dihentikan setelah ${RUN_TIMEOUT_MS / 60_000} menit.` : ((e as Error)?.message ?? String(e)).slice(0, 300);
      } finally {
        clearTimeout(timer);
        this.active = null;
      }
      t.runCount += 1;
      if (this.tasks.includes(t)) this.save();
      this.opts.onRun?.({ ...t });
    }
  }
}

let current: Scheduler | null = null;
export function setScheduler(s: Scheduler | null): void {
  current = s;
}
export function getScheduler(): Scheduler | null {
  return current;
}

// ---------------------------------------------------------------- chat tools

export const scheduleToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "schedule_task",
      description:
        "Buat tugas otomatis: Raffia menjalankan `prompt` sendiri pada jadwal, hasil tiap run masuk sebagai chat baru. " +
        "Isi salah satu: `time` (+ `days` opsional) untuk harian/mingguan, `every_minutes` untuk interval, atau `at` untuk sekali jalan. " +
        "Waktu = jam lokal PC pengguna. Tugas memakai model dan mode akses chat ini. Tulis `prompt` lengkap & mandiri (run tidak melihat chat ini).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nama singkat, mis. \"Berita teknologi pagi\"" },
          prompt: { type: "string", description: "Perintah yang dijalankan tiap run" },
          time: { type: "string", description: "HH:MM untuk jadwal harian/mingguan, mis. \"07:00\"" },
          days: {
            type: "array",
            items: { type: "integer", minimum: 0, maximum: 6 },
            description: "Hari (0=Minggu, 1=Senin … 6=Sabtu); kosong = tiap hari. Mis. Jumat = [5]",
          },
          every_minutes: { type: "integer", minimum: MIN_INTERVAL_MINUTES, description: "Interval dalam menit (min 15)" },
          at: { type: "string", description: "Sekali jalan: YYYY-MM-DDTHH:MM waktu lokal" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_tasks",
      description: "Daftar tugas terjadwal (id, jadwal, run berikutnya, status terakhir).",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "cancel_task",
      description: "Ubah tugas terjadwal: delete = hapus, pause = jeda, resume = aktifkan lagi, run = jalankan sekarang.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
          action: { type: "string", enum: ["delete", "pause", "resume", "run"] },
        },
        required: ["id", "action"],
      },
    },
  },
];

export const SCHEDULE_TOOLS_CONCURRENCY_SAFE = ["list_tasks"];

function whenFromArgs(a: Record<string, unknown>): ScheduleWhen {
  if (a.at) return normalizeWhen({ kind: "once", at: a.at });
  if (a.every_minutes !== undefined) return normalizeWhen({ kind: "interval", minutes: a.every_minutes });
  if (a.time) return normalizeWhen({ kind: "daily", time: a.time, days: Array.isArray(a.days) ? a.days : [] });
  throw new ScheduleError("Isi `time`, `every_minutes`, atau `at`.");
}

export function formatTask(t: ScheduledTask, lang?: UiLang): string {
  const L = (id: string, en: string) => pick(lang, id, en);
  const next = t.nextRunAt ? localDateTime(t.nextRunAt).replace("T", " ") : "—";
  const last = t.lastStatus ? ` · ${L("terakhir", "last")}: ${t.lastStatus}${t.lastError ? ` (${errMsg(new Error(t.lastError), lang)})` : ""}` : "";
  return `[${t.id}] ${t.name} — ${describeWhen(t.when, lang)}${t.enabled ? "" : L(" (dijeda)", " (paused)")} · ${L("berikutnya", "next")}: ${next} · ${MODE_LABEL[t.accessMode]}${last}`;
}

export async function runScheduleTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  approve: (ctx: ToolContext, tool: string, action: string, args: Record<string, unknown>, reason: string) => Promise<{ ok: true; auto: boolean } | { ok: false; output: string }>
): Promise<ToolResult> {
  const s = getScheduler();
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  const fmt = (t: ScheduledTask) => formatTask(t, ctx.lang);
  if (!s) return { output: L("Penjadwal tidak aktif di server ini.", "The scheduler is not running on this server.") };
  if (ctx.chat?.scheduled && name !== "list_tasks") {
    return { output: L("Tugas terjadwal tidak bisa membuat atau mengubah tugas terjadwal.", "A scheduled task cannot create or change scheduled tasks.") };
  }
  try {
    if (name === "list_tasks") {
      const all = s.list();
      return { output: all.length ? all.map(fmt).join("\n") : L("Belum ada tugas terjadwal.", "No scheduled tasks yet.") };
    }
    if (name === "schedule_task") {
      const model = ctx.chat?.model?.trim();
      if (!model) return { output: L("Model chat ini tidak diketahui; buat tugas lewat Settings → Tugas terjadwal.", "This chat's model is unknown; create the task in Settings → Scheduled tasks.") };
      const when = whenFromArgs(args);
      const mode: AccessMode = contextMode(ctx);
      const prompt = String(args.prompt ?? "").trim();
      const nameArg = String(args.name ?? "").trim();
      const ok = await approve(
        ctx,
        "schedule_task",
        "create",
        { name: nameArg, prompt, jadwal: describeWhen(when), mode: MODE_LABEL[mode] },
        `Buat tugas otomatis "${nameArg || prompt.slice(0, 40)}" (${describeWhen(when, ctx.lang)}, mode ${MODE_LABEL[mode]})?`
      );
      if (!ok.ok) return { output: ok.output };
      const t = s.create({
        name: nameArg,
        prompt,
        when,
        model,
        providerId: ctx.chat?.providerId ?? "",
        accessMode: mode,
        folderId: ctx.chat?.folderId ?? null,
      });
      return {
        output: L(
          `Tugas dibuat. ${fmt(t)}\nHasil tiap run muncul sebagai chat baru berjudul "⏰ ${t.name}". Kelola di Settings → Tugas terjadwal.`,
          `Task created. ${fmt(t)}\nEach run's result shows up as a new chat titled "⏰ ${t.name}". Manage it in Settings → Scheduled tasks.`
        ),
      };
    }
    if (name === "cancel_task") {
      const id = String(args.id ?? "");
      const action = String(args.action ?? "");
      const t = s.get(id);
      if (!t) return { output: L(`Tugas ${id} tidak ada.`, `Task ${id} does not exist.`) };
      const ok = await approve(ctx, "cancel_task", action, { id, name: t.name }, `${action} tugas terjadwal "${t.name}"?`);
      if (!ok.ok) return { output: ok.output };
      if (action === "delete") {
        s.remove(id);
        return { output: L(`Tugas "${t.name}" dihapus.`, `Task "${t.name}" deleted.`) };
      }
      if (action === "pause" || action === "resume") {
        const u = s.update(id, { enabled: action === "resume" });
        return { output: fmt(u) };
      }
      if (action === "run") {
        void s.runNow(id);
        return { output: L(`Tugas "${t.name}" dijalankan sekarang; hasilnya muncul sebagai chat baru.`, `Task "${t.name}" is running now; the result shows up as a new chat.`) };
      }
      return { output: L(`Aksi tidak dikenal: ${action}.`, `Unknown action: ${action}.`) };
    }
    return { output: `Unknown tool: ${name}` };
  } catch (e) {
    return { output: errMsg(e, ctx.lang) };
  }
}
