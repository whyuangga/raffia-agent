import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DAY_NAMES_ID,
  describeWhen,
  type AccessMode,
  type Folder,
  type ProviderInfo,
  type ScheduledTask,
  type ScheduledTaskInput,
  type ScheduleWhen,
} from "@rune/shared";
import { createSchedule, deleteSchedule, listSchedules, runSchedule, updateSchedule } from "../../api";
import { IconClock, IconMessage, IconPause, IconPencil, IconPlay, IconPlus, IconTrash } from "../icons";
import { Field, NumberField, Seg } from "./BuiltinSettings";

interface ModelChoice {
  providerId: string;
  model: string;
}

interface Props {
  providers: ProviderInfo[];
  current: ModelChoice;
  recent: ModelChoice[];
  folders: Folder[];
  onOpenConversation: (id: string) => void;
}

type Kind = ScheduleWhen["kind"];

interface Draft {
  id: string | null;
  name: string;
  prompt: string;
  kind: Kind;
  time: string;
  days: number[];
  minutes: string;
  at: string;
  choice: string; // `${providerId}\u0000${model}`
  accessMode: AccessMode;
  folderId: string;
}

const MODE_OPTIONS: [AccessMode, string][] = [
  ["read-only", "Read-only"],
  ["workspace-write", "Workspace"],
  ["danger-full-access", "Full access"],
];
const MODE_LABEL = Object.fromEntries(MODE_OPTIONS) as Record<AccessMode, string>;

const EXAMPLES: { name: string; prompt: string; when: ScheduleWhen }[] = [
  {
    name: "Berita teknologi pagi",
    prompt: "Cari dan ringkas 5 berita teknologi terpenting hari ini (AI, software, gadget). Tulis poin singkat dalam bahasa Indonesia beserta link sumbernya.",
    when: { kind: "daily", time: "07:00", days: [] },
  },
  {
    name: "Cek repo mingguan",
    prompt: "Periksa repo GitHub whyuangga/rune-agent: issue dan PR yang terbuka, rilis terakhir, dan status CI. Laporkan yang perlu perhatian.",
    when: { kind: "daily", time: "16:00", days: [5] },
  },
];

const key = (c: ModelChoice) => `${c.providerId}\u0000${c.model}`;
const unkey = (k: string): ModelChoice => {
  const [providerId, model] = k.split("\u0000");
  return { providerId: providerId ?? "", model: model ?? "" };
};

function pad(n: number) {
  return String(n).padStart(2, "0");
}
function localInput(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmt(ms: number | null) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("id-ID", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function blankDraft(choice: string): Draft {
  return {
    id: null,
    name: "",
    prompt: "",
    kind: "daily",
    time: "07:00",
    days: [],
    minutes: "60",
    at: localInput(Date.now() + 60 * 60 * 1000),
    choice,
    accessMode: "workspace-write",
    folderId: "",
  };
}

function draftFromTask(t: ScheduledTask): Draft {
  return {
    id: t.id,
    name: t.name,
    prompt: t.prompt,
    kind: t.when.kind,
    time: t.when.kind === "daily" ? t.when.time : "07:00",
    days: t.when.kind === "daily" ? t.when.days : [],
    minutes: t.when.kind === "interval" ? String(t.when.minutes) : "60",
    at: t.when.kind === "once" ? t.when.at : localInput(Date.now() + 60 * 60 * 1000),
    choice: key({ providerId: t.providerId, model: t.model }),
    accessMode: t.accessMode,
    folderId: t.folderId ?? "",
  };
}

function whenOf(d: Draft): ScheduleWhen {
  if (d.kind === "interval") return { kind: "interval", minutes: Number(d.minutes) || 0 };
  if (d.kind === "once") return { kind: "once", at: d.at };
  return { kind: "daily", time: d.time, days: d.days };
}

export default function SchedulesPane(p: Props) {
  const [tasks, setTasks] = useState<ScheduledTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const providerName = useCallback(
    (id: string) => (id ? (p.providers.find((x) => x.id === id)?.name ?? id) : ".env"),
    [p.providers]
  );

  const choices = useMemo(() => {
    const seen = new Set<string>();
    const out: { k: string; label: string }[] = [];
    const push = (c: ModelChoice) => {
      if (!c.model) return;
      const k = key(c);
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ k, label: `${c.model} · ${providerName(c.providerId)}` });
    };
    push(p.current);
    p.recent.forEach(push);
    for (const pr of p.providers) if (pr.enabled) pr.models.forEach((m) => push({ providerId: pr.readOnly ? "" : pr.id, model: m }));
    return out;
  }, [p.current, p.recent, p.providers, providerName]);

  const reload = useCallback(async () => {
    try {
      setTasks(await listSchedules());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setTasks([]);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  // Follow running tasks
  const anyRunning = tasks?.some((t) => t.lastStatus === "running") ?? false;
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [anyRunning, reload]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice({ ok: true, text: ok });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    await reload();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const c = unkey(draft.choice);
    const input: ScheduledTaskInput = {
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),
      when: whenOf(draft),
      model: c.model,
      providerId: c.providerId,
      accessMode: draft.accessMode,
      folderId: draft.folderId || null,
    };
    setSaving(true);
    setNotice(null);
    try {
      const t = draft.id ? await updateSchedule(draft.id, input) : await createSchedule(input);
      // Ask once (inside this click) so finished runs can show a desktop notification
      if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission().catch(() => undefined);
      setDraft(null);
      setNotice({ ok: true, text: `“${t.name}” ${draft.id ? "disimpan" : "dibuat"}. Berikutnya: ${fmt(t.nextRunAt)}.` });
      await reload();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    }
    setSaving(false);
  };

  const startNew = (ex?: (typeof EXAMPLES)[number]) => {
    const d = blankDraft(choices[0]?.k ?? "");
    if (ex) {
      d.name = ex.name;
      d.prompt = ex.prompt;
      d.kind = ex.when.kind;
      if (ex.when.kind === "daily") {
        d.time = ex.when.time;
        d.days = ex.when.days;
      }
    }
    setDraft(d);
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>Tugas terjadwal</h2>
        <p>
          Rune menjalankan perintah sendiri sesuai jadwal, dan hasil tiap run muncul sebagai chat baru berjudul “⏰ …”. Jadwal memakai jam PC
          ini dan hanya jalan saat Rune menyala; run yang terlewat kurang dari 12 jam dikejar sekali saat Rune dibuka lagi.
        </p>
      </header>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}
      {error && <div className="pane-notice err">{error}</div>}

      {draft ? (
        <form className="pane-card schedule-form" onSubmit={save}>
          <div className="pane-card-title">{draft.id ? "Ubah tugas" : "Tugas baru"}</div>
          <Field label="Nama">
            <input className="field" value={draft.name} maxLength={80} placeholder="mis. Berita teknologi pagi" onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Perintah" hint="Tulis lengkap: run terjadwal tidak melihat chat lain. Persetujuan (kartu izin) otomatis ditolak karena tidak ada yang menjawab.">
            <textarea className="field" rows={4} value={draft.prompt} onChange={(e) => set("prompt", e.target.value)} />
          </Field>
          <Field label="Jadwal">
            <Seg<Kind>
              value={draft.kind}
              options={[
                ["daily", "Harian / mingguan"],
                ["interval", "Interval"],
                ["once", "Sekali"],
              ]}
              onChange={(v) => set("kind", v)}
            />
          </Field>
          {draft.kind === "daily" && (
            <div className="schedule-daily">
              <input className="field schedule-time" type="time" value={draft.time} onChange={(e) => set("time", e.target.value)} />
              <div className="day-chips">
                {DAY_NAMES_ID.map((n, i) => {
                  const on = draft.days.includes(i);
                  return (
                    <button
                      key={n}
                      type="button"
                      className={`day-chip ${on ? "on" : ""}`}
                      aria-pressed={on}
                      onClick={() => set("days", on ? draft.days.filter((d) => d !== i) : [...draft.days, i].sort())}
                    >
                      {n.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
              <span className="faint-text">{draft.days.length === 0 ? "Tidak ada hari dipilih = tiap hari" : describeWhen(whenOf(draft))}</span>
            </div>
          )}
          {draft.kind === "interval" && (
            <NumberField value={draft.minutes} min={15} step={15} suffix="menit (min 15)" onChange={(v) => set("minutes", v)} />
          )}
          {draft.kind === "once" && <input className="field schedule-time" type="datetime-local" value={draft.at} onChange={(e) => set("at", e.target.value)} />}
          <div className="field-grid">
            <Field label="Model">
              {choices.length ? (
                <select className="field" value={draft.choice} onChange={(e) => set("choice", e.target.value)}>
                  {!choices.some((c) => c.k === draft.choice) && draft.choice && (
                    <option value={draft.choice}>{`${unkey(draft.choice).model} · ${providerName(unkey(draft.choice).providerId)}`}</option>
                  )}
                  {choices.map((c) => (
                    <option key={c.k} value={c.k}>
                      {c.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="field" placeholder="Pilih model di composer dulu" value={unkey(draft.choice).model} onChange={(e) => set("choice", key({ providerId: "", model: e.target.value }))} />
              )}
            </Field>
            <Field label="Folder hasil">
              <select className="field" value={draft.folderId} onChange={(e) => set("folderId", e.target.value)}>
                <option value="">Tanpa folder</option>
                {p.folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Mode akses" hint="Sama seperti di chat. Di mode lain, aksi yang butuh izin dilewati.">
            <Seg<AccessMode> value={draft.accessMode} options={MODE_OPTIONS} onChange={(v) => set("accessMode", v)} />
          </Field>
          <div className="set-row end">
            <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
              Batal
            </button>
            <button type="submit" className="btn-primary" disabled={saving || !draft.prompt.trim() || !unkey(draft.choice).model}>
              {saving ? "Menyimpan…" : draft.id ? "Simpan" : "Buat tugas"}
            </button>
          </div>
        </form>
      ) : (
        <div className="schedule-new">
          <button type="button" className="btn-primary" onClick={() => startNew()}>
            <IconPlus size={14} /> Tugas baru
          </button>
          <span className="example-label">Contoh:</span>
          {EXAMPLES.map((ex) => (
            <button key={ex.name} type="button" className="example-chip" onClick={() => startNew(ex)}>
              {ex.name}
            </button>
          ))}
        </div>
      )}

      {tasks === null ? (
        <div className="pane-empty">
          <span className="spinner" /> Memuat tugas…
        </div>
      ) : tasks.length === 0 ? (
        <div className="skill-tip">
          <IconMessage size={16} />
          <div>
            <div className="skill-tip-title">Bisa juga lewat chat</div>
            <div className="skill-tip-sub">
              Misalnya <span className="mono-xs">“tiap pagi jam 7 ringkas berita teknologi”</span> atau{" "}
              <span className="mono-xs">“tiap Jumat jam 4 sore cek repo rune-agent”</span>. Rune memakai model dan mode akses chat itu.
            </div>
          </div>
        </div>
      ) : (
        <div className="plugin-list">
          {tasks.map((t) => {
            const running = t.lastStatus === "running";
            const state = !t.enabled ? "disabled" : t.lastStatus === "error" ? "pending" : "active";
            return (
              <div key={t.id} className={`plugin-card schedule-card state-${state}`}>
                <div className="plugin-top">
                  <div className="plugin-title">
                    <IconClock size={15} className="title-icon" />
                    <span className="plugin-name">{t.name}</span>
                    <span className={`state-chip ${running ? "pending" : state}`}>
                      {running ? "Berjalan…" : !t.enabled ? (t.nextRunAt === null && t.when.kind === "once" && t.runCount ? "Selesai" : "Dijeda") : "Aktif"}
                    </span>
                  </div>
                  <label className="switch" title={t.enabled ? "Jeda" : "Aktifkan"}>
                    <input
                      type="checkbox"
                      checked={t.enabled}
                      onChange={() => act(() => updateSchedule(t.id, { enabled: !t.enabled }))}
                      aria-label={`Aktifkan ${t.name}`}
                    />
                    <span className="switch-track" />
                  </label>
                </div>
                <div className="schedule-meta">
                  <span>{describeWhen(t.when)}</span>
                  {t.enabled && <span>· berikutnya {fmt(t.nextRunAt)}</span>}
                  <span>· {MODE_LABEL[t.accessMode]}</span>
                  <span className="mono-xs">· {t.model}</span>
                </div>
                <div className="plugin-desc schedule-prompt">{t.prompt}</div>
                {t.lastRunAt && (
                  <div className={`schedule-last ${t.lastStatus ?? ""}`}>
                    Terakhir {fmt(t.lastRunAt)} · {t.lastStatus === "ok" ? "berhasil" : t.lastStatus === "error" ? "gagal" : "berjalan"}
                    {t.lastError ? `: ${t.lastError}` : ""} · {t.runCount}× jalan
                    {t.lastConversationId && (
                      <button type="button" className="text-btn accent" onClick={() => p.onOpenConversation(t.lastConversationId!)}>
                        Buka hasil
                      </button>
                    )}
                  </div>
                )}
                <div className="plugin-actions">
                  {confirmDelete === t.id ? (
                    <>
                      <span className="confirm-text">Hapus tugas ini?</span>
                      <button type="button" className="pill-btn" onClick={() => setConfirmDelete(null)}>
                        Batal
                      </button>
                      <button
                        type="button"
                        className="pill-btn danger-solid"
                        onClick={() => {
                          setConfirmDelete(null);
                          act(() => deleteSchedule(t.id), `“${t.name}” dihapus.`);
                        }}
                      >
                        Hapus
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="pill-btn"
                        disabled={running}
                        onClick={() => act(() => runSchedule(t.id), `“${t.name}” dijalankan; hasilnya muncul sebagai chat baru.`)}
                      >
                        {running ? <span className="spinner" /> : <IconPlay size={12} />} Jalankan sekarang
                      </button>
                      <button type="button" className="pill-btn" onClick={() => setDraft(draftFromTask(t))}>
                        <IconPencil size={12} /> Ubah
                      </button>
                      {t.enabled && (
                        <button type="button" className="pill-btn" onClick={() => act(() => updateSchedule(t.id, { enabled: false }))}>
                          <IconPause size={12} /> Jeda
                        </button>
                      )}
                      <button type="button" className="text-btn danger" onClick={() => setConfirmDelete(t.id)}>
                        <IconTrash size={12} /> Hapus
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
