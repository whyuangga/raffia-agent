import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Folder, PublicConfig } from "@rune/shared";
import { isNativeApp, testServerConnection } from "../api";
import { IconCheck, IconChevronDown, IconFolder, IconMonitor, IconSettings, IconShield, IconShieldCheck } from "./icons";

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
  trusted: boolean;
  setTrusted: (v: boolean) => void;
  model: string;
  onOpenSettings: () => void;
  onOpenModels: () => void;
  hasProviders: boolean;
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
          <span role="img" aria-label="Rune" className="rune-logo hero-logo" />
          <h1 className="hero-title">What should we do?</h1>
        </div>

        {p.composer}

        <div className="chips">
          <Chip icon={<IconMonitor size={15} />} label={needsServer ? "Not connected" : host}>
            {(close) => (
              <>
                <div className="menu-label">Server agent</div>
                <div className="menu-static mono-xs">{p.serverUrl || window.location.origin}</div>
                <div className="menu-static">
                  {needsServer ? (
                    <span className="warn-text">Tidak terhubung</span>
                  ) : (
                    <span className="ok-text">Terhubung · {p.serverConfig?.workspaceName}</span>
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
                  Ubah koneksi…
                </button>
              </>
            )}
          </Chip>

          <Chip icon={<IconFolder size={15} />} label={folderName ?? "No folder"}>
            {(close) => (
              <>
                <div className="menu-label">Simpan sesi di folder</div>
                <button
                  type="button"
                  className={`menu-item ${p.selectedFolderId === null ? "selected" : ""}`}
                  onClick={() => {
                    p.setSelectedFolderId(null);
                    close();
                  }}
                >
                  <span>No folder</span>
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
                  <div className="menu-static muted">Buat folder lewat “New folder” di sidebar.</div>
                )}
              </>
            )}
          </Chip>

          <Chip
            icon={p.trusted ? <IconShieldCheck size={15} /> : <IconShield size={15} />}
            label={p.trusted ? "Trusted" : "Untrusted"}
          >
            {(close) => (
              <>
                <div className="menu-label">Akses workspace</div>
                <button
                  type="button"
                  className={`menu-item tall ${!p.trusted ? "selected" : ""}`}
                  onClick={() => {
                    p.setTrusted(false);
                    close();
                  }}
                >
                  <span>
                    <strong>Untrusted</strong>
                    <small>Shell &amp; file tool dinonaktifkan</small>
                  </span>
                  {!p.trusted && <IconCheck size={14} />}
                </button>
                <button
                  type="button"
                  className={`menu-item tall ${p.trusted ? "selected" : ""}`}
                  onClick={() => {
                    p.setTrusted(true);
                    close();
                  }}
                >
                  <span>
                    <strong>Trusted</strong>
                    <small>Izinkan shell, read &amp; search di {p.serverConfig?.workspaceName ?? "workspace"}</small>
                  </span>
                  {p.trusted && <IconCheck size={14} />}
                </button>
              </>
            )}
          </Chip>

          <button type="button" className="chip" onClick={p.onOpenSettings}>
            <IconSettings size={15} />
            <span>Advanced</span>
            <IconChevronDown size={13} className="chip-caret" />
          </button>
        </div>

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
            Belum ada provider model.{" "}
            <button type="button" className="text-link" onClick={p.onOpenModels}>
              Tambahkan di Settings → Models
            </button>{" "}
            (OpenRouter, OpenAI, DeepSeek, Ollama, atau endpoint custom), atau isi <code>LLM_API_KEY</code> di{" "}
            <code>.env</code>.
          </div>
        )}
      </div>
    </div>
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await testServerConnection(url, token);
    setBusy(false);
    if (res.ok) onSave(url, token);
    else setMsg(res.error ?? "Server tidak dapat dijangkau");
  };

  return (
    <form className="connect-card" onSubmit={submit}>
      <div className="connect-title">Hubungkan ke server Rune di PC</div>
      <p className="connect-desc">
        Jalankan <code>npm run dev</code> / <code>npm start</code> di PC pada Wi-Fi atau Tailscale yang sama,
        lalu masukkan alamatnya.
      </p>
      {(msg || serverError) && <div className="connect-err">{msg ?? serverError}</div>}
      <div className="connect-row">
        <input className="field" type="url" value={url} placeholder="http://192.168.1.10:3000" onChange={(e) => setUrl(e.target.value)} />
        <input
          className="field"
          type="password"
          value={token}
          placeholder="Access token (opsional)"
          onChange={(e) => setToken(e.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Menghubungkan…" : "Hubungkan"}
        </button>
      </div>
    </form>
  );
}
