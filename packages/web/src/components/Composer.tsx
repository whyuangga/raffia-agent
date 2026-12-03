import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AccessMode, Attachment } from "@raffia/shared";
import ModelSelector, { type ModelSelectorProps } from "./ModelSelector";
import { IconArrowUp, IconMic, IconPaperclip, IconX } from "./icons";
import { AccessModePicker } from "./AccessMode";
import { t } from "../i18n";
import { transcribeAudio } from "../api";
import { motionEnabled, useMotionEnabled } from "../motion";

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
  /** Voice input engine from /api/config: "groq" = record + server transcription, else the browser's Web Speech API */
  voice?: "groq" | "browser";
  /** Opens Settings where the Groq key for voice input is set */
  onVoiceSetup?: () => void;
}

type VoiceState = "idle" | "listening" | "recording" | "transcribing";

/** Hard stop for a single recording (Groq accepts up to 25 MB; 10 min of opus is ~2–5 MB). */
const MAX_RECORD_MS = 10 * 60_000;

function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/aac"];
  return candidates.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
}

function canRecord(): boolean {
  return typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

const mmss = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const WAVE_BARS = 5;

/**
 * Live level meter for the recording waveform: reads the mic through an AnalyserNode and writes each bar's
 * height straight to the DOM (no React re-render per frame). Returns a stop function.
 */
function startLevelMeter(stream: MediaStream, getBars: () => HTMLElement | null): () => void {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx || !motionEnabled()) return () => {};
  let ctx: AudioContext;
  try {
    ctx = new Ctx();
  } catch {
    return () => {};
  }
  // may start suspended when created after an await (autoplay policy); the click that started recording allows resuming
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.55;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const bins = new Uint8Array(analyser.frequencyBinCount);
  // Speech energy sits roughly in bins 1–24 (≈ 90 Hz – 4.5 kHz at 48 kHz): split into overlapping bands
  const bands = [
    [2, 5],
    [4, 9],
    [1, 4],
    [7, 14],
    [11, 24],
  ];
  const levels = new Array<number>(WAVE_BARS).fill(0);
  let raf = 0;
  const tick = () => {
    analyser.getByteFrequencyData(bins);
    const host = getBars();
    if (host) {
      const bars = host.children;
      for (let i = 0; i < WAVE_BARS && i < bars.length; i++) {
        const [a, b] = bands[i]!;
        let sum = 0;
        for (let k = a; k <= b; k++) sum += bins[k]!;
        const v = Math.min(1, Math.max(0, (sum / (b - a + 1) - 45) / 130));
        // fast attack, slower release → lively but not jittery
        levels[i] = v > levels[i]! ? v : levels[i]! * 0.82 + v * 0.18;
        (bars[i] as HTMLElement).style.transform = `scaleY(${(0.18 + levels[i]! * 0.82).toFixed(3)})`;
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(raf);
    void ctx.close().catch(() => {});
  };
}

const joinText = (base: string, extra: string) => (base.trim() ? `${base.replace(/\s+$/, "")} ${extra}` : extra);

// Minimal typing for the (prefixed) Web Speech API used for dictation.
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  abort?: () => void;
  onerror: ((e: { error?: string }) => void) | null;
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
  const mediaRef = useRef<MediaRecorder | null>(null);
  const waveRef = useRef<HTMLSpanElement>(null);
  const meterStopRef = useRef<(() => void) | null>(null);
  const motion = useMotionEnabled();
  const inputRef = useRef(p.input);
  inputRef.current = p.input;
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [voiceNote, setVoiceNote] = useState<{ text: string; err?: boolean; setup?: boolean } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const useGroq = p.voice === "groq";
  const voiceSupported = useGroq ? true : Boolean(getSpeechCtor());
  const busy = voiceState !== "idle";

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

  useEffect(
    () => () => {
      recRef.current?.stop();
      meterStopRef.current?.();
      meterStopRef.current = null;
      const m = mediaRef.current;
      if (m) {
        m.ondataavailable = null;
        m.onstop = null;
        if (m.state !== "inactive") m.stop();
        m.stream.getTracks().forEach((tr) => tr.stop());
      }
    },
    []
  );

  // Recording timer + hard stop
  useEffect(() => {
    if (voiceState !== "recording") return;
    const start = Date.now();
    setElapsed(0);
    const id = window.setInterval(() => {
      const ms = Date.now() - start;
      setElapsed(ms);
      if (ms >= MAX_RECORD_MS && mediaRef.current?.state === "recording") mediaRef.current.stop();
    }, 250);
    return () => window.clearInterval(id);
  }, [voiceState]);

  // Errors / hints fade out on their own
  useEffect(() => {
    if (!voiceNote) return;
    const id = window.setTimeout(() => setVoiceNote(null), voiceNote.setup ? 12_000 : 7_000);
    return () => window.clearTimeout(id);
  }, [voiceNote]);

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

  const insertTranscript = (text: string) => {
    const clean = text.trim();
    if (!clean) {
      setVoiceNote({ text: t("Tidak ada suara yang dikenali."), err: true });
      return;
    }
    p.setInput(joinText(inputRef.current, clean));
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  };

  // Groq Whisper: record with MediaRecorder, upload on stop
  const startRecording = async () => {
    if (!canRecord()) {
      setVoiceNote({
        text: window.isSecureContext
          ? t("Perekaman suara tidak didukung di sini.")
          : t("Mikrofon hanya bisa dipakai lewat HTTPS atau localhost. Pakai aplikasi desktop/APK, atau buka Raffia lewat HTTPS."),
        err: true,
      });
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      const name = (e as DOMException)?.name;
      setVoiceNote({
        text:
          name === "NotAllowedError" || name === "SecurityError"
            ? t("Izin mikrofon ditolak. Izinkan mikrofon untuk Raffia lalu coba lagi.")
            : name === "NotFoundError"
              ? t("Mikrofon tidak ditemukan.")
              : t("Tidak bisa membuka mikrofon: {error}", { error: (e as Error)?.message ?? String(e) }),
        err: true,
      });
      return;
    }
    const mime = pickRecorderMime();
    let rec: MediaRecorder;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (e) {
      stream.getTracks().forEach((tr) => tr.stop());
      setVoiceNote({ text: t("Tidak bisa membuka mikrofon: {error}", { error: (e as Error)?.message ?? String(e) }), err: true });
      return;
    }
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    rec.onstop = async () => {
      meterStopRef.current?.();
      meterStopRef.current = null;
      stream.getTracks().forEach((tr) => tr.stop());
      mediaRef.current = null;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      if (blob.size < 1000) {
        setVoiceState("idle");
        setVoiceNote({ text: t("Rekaman terlalu pendek."), err: true });
        return;
      }
      setVoiceState("transcribing");
      try {
        const { text } = await transcribeAudio(blob);
        insertTranscript(text);
      } catch (e) {
        setVoiceNote({ text: (e as Error)?.message ?? String(e), err: true });
      } finally {
        setVoiceState("idle");
      }
    };
    mediaRef.current = rec;
    setVoiceNote(null);
    rec.start(1000);
    setVoiceState("recording");
    meterStopRef.current = startLevelMeter(stream, () => waveRef.current);
  };

  // No Groq key: the browser's own speech recognition (works in Chrome/Edge; not in the desktop app or APK WebView)
  const startBrowserDictation = () => {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      setVoiceNote({ text: t("Input suara di sini butuh API key Groq."), err: true, setup: true });
      return;
    }
    const rec = new Ctor();
    rec.lang = navigator.language || "id-ID";
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const transcript = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ")
        .trim();
      if (transcript) insertTranscript(transcript);
    };
    rec.onend = () => setVoiceState("idle");
    rec.onerror = (e) => {
      setVoiceState("idle");
      if (e?.error === "no-speech" || e?.error === "aborted") return;
      setVoiceNote(
        e?.error === "not-allowed" || e?.error === "service-not-allowed"
          ? { text: t("Izin mikrofon ditolak. Izinkan mikrofon untuk Raffia lalu coba lagi."), err: true }
          : { text: t("Pengenal suara browser tidak tersedia di sini."), err: true, setup: true }
      );
    };
    // Some embedded Chromium builds expose the API but never start (no speech service): give up after a few seconds.
    let started = false;
    const watchdog = window.setTimeout(() => {
      if (started || recRef.current !== rec) return;
      rec.onend = null;
      rec.onerror = null;
      (rec.abort ?? rec.stop).call(rec);
      recRef.current = null;
      setVoiceState("idle");
      setVoiceNote({ text: t("Pengenal suara browser tidak tersedia di sini."), err: true, setup: true });
    }, 10_000);
    rec.onstart = () => {
      started = true;
    };
    const done = rec.onend;
    rec.onend = () => {
      window.clearTimeout(watchdog);
      done?.();
    };
    const failed = rec.onerror;
    rec.onerror = (e) => {
      window.clearTimeout(watchdog);
      failed?.(e);
    };
    recRef.current = rec;
    setVoiceNote(null);
    setVoiceState("listening");
    try {
      rec.start();
    } catch {
      window.clearTimeout(watchdog);
      setVoiceState("idle");
    }
  };

  const toggleVoice = () => {
    if (voiceState === "transcribing") return;
    if (voiceState === "recording") {
      mediaRef.current?.stop();
      return;
    }
    if (voiceState === "listening") {
      recRef.current?.stop();
      return;
    }
    if (useGroq) void startRecording();
    else startBrowserDictation();
  };

  const micTitle =
    voiceState === "recording"
      ? t("Berhenti merekam & ubah jadi teks")
      : voiceState === "listening"
        ? t("Berhenti dikte")
        : voiceState === "transcribing"
          ? t("Mengubah suara jadi teks…")
          : voiceSupported
            ? useGroq
              ? t("Input suara (Groq Whisper) — klik untuk mulai, klik lagi untuk selesai")
              : t("Dikte suara")
            : t("Input suara: isi API key Groq di Settings");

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
            className={`ghost-icon ${busy ? "listening" : ""} ${voiceState === "recording" ? "recording" : ""}`}
            title={micTitle}
            aria-label={t("Input suara")}
            aria-pressed={voiceState === "recording" || voiceState === "listening"}
            disabled={voiceState === "transcribing"}
            onClick={toggleVoice}
          >
            {voiceState === "transcribing" ? <span className="mic-spinner" /> : <IconMic size={17} />}
          </button>
          {voiceState === "recording" && (
            <span className="voice-status rec">
              {motion ? (
                <span className="voice-wave" ref={waveRef} aria-hidden="true">
                  {Array.from({ length: WAVE_BARS }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
              ) : (
                <span className="rec-dot" />
              )}
              {mmss(elapsed)}
            </span>
          )}
          {voiceState === "listening" && motion && (
            <span className="voice-status listening" aria-hidden="true">
              <span className="voice-wave idle">
                {Array.from({ length: WAVE_BARS }, (_, i) => (
                  <i key={i} style={{ animationDelay: `${i * 0.12}s` }} />
                ))}
              </span>
            </span>
          )}
          {voiceState === "transcribing" && <span className="voice-status">{t("Mengubah jadi teks…")}</span>}
          {voiceState === "idle" && voiceNote && (
            <span className={`voice-status ${voiceNote.err ? "err" : ""}`} title={voiceNote.text}>
              <span className="voice-status-text">{voiceNote.text}</span>
              {voiceNote.setup && p.onVoiceSetup && (
                <button type="button" className="text-btn" onClick={p.onVoiceSetup}>
                  {t("Isi API key Groq")}
                </button>
              )}
            </span>
          )}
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
