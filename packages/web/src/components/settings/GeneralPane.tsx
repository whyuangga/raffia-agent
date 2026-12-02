import { useState } from "react";
import type { AccentTheme, PublicConfig } from "@rune/shared";
import { testServerConnection } from "../../api";
import { IconCheck, IconMoon, IconSun } from "../icons";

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
}

export default function GeneralPane(p: Props) {
  const [urlDraft, setUrlDraft] = useState(p.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(p.authToken);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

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
    <div className="pane">
      <header className="pane-head">
        <h2>General</h2>
        <p>Tampilan aplikasi dan koneksi ke server agent.</p>
      </header>

      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">Tema</div>
            <div className="pane-card-sub">Mode terang atau gelap.</div>
          </div>
          <div className="seg">
            <button type="button" className={`seg-btn ${p.theme === "light" ? "active" : ""}`} onClick={() => p.setTheme("light")}>
              <IconSun size={14} /> Light
            </button>
            <button type="button" className={`seg-btn ${p.theme === "dark" ? "active" : ""}`} onClick={() => p.setTheme("dark")}>
              <IconMoon size={14} /> Dark
            </button>
          </div>
        </div>
        <div className="pane-divider" />
        <div className="pane-card-title">Aksen</div>
        <div className="pane-card-sub">Warna aksen, favicon, dan logo Rune ikut berubah.</div>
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

      <form className="pane-card" onSubmit={testAndSave}>
        <div className="pane-card-title">Server agent (LAN / Tailscale)</div>
        <div className="pane-card-sub">Kosongkan untuk memakai server yang menyajikan halaman ini.</div>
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
          <span>Access token (opsional)</span>
          <input
            type="password"
            className="field"
            value={tokenDraft}
            placeholder="RUNE_AUTH_TOKEN"
            autoComplete="off"
            onChange={(e) => setTokenDraft(e.target.value)}
          />
        </label>
        <div className="set-row">
          <button type="submit" className="btn-primary" disabled={testing}>
            {testing ? "Mengecek…" : "Simpan & tes koneksi"}
          </button>
          {status && <span className={`conn-status ${status.ok ? "ok" : "err"}`}>{status.text}</span>}
        </div>
      </form>

      {p.serverConfig && (
        <section className="pane-card">
          <div className="pane-card-title">Info server</div>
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
            <span className="mono-xs">{p.serverConfig.contextWindow.toLocaleString("id-ID")} token</span>
          </div>
        </section>
      )}

      {p.canInstallPwa && (
        <section className="pane-card">
          <div className="pane-card-head">
            <div>
              <div className="pane-card-title">Aplikasi</div>
              <div className="pane-card-sub">Pasang Rune sebagai aplikasi (PWA) di perangkat ini.</div>
            </div>
            <button type="button" className="btn-secondary" onClick={p.onInstallPwa}>
              Install
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
