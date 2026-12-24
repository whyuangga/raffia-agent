import { notifyEnabled, requestNotifyPermission } from "../../notify";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  dayNames,
  describeWhen,
  type AccessMode,
  type Folder,
  type ProviderInfo,
  type ScheduledTask,
  type ScheduledTaskInput,
  type ScheduleInboxItem,
  type ScheduleWhen,
} from "@raffia/shared";
import { actScheduleInbox, createSchedule, deleteSchedule, listScheduleInbox, listSchedules, runSchedule, updateSchedule } from "../../api";
import { IconCheck, IconClock, IconInbox, IconMessage, IconPause, IconPencil, IconPlay, IconPlus, IconTrash } from "../icons";
import { Field, NumberField, Seg } from "./BuiltinSettings";
import { getLang, locale, t, tk, tx, type TKey } from "../../i18n";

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

const EXAMPLES: { name: TKey; prompt: TKey; when: ScheduleWhen }[] = [
  {
    name: tk("Berita teknologi pagi"),
    prompt: tk("Cari dan ringkas 5 berita teknologi terpenting hari ini (AI, software, gadget). Tulis poin singkat dalam bahasa Indonesia beserta link sumbernya."),
    when: { kind: "daily", time: "07:00", days: [] },
  },
  {
    name: tk("Cek repo mingguan"),
    prompt: tk("Periksa repo GitHub whyuangga/raffia-agent: issue dan PR yang terbuka, rilis terakhir, dan status CI. Laporkan yang perlu perhatian."),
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
  return new Date(ms).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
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
  const [inbox, setInbox] = useState<ScheduleInboxItem[]>([]);
  const [inboxTab, setInboxTab] = useState<"pending" | "archived" | "all">("pending");
  const [revisingId, setRevisingId] = useState<string | null>(null);
  const [revText, setRevText] = useState("");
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
      const [ts, ib] = await Promise.all([listSchedules(), listScheduleInbox().catch(() => [])]);
      setTasks(ts);
      setInbox(ib);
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
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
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
      const saved = draft.id ? await updateSchedule(draft.id, input) : await createSchedule(input);
      // Ask once (inside this click) so finished runs can show a desktop notification
      if (notifyEnabled()) void requestNotifyPermission();
      setDraft(null);
      setNotice({ ok: true, text: t(draft.id ? "“{name}” disimpan. Berikutnya: {next}." : "“{name}” dibuat. Berikutnya: {next}.", { name: saved.name, next: fmt(saved.nextRunAt) }) });
      await reload();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    }
    setSaving(false);
  };

  const startNew = (ex?: (typeof EXAMPLES)[number]) => {
    const d = blankDraft(choices[0]?.k ?? "");
    if (ex) {
      d.name = t(ex.name);
      d.prompt = t(ex.prompt);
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
        <h2>{t("Tugas terjadwal")}</h2>
        <p>
          {t("Raffia menjalankan perintah sendiri sesuai jadwal, dan hasil tiap run muncul sebagai chat baru berjudul “⏰ …”. Jadwal memakai jam PC ini dan hanya jalan saat Raffia menyala; run yang terlewat kurang dari 12 jam dikejar sekali saat Raffia dibuka lagi.")}
        </p>
      </header>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}
      {error && <div className="pane-notice err">{error}</div>}

      {inbox.length > 0 && (
        <section className="pane-card" style={{ marginBottom: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 600, fontSize: 13.5 }}>
              <IconInbox size={15} />
              <span>{t("Kotak hasil tugas terjadwal")}</span>
            </div>
            <div className="seg" style={{ margin: 0 }}>
              <button
                type="button"
                className={`seg-btn ${inboxTab === "pending" ? "active" : ""}`}
                onClick={() => setInboxTab("pending")}
              >
                {t("Perlu diperiksa")} ({inbox.filter((x) => x.status === "pending").length})
              </button>
              <button
                type="button"
                className={`seg-btn ${inboxTab === "archived" ? "active" : ""}`}
                onClick={() => setInboxTab("archived")}
              >
                {t("Diarsipkan otomatis")} ({inbox.filter((x) => x.autoArchived).length})
              </button>
              <button
                type="button"
                className={`seg-btn ${inboxTab === "all" ? "active" : ""}`}
                onClick={() => setInboxTab("all")}
              >
                {t("Semua")} ({inbox.length})
              </button>
            </div>
          </div>
          {(() => {
            const visible = inbox.filter((it) =>
              inboxTab === "pending" ? it.status === "pending" : inboxTab === "archived" ? Boolean(it.autoArchived) : true
            );
            if (visible.length === 0) {
              return (
                <div className="faint-text" style={{ fontSize: 12.5 }}>
                  {inboxTab === "pending"
                    ? t("Semua hasil tugas sudah diperiksa atau tidak ada temuan baru.")
                    : t("Belum ada hasil yang diarsipkan otomatis.")}
                </div>
              );
            }
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {visible.slice(0, 12).map((it) => (
                  <div
                    key={it.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{it.taskName}</strong>
                      <span className="mono-xs faint-text">
                        {new Date(it.createdAt).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                        {it.changedFilesCount > 0 ? ` · ${t("{n} file diubah", { n: it.changedFilesCount })}` : ""}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.45 }}>{it.summary}</div>
                    {revisingId === it.id ? (
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          className="field"
                          style={{ flex: 1 }}
                          placeholder={t("Tulis catatan revisi…")}
                          value={revText}
                          onChange={(e) => setRevText(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={!revText.trim()}
                          onClick={async () => {
                            await actScheduleInbox(it.id, "revise", revText.trim());
                            setRevisingId(null);
                            setRevText("");
                            setNotice({ ok: true, text: t("Permintaan revisi dikirim.") });
                            await reload();
                          }}
                        >
                          {t("Kirim revisi")}
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => setRevisingId(null)}>
                          {t("Batal")}
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {it.status !== "discarded" && (
                          <button type="button" className="btn-secondary" onClick={() => p.onOpenConversation(it.conversationId)}>
                            {t("Buka chat")}
                          </button>
                        )}
                        {it.status === "pending" && (
                          <>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={async () => {
                                await actScheduleInbox(it.id, "accept");
                                await reload();
                              }}
                            >
                              <IconCheck size={13} /> {t("Terima")}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => {
                                setRevisingId(it.id);
                                setRevText("");
                              }}
                            >
                              {t("Minta revisi")}
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={async () => {
                                await actScheduleInbox(it.id, "discard");
                                await reload();
                              }}
                            >
                              <IconTrash size={13} /> {t("Buang")}
                            </button>
                          </>
                        )}
                        {it.status !== "pending" && (
                          <span className="mono-xs faint-text">
                            {it.autoArchived
                              ? t("Diarsipkan otomatis (tidak ada temuan)")
                              : it.status === "accepted"
                                ? t("Diterima")
                                : it.status === "revised"
                                  ? t("Diminta revisi")
                                  : it.status === "discarded"
                                    ? t("Dibuang")
                                    : t("Diarsipkan")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}
        </section>
      )}

      {draft ? (
        <form className="pane-card schedule-form" onSubmit={save}>
          <div className="pane-card-title">{draft.id ? t("Ubah tugas") : t("Tugas baru")}</div>
          <Field label={t("Nama")}>
            <input className="field" value={draft.name} maxLength={80} placeholder={t("mis. Berita teknologi pagi")} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label={t("Perintah")} hint={t("Tulis lengkap: run terjadwal tidak melihat chat lain. Persetujuan (kartu izin) otomatis ditolak karena tidak ada yang menjawab.")}>
            <textarea className="field" rows={4} value={draft.prompt} onChange={(e) => set("prompt", e.target.value)} />
          </Field>
          <Field label={t("Jadwal")}>
            <Seg<Kind>
              value={draft.kind}
              options={[
                ["daily", t("Harian / mingguan")],
                ["interval", "Interval"],
                ["once", t("Sekali")],
              ]}
              onChange={(v) => set("kind", v)}
            />
          </Field>
          {draft.kind === "daily" && (
            <div className="schedule-daily">
              <input className="field schedule-time" type="time" value={draft.time} onChange={(e) => set("time", e.target.value)} />
              <div className="day-chips">
                {dayNames(getLang()).map((n, i) => {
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
              <span className="faint-text">{draft.days.length === 0 ? t("Tidak ada hari dipilih = tiap hari") : describeWhen(whenOf(draft), getLang())}</span>
            </div>
          )}
          {draft.kind === "interval" && (
            <NumberField value={draft.minutes} min={15} step={15} suffix={t("menit (min 15)")} onChange={(v) => set("minutes", v)} />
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
                <input className="field" placeholder={t("Pilih model di composer dulu")} value={unkey(draft.choice).model} onChange={(e) => set("choice", key({ providerId: "", model: e.target.value }))} />
              )}
            </Field>
            <Field label={t("Folder hasil")}>
              <select className="field" value={draft.folderId} onChange={(e) => set("folderId", e.target.value)}>
                <option value="">{t("Tanpa folder")}</option>
                {p.folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={t("Mode akses")} hint={t("Sama seperti di chat. Di mode lain, aksi yang butuh izin dilewati.")}>
            <Seg<AccessMode> value={draft.accessMode} options={MODE_OPTIONS} onChange={(v) => set("accessMode", v)} />
          </Field>
          <div className="set-row end">
            <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
              {t("Batal")}
            </button>
            <button type="submit" className="btn-primary" disabled={saving || !draft.prompt.trim() || !unkey(draft.choice).model}>
              {saving ? t("Menyimpan…") : draft.id ? t("Simpan") : t("Buat tugas")}
            </button>
          </div>
        </form>
      ) : (
        <div className="schedule-new">
          <button type="button" className="btn-primary" onClick={() => startNew()}>
            <IconPlus size={14} /> {t("Tugas baru")}
          </button>
          <span className="example-label">{t("Contoh:")}</span>
          {EXAMPLES.map((ex) => (
            <button key={ex.name} type="button" className="example-chip" onClick={() => startNew(ex)}>
              {t(ex.name)}
            </button>
          ))}
        </div>
      )}

      {tasks === null ? (
        <div className="pane-empty">
          <span className="spinner" /> {t("Memuat tugas…")}
        </div>
      ) : tasks.length === 0 ? (
        <div className="skill-tip">
          <IconMessage size={16} />
          <div>
            <div className="skill-tip-title">{t("Bisa juga lewat chat")}</div>
            <div className="skill-tip-sub">
              {tx("Misalnya {a} atau {b}. Raffia memakai model dan mode akses chat itu.", {
                a: <span className="mono-xs">{t("“tiap pagi jam 7 ringkas berita teknologi”")}</span>,
                b: <span className="mono-xs">{t("“tiap Jumat jam 4 sore cek repo raffia-agent”")}</span>,
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="plugin-list">
          {tasks.map((task) => {
            const running = task.lastStatus === "running";
            const state = !task.enabled ? "disabled" : task.lastStatus === "error" ? "pending" : "active";
            return (
              <div key={task.id} className={`plugin-card schedule-card state-${state}`}>
                <div className="plugin-top">
                  <div className="plugin-title">
                    <IconClock size={15} className="title-icon" />
                    <span className="plugin-name">{task.name}</span>
                    <span className={`state-chip ${running ? "pending" : state}`}>
                      {running ? t("Berjalan…") : !task.enabled ? (task.nextRunAt === null && task.when.kind === "once" && task.runCount ? t("Selesai") : t("Dijeda")) : t("Aktif")}
                    </span>
                  </div>
                  <label className="switch" title={task.enabled ? t("Jeda") : t("Aktifkan")}>
                    <input
                      type="checkbox"
                      checked={task.enabled}
                      onChange={() => act(() => updateSchedule(task.id, { enabled: !task.enabled }))}
                      aria-label={t("Aktifkan {name}", { name: task.name })}
                    />
                    <span className="switch-track" />
                  </label>
                </div>
                <div className="schedule-meta">
                  <span>{describeWhen(task.when, getLang())}</span>
                  {task.enabled && <span>{t("· berikutnya {time}", { time: fmt(task.nextRunAt) })}</span>}
                  <span>· {MODE_LABEL[task.accessMode]}</span>
                  <span className="mono-xs">· {task.model}</span>
                </div>
                <div className="plugin-desc schedule-prompt">{task.prompt}</div>
                {task.lastRunAt && (
                  <div className={`schedule-last ${task.lastStatus ?? ""}`}>
                    {t("Terakhir {time} · {status}", {
                      time: fmt(task.lastRunAt),
                      status: task.lastStatus === "ok" ? t("berhasil") : task.lastStatus === "error" ? t("gagal") : t("berjalan"),
                    })}
                    {task.lastError ? `: ${task.lastError}` : ""} · {t("{n}× jalan", { n: task.runCount })}
                    {task.lastConversationId && (
                      <button type="button" className="text-btn accent" onClick={() => p.onOpenConversation(task.lastConversationId!)}>
                        {t("Buka hasil")}
                      </button>
                    )}
                  </div>
                )}
                <div className="plugin-actions">
                  {confirmDelete === task.id ? (
                    <>
                      <span className="confirm-text">{t("Hapus tugas ini?")}</span>
                      <button type="button" className="pill-btn" onClick={() => setConfirmDelete(null)}>
                        {t("Batal")}
                      </button>
                      <button
                        type="button"
                        className="pill-btn danger-solid"
                        onClick={() => {
                          setConfirmDelete(null);
                          act(() => deleteSchedule(task.id), t("“{name}” dihapus.", { name: task.name }));
                        }}
                      >
                        {t("Hapus")}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="pill-btn"
                        disabled={running}
                        onClick={() => act(() => runSchedule(task.id), t("“{name}” dijalankan; hasilnya muncul sebagai chat baru.", { name: task.name }))}
                      >
                        {running ? <span className="spinner" /> : <IconPlay size={12} />} {t("Jalankan sekarang")}
                      </button>
                      <button type="button" className="pill-btn" onClick={() => setDraft(draftFromTask(task))}>
                        <IconPencil size={12} /> {t("Ubah")}
                      </button>
                      {task.enabled && (
                        <button type="button" className="pill-btn" onClick={() => act(() => updateSchedule(task.id, { enabled: false }))}>
                          <IconPause size={12} /> {t("Jeda")}
                        </button>
                      )}
                      <button type="button" className="text-btn danger" onClick={() => setConfirmDelete(task.id)}>
                        <IconTrash size={12} /> {t("Hapus")}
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
