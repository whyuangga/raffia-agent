import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AccessMode, Attachment } from "@rune/shared";
import ModelSelector, { type ModelSelectorProps } from "./ModelSelector";
import { IconArrowUp, IconMic, IconPaperclip, IconX } from "./icons";
import { AccessModePicker } from "./AccessMode";
import { t } from "../i18n";

interface Props {
  variant: "hero" | "thread";
  input: string;
  setInput: (v: string) => void;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  modelSelector: ModelSelectorProps;
  /** Access-mode picker shown in the toolbar (thread composer; Home has its own chip) */
  accessMode?: { mode: AccessMode; workspaceName: string; onChange: (m: AccessMode) => void };
}

// Minimal typing for the (prefixed) Web Speech API used for dictation.
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as
    | (new () => SpeechRecognitionLike)
    | null;
}

export default function Composer(p: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const [listening, setListening] = useState(false);
  const speechSupported = Boolean(getSpeechCtor());

  // Auto-grow textarea
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  }, [p.input]);

  useEffect(() => {
    taRef.current?.focus();
  }, [p.variant]);

  useEffect(() => () => recRef.current?.stop(), []);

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
    if (loaded.length) p.setAttachments((prev) => [...prev, ...loaded]);
    if (fileRef.current) fileRef.current.value = "";
  };

  const toggleDictation = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const Ctor = getSpeechCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = navigator.language || "id-ID";
    rec.interimResults = false;
    rec.continuous = false;
    const base = p.input;
    rec.onresult = (e) => {
      const transcript = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ")
        .trim();
      if (transcript) p.setInput(base ? `${base} ${transcript}` : transcript);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const canSend = (p.input.trim().length > 0 || p.attachments.length > 0) && Boolean(p.modelSelector.model.trim());
  const placeholder = !p.modelSelector.model.trim()
    ? t("Pilih model dulu (kanan bawah), lalu jelaskan tugasnya…")
    : p.variant === "hero"
      ? "Describe a task to start a new session..."
      : "Ask the agent anything...";

  return (
    <div className={`composer composer-${p.variant}`}>
      {p.attachments.length > 0 && (
        <div className="composer-attachments">
          {p.attachments.map((att, idx) => (
            <span className="att-chip" key={`${att.name}-${idx}`}>
              <IconPaperclip size={12} />
              <span>{att.name}</span>
              <button
                type="button"
                onClick={() => p.setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                aria-label={t("Hapus {name}", { name: att.name })}
              >
                <IconX size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={taRef}
        className="composer-input"
        rows={p.variant === "hero" ? 2 : 1}
        value={p.input}
        placeholder={placeholder}
        onChange={(e) => p.setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!p.streaming && canSend) p.onSend();
          }
        }}
      />

      <div className="composer-toolbar">
        <div className="composer-tools-left">
          <button
            type="button"
            className="ghost-icon"
            title={t("Lampirkan file teks / kode")}
            aria-label={t("Lampirkan file")}
            onClick={() => fileRef.current?.click()}
          >
            <IconPaperclip size={17} />
          </button>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
          <button
            type="button"
            className={`ghost-icon ${listening ? "listening" : ""}`}
            title={speechSupported ? (listening ? t("Berhenti dikte") : t("Dikte suara")) : t("Dikte suara tidak didukung di browser ini")}
            aria-label={t("Dikte suara")}
            disabled={!speechSupported}
            onClick={toggleDictation}
          >
            <IconMic size={17} />
          </button>
          {p.accessMode && (
            <AccessModePicker
              mode={p.accessMode.mode}
              workspaceName={p.accessMode.workspaceName}
              onChange={p.accessMode.onChange}
              placement={p.variant === "hero" ? "down" : "up"}
            />
          )}
        </div>

        <div className="composer-tools-right">
          <ModelSelector {...p.modelSelector} placement={p.variant === "hero" ? "down" : "up"} />
          {p.streaming ? (
            <button type="button" className="send-btn stop" onClick={p.onStop} title={t("Hentikan")} aria-label={t("Hentikan")}>
              <span className="stop-square" />
            </button>
          ) : (
            <button
              type="button"
              className={`send-btn ${canSend ? "ready" : ""}`}
              disabled={!canSend}
              onClick={p.onSend}
              title={p.modelSelector.model.trim() ? t("Kirim") : t("Pilih model terlebih dahulu")}
              aria-label={t("Kirim")}
            >
              <IconArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
