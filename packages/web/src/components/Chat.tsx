import { useEffect, useRef, useState } from "react";
import type { ChatMessage, PublicConfig, ToolActivity } from "@rune/shared";
import type { ConfirmPrompt } from "../App";
import Message, { ActivityLine } from "./Message";

interface Props {
  messages: ChatMessage[];
  liveActivities: ToolActivity[];
  streaming: boolean;
  model: string;
  onSetModel: (m: string) => void;
  serverConfig: PublicConfig | null;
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
  confirmPrompt,
  onConfirm,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  const [draftModel, setDraftModel] = useState("");

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, liveActivities, streaming, confirmPrompt]);

  const needsModel = !model.trim();
  const missingApiKey = serverConfig !== null && !serverConfig.hasApiKey;

  return (
    <div className="chat-scroll">
      <div className="chat-column">
        {messages.length === 0 && (
          <div className="hero-empty">
            <div className="hero-badge">R</div>
            <h1 className="hero-title">Rune</h1>
            <p className="hero-sub">
              Code is modern magic — personal AI agent dengan akses shell, file, web, &amp; browser.
            </p>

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
