/**
 * Settings → Editor: use Raffia as the AI agent of a code editor (Zed, JetBrains) over ACP.
 * The editor runs `Raffia acp`; the Raffia app in the tray does the work with its own models, MCP servers,
 * skills and access mode, and approval cards show up in the editor.
 */
import { useEffect, useState } from "react";
import { desktopAcp, type DesktopAcpInfo } from "../../desktop";
import { jetbrainsConfigPath, jetbrainsSnippet, zedSettingsPath, zedSnippet } from "../../acp";
import { t } from "../../i18n";
import { IconCheck, IconCopy } from "../icons";

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary editor-copy"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        });
      }}
    >
      {done ? <IconCheck size={14} /> : <IconCopy size={14} />}
      {done ? t("Tersalin") : t("Salin")}
    </button>
  );
}

function Snippet({ code }: { code: string }) {
  return (
    <div className="editor-snippet">
      <pre className="mono-xs">{code}</pre>
      <CopyButton text={code} />
    </div>
  );
}

export default function EditorPane() {
  const acp = desktopAcp();
  const [info, setInfo] = useState<DesktopAcpInfo | null>(null);
  const [loaded, setLoaded] = useState(!acp);

  useEffect(() => {
    if (!acp) return;
    let alive = true;
    acp
      .info()
      .then((i) => alive && setInfo(i))
      .catch(() => undefined)
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [acp]);

  const platform = info?.platform ?? "";
  const cmd = info ? { command: info.command, args: info.args } : null;

  return (
    <div className="pane editor-pane">
      <header className="pane-head">
        <h2>{t("Editor kode")}</h2>
        <p>{t("Pakai Raffia langsung dari Zed atau JetBrains (IntelliJ, PyCharm, WebStorm, …) lewat ACP — dengan model, MCP, skill, dan mode akses yang sama seperti di aplikasi ini.")}</p>
      </header>

      <section className="pane-card">
        <div className="pane-card-title">{t("Cara kerjanya")}</div>
        <ul className="phone-steps">
          <li>{t("Editor menjalankan perintah Raffia acp. Raffia di tray yang mengerjakan — kalau belum berjalan, dinyalakan otomatis.")}</li>
          <li>{t("Folder proyek yang terbuka di editor menjadi folder kerja sesi itu.")}</li>
          <li>{t("Kartu izin muncul di editor. Mode akses (Read-only, Workspace, Full access) dan model bisa dipilih dari editor.")}</li>
          <li>{t("Sesi dari editor juga muncul di sidebar Raffia, jadi bisa dilanjutkan di sini.")}</li>
        </ul>
      </section>

      {!acp ? (
        <section className="pane-card">
          <div className="pane-notice">{t("Bagian ini untuk aplikasi Raffia di PC (Windows/Linux). Buka Settings → Editor kode di aplikasi desktop untuk mendapatkan konfigurasinya.")}</div>
          <div className="pane-card-sub">
            {t("Dari clone repo: jalankan server Raffia, lalu atur editor agar menjalankan")} <code className="mono-xs">npm run acp</code>{" "}
            {t("di folder repo (atau node packages/agent/dist/acp_cli.js).")}
          </div>
        </section>
      ) : !loaded ? null : !cmd ? (
        <section className="pane-card">
          <div className="pane-notice">{t("Versi aplikasi desktop ini belum mendukung editor kode. Perbarui Raffia lalu buka halaman ini lagi.")}</div>
        </section>
      ) : (
        <>
          <section className="pane-card">
            <div className="pane-card-title">Zed</div>
            <ol className="phone-steps">
              <li>{t("Buka Agent Panel → Settings → External Agents, klik Add Agent, lalu pilih Add Custom Agent.")}</li>
              <li>{t("Zed membuka settings.json. Ganti entri agent_servers yang baru dengan isi di bawah (atau salin ke {path}).", { path: zedSettingsPath(platform) })}</li>
              <li>{t("Pilih Raffia Agent saat membuat thread baru di Agent Panel.")}</li>
            </ol>
            <Snippet code={zedSnippet(cmd)} />
          </section>

          <section className="pane-card">
            <div className="pane-card-title">JetBrains</div>
            <ol className="phone-steps">
              <li>{t("Butuh plugin AI Assistant. Di AI Chat, pilih agen → Add Custom Agent, atau buat file {path} berisi:", { path: jetbrainsConfigPath(platform) })}</li>
              <li>{t("Mulai ulang AI Chat, lalu pilih Raffia Agent.")}</li>
            </ol>
            <Snippet code={jetbrainsSnippet(cmd)} />
          </section>

          <section className="pane-card">
            <details className="phone-guide">
              <summary className="pane-card-title">{t("Kalau tidak jalan")}</summary>
              <ul className="phone-steps">
                <li>{t("Pastikan sudah ada model di Settings → Models. Tanpa model, Raffia menjawab dengan petunjuk.")}</li>
                <li>{t("Kartu izin di editor berlaku 60 detik, sama seperti di aplikasi. Kalau terlewat, minta Raffia mengulanginya.")}</li>
                <li>{t("Server MCP yang diatur di editor tidak dipakai; Raffia memakai MCP miliknya sendiri (Settings → MCP).")}</li>
                {info?.command.toLowerCase().endsWith(".appimage") && <li>{t("AppImage dipindah atau diganti nama? Salin ulang konfigurasi di atas.")}</li>}
                <li>{t("Log Raffia ada di menu tray → Buka log server.")}</li>
              </ul>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
