import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SshJobInfo, SshTarget, SshTestResult } from "@raffia/shared";
import {
  clearFinishedSshJobs,
  createSshTarget,
  deleteSshJobApi,
  deleteSshTarget,
  getSshJobStatus,
  listSshJobs,
  listSshTargets,
  testSshTargetApi,
  updateSshTarget,
} from "../../api";
import { t } from "../../i18n";
import { IconCheck, IconPencil, IconPlus, IconRefresh, IconTrash } from "../icons";
import { Field } from "./BuiltinSettings";

interface Draft {
  id: string | null;
  name: string;
  host: string;
  user: string;
  port: string;
  remotePath: string;
  keyPath: string;
  isDefault: boolean;
}

const emptyDraft = (): Draft => ({
  id: null,
  name: "",
  host: "",
  user: "ubuntu",
  port: "22",
  remotePath: "~/proyek",
  keyPath: "",
  isDefault: true,
});

export default function SshPane(p?: { onTargetsChanged?: () => void }) {
  const [targets, setTargets] = useState<SshTarget[] | null>(null);
  const [jobs, setJobs] = useState<SshJobInfo[]>([]);
  const [jobLog, setJobLog] = useState<Record<string, SshJobInfo>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, SshTestResult>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [ts, js] = await Promise.all([listSshTargets(), listSshJobs().catch(() => [])]);
      setTargets(ts);
      setJobs(js);
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
      setTargets([]);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setNotice(null);
    try {
      const payload = {
        name: draft.name.trim(),
        host: draft.host.trim(),
        user: draft.user.trim(),
        port: Number(draft.port) || 22,
        remotePath: draft.remotePath.trim() || "~",
        ...(draft.keyPath.trim() ? { keyPath: draft.keyPath.trim() } : {}),
        isDefault: draft.isDefault,
      };
      if (draft.id) await updateSshTarget(draft.id, payload);
      else await createSshTarget(payload);
      setDraft(null);
      setNotice({ ok: true, text: t("Server SSH disimpan.") });
      await reload();
      p?.onTargetsChanged?.();
    } catch (err) {
      setNotice({ ok: false, text: (err as Error).message });
    }
    setSaving(false);
  };

  const runTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await testSshTargetApi(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (e) {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, message: (e as Error).message } }));
    }
    setTestingId(null);
  };

  const remove = async (target: SshTarget) => {
    try {
      await deleteSshTarget(target.id);
      setConfirmDeleteId(null);
      await reload();
      p?.onTargetsChanged?.();
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const refreshJob = async (jobId: string) => {
    try {
      const st = await getSshJobStatus(jobId);
      setJobLog((prev) => ({ ...prev, [jobId]: st }));
      setJobs((prev) => prev.map((j) => (j.id === jobId ? st : j)));
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const removeJob = async (jobId: string) => {
    try {
      await deleteSshJobApi(jobId);
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      setJobLog((prev) => {
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const clearFinished = async () => {
    try {
      await clearFinishedSshJobs();
      await reload();
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>{t("Server SSH")}</h2>
        <p>
          {t(
            "Jalankan perintah, build berat, dan pekerjaan proyek di komputer atau VPS lain lewat SSH. Tugas latar belakang tetap berjalan di server walau laptop ini ditutup."
          )}
        </p>
      </header>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}

      {draft ? (
        <form className="pane-card" onSubmit={onSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="pane-card-title">{draft.id ? t("Ubah server SSH") : t("Tambah server SSH")}</div>
          <div className="field-grid">
            <Field label={t("Nama tampilan")}>
              <input
                className="field"
                placeholder={t("mis. VPS Kantor")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Field>
            <Field label={t("Host / IP")}>
              <input
                className="field"
                placeholder="192.168.1.50 / dev.contoh.id"
                value={draft.host}
                required
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
              />
            </Field>
          </div>
          <div className="field-grid">
            <Field label={t("User SSH")}>
              <input
                className="field"
                placeholder="ubuntu"
                value={draft.user}
                required
                onChange={(e) => setDraft({ ...draft, user: e.target.value })}
              />
            </Field>
            <Field label="Port">
              <input
                className="field"
                type="number"
                min={1}
                max={65535}
                value={draft.port}
                onChange={(e) => setDraft({ ...draft, port: e.target.value })}
              />
            </Field>
          </div>
          <div className="field-grid">
            <Field label={t("Folder kerja di server")}>
              <input
                className="field"
                placeholder="~/proyek-saya"
                value={draft.remotePath}
                onChange={(e) => setDraft({ ...draft, remotePath: e.target.value })}
              />
            </Field>
            <Field label={t("File kunci SSH (opsional)")} hint={t("Kosongkan untuk memakai kunci bawaan ~/.ssh")}>
              <input
                className="field"
                placeholder="~/.ssh/id_ed25519"
                value={draft.keyPath}
                onChange={(e) => setDraft({ ...draft, keyPath: e.target.value })}
              />
            </Field>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={draft.isDefault}
              onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })}
            />
            <span>{t("Jadikan server bawaan untuk sesi baru")}</span>
          </label>
          <div className="set-row end">
            <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
              {t("Batal")}
            </button>
            <button type="submit" className="btn-primary" disabled={saving || !draft.host.trim() || !draft.user.trim()}>
              {saving ? t("Menyimpan…") : t("Simpan")}
            </button>
          </div>
        </form>
      ) : (
        <div className="schedule-new">
          <button type="button" className="btn-primary" onClick={() => setDraft(emptyDraft())}>
            <IconPlus size={14} /> {t("Tambah server SSH")}
          </button>
        </div>
      )}

      {targets === null ? (
        <div className="pane-empty">
          <span className="spinner" /> {t("Memuat server SSH…")}
        </div>
      ) : targets.length === 0 ? (
        <div className="pane-card" style={{ marginTop: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("Belum ada server SSH")}</div>
          <div className="faint-text" style={{ fontSize: 13 }}>
            {t("Pastikan PC ini sudah bisa login tanpa password (kunci SSH di ~/.ssh) ke server tujuan, lalu tambahkan di atas.")}
          </div>
        </div>
      ) : (
        <div className="plugin-list" style={{ marginTop: 12 }}>
          {targets.map((srv) => {
            const tr = testResults[srv.id];
            return (
              <div key={srv.id} className="pane-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong>{srv.name}</strong>
                      {srv.isDefault && (
                        <span className="mono-xs" style={{ padding: "2px 6px", borderRadius: 4, background: "var(--bg-elev)" }}>
                          {t("Utama")}
                        </span>
                      )}
                    </div>
                    <div className="mono-xs faint-text" style={{ marginTop: 2 }}>
                      {srv.user}@{srv.host}:{srv.port} · {srv.remotePath}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button type="button" className="btn-secondary" disabled={testingId === srv.id} onClick={() => void runTest(srv.id)}>
                      <IconCheck size={13} /> {testingId === srv.id ? t("Mengetes…") : t("Tes sambungan")}
                    </button>
                    <button
                      type="button"
                      className="ghost-icon"
                      title={t("Ubah")}
                      onClick={() =>
                        setDraft({
                          id: srv.id,
                          name: srv.name,
                          host: srv.host,
                          user: srv.user,
                          port: String(srv.port),
                          remotePath: srv.remotePath,
                          keyPath: srv.keyPath ?? "",
                          isDefault: Boolean(srv.isDefault),
                        })
                      }
                    >
                      <IconPencil size={14} />
                    </button>
                    {confirmDeleteId === srv.id ? (
                      <>
                        <button type="button" className="btn-secondary" onClick={() => void remove(srv)}>
                          {t("Ya, hapus")}
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => setConfirmDeleteId(null)}>
                          {t("Batal")}
                        </button>
                      </>
                    ) : (
                      <button type="button" className="ghost-icon" title={t("Hapus")} onClick={() => setConfirmDeleteId(srv.id)}>
                        <IconTrash size={14} />
                      </button>
                    )}
                  </div>
                </div>
                {tr && (
                  <div className={`pane-notice ${tr.ok ? "ok" : "err"}`} style={{ margin: 0 }}>
                    {tr.message}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {jobs.length > 0 && (
        <section style={{ marginTop: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>{t("Tugas latar belakang di server")}</div>
            {jobs.some((j) => (jobLog[j.id]?.running ?? j.running) === false) && (
              <button type="button" className="btn-secondary" onClick={() => void clearFinished()}>
                {t("Bersihkan yang selesai")}
              </button>
            )}
          </div>
          <div className="plugin-list">
            {jobs.slice(0, 8).map((j) => {
              const live = jobLog[j.id] ?? (!j.running ? j : undefined);
              return (
                <div key={j.id} className="pane-card" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <code className="mono-xs" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {j.command}
                    </code>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button type="button" className="btn-secondary" onClick={() => void refreshJob(j.id)}>
                        <IconRefresh size={12} /> {t("Cek status")}
                      </button>
                      <button type="button" className="ghost-icon" title={t("Hapus")} onClick={() => void removeJob(j.id)}>
                        <IconTrash size={13} />
                      </button>
                    </div>
                  </div>
                  {live && (
                    <pre className="mono-xs" style={{ margin: 0, padding: 8, borderRadius: 6, background: "var(--bg-elev)", maxHeight: 140, overflow: "auto", whiteSpace: "pre-wrap" }}>
                      {live.running ? t("Masih berjalan di server") : t("Selesai (kode keluar {code})", { code: String(live.exitCode ?? 0) })}
                      {live.outputTail ? `\n\n${live.outputTail}` : ""}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
