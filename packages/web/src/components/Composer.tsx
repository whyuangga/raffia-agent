import { useRef } from "react";
import type { Attachment } from "@rune/shared";
import ModelSelector from "./ModelSelector";

interface Props {
  input: string;
  setInput: (v: string) => void;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  trusted: boolean;
  setTrusted: (v: boolean) => void;
  workspaceName: string;
  model: string;
  setModel: (v: string) => void;
  recentModels: string[];
}

export default function Composer(p: Props) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const loaded: Attachment[] = [];
    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        loaded.push({ name: file.name, content: text.slice(0, 20_000) });
      } catch {
        // ignore unreadable file
      }
    }
    if (loaded.length) {
      p.setAttachments((prev) => [...prev, ...loaded]);
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  const canSend = (p.input.trim().length > 0 || p.attachments.length > 0) && Boolean(p.model.trim());

  return (
    <div className="composer-outer">
      {p.attachments.length > 0 && (
        <div className="attachment-strip">
          {p.attachments.map((att, idx) => (
            <span className="attachment-chip" key={`${att.name}-${idx}`}>
              <span>📎 {att.name}</span>
              <button
                type="button"
                onClick={() => p.setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                aria-label={`Remove ${att.name}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="composer-bar">
        {/* 1. Upload file (paperclip) */}
        <button
          type="button"
          className="composer-icon-btn"
          title="Lampirkan file teks / kode"
          aria-label="Upload file"
          onClick={() => fileRef.current?.click()}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => handleFiles(e.target.files)}
        />

        {/* 2. Trust workspace (shield) toggle */}
        <button
          type="button"
          className={`trust-pill ${p.trusted ? "trusted" : ""}`}
          title={
            p.trusted
              ? `Workspace (${p.workspaceName}) dipercaya — tool shell & file diizinkan`
              : "Klik untuk mengizinkan tool shell & file di workspace"
          }
          onClick={() => p.setTrusted(!p.trusted)}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            {p.trusted && <polyline points="9 12 11 14 15 10" />}
          </svg>
          <span className="trust-label">Workspace</span>
        </button>

        {/* 3. Wide text input */}
        <textarea
          className="composer-textarea"
          rows={1}
          value={p.input}
          placeholder={
            p.model.trim()
              ? "Ask Rune anything..."
              : "Pilih atau ketik model dulu di kanan →"
          }
          onChange={(e) => p.setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!p.streaming && canSend) {
                p.onSend();
              }
            }
          }}
        />

        {/* 4. Model selector */}
        <ModelSelector
          model={p.model}
          setModel={p.setModel}
          recentModels={p.recentModels}
        />

        {/* 5. Send / Stop button */}
        {p.streaming ? (
          <button
            type="button"
            className="send-btn stop"
            onClick={p.onStop}
            title="Hentikan respons"
          >
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="button"
            className="send-btn"
            disabled={!canSend}
            onClick={p.onSend}
            title={p.model.trim() ? "Kirim pesan" : "Pilih model terlebih dahulu"}
          >
            <span className="send-label">Send</span>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
