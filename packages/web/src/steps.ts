import { PLAN_PROGRESS_TOOL, PLAN_TOOL, SUBAGENT_TOOL, type FileChange, type ProposedPlan, type ToolActivity } from "@raffia/shared";
import { parseMcpToolName, toolLabel } from "./format";
import { t } from "./i18n";

/*
 * Plain-language tool steps ("Membaca laporan.docx" while it runs, "Dibaca laporan.docx" when done),
 * the summary of a reply's steps ("12 file dibaca, 4 pencarian, 2 file diubah") and "Bekerja selama 2 mnt 14 dtk".
 * The technical form (`toolLabel`, e.g. "Read(docs/laporan.docx)") stays available as the tooltip.
 */

const str = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** Last part of a path: "docs/laporan.docx" → "laporan.docx" (both separators). */
function fileName(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function clip(s: string, max = 60): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** "https://www.example.com/a/b?x=1" → "example.com/a/b" */
function shortUrl(u: string): string {
  try {
    const url = new URL(u);
    const pathPart = url.pathname === "/" ? "" : url.pathname;
    return clip(`${url.hostname.replace(/^www\./, "")}${pathPart}`);
  } catch {
    return clip(u);
  }
}

/** Kendali PC tahap 3a/3b/4: the agent operates the inside of apps */
const PC_CONTROL_ACTIONS = new Set(["list_windows", "read_window", "screenshot", "focus_window", "click", "type", "press_keys", "scroll", "drag", "wait", "handoff"]);
/** Steps that click / type / press keys (the "Agent mengendalikan PC" bar shows while a reply does these) */
const PC_ACTING = new Set(["read_window", "screenshot", "focus_window", "click", "type", "press_keys", "scroll", "drag", "wait"]);

/** First sentence of the tool's answer ("“Simpan” diklik."), already in plain words. */
function firstSentence(out: string | undefined): string {
  const line = (out ?? "").split("\n")[0]!.trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(line);
  return clip((m ? m[1]! : line).replace(/\.$/, ""), 70);
}

function pcControlStep(a: ToolActivity, action: string): string | null {
  const running = a.status === "running";
  const args = a.args ?? {};
  const outcome = a.outcome;
  if (!running) {
    if (outcome === "stopped") return t("Kendali PC dihentikan");
    if (outcome === "declined") return action === "handoff" ? t("Ambil alih dibatalkan") : t("Langkah ditolak");
    if (outcome === "expired") return t("Tidak dijawab, langkah dilewati");
  }
  switch (action) {
    case "list_windows":
      return running ? t("Melihat jendela yang terbuka") : t("Dilihat jendela yang terbuka");
    case "read_window": {
      const w = clip(str(args.window), 40);
      if (!w || /^\d+$/.test(w)) return running ? t("Membaca isi jendela") : t("Dibaca isi jendela");
      return running ? t("Membaca jendela “{x}”", { x: w }) : t("Dibaca jendela “{x}”", { x: w });
    }
    case "screenshot":
      if (!running && a.outcome === "failed") return firstSentence(a.output) || null;
      return running ? t("Mengambil gambar jendela") : t("Diambil gambar jendela (dengan kotak bernomor)");
    case "handoff": {
      const r = clip(str(args.reason), 50);
      return running ? t("Menunggu kamu: {x}", { x: r || t("ambil alih sebentar") }) : t("Kamu mengambil alih: {x}", { x: r || t("selesai") });
    }
  }
  if (running) {
    if (action === "click") return str(args.button) === "right" ? t("Klik kanan di aplikasi") : t("Mengklik di aplikasi");
    if (action === "scroll") return t("Menggulir di aplikasi");
    if (action === "drag") return t("Menyeret di aplikasi");
    if (action === "wait") {
      const x = clip(str(args.text), 40);
      return x ? t("Menunggu “{x}”", { x }) : t("Menunggu sebentar");
    }
    if (action === "type") {
      const x = clip(str(args.text), 40);
      return x ? t("Mengetik “{x}”", { x }) : t("Mengetik di aplikasi");
    }
    if (action === "press_keys") return t("Menekan {x}", { x: clip(str(args.keys), 30) });
    return t("Membawa jendela ke depan");
  }
  // Done: the tool's own first sentence ("“Simpan” diklik.", "Ctrl+S ditekan.")
  return firstSentence(a.output) || null;
}

/** The reply operates an app right now: it read / clicked / typed in an app, and was not stopped since. */
export function pcControlling(activities: ToolActivity[]): boolean {
  let acting = false;
  for (const a of activities) {
    if (a.name !== "pc") continue;
    const action = str(a.args?.action);
    if (!PC_CONTROL_ACTIONS.has(action)) continue;
    if (a.outcome === "stopped") acting = false;
    else if (PC_ACTING.has(action)) acting = true;
  }
  return acting;
}

/** The step in plain words; `null` when there is nothing better than the technical label. */
function plainStep(a: ToolActivity): string | null {
  const running = a.status === "running";
  const args = a.args ?? {};
  const path = str(args.path);
  switch (a.name) {
    case "read_file":
      return path ? (running ? t("Membaca {x}", { x: fileName(path) }) : t("Dibaca {x}", { x: fileName(path) })) : null;
    case "edit_file":
      return path ? (running ? t("Mengedit {x}", { x: fileName(path) }) : t("Diedit {x}", { x: fileName(path) })) : null;
    case "write_file":
      return path ? (running ? t("Menulis {x}", { x: fileName(path) }) : t("Ditulis {x}", { x: fileName(path) })) : null;
    case "delete_file":
      return path ? (running ? t("Menghapus {x}", { x: fileName(path) }) : t("Dihapus {x}", { x: fileName(path) })) : null;
    case "move_file": {
      const from = str(args.from);
      const to = str(args.to);
      if (!from || !to) return null;
      return (running ? t("Memindahkan {from} ke {to}", {
        from: fileName(from),
        to: fileName(to),
      }) : t("Dipindahkan {from} ke {to}", {
        from: fileName(from),
        to: fileName(to),
      }));
    }
    case "search_files": {
      const q = str(args.pattern);
      return q ? (running ? t("Mencari “{x}”", { x: clip(q, 50) }) : t("Dicari “{x}”", { x: clip(q, 50) })) : null;
    }
    case "web_search": {
      const q = str(args.query);
      return q ? (running ? t("Mencari di web “{x}”", { x: clip(q, 50) }) : t("Dicari di web “{x}”", { x: clip(q, 50) })) : null;
    }
    case "web_fetch": {
      const u = str(args.url);
      return u ? (running ? t("Membuka {x}", { x: shortUrl(u) }) : t("Dibuka {x}", { x: shortUrl(u) })) : null;
    }
    case "shell": {
      const c = str(args.command);
      return c ? (running ? t("Menjalankan {x}", { x: clip(c) }) : t("Dijalankan {x}", { x: clip(c) })) : null;
    }
    case "browser": {
      const action = str(args.action);
      const u = str(args.url);
      const x = [action, u ? shortUrl(u) : ""].filter(Boolean).join(" ");
      return x ? (running ? t("Memakai browser: {x}", { x }) : t("Browser dipakai: {x}", { x })) : null;
    }
    case "pc": {
      const action = str(args.action);
      if (PC_CONTROL_ACTIONS.has(action)) return pcControlStep(a, action);
      const what = str(args.name) || str(args.id) || str(args.app_id) || str(args.uri) || str(args.query);
      const x = clip(what, 50);
      const outcome = a.outcome;
      if (action === "list_apps") {
        if (!x) return running ? t("Melihat aplikasi terpasang") : t("Dilihat aplikasi terpasang");
        return running ? t("Melihat aplikasi terpasang “{x}”", { x }) : t("Dilihat aplikasi terpasang “{x}”", { x });
      }
      if (!x) return null;
      if (action === "install_package") {
        if (running) return t("Memasang {x}", { x });
        if (outcome === "declined") return t("Tidak jadi dipasang: {x}", { x });
        if (outcome === "expired") return t("Tidak dijawab, tidak dipasang: {x}", { x });
        if (outcome === "failed") return t("Gagal memasang {x}", { x });
        if (outcome === "unchanged") return t("Sudah terpasang: {x}", { x });
        return t("Dipasang {x}", { x });
      }
      if (action === "open_app") {
        if (running) return t("Membuka aplikasi {x}", { x });
        if (outcome === "declined") return t("Tidak jadi dibuka: {x}", { x });
        if (outcome === "expired") return t("Tidak dijawab, tidak dibuka: {x}", { x });
        if (outcome === "failed") return t("Gagal membuka {x}", { x });
        return t("Dibuka aplikasi {x}", { x });
      }
      if (action === "find_package") return running ? t("Mencari aplikasi “{x}”", { x }) : t("Dicari aplikasi “{x}”", { x });
      return null;
    }
    case PLAN_TOOL:
      return running ? t("Menyusun rencana") : t("Rencana disusun");
    case SUBAGENT_TOOL: {
      const x = clip(str(args.title), 60) || t("tugas sampingan");
      if (running) return t("Subagen: {x}", { x });
      if (a.outcome === "stopped") return t("Subagen dihentikan: {x}", { x });
      if (a.outcome === "failed" || a.outcome === "declined") return t("Subagen gagal: {x}", { x });
      return t("Subagen selesai: {x}", { x });
    }
    case PLAN_PROGRESS_TOOL: {
      const nums = Array.isArray(args.done) ? args.done.map(Number).filter((x) => Number.isInteger(x) && x > 0) : [];
      const x = nums.length ? String(nums[nums.length - 1]) : "";
      return x ? (running ? t("Mencentang tugas {x}", { x }) : t("Tugas {x} selesai", { x })) : null;
    }
    case "ask_user": {
      const qs = Array.isArray(args.questions) ? (args.questions as { question?: unknown }[]) : [];
      const q = str(qs[0]?.question);
      return q ? (running ? t("Bertanya: {x}", { x: clip(q) }) : t("Ditanyakan: {x}", { x: clip(q) })) : null;
    }
    default: {
      const mcp = parseMcpToolName(a.name);
      if (!mcp) return null;
      const x = `${mcp.server} · ${mcp.tool.replace(/_/g, " ")}`;
      return running ? t("Memakai {x}", { x }) : t("Dipakai {x}", { x });
    }
  }
}

/** What a step row shows: plain words when Raffia knows the tool, else the technical label. */
export function stepLabel(a: ToolActivity): string {
  return plainStep(a) ?? toolLabel(a);
}

type Kind = "read" | "search" | "web" | "change" | "shell" | "plan" | "sub" | "other";

function kindOf(name: string): Kind {
  switch (name) {
    case "read_file":
      return "read";
    case "search_files":
    case "web_search":
      return "search";
    case "web_fetch":
    case "browser":
      return "web";
    case "edit_file":
    case "write_file":
    case "move_file":
    case "delete_file":
      return "change";
    case "shell":
      return "shell";
    case PLAN_TOOL:
    case PLAN_PROGRESS_TOOL:
      return "plan";
    case SUBAGENT_TOOL:
      return "sub";
    default:
      return "other";
  }
}

/** Which file a read/change step is about (the same file twice counts once). */
function stepFile(a: ToolActivity): string {
  const args = a.args ?? {};
  return str(a.name === "move_file" ? args.to : args.path) || `#${a.name}:${JSON.stringify(args)}`;
}

/**
 * One line for all steps of a reply: "12 file dibaca, 4 pencarian, 2 file diubah, 1 perintah".
 * Files are counted once each; steps Raffia can't group are "langkah lain".
 */
/** `changedCount`: how many files the reply changed in the end (the Ringkasan card's list) — replaces the step count. */
export function stepsSummary(activities: ToolActivity[], changedCount?: number): string {
  const read = new Set<string>();
  const changed = new Set<string>();
  const n = { search: 0, web: 0, shell: 0, plan: 0, sub: 0, other: 0 };
  for (const a of activities) {
    const k = kindOf(a.name);
    if (k === "read") read.add(stepFile(a));
    else if (k === "change") changed.add(stepFile(a));
    else n[k]++;
  }
  const parts: string[] = [];
  if (read.size) parts.push(t("{n} file dibaca", { n: read.size }));
  if (n.search) parts.push(t("{n} pencarian", { n: n.search }));
  if (n.web) parts.push(t("{n} halaman web dibuka", { n: n.web }));
  const nChanged = changedCount ?? changed.size;
  if (nChanged) parts.push(t("{n} file diubah", { n: nChanged }));
  if (n.shell) parts.push(t("{n} perintah", { n: n.shell }));
  if (n.sub) parts.push(t("{n} subagen", { n: n.sub }));
  if (n.other) parts.push(parts.length ? t("{n} langkah lain", { n: n.other }) : t("{n} langkah", { n: n.other }));
  // Plan bookkeeping (propose / tick) isn't work of its own: only counted when there is nothing else
  if (!parts.length && n.plan) parts.push(t("{n} langkah", { n: n.plan }));
  return parts.join(", ");
}

/** "45 dtk", "2 mnt 14 dtk", "1 jam 3 mnt" (English: "45s", "2m 14s", "1h 3m"). */
export function formatWorked(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return t("{s} dtk", { s: total });
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return t("{h} jam {m} mnt", { h, m });
  return s ? t("{m} mnt {s} dtk", { m, s }) : t("{m} mnt", { m });
}

/** "Worked for …" is shown for replies that used tools or took a while (a quick answer doesn't need it). */
export function showWorked(workedMs: number | undefined, steps: number): workedMs is number {
  return typeof workedMs === "number" && workedMs >= 1000 && (steps > 0 || workedMs >= 10_000);
}

/** Long tasks get the "Ringkasan" card under the reply (instead of the plain file chips). */
export function isLongTask(steps: number, workedMs: number | undefined): boolean {
  return steps >= 5 || (typeof workedMs === "number" && workedMs >= 60_000);
}

export interface ChangedFile {
  /** Path as shown (workspace-relative when inside it); the new path for a move */
  path: string;
  added: number;
  removed: number;
  kind: "create" | "edit" | "delete";
  /** Moved/renamed during the reply: the old path */
  from?: string;
  /** One click opens it in the right panel (a result file of this reply that still exists) */
  openable: boolean;
}

/**
 * The files a reply changed, for its summary card.
 * - `changes` (newer replies): the server compared every file before and after the reply — taken as is.
 * - Older replies: the result files (newest first, they also catch files made by shell commands) plus anything the
 *   edit tools changed, line counts summed per file. A file made and deleted again in the reply is left out, and a
 *   new file counts its lines once (what was added and removed again cancels out).
 */
export function changedFiles(activities: ToolActivity[], files: string[] | undefined, changes?: FileChange[]): ChangedFile[] {
  const norm = (p: string) => p.replace(/\\/g, "/");
  if (changes) {
    const results = new Set((files ?? []).map(norm));
    return changes.map((c) => ({
      path: c.path,
      added: c.added ?? 0,
      removed: c.removed ?? 0,
      kind: c.kind,
      ...(c.from ? { from: c.from } : {}),
      openable: c.kind !== "delete" && results.has(c.path),
    }));
  }
  const byPath = new Map<string, ChangedFile & { made?: boolean }>();
  for (const a of activities) {
    for (const d of a.diffs ?? []) {
      if (d.kind === "move") {
        const from = norm(d.path);
        const prev = byPath.get(from);
        byPath.delete(from);
        const to = norm(d.newPath ?? d.path);
        byPath.set(to, {
          path: to,
          added: (prev?.added ?? 0) + d.added,
          removed: (prev?.removed ?? 0) + d.removed,
          kind: prev?.kind === "create" ? "create" : "edit",
          ...(prev?.made ? { made: true } : { from: prev?.from ?? from }),
          openable: false,
        });
        continue;
      }
      const p = norm(d.path);
      const prev = byPath.get(p);
      // Made in this reply and deleted again: it was never there before or after
      if (d.kind === "delete" && prev?.made) {
        byPath.delete(p);
        continue;
      }
      const made = prev ? prev.made === true : d.kind === "create";
      const kind: ChangedFile["kind"] =
        d.kind === "delete" ? "delete" : prev ? (prev.kind === "delete" ? "edit" : prev.kind) : d.kind === "create" ? "create" : "edit";
      byPath.set(p, {
        path: p,
        added: (prev?.added ?? 0) + d.added,
        removed: (prev?.removed ?? 0) + d.removed,
        kind,
        ...(prev?.from ? { from: prev.from } : {}),
        ...(made ? { made: true } : {}),
        openable: false,
      });
    }
  }
  // A new file: its line count is what is left after the edits (it started empty)
  const finish = (f: ChangedFile & { made?: boolean }): ChangedFile => {
    const { made, ...rest } = f;
    return made ? { ...rest, added: Math.max(0, f.added - f.removed), removed: 0 } : rest;
  };
  const out: ChangedFile[] = [];
  const seen = new Set<string>();
  for (const f of files ?? []) {
    const p = norm(f);
    if (seen.has(p)) continue;
    seen.add(p);
    const known = byPath.get(p);
    out.push({ ...(known ? finish(known) : { path: p, added: 0, removed: 0, kind: "edit" as const }), openable: known?.kind !== "delete" });
  }
  for (const [p, f] of byPath) if (!seen.has(p)) out.push(finish(f));
  return out;
}

/** The plan a reply proposed (Plan mode): its latest finished propose_plan step, cleaned up like the server does. */
export function planOf(activities: ToolActivity[]): ProposedPlan | null {
  for (let i = activities.length - 1; i >= 0; i--) {
    const a = activities[i];
    if (a.name !== PLAN_TOOL || a.status !== "done") continue;
    if (/^(Diblokir|Blocked|Rencana belum lengkap|The plan is incomplete)/.test(a.output ?? "")) continue;
    const args = a.args ?? {};
    const items = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
    const tasks = items(args.tasks);
    const summary = str(args.summary);
    if (!tasks.length || !summary) continue;
    const files = items(args.files);
    const notes = items(args.notes);
    return { summary, tasks, ...(files.length ? { files } : {}), ...(notes.length ? { notes } : {}) };
  }
  return null;
}
