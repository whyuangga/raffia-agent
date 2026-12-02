import { useEffect, useState } from "react";
import type { AccentTheme, PublicConfig } from "@rune/shared";
import { testServerConnection } from "../api";
import { IconCheck, IconMoon, IconSun, IconX } from "./icons";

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
  onClose: () => void;
}

export default function Settings(p: Props) {
  const [urlDraft, setUrlDraft] = useState(p.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(p.authToken);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && p.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);

  const testAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setStatus(null);
    const res = await testServerConnection(urlDraft, tokenDraft);
    setTesting(false);
    if (res.ok) {
      p.onSaveConnection(urlDraft, tokenDraft);
      setStatus({ ok: true, text: `Terhubung · ${res.latencyMs ?? 0} ms` });
    } else {
      setStatus({ ok: false, text: res.error ?? "Gagal terhubung" });
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={p.onClose}>
      <div className="modal" role="dialog" aria-label="Settings" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">Settings</span>
          <button type="button" className="ghost-icon" onClick={p.onClose} aria-label="Tutup">
            <IconX size={16} />
          </button>
        </div>

        <section className="set-section">
          <div className="set-label">Appearance</div>
          <div className="seg">
            <button type="button" className={`seg-btn ${p.theme === "light" ? "active" : ""}`} onClick={() => p.setTheme("light")}>
              <IconSun size={14} /> Light
            </button>
            <button type="button" className={`seg-btn ${p.theme === "dark" ? "active" : ""}`} onClick={() => p.setTheme("dark")}>
              <IconMoon size={14} /> Dark
            </button>
          </div>
          <div className="swatches">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`swatch ${p.accent === a.id ? "selected" : ""}`}
                onClick={() => p.setAccent(a.id)}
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

        <form className="set-section" onSubmit={testAndSave}>
          <div className="set-label">Server agent (LAN / Tailscale)</div>
          <input
            type="url"
            className="field"
            value={urlDraft}
            placeholder="Kosongkan = origin ini, atau http://192.168.x.x:3000"
            onChange={(e) => setUrlDraft(e.target.value)}
          />
          <input
            type="password"
            className="field"
            value={tokenDraft}
            placeholder="Access token opsional (RUNE_AUTH_TOKEN)"
            onChange={(e) => setTokenDraft(e.target.value)}
          />
          <div className="set-row">
            <button type="submit" className="btn-primary" disabled={testing}>
              {testing ? "Mengecek…" : "Simpan & tes koneksi"}
            </button>
            {status && <span className={`conn-status ${status.ok ? "ok" : "err"}`}>{status.text}</span>}
          </div>
        </form>

        {p.serverConfig && (
          <section className="set-section">
            <div className="set-label">Provider</div>
            <div className="kv">
              <span>Host</span>
              <span className="mono-xs">{p.serverConfig.hostName}</span>
            </div>
            <div className="kv">
              <span>API key</span>
              <span className={p.serverConfig.hasApiKey ? "ok-text" : "warn-text"}>
                {p.serverConfig.hasApiKey ? "Terdeteksi (.env)" : "Belum diisi (.env)"}
              </span>
            </div>
            <div className="kv">
              <span>Endpoint</span>
              <span className="mono-xs" title={p.serverConfig.baseUrl}>
                {p.serverConfig.baseUrl.replace(/^https?:\/\//, "")}
              </span>
            </div>
            <div className="kv">
              <span>Browser CDP</span>
              <span className="mono-xs">{p.serverConfig.cdpTarget.replace(/^https?:\/\//, "")}</span>
            </div>
          </section>
        )}

        {p.canInstallPwa && (
          <section className="set-section">
            <button type="button" className="btn-secondary full" onClick={p.onInstallPwa}>
              Install aplikasi Rune (PWA)
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
