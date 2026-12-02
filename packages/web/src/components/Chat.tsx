import { useEffect, useRef, useState } from "react";
import type { ChatMessage, PublicConfig, ToolActivity } from "@rune/shared";
import { isNativeApp, testServerConnection } from "../api";
import type { ConfirmPrompt } from "../App";
import Message, { ActivityLine } from "./Message";

interface Props {
  messages: ChatMessage[];
  liveActivities: ToolActivity[];
  streaming: boolean;
  model: string;
  onSetModel: (m: string) => void;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  serverError: string | null;
  onSaveConnection: (serverUrl: string, authToken: string) => void;
  confirmPrompt: ConfirmPrompt | null;
  onConfirm: (id: string, approved: boolean) => void;
}

export default function Chat({
  messages,
  liveActivities,
  streaming,
  model,
  onSetModel,
  serverConfig,
  serverUrl,
  authToken,
  serverError,
  onSaveConnection,
  confirmPrompt,
  onConfirm,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  const [draftModel, setDraftModel] = useState("");
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [tokenInput, setTokenInput] = useState(authToken);
  const [connStatus, setConnStatus] = useState<string | null>(null);
  const [checkingConn, setCheckingConn] = useState(false);

  useEffect(() => {
    setUrlInput(serverUrl);
    setTokenInput(authToken);
  }, [serverUrl, authToken]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, liveActivities, streaming, confirmPrompt]);

  const needsServerOnApk = (isNativeApp() && !serverUrl) || Boolean(serverError);
  const needsModel = !needsServerOnApk && !model.trim();
  const missingApiKey = !needsServerOnApk && serverConfig !== null && !serverConfig.hasApiKey;

  const submitServerSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckingConn(true);
    setConnStatus(null);
    const res = await testServerConnection(urlInput, tokenInput);
    setCheckingConn(false);
    if (res.ok) {
      onSaveConnection(urlInput, tokenInput);
      if (res.config?.model && !model) {
        onSetModel(res.config.model);
      }
    } else {
      setConnStatus(res.error ?? "Server tidak dapat dijangkau");
    }
  };

  return (
    <div className="chat-scroll">
      <div className="chat-column">
        {messages.length === 0 && (
          <div className="hero-empty">
            <img
              src="/assets/logo_rune_favicon_traced.svg"
              alt="Rune logo"
              className="hero-logo"
            />
            <h1 className="hero-title">Rune</h1>
            <p className="hero-sub">
              Code is modern magic — personal AI agent dengan akses shell, file, web, &amp; browser.
            </p>

            {needsServerOnApk && (
              <div className="config-prompt-card">
                <div className="config-prompt-title">Hubungkan ke Server Rune (PC)</div>
                <p className="config-prompt-desc">
                  Pastikan <code>npm start</code> atau <code>npm run dev</code> berjalan di PC kamu
                  dalam jaringan Wi-Fi / Tailscale yang sama, lalu masukkan alamatnya:
                </p>
                {(connStatus || serverError) && (
                  <div className="config-env-hint">{connStatus ?? serverError}</div>
                )}
                <form className="mobile-conn-form" onSubmit={submitServerSetup}>
                  <input
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="http://192.168.1.10:3000"
                    className="config-model-input"
                  />
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Access Token opsional (RUNE_AUTH_TOKEN)"
                    className="config-model-input"
                  />
                  <button type="submit" className="config-model-btn full" disabled={checkingConn}>
                    {checkingConn ? "Menghubungkan..." : "Hubungkan"}
                  </button>
                </form>
              </div>
            )}

            {(needsModel || missingApiKey) && (
              <div className="config-prompt-card">
                <div className="config-prompt-title">Konfigurasi Custom Provider</div>
                <p className="config-prompt-desc">
                  Rune tidak memakai default model. Set variabel di <code>.env</code> atau isi ID
                  model langsung di bawah:
                </p>
                {missingApiKey && (
                  <div className="config-env-hint">
                    <code>LLM_API_KEY</code> belum terdeteksi di <code>.env</code>. Salin{" "}
                    <code>.env.example</code> ke <code>.env</code> lalu isi{" "}
                    <code>LLM_API_KEY</code> &amp; <code>LLM_BASE_URL</code>.
                  </div>
                )}
                {needsModel && (
                  <form
                    className="config-model-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (draftModel.trim()) onSetModel(draftModel.trim());
                    }}
                  >
                    <input
                      type="text"
                      value={draftModel}
                      onChange={(e) => setDraftModel(e.target.value)}
                      placeholder="cth: deepseek/deepseek-chat atau nama model custom..."
                      className="config-model-input"
                    />
                    <button type="submit" className="config-model-btn">
                      Gunakan Model
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        )}

        {messages.map((m, idx) => {
          const isLastAssistant =
            streaming && idx === messages.length - 1 && m.role === "assistant";
          return (
            <Message
              key={idx}
              message={m}
              streaming={isLastAssistant}
              liveActivities={isLastAssistant ? liveActivities : undefined}
            />
          );
        })}

        {streaming && messages.length === 0 && liveActivities.length > 0 && (
          <ActivityLine activities={liveActivities} />
        )}

        {confirmPrompt && (
          <div className="confirm-banner">
            <div className="confirm-info">
              <span className="confirm-badge">Konfirmasi Browser</span>
              <span>
                Izinkan aksi <strong>{confirmPrompt.action}</strong>{" "}
                <code>{JSON.stringify(confirmPrompt.args)}</code>?
              </span>
            </div>
            <div className="confirm-actions">
              <button
                type="button"
                className="confirm-btn allow"
                onClick={() => onConfirm(confirmPrompt.id, true)}
              >
                Izinkan
              </button>
              <button
                type="button"
                className="confirm-btn deny"
                onClick={() => onConfirm(confirmPrompt.id, false)}
              >
                Tolak
              </button>
            </div>
          </div>
        )}

        {streaming && (
          <div className="typing-line">
            <span className="typing-dots">
              <i />
              <i />
              <i />
            </span>
            <span>Rune is typing...</span>
          </div>
        )}

        <div ref={endRef} />
      </div>
    </div>
  );
}
