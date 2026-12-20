import { useCallback, useEffect, useState } from "react";
import type { AccentTheme, DesktopPerf, DesktopUpdateState, PublicConfig, UpdateInfo } from "@raffia/shared";
import { getUpdateInfo, isNativeApp, setUpdateConfig, testServerConnection } from "../../api";
import { IconCheck, IconDownload, IconMoon, IconQr, IconRefresh, IconSun } from "../icons";
import QrScanner from "../QrScanner";
import { Field, Toggle } from "./BuiltinSettings";
import { setExamplesHidden, useExamplesHidden } from "../../examples";
import { setAutoOpen, useAutoOpen } from "../../files";
import { notifyPermission, requestNotifyPermission, setNotifyEnabled, useNotifyEnabled, type NotifyPermission } from "../../notify";
import { setMotionPref, useMotionPref, useOsReducedMotion, type MotionPref } from "../../motion";
import { detectLang, locale, setLangPref, t, tx, type LangPref, useLangPref } from "../../i18n";
import { desktopPerf, desktopUpdate, perfRows, useDesktopUpdate } from "../../desktop";
import { cancelDownload, downloadAndInstall, installDownloaded, installMessage, isPhoneApp, useMobileDownload } from "../../mobileUpdate";

export const ACCENTS: { id: AccentTheme; label: string; hex: string }[] = [
  { id: "primal", label: "Primal", hex: "#F42992" },
  { id: "abyssal", label: "Abyssal", hex: "#E03A3E" },
  { id: "chaos", label: "Chaos", hex: "#3B82F6" },
];

interface Props {
  theme: "light" | "dark";
  setTheme: (t: "light" | "dark") => void;
  accent: AccentTheme;
  setAccent: (a: AccentTheme) => void;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  onSaveConnection: (serverUrl: string, authToken: string) => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onUpdateInfo?: (u: UpdateInfo) => void;
}

export default function GeneralPane(p: Props) {
  const examplesHidden = useExamplesHidden();
  const autoOpen = useAutoOpen();
  const [urlDraft, setUrlDraft] = useState(p.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(p.authToken);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const [scanning, setScanning] = useState(false);

  const testAndSave = (e: React.FormEvent) => {
    e.preventDefault();
    void saveConnection(urlDraft, tokenDraft);
  };

  const saveConnection = async (url: string, token: string) => {
    setTesting(true);
    setStatus(null);
    const res = await testServerConnection(url, token);
    setTesting(false);
    if (res.ok) {
      p.onSaveConnection(url, token);
      setStatus({ ok: true, text: t("Terhubung · {ms} ms", { ms: res.latencyMs ?? 0 }) });
    } else {
      setStatus({ ok: false, text: res.error ?? t("Gagal terhubung") });
    }
  };

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>General</h2>
        <p>{t("Tampilan aplikasi dan koneksi ke server agent.")}</p>
      </header>

      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">{t("Tema")}</div>
            <div className="pane-card-sub">{t("Mode terang atau gelap.")}</div>
          </div>
          <div className="seg">
            <button type="button" className={`seg-btn ${p.theme === "light" ? "active" : ""}`} onClick={() => p.setTheme("light")}>
              <IconSun size={14} /> {t("Terang")}
            </button>
            <button type="button" className={`seg-btn ${p.theme === "dark" ? "active" : ""}`} onClick={() => p.setTheme("dark")}>
              <IconMoon size={14} /> {t("Gelap")}
            </button>
          </div>
        </div>
        <div className="pane-divider" />
        <div className="pane-card-title">{t("Aksen")}</div>
        <div className="pane-card-sub">{t("Warna aksen, favicon, dan logo Raffia ikut berubah.")}</div>
        <div className="swatches">
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`swatch ${p.accent === a.id ? "selected" : ""}`}
              onClick={() => p.setAccent(a.id)}
              aria-pressed={p.accent === a.id}
            >
              <span className="swatch-dot" style={{ background: a.hex }}>
                {p.accent === a.id && <IconCheck size={12} color="#fff" />}
              </span>
              <span className="swatch-name">{a.label}</span>
              <span className="swatch-hex mono-xs">{a.hex}</span>
            </button>
          ))}
        </div>
      </section>

      <LanguageCard />

      <MotionCard />

      <section className="pane-card">
        <Toggle
          label={t("Contoh tugas di Home")}
          hint={t("Kartu contoh di bawah kotak chat Home. Klik salah satu untuk mengisi kotak chat, lalu kirim sendiri.")}
          checked={!examplesHidden}
          onChange={(v) => setExamplesHidden(!v)}
        />
        <Toggle
          label={t("Buka file hasil otomatis")}
          hint={t("Setelah Raffia membuat atau mengubah file, file utamanya langsung tampil di panel kanan. Website tampil hidup dan ikut diperbarui. Excel, Word, dan PDF dibuka lewat tombol Buka di aplikasi.")}
          checked={autoOpen}
          onChange={setAutoOpen}
        />
      </section>

      <NotifyCard />

      <form className="pane-card" onSubmit={testAndSave}>
        <div className="pane-card-title">{t("Server agent (LAN / Tailscale)")}</div>
        <div className="pane-card-sub">{t("Kosongkan untuk memakai server yang menyajikan halaman ini.")}</div>
        <label className="form-field">
          <span>Server URL</span>
          <input
            type="url"
            className="field"
            value={urlDraft}
            placeholder="http://192.168.x.x:3000"
            onChange={(e) => setUrlDraft(e.target.value)}
          />
        </label>
        <label className="form-field">
          <span>{t("Access token (opsional)")}</span>
          <input
            type="password"
            className="field"
            value={tokenDraft}
            placeholder="RAFFIA_AUTH_TOKEN"
            autoComplete="off"
            onChange={(e) => setTokenDraft(e.target.value)}
          />
        </label>
        <div className="set-row">
          <button type="submit" className="btn-primary" disabled={testing}>
            {testing ? t("Mengecek…") : t("Simpan & tes koneksi")}
          </button>
          {isNativeApp() && (
            <button type="button" className="btn-secondary connect-scan" disabled={testing} onClick={() => setScanning(true)}>
              <IconQr size={15} /> {t("Pindai QR")}
            </button>
          )}
          {status && <span className={`conn-status ${status.ok ? "ok" : "err"}`}>{status.text}</span>}
        </div>
        {scanning && (
          <QrScanner
            onClose={() => setScanning(false)}
            onResult={(r) => {
              setScanning(false);
              setUrlDraft(r.url);
              setTokenDraft(r.token);
              void saveConnection(r.url, r.token);
            }}
          />
        )}
      </form>

      {p.serverConfig && (
        <section className="pane-card">
          <div className="pane-card-title">{t("Info server")}</div>
          <div className="kv">
            <span>Host</span>
            <span className="mono-xs">{p.serverConfig.hostName}</span>
          </div>
          <div className="kv">
            <span>Workspace</span>
            <span className="mono-xs">{p.serverConfig.workspaceName}</span>
          </div>
          <div className="kv">
            <span>Browser CDP</span>
            <span className="mono-xs">{p.serverConfig.cdpTarget.replace(/^https?:\/\//, "")}</span>
          </div>
          <div className="kv">
            <span>Context window</span>
            <span className="mono-xs">{t("{n} token", { n: p.serverConfig.contextWindow.toLocaleString(locale()) })}</span>
          </div>
        </section>
      )}

      <UpdateCard onUpdateInfo={p.onUpdateInfo} />

      <PerfCard />

      {p.canInstallPwa && (
        <section className="pane-card">
          <div className="pane-card-head">
            <div>
              <div className="pane-card-title">{t("Aplikasi")}</div>
              <div className="pane-card-sub">{t("Pasang Raffia sebagai aplikasi (PWA) di perangkat ini.")}</div>
            </div>
            <button type="button" className="btn-secondary" onClick={p.onInstallPwa}>
              {t("Pasang")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/** Desktop app only: how fast Raffia opened and how much memory it uses right now (a number on the user's own PC). */
function PerfCard() {
  const [perf, setPerf] = useState<DesktopPerf | null>(null);
  const [busy, setBusy] = useState(false);
  const measure = useCallback(async () => {
    setBusy(true);
    setPerf(await desktopPerf());
    setBusy(false);
  }, []);
  useEffect(() => {
    void measure();
  }, [measure]);
  if (!perf) return null;
  const rows = perfRows(perf);
  return (
    <section className="pane-card">
      <div className="pane-card-head">
        <div>
          <div className="pane-card-title">{t("Kinerja")}</div>
          <div className="pane-card-sub">{t("Waktu buka dan memori Raffia di PC ini.")}</div>
        </div>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void measure()}>
          {t("Ukur ulang")}
        </button>
      </div>
      <div className="kv">
        <span>{t("Waktu buka")}</span>
        <span className="mono-xs">{rows.open}</span>
      </div>
      <div className="kv">
        <span>{t("Memori")}</span>
        <span className="mono-xs">{rows.memory}</span>
      </div>
      <div className="kv">
        <span>{t("Rincian memori")}</span>
        <span className="mono-xs">{rows.parts}</span>
      </div>
    </section>
  );
}

/** Always labelled in both languages, so it can be found whatever language is showing. */
function LanguageCard() {
  const pref = useLangPref();
  const detected = detectLang() === "id" ? "Bahasa Indonesia" : "English";
  const options: { id: LangPref; label: string }[] = [
    { id: "auto", label: t("Otomatis") },
    { id: "id", label: "Bahasa Indonesia" },
    { id: "en", label: "English" },
  ];
  return (
    <section className="pane-card">
      <div className="pane-card-head">
        <div>
          <div className="pane-card-title">Bahasa · Language</div>
          <div className="pane-card-sub">{t("Otomatis mengikuti bahasa sistem atau browser (sekarang: {lang}).", { lang: detected })}</div>
        </div>
        <div className="seg" role="radiogroup" aria-label="Bahasa · Language">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={pref === o.id}
              className={`seg-btn ${pref === o.id ? "active" : ""}`}
              onClick={() => setLangPref(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function MotionCard() {
  const pref = useMotionPref();
  const osReduce = useOsReducedMotion();
  const options: { id: MotionPref; label: string }[] = [
    { id: "full", label: t("Penuh") },
    { id: "minimal", label: t("Minimal") },
  ];
  return (
    <section className="pane-card">
      <div className="pane-card-head">
        <div>
          <div className="pane-card-title">{t("Animasi")}</div>
          <div className="pane-card-sub">
            {osReduce
              ? t("Perangkat ini meminta animasi dikurangi, jadi Raffia memakai mode Minimal.")
              : t("Penuh: pesan, panel, dan indikator bergerak halus. Minimal: tampilan polos tanpa efek tambahan.")}
          </div>
        </div>
        <div className="seg" role="radiogroup" aria-label={t("Animasi")}>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={pref === o.id}
              className={`seg-btn ${pref === o.id ? "active" : ""}`}
              onClick={() => setMotionPref(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Notifications while Raffia isn't in front: reply done, needs approval / a question, scheduled tasks. */
function NotifyCard() {
  const on = useNotifyEnabled();
  const [perm, setPerm] = useState<NotifyPermission | null>(null);
  useEffect(() => {
    void notifyPermission().then(setPerm);
  }, [on]);
  const allow = async () => setPerm(await requestNotifyPermission());
  return (
    <section className="pane-card">
      <Toggle
        label={t("Notifikasi")}
        hint={t("Kabari saat Raffia selesai menjawab, butuh persetujuan, atau bertanya — hanya ketika kamu sedang tidak melihat Raffia (aplikasi lain di depan, jendela di tray, atau aplikasi HP di latar belakang). Klik notifikasinya untuk membuka chat itu.")}
        checked={on}
        onChange={(v) => {
          setNotifyEnabled(v);
          if (v) void allow();
        }}
      />
      {on && perm === "unsupported" && <div className="pane-card-sub">{t("Browser ini tidak mendukung notifikasi.")}</div>}
      {on && perm === "denied" && <div className="pane-card-sub">{t("Izin notifikasi ditolak. Izinkan lagi lewat pengaturan browser atau pengaturan aplikasi di HP.")}</div>}
      {on && perm === "default" && (
        <button type="button" className="btn-secondary" onClick={() => void allow()}>
          {t("Izinkan notifikasi")}
        </button>
      )}
    </section>
  );
}

function UpdateCard({ onUpdateInfo }: { onUpdateInfo?: (u: UpdateInfo) => void }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAdv, setShowAdv] = useState(false);
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const desk = useDesktopUpdate();
  const [installing, setInstalling] = useState(false);
  // A wait for the agent that was cancelled elsewhere (banner / top bar) frees the button here too
  const deskWaiting = desk?.waiting === true;
  const deskInstalling = desk?.installing === true;
  useEffect(() => {
    if (!deskWaiting && !deskInstalling) setInstalling(false);
  }, [deskWaiting, deskInstalling]);
  /** The desktop app installs updates itself here (Windows installer, Linux AppImage) */
  const canSelfUpdate = Boolean(desk && desk.stage !== "unsupported");
  /** Phone app: checks GitHub itself and installs its own APK */
  const phone = isPhoneApp();
  const phoneDl = useMobileDownload();
  const [note, setNote] = useState<string | null>(null);
  const phoneInstall = async (fn: () => Promise<Parameters<typeof installMessage>[0]>) => {
    setNote(null);
    const msg = installMessage(await fn(), info?.latest ?? phoneDl.version);
    if (msg) setNote(msg);
  };

  const apply = (u: UpdateInfo) => {
    setInfo(u);
    setRepo(u.repo);
    onUpdateInfo?.(u);
  };

  useEffect(() => {
    getUpdateInfo()
      .then(apply)
      .catch((e) => setErr((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn: () => Promise<UpdateInfo>) => {
    setBusy(true);
    setErr(null);
    try {
      apply(await fn());
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  if (!info) return err ? <div className="pane-notice err">{err}</div> : null;
  const checked = info.checkedAt ? new Date(info.checkedAt).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) : null;

  return (
    <section className="pane-card">
      <div className="pane-card-head">
        <div>
          <div className="pane-card-title">{t("Pembaruan")}</div>
          <div className="pane-card-sub">
            {phone ? (
              info.current ? (
                tx("Raffia Android {version}. Aplikasi ini mengecek GitHub Releases sendiri tiap 6 jam, tanpa perlu tersambung ke PC.", {
                  version: <span className="mono-xs">{info.current}</span>,
                })
              ) : (
                t("Aplikasi ini mengecek GitHub Releases sendiri tiap 6 jam, tanpa perlu tersambung ke PC.")
              )
            ) : info.current ? (
              <>
                {tx("Raffia desktop {version}. Raffia mengecek GitHub Releases tiap 6 jam dan menampilkan pemberitahuan saat ada versi baru.", {
                  version: <span className="mono-xs">{info.current}</span>,
                })}
              </>
            ) : (
              t("Pengecekan versi hanya berlaku untuk aplikasi desktop; halaman ini disajikan server web/dev.")
            )}
          </div>
        </div>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => {
            void run(() => getUpdateInfo(true));
            if (canSelfUpdate) void desktopUpdate.check();
          }}
        >
          {busy ? <span className="spinner" /> : <IconRefresh size={14} />} {t("Cek sekarang")}
        </button>
      </div>

      {phone && phoneDl.stage === "downloading" ? (
        <div className="pane-notice ok update-row">
          <span>{tx("Mengunduh versi {version}…", { version: <strong>{phoneDl.version ?? ""}</strong> })}</span>
          <span className="update-progress" aria-hidden="true">
            <span style={{ width: `${phoneDl.percent}%` }} />
          </span>
          <span className="faint-text mono-xs">{phoneDl.percent}%</span>
          <button type="button" className="update-link subtle" onClick={() => void cancelDownload()}>
            {t("Batalkan")}
          </button>
        </div>
      ) : phone && phoneDl.stage === "ready" && phoneDl.version ? (
        <div className="pane-notice ok update-row">
          <span>{tx("Versi baru {version} sudah diunduh", { version: <strong>{phoneDl.version}</strong> })}</span>
          <button type="button" className="update-link" onClick={() => void phoneInstall(installDownloaded)}>
            <IconDownload size={13} /> {t("Pasang")}
          </button>
        </div>
      ) : phone && info.available && info.latest ? (
        <div className="pane-notice ok update-row">
          <span>{tx("Versi {latest} tersedia.", { latest: <strong>{info.latest}</strong> })}</span>
          <button type="button" className="update-link" onClick={() => void phoneInstall(() => downloadAndInstall(info))}>
            <IconDownload size={13} /> {t("Unduh & pasang")}
          </button>
          {info.url && (
            <a className="update-link subtle" href={info.url} target="_blank" rel="noreferrer">
              {t("Catatan rilis")}
            </a>
          )}
        </div>
      ) : info.available && info.latest ? (
        <div className="pane-notice ok update-row">
          <span>
            {tx("Versi {latest} tersedia.", { latest: <strong>{info.latest}</strong> })}
          </span>
          <a className="update-link" href={info.downloadUrl ?? info.url ?? "#"} target="_blank" rel="noreferrer">
            <IconDownload size={13} /> {t("Unduh installer")}
          </a>
          {info.url && (
            <a className="update-link subtle" href={info.url} target="_blank" rel="noreferrer">
              {t("Catatan rilis")}
            </a>
          )}
        </div>
      ) : info.error ? (
        <div className="pane-notice warn">{info.error}</div>
      ) : info.latest ? (
        <div className="pane-card-sub">
          {tx("Rilis terbaru: {version}", { version: <span className="mono-xs">{info.latest}</span> })}
          {info.current ? t(" · sudah versi terbaru") : ""}
        </div>
      ) : null}
      {checked && <div className="pane-card-sub faint-text">{t("Terakhir dicek {time}", { time: checked })}</div>}
      {err && <div className="pane-notice err">{err}</div>}
      {note && <div className="pane-notice">{note}</div>}
      {desk && (
        <DesktopUpdateStatus
          s={desk}
          installing={installing}
          onRestart={async () => {
            setInstalling(true);
            if (!(await desktopUpdate.restart())) setInstalling(false);
          }}
          onCancelWait={async () => {
            await desktopUpdate.cancelWait();
            setInstalling(false);
          }}
        />
      )}

      <Toggle
        label={t("Cek otomatis")}
        hint={phone ? t("Cek GitHub Releases di latar belakang dan tampilkan pemberitahuan saat ada versi baru.") : t("Cek GitHub Releases di latar belakang (hanya aplikasi desktop).")}
        checked={info.autoCheck}
        onChange={(v) => run(() => setUpdateConfig({ autoCheck: v }))}
      />
      {phone && (
        <Toggle
          label={t("Pasang pembaruan otomatis")}
          hint={t("Unduh versi baru di latar belakang (sekitar 5 MB), lalu tampilkan tombol Pasang. Android tetap meminta kamu menekan Pasang.")}
          checked={info.autoInstall}
          onChange={(v) => run(() => setUpdateConfig({ autoInstall: v }))}
        />
      )}
      {canSelfUpdate && (
        <Toggle
          label={t("Pasang pembaruan otomatis")}
          hint={t("Unduh versi baru di latar belakang, lalu tawarkan Restart sekarang / Nanti. Kalau dibiarkan, versi baru dipasang saat Raffia ditutup.")}
          checked={info.autoInstall}
          onChange={(v) => void run(() => setUpdateConfig({ autoInstall: v })).then(() => desktopUpdate.refresh())}
        />
      )}

      {!phone && (
        <button type="button" className="text-btn accent update-adv-toggle" onClick={() => setShowAdv((v) => !v)}>
          {showAdv ? t("Sembunyikan") : t("Sumber rilis & token GitHub")}
        </button>
      )}
      {!phone && showAdv && (
        <form
          className="update-adv"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => setUpdateConfig({ repo, ...(token.trim() ? { token: token.trim() } : {}) })).then(() => desktopUpdate.refresh());
            setToken("");
          }}
        >
          <Field label={t("Repo GitHub")} hint={t("Tempat rilis installer, format pemilik/nama.")}>
            <input className="field mono-input" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="whyuangga/raffia-agent" />
          </Field>
          <Field
            label={`GitHub token${info.hasToken ? t(" (tersimpan)") : ""}`}
            hint={t("Perlu selama repo masih privat. Pakai fine-grained token khusus repo ini dengan izin Contents: Read-only. Tanpa token, Raffia memakai GITHUB_TOKEN atau login gh auth di PC ini bila ada.")}
          >
            <input
              className="field mono-input"
              type="password"
              autoComplete="off"
              value={token}
              placeholder={info.hasToken ? t("•••••••• (biarkan kosong untuk tetap)") : "github_pat_…"}
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
          <div className="set-row">
            <button type="submit" className="btn-primary" disabled={busy}>
              {t("Simpan & cek")}
            </button>
            {info.hasToken && (
              <button type="button" className="text-btn danger" disabled={busy} onClick={() => void run(() => setUpdateConfig({ token: null })).then(() => desktopUpdate.refresh())}>
                {t("Hapus token")}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

/** What the desktop app's own updater is doing (Windows installer / Linux AppImage). */
function DesktopUpdateStatus({
  s,
  installing,
  onRestart,
  onCancelWait,
}: {
  s: DesktopUpdateState;
  installing: boolean;
  onRestart: () => void;
  onCancelWait: () => void;
}) {
  if (s.stage === "unsupported") {
    if (s.unsupported !== "deb") return null;
    return (
      <div className="pane-notice">
        {tx("Versi .deb tidak bisa memperbarui dirinya sendiri. Unduh .deb terbaru lalu pasang dengan {cmd}, atau pakai versi AppImage yang bisa memperbarui otomatis.", {
          cmd: <span className="mono-xs">sudo apt install ./Raffia-Agent-….deb</span>,
        })}
      </div>
    );
  }
  if (s.stage === "ready" && s.waiting) {
    return (
      <div className="pane-notice ok update-row">
        <span>
          <span className="spinner" aria-hidden="true" />{" "}
          {tx("Versi {version} siap. Menunggu agent selesai bekerja, lalu Raffia restart sendiri.", { version: <strong>{s.version ?? ""}</strong> })}
        </span>
        <button type="button" className="btn-secondary" onClick={onCancelWait}>
          {t("Batalkan")}
        </button>
      </div>
    );
  }
  if (s.stage === "ready") {
    return (
      <div className="pane-notice ok update-row">
        <span>{tx("Versi {version} sudah diunduh dan siap dipasang.", { version: <strong>{s.version ?? ""}</strong> })}</span>
        <button type="button" className="btn-primary" disabled={installing} onClick={onRestart}>
          {installing ? <span className="spinner" /> : null} {installing ? t("Memasang…") : t("Restart sekarang")}
        </button>
      </div>
    );
  }
  if (s.stage === "downloading") {
    return (
      <div className="pane-notice update-row">
        <span>{tx("Mengunduh versi {version}…", { version: <strong>{s.version ?? ""}</strong> })}</span>
        <span className="update-progress" aria-hidden="true">
          <span style={{ width: `${s.percent ?? 0}%` }} />
        </span>
        <span className="faint-text mono-xs">{s.percent ?? 0}%</span>
      </div>
    );
  }
  if (s.stage === "checking") return <div className="pane-card-sub faint-text">{t("Mengecek pembaruan…")}</div>;
  if (s.stage === "error") {
    const text =
      s.error === "auth"
        ? t("GitHub menolak akses. Repo privat butuh GitHub token yang valid — isi di Sumber rilis & token GitHub.")
        : s.error === "not-found"
          ? t("Rilis atau file pembaruan (latest.yml) tidak ditemukan di repo ini.")
          : s.error === "network"
            ? t("Tidak bisa menghubungi GitHub. Cek koneksi internet; Raffia mencoba lagi nanti.")
            : t("Pembaruan otomatis gagal.");
    return (
      <div className="pane-notice warn" title={s.errorDetail ?? undefined}>
        {text}
        {s.error === "other" && s.errorDetail ? <div className="mono-xs faint-text">{s.errorDetail}</div> : null}
      </div>
    );
  }
  return null;
}
