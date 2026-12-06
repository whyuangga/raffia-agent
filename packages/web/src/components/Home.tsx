import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AccessMode, Folder, PublicConfig } from "@raffia/shared";
import { isNativeApp, testServerConnection } from "../api";
import { IconCheck, IconChevronDown, IconClock, IconFile, IconFolder, IconFolderOpen, IconGlobe, IconMonitor, IconQr, IconX } from "./icons";
import { EXAMPLE_TASKS, setExamplesHidden, useExamplesHidden, type ExampleIcon } from "../examples";
import QrScanner from "./QrScanner";
import { ACCESS_MODE_INFO, AccessModeItems } from "./AccessMode";
import { t, tx } from "../i18n";
import { useBackLayer } from "../back";
import ScrambleText from "./ScrambleText";

interface Props {
  composer: ReactNode;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  serverError: string | null;
  onSaveConnection: (url: string, token: string) => void;
  folders: Folder[];
  selectedFolderId: string | null;
  setSelectedFolderId: (id: string | null) => void;
  accessMode: AccessMode;
  setAccessMode: (m: AccessMode) => void;
  model: string;
  onOpenSettings: () => void;
  onOpenModels: () => void;
  hasProviders: boolean;
  /** An example task was clicked: fill the composer with it (not sent) */
  onPickExample?: (text: string) => void;
  /** The examples were hidden from Home */
  onHideExamples?: () => void;
  /** What is in the composer now (own text hides the examples, so a click never overwrites it) */
  composerText?: string;
}

export default function Home(p: Props) {
  const needsServer = (isNativeApp() && !p.serverUrl) || Boolean(p.serverError);
  // Only nag when neither .env nor Settings → Models has a provider.
  const missingKey = !needsServer && p.serverConfig !== null && !p.serverConfig.hasApiKey && !p.hasProviders;
  const host = p.serverConfig?.hostName ?? safeHost(p.serverUrl);
  const folderName = p.folders.find((f) => f.id === p.selectedFolderId)?.name;

  return (
    <div className="home">
      <div className="home-inner">
        <div className="hero">
          <span role="img" aria-label="Raffia" className="raffia-logo hero-logo" />
          <ScrambleText className="hero-title" text={t("Apa yang mau kita kerjakan?")} />
        </div>

        {p.composer}

        <div className="chips">
          <Chip icon={<IconMonitor size={15} />} label={needsServer ? t("Tidak terhubung") : host}>
            {(close) => (
              <>
                <div className="menu-label">{t("Server agent")}</div>
                <div className="menu-static mono-xs">{p.serverUrl || window.location.origin}</div>
                <div className="menu-static">
                  {needsServer ? (
                    <span className="warn-text">{t("Tidak terhubung")}</span>
                  ) : (
                    <span className="ok-text">{t("Terhubung · {ws}", { ws: p.serverConfig?.workspaceName ?? "" })}</span>
                  )}
                </div>
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    p.onOpenSettings();
                  }}
                >
                  {t("Ubah koneksi…")}
                </button>
              </>
            )}
          </Chip>

          <Chip icon={<IconFolder size={15} />} label={folderName ?? t("Tanpa folder")}>
            {(close) => (
              <>
                <div className="menu-label">{t("Simpan sesi di folder")}</div>
                <button
                  type="button"
                  className={`menu-item ${p.selectedFolderId === null ? "selected" : ""}`}
                  onClick={() => {
                    p.setSelectedFolderId(null);
                    close();
                  }}
                >
                  <span>{t("Tanpa folder")}</span>
                  {p.selectedFolderId === null && <IconCheck size={14} />}
                </button>
                {p.folders.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`menu-item ${p.selectedFolderId === f.id ? "selected" : ""}`}
                    onClick={() => {
                      p.setSelectedFolderId(f.id);
                      close();
                    }}
                  >
                    <span>{f.name}</span>
                    {p.selectedFolderId === f.id && <IconCheck size={14} />}
                  </button>
                ))}
                {p.folders.length === 0 && (
                  <div className="menu-static muted">{t("Buat folder lewat “New folder” di sidebar.")}</div>
                )}
              </>
            )}
          </Chip>

          <Chip icon={ACCESS_MODE_INFO[p.accessMode].icon(15)} label={ACCESS_MODE_INFO[p.accessMode].label}>
            {(close) => (
              <AccessModeItems
                mode={p.accessMode}
                workspaceName={p.serverConfig?.workspaceName ?? "workspace"}
                onPick={(m) => {
                  p.setAccessMode(m);
                  close();
                }}
              />
            )}
          </Chip>
        </div>

        {!needsServer && p.onPickExample && <ExampleTasks onPick={p.onPickExample} onHide={p.onHideExamples} current={p.composerText} />}

        {needsServer && (
          <ConnectCard
            serverUrl={p.serverUrl}
            authToken={p.authToken}
            serverError={p.serverError}
            onSave={p.onSaveConnection}
          />
        )}

        {missingKey && (
          <div className="notice">
            {tx("Belum ada provider model. {add} (OpenRouter, OpenAI, DeepSeek, Ollama, atau endpoint custom), atau isi {key} di {env}.", {
              add: (
                <button type="button" className="text-link" onClick={p.onOpenModels}>
                  {t("Tambahkan di Settings → Models")}
                </button>
              ),
              key: <code>LLM_API_KEY</code>,
              env: <code>.env</code>,
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const EXAMPLE_ICONS: Record<ExampleIcon, (size: number) => ReactNode> = {
  file: (s) => <IconFile size={s} />,
  globe: (s) => <IconGlobe size={s} />,
  folder: (s) => <IconFolderOpen size={s} />,
  clock: (s) => <IconClock size={s} />,
};

/** Clickable example tasks under the composer: a click fills the composer, the user still presses Send. */
export function ExampleTasks({ onPick, onHide, current = "" }: { onPick: (text: string) => void; onHide?: () => void; current?: string }) {
  const hidden = useExamplesHidden();
  if (hidden) return null;
  // The user is typing their own text: step aside (an example may still be swapped for another one)
  const typed = current.trim();
  if (typed && !EXAMPLE_TASKS.some((ex) => t(ex.prompt) === typed)) return null;
  return (
    <section className="home-examples" aria-label={t("Contoh tugas")}>
      <div className="home-examples-head">
        <span>{t("Coba contoh")}</span>
        <button
          type="button"
          className="home-examples-hide"
          title={t("Sembunyikan contoh (bisa ditampilkan lagi di Settings → General)")}
          aria-label={t("Sembunyikan contoh")}
          onClick={() => {
            setExamplesHidden(true);
            onHide?.();
          }}
        >
          <IconX size={13} />
        </button>
      </div>
      <div className="home-examples-list">
        {EXAMPLE_TASKS.map((ex) => (
          <button key={ex.id} type="button" className="home-example" title={t(ex.prompt)} onClick={() => onPick(t(ex.prompt))}>
            <span className="home-example-icon" aria-hidden="true">
              {EXAMPLE_ICONS[ex.icon](15)}
            </span>
            <span className="home-example-title">{t(ex.title)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function safeHost(url: string): string {
  if (!url) return window.location.hostname;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function Chip({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useBackLayer(open, () => setOpen(false));
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div className="chip-wrap" ref={ref}>
      <button type="button" className={`chip ${open ? "open" : ""}`} onClick={() => setOpen((o) => !o)}>
        {icon}
        <span className="chip-label">{label}</span>
        <IconChevronDown size={13} className="chip-caret" />
      </button>
      {open && <div className="menu-pop chip-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function ConnectCard({
  serverUrl,
  authToken,
  serverError,
  onSave,
}: {
  serverUrl: string;
  authToken: string;
  serverError: string | null;
  onSave: (url: string, token: string) => void;
}) {
  const [url, setUrl] = useState(serverUrl);
  const [token, setToken] = useState(authToken);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);

  const connect = async (nextUrl: string, nextToken: string) => {
    setBusy(true);
    setMsg(null);
    const res = await testServerConnection(nextUrl, nextToken);
    setBusy(false);
    if (res.ok) onSave(nextUrl, nextToken);
    else setMsg(res.error ?? t("Server tidak dapat dijangkau"));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void connect(url, token);
  };

  return (
    <form className="connect-card" onSubmit={submit}>
      <div className="connect-title">{t("Hubungkan ke server Raffia di PC")}</div>
      <p className="connect-desc">
        {isNativeApp()
          ? t("Di PC: buka Raffia → Settings → Akses dari HP, lalu pindai QR code-nya. Atau isi alamat dan token-nya di bawah.")
          : tx("Jalankan {dev} / {start} di PC pada Wi-Fi atau Tailscale yang sama, lalu masukkan alamatnya.", {
              dev: <code>npm run dev</code>,
              start: <code>npm start</code>,
            })}
      </p>
      {isNativeApp() && (
        <button type="button" className="btn-primary connect-scan" disabled={busy} onClick={() => setScanning(true)}>
          <IconQr size={16} /> {t("Pindai QR")}
        </button>
      )}
      {scanning && (
        <QrScanner
          onClose={() => setScanning(false)}
          onResult={(r) => {
            setScanning(false);
            setUrl(r.url);
            setToken(r.token);
            void connect(r.url, r.token);
          }}
        />
      )}
      {(msg || serverError) && <div className="connect-err">{msg ?? serverError}</div>}
      <div className="connect-row">
        <input className="field" type="url" value={url} placeholder="http://192.168.1.10:3000" onChange={(e) => setUrl(e.target.value)} />
        <input
          className="field"
          type="password"
          value={token}
          placeholder={t("Access token (opsional)")}
          onChange={(e) => setToken(e.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? t("Menghubungkan…") : t("Hubungkan")}
        </button>
      </div>
    </form>
  );
}
