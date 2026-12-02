import { useState } from "react";
import type { AccentTheme, PublicConfig } from "@rune/shared";
import { testServerConnection } from "../api";

const ACCENTS: {
  id: AccentTheme;
  label: string;
  hex: string;
  swatchBg: string;
}[] = [
  {
    id: "abyssal",
    label: "Abyssal",
    hex: "#E03A3E",
    swatchBg: "linear-gradient(135deg, #E03A3E 0%, #D63638 100%)",
  },
  {
    id: "primal",
    label: "Primal",
    hex: "#FF69B4",
    swatchBg: "linear-gradient(135deg, #F06292 0%, #FF69B4 100%)",
  },
  {
    id: "chaos",
    label: "Chaos",
    hex: "#38BDF8",
    swatchBg: "linear-gradient(135deg, #38BDF8 0%, #4F86F7 100%)",
  },
];

interface Props {
  accent: AccentTheme;
  setAccent: (a: AccentTheme) => void;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  onSaveConnection: (serverUrl: string, authToken: string) => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onClose: () => void;
}

export default function Settings({
  accent,
  setAccent,
  serverConfig,
  serverUrl,
  authToken,
  onSaveConnection,
  canInstallPwa,
  onInstallPwa,
  onClose,
}: Props) {
  const [urlDraft, setUrlDraft] = useState(serverUrl);
  const [tokenDraft, setTokenDraft] = useState(authToken);
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleTestAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setStatusMsg(null);
    const res = await testServerConnection(urlDraft, tokenDraft);
    setTesting(false);
    if (res.ok) {
      onSaveConnection(urlDraft, tokenDraft);
      setStatusMsg({
        ok: true,
        text: `Terhubung (${res.latencyMs ?? 0}ms)`,
      });
    } else {
      setStatusMsg({
        ok: false,
        text: res.error ?? "Gagal terhubung",
      });
    }
  };

  return (
    <div className="settings-popover" role="dialog" aria-label="Settings">
      <div className="settings-head">
        <span className="settings-title">Accent Palette</span>
        <button type="button" className="mini-action" onClick={onClose} title="Tutup">
          ×
        </button>
      </div>

      <div className="swatch-grid">
        {ACCENTS.map((a) => {
          const selected = accent === a.id;
          return (
            <button
              key={a.id}
              type="button"
              className={`swatch-card ${selected ? "selected" : ""}`}
              onClick={() => setAccent(a.id)}
            >
              <span className="swatch-ring">
                <span className="swatch-dot" style={{ background: a.swatchBg }}>
                  {selected && (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </span>
              </span>
              <span className="swatch-name">{a.label}</span>
              <span className="swatch-hex">{a.hex}</span>
            </button>
          );
        })}
      </div>

      <form className="settings-conn" onSubmit={handleTestAndSave}>
        <div className="settings-subhead">Server Agent (LAN / Tailscale)</div>
        <input
          type="url"
          className="settings-input"
          value={urlDraft}
          placeholder="Sama dgn origin (atau http://192.168.x.x:3000)"
          onChange={(e) => setUrlDraft(e.target.value)}
        />
        <input
          type="password"
          className="settings-input"
          value={tokenDraft}
          placeholder="Access Token opsional (RUNE_AUTH_TOKEN)"
          onChange={(e) => setTokenDraft(e.target.value)}
        />
        <button type="submit" className="settings-save-btn" disabled={testing}>
          {testing ? "Mengecek..." : "Simpan & Tes Koneksi"}
        </button>
        {statusMsg && (
          <div className={`conn-status ${statusMsg.ok ? "ok" : "err"}`}>
            {statusMsg.text}
          </div>
        )}
      </form>

      {canInstallPwa && (
        <button type="button" className="pwa-install-btn" onClick={onInstallPwa}>
          📲 Install Aplikasi Rune (PWA)
        </button>
      )}

      {serverConfig && (
        <div className="settings-meta">
          <div className="meta-row">
            <span>API Key</span>
            <span className={serverConfig.hasApiKey ? "status-ok" : "status-warn"}>
              {serverConfig.hasApiKey ? "Terdeteksi (.env)" : "Belum diisi (.env)"}
            </span>
          </div>
          <div className="meta-row">
            <span>Endpoint</span>
            <span className="meta-mono" title={serverConfig.baseUrl}>
              {serverConfig.baseUrl.replace(/^https?:\/\//, "")}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
