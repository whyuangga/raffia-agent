import { useCallback, useEffect, useRef, useState } from "react";
import type { BackupFileInfo, BackupInspectResult, BackupKind, BackupRestoreResult, BackupState, BackupSummary } from "@raffia/shared";
import {
  applyUiPrefs,
  createLocalBackup,
  deleteLocalBackup,
  downloadBackup,
  fetchLocalBackup,
  getBackupState,
  inspectBackupFile,
  inspectLocalBackup,
  isNativeApp,
  restoreBackupFile,
  restoreLocalBackup,
  setBackupConfig,
} from "../../api";
import { formatBytes } from "../../format";
import { locale, t, tk, type TKey } from "../../i18n";
import { IconArchive, IconDownload, IconHistory, IconTrash, IconUpload } from "../icons";
import { Field, Seg, Toggle } from "./BuiltinSettings";

const KIND_LABEL: Record<BackupKind | "download", TKey> = {
  auto: tk("Otomatis"),
  manual: tk("Manual"),
  "pre-restore": tk("Sebelum restore"),
  download: tk("Unduhan"),
};

const KEEP_CHOICES = [3, 7, 14, 30];

function when(ms: number): string {
  return new Date(ms).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** "12 chat · 340 pesan · 2 provider · …" (zeros left out) */
function summaryLine(s: BackupSummary): string {
  const parts: [number, TKey][] = [
    [s.conversations, tk("{n} chat")],
    [s.messages, tk("{n} pesan")],
    [s.folders, tk("{n} folder")],
    [s.providers, tk("{n} provider")],
    [s.mcpServers, tk("{n} server MCP")],
    [s.plugins, tk("{n} plugin")],
    [s.skills, tk("{n} skill")],
    [s.memories, tk("{n} ingatan")],
    [s.schedules, tk("{n} tugas terjadwal")],
  ];
  const out = parts.filter(([n]) => n > 0).map(([n, k]) => t(k, { n }));
  return out.length ? out.join(" · ") : t("Kosong");
}

interface Pending {
  info: BackupInspectResult;
  /** An uploaded file, or the name of a backup in the local folder */
  file?: File;
  local?: string;
}

export default function DataPane() {
  const [state, setState] = useState<BackupState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [withKeys, setWithKeys] = useState(false);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [restorePw, setRestorePw] = useState("");
  const [done, setDone] = useState<BackupRestoreResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const native = isNativeApp();

  const reload = useCallback(async () => {
    try {
      setState(await getBackupState());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    setNotice(null);
    try {
      const ok = await fn();
      if (ok) setNotice({ ok: true, text: ok });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
    await reload();
  };

  const pwProblem = withKeys
    ? pw.length < 8
      ? t("Password minimal 8 karakter.")
      : pw !== pw2
        ? t("Password tidak sama.")
        : null
    : null;

  const download = () =>
    run("download", async () => {
      const { name, blob } = await downloadBackup({ includeSecrets: withKeys, password: withKeys ? pw : undefined });
      saveBlob(name, blob);
      setPw("");
      setPw2("");
      return t("Backup diunduh: {name}", { name });
    });

  const pickFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    setNotice(null);
    setDone(null);
    try {
      setRestorePw("");
      setPending({ info: await inspectBackupFile(file), file });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const pickLocal = async (f: BackupFileInfo) => {
    setNotice(null);
    setDone(null);
    try {
      setRestorePw("");
      setPending({ info: await inspectLocalBackup(f.name), local: f.name });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
  };

  const restore = () => {
    if (!pending) return;
    run("restore", async () => {
      const r = pending.file ? await restoreBackupFile(pending.file, restorePw || undefined) : await restoreLocalBackup(pending.local!);
      applyUiPrefs(r.ui);
      setPending(null);
      setRestorePw("");
      setDone(r);
      // Chats, models and settings all changed: start the UI fresh (unless plugins need attention first)
      if (r.missingPlugins.length === 0) window.setTimeout(() => window.location.reload(), 1800);
    });
  };

  const cfg = state?.config;

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>{t("Data")}</h2>
        <p>
          {t("Backup semua isi Raffia ke satu file: chat & folder, provider model, plugin, server MCP, skill, memori, tugas terjadwal, dan setelan. Pulihkan di PC ini atau di PC lain.")}
        </p>
      </header>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}
      {error && <div className="pane-notice err">{error}</div>}
      {done && (
        <div className="pane-notice ok">
          {t("Restore selesai: {what}.", { what: summaryLine(done.summary) })}{" "}
          {done.keptSecrets > 0 && t("{n} API key/token yang sudah ada di PC ini dipakai lagi.", { n: done.keptSecrets })}{" "}
          {done.missingPlugins.length > 0 ? (
            <>
              {t("Plugin ini perlu dipasang ulang di Settings → Plugins: {list}.", { list: done.missingPlugins.join(", ") })}{" "}
              <button type="button" className="text-btn accent" onClick={() => window.location.reload()}>
                {t("Muat ulang Raffia")}
              </button>
            </>
          ) : (
            t("Memuat ulang Raffia…")
          )}
        </div>
      )}

      {pending && (
        <section className="pane-card backup-confirm">
          <div className="pane-card-title">
            {t("Pulihkan backup dari {time}?", { time: when(pending.info.createdAt) })}
          </div>
          <div className="backup-summary">{summaryLine(pending.info.summary)}</div>
          <div className="pane-card-sub">
            {t(KIND_LABEL[pending.info.kind])}
            {pending.info.appVersion ? ` · Raffia ${pending.info.appVersion}` : ""} ·{" "}
            {pending.info.includesSecrets
              ? t("berisi API key & token")
              : t("tanpa API key: kunci yang sudah ada di PC ini dipakai lagi bila alamatnya sama")}
          </div>
          {pending.info.encrypted && (
            <Field label={t("Password backup")}>
              <input
                className="field"
                type="password"
                autoComplete="off"
                value={restorePw}
                onChange={(e) => setRestorePw(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && restorePw) restore();
                }}
              />
            </Field>
          )}
          <div className="pane-notice warn">
            {t("Semua chat dan setelan yang ada sekarang akan diganti isi backup ini. Raffia membuat cadangan dulu (“Sebelum restore” di daftar bawah), jadi bisa dikembalikan.")}
          </div>
          <div className="plugin-actions">
            <button type="button" className="pill-btn" onClick={() => setPending(null)} disabled={busy === "restore"}>
              {t("Batal")}
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={restore}
              disabled={busy === "restore" || (pending.info.encrypted && !restorePw)}
            >
              {busy === "restore" ? <span className="spinner" /> : <IconHistory size={14} />} {t("Pulihkan")}
            </button>
          </div>
        </section>
      )}

      <section className="pane-card">
        <div className="pane-card-title">{t("Unduh backup")}</div>
        <div className="pane-card-sub">
          {t("Simpan filenya di tempat aman (flashdisk, Google Drive). Tanpa API key, file aman dibagikan; kunci perlu diisi ulang di PC baru.")}
        </div>
        <Toggle
          label={t("Sertakan API key & token")}
          hint={t("Provider, web search, Groq, GitHub, dan login MCP ikut tersimpan. File dikunci dengan password; tanpa password itu backup tidak bisa dibuka.")}
          checked={withKeys}
          onChange={setWithKeys}
        />
        {withKeys && (
          <div className="backup-grid">
            <Field label={t("Password")}>
              <input className="field" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            </Field>
            <Field label={t("Ulangi password")} hint={pw && pwProblem ? pwProblem : undefined}>
              <input className="field" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </Field>
          </div>
        )}
        <div className="plugin-actions">
          <button type="button" className="btn-primary" onClick={download} disabled={native || busy !== null || Boolean(pwProblem)}>
            {busy === "download" ? <span className="spinner" /> : <IconDownload size={14} />} {t("Unduh backup")}
          </button>
        </div>
        {native && <div className="pane-card-sub">{t("Aplikasi Android belum bisa menyimpan file. Unduh backup dari Raffia di PC atau browser.")}</div>}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Pulihkan dari file")}</div>
        <div className="pane-card-sub">{t("Pilih file .raffia-backup. Isinya ditampilkan dulu sebelum apa pun diganti.")}</div>
        <div className="plugin-actions">
          <button type="button" className="pill-btn" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
            <IconUpload size={13} /> {t("Pilih file backup…")}
          </button>
          <input ref={fileRef} type="file" accept=".raffia-backup,application/octet-stream,application/gzip" hidden onChange={(e) => pickFile(e.target.files?.[0])} />
        </div>
      </section>

      {state && cfg && (
        <section className="pane-card">
          <div className="pane-card-title">{t("Backup otomatis")}</div>
          <Toggle
            label={t("Backup otomatis di PC ini")}
            hint={t("Disimpan di folder data Raffia, bersama database. Isinya lengkap termasuk API key, sama seperti database Raffia itu sendiri.")}
            checked={cfg.auto}
            onChange={(v) => run("cfg", async () => void setState(await setBackupConfig({ auto: v })))}
          />
          {cfg.auto && (
            <div className="backup-grid">
              <Field label={t("Seberapa sering")}>
                <Seg
                  value={cfg.frequency}
                  options={[
                    ["daily", t("Harian")],
                    ["weekly", t("Mingguan")],
                  ]}
                  onChange={(v) => run("cfg", async () => void setState(await setBackupConfig({ frequency: v })))}
                />
              </Field>
              <Field label={t("Jumlah disimpan")}>
                <select
                  className="field"
                  value={cfg.keep}
                  onChange={(e) => run("cfg", async () => void setState(await setBackupConfig({ keep: Number(e.target.value) })))}
                >
                  {[...new Set([...KEEP_CHOICES, cfg.keep])].sort((a, b) => a - b).map((n) => (
                    <option key={n} value={n}>
                      {t("{n} backup terakhir", { n })}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          <div className="pane-card-sub">
            {state.lastAutoAt ? t("Terakhir: {time}", { time: when(state.lastAutoAt) }) : t("Belum ada backup otomatis")}
            {cfg.auto && state.nextAutoAt
              ? ` · ${state.nextAutoAt <= Date.now() ? t("berikutnya: sebentar lagi") : t("berikutnya: {time}", { time: when(state.nextAutoAt) })}`
              : ""}
          </div>
          {state.lastError && <div className="pane-notice err">{t("Backup otomatis terakhir gagal: {error}", { error: state.lastError })}</div>}
          <div className="pane-card-sub">
            {t("Folder:")} <span className="mono-xs backup-dir">{state.dir}</span>
          </div>
          <div className="plugin-actions">
            <button type="button" className="pill-btn" disabled={busy !== null} onClick={() => run("local", async () => t("Backup dibuat: {name}", { name: (await createLocalBackup()).name }))}>
              {busy === "local" ? <span className="spinner" /> : <IconArchive size={13} />} {t("Backup sekarang")}
            </button>
          </div>
        </section>
      )}

      {state && (
        <>
          <div className="memory-head">
            <span className="faint-text">{t("{n} backup di PC ini", { n: state.files.length })}</span>
          </div>
          {state.files.length > 0 && (
            <div className="pane-card-sub backup-list-note">{t("Backup di PC ini berisi API key dan tidak dikunci password. Hati-hati kalau membagikan filenya.")}</div>
          )}
          {state.files.length === 0 ? (
            <div className="pane-empty">{t("Belum ada backup di PC ini. Backup otomatis pertama dibuat beberapa menit setelah Raffia menyala.")}</div>
          ) : (
            <div className="plugin-list">
              {state.files.map((f) => (
                <div key={f.name} className="plugin-card backup-card">
                  <div className="plugin-top">
                    <div className="plugin-title">
                      <IconArchive size={15} className="title-icon" />
                      <span className="plugin-name">{when(f.createdAt)}</span>
                      <span className={`state-chip ${f.kind === "pre-restore" ? "pending" : f.kind === "manual" ? "active" : "disabled"}`}>{t(KIND_LABEL[f.kind])}</span>
                    </div>
                    <span className="faint-text">{formatBytes(f.size)}</span>
                  </div>
                  <div className="plugin-actions">
                    {confirmDelete === f.name ? (
                      <>
                        <span className="confirm-text">{t("Hapus backup ini?")}</span>
                        <button type="button" className="pill-btn" onClick={() => setConfirmDelete(null)}>
                          {t("Batal")}
                        </button>
                        <button
                          type="button"
                          className="pill-btn danger-solid"
                          onClick={() => {
                            setConfirmDelete(null);
                            run("delete", async () => {
                              await deleteLocalBackup(f.name);
                              return t("Backup dihapus.");
                            });
                          }}
                        >
                          {t("Hapus")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="pill-btn" disabled={busy !== null} onClick={() => pickLocal(f)}>
                          <IconHistory size={12} /> {t("Pulihkan")}
                        </button>
                        {!native && (
                          <button
                            type="button"
                            className="pill-btn"
                            disabled={busy !== null}
                            onClick={() =>
                              run("get", async () => {
                                const { name, blob } = await fetchLocalBackup(f.name);
                                saveBlob(name, blob);
                              })
                            }
                          >
                            <IconDownload size={12} /> {t("Unduh")}
                          </button>
                        )}
                        <button type="button" className="text-btn danger" onClick={() => setConfirmDelete(f.name)}>
                          <IconTrash size={12} /> {t("Hapus")}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
