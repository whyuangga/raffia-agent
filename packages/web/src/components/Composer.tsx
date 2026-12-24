import { looksBinary } from "../format";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AccessMode, Attachment, DesignOptions } from "@raffia/shared";
import ModelSelector, { type ModelSelectorProps } from "./ModelSelector";
import { IconArchive, IconArrowUp, IconFile, IconFolder, IconListChecks, IconMessageQuestion, IconMic, IconPalette, IconPaperclip, IconPencil, IconPlay, IconSettings, IconSparkles, IconTarget, IconX } from "./icons";
import { AccessModePicker } from "./AccessMode";
import { DesignPicker, ModePicker } from "./ChatMode";
import { nextMode, type ChatMode } from "../kanvas";
import { t, useLang } from "../i18n";
import { useBackLayer } from "../back";
import { findWorkspaceFiles, transcribeAudio } from "../api";
import {
  PATH_DRAG_TYPE,
  TEXT_COMMANDS,
  commandDescription,
  commandName,
  dropMention,
  exactCommand,
  insertMention,
  matchCommands,
  mentionAt,
  slashQuery,
  splitPath,
  textCommand,
  type CommandId,
} from "../commands";
import type { WorkspaceMatch } from "@raffia/shared";
import { isPttKey, pressKind, pttSendEnabled } from "../ptt";
import { loadShortcuts, matchShortcut, shortcutReleased } from "../shortcuts";
import { motionEnabled, useMotionEnabled } from "../motion";

interface Props {
  variant: "hero" | "thread";
  /** The session already has a reply: the hint offers a follow-up ("Tambah lanjutan…") */
  followUp?: boolean;
  /** Agent / Rencana / Desain menu (Shift+Tab cycles); Desain shows its settings bar */
  mode?: { value: ChatMode; onChange: (m: ChatMode) => void; design: DesignOptions; onDesign: (d: DesignOptions) => void; planModel?: string };
  input: string;
  setInput: (v: string) => void;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  /** Send; while the agent works the message joins the queue instead */
  onSend: () => void;
  /** Ctrl+Enter while the agent works: slip the message into the running reply ("Arahkan sekarang") */
  onSteer?: () => void;
  onStop: () => void;
  streaming: boolean;
  modelSelector: ModelSelectorProps;
  /** Access-mode picker shown in the toolbar (thread composer; Home has its own chip) */
  accessMode?: { mode: AccessMode; workspaceName: string; onChange: (m: AccessMode) => void };
  /** Voice input engine from /api/config: "groq" = record + server transcription, else the browser's Web Speech API */
  voice?: "groq" | "browser";
  /** Opens Settings where the Groq key for voice input is set */
  onVoiceSetup?: () => void;
  /** "/" quick commands available here, and what they do */
  commands?: {
    available: CommandId[];
    run: (id: CommandId) => void;
    /** Commands followed by text ("/btw …"): gets the text instead of it being sent as a message */
    runText?: (id: CommandId, text: string) => void;
  };
  /** Session whose project folder the @ file picker lists (sessions started from a code editor) */
  conversationId?: string | null;
}

const COMMAND_ICONS: Record<CommandId, typeof IconFile> = {
  new: IconPencil,
  plan: IconListChecks,
  design: IconPalette,
  goal: IconTarget,
  review: IconSparkles,
  compact: IconArchive,
  continue: IconPlay,
  btw: IconMessageQuestion,
  settings: IconSettings,
};

type MenuItem = { kind: "command"; id: CommandId } | { kind: "file"; match: WorkspaceMatch };

type VoiceState = "idle" | "listening" | "recording" | "transcribing";

/** Hard stop for a single recording (Groq accepts up to 25 MB; 10 min of opus is ~2–5 MB). */
const MAX_RECORD_MS = 10 * 60_000;
/** Attachments per message (20 000 characters each keeps the request well under the server's 2 MB limit). */
const MAX_ATTACHMENTS = 20;


function pickRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/aac"];
  return candidates.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
}

/** Touch screen (phones): no Ctrl+Enter hint, steering goes through ➜ on a queued message */
function coarsePointer(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches);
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
  const voiceStateRef = useRef(voiceState);
  voiceStateRef.current = voiceState;
  /** Mic button / Ctrl+Space currently held down */
  const pressRef = useRef<{ at: number; source: "pointer" | "key" } | null>(null);
  /** Push-to-talk released after a hold: send the transcript once it lands */
  const sendAfterRef = useRef(false);
  const sendNowRef = useRef(false);

  // ---------- "/" commands and the "@" file picker ----------
  const lang = useLang();
  const [caret, setCaret] = useState(0);
  /** A file from the right panel is being dragged over the chat box */
  const [dropActive, setDropActive] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  /** Esc closes the menu until the text changes */
  const [menuClosedFor, setMenuClosedFor] = useState<string | null>(null);
  const [fileMatches, setFileMatches] = useState<{ query: string; items: WorkspaceMatch[] } | null>(null);
  const slash = p.commands ? slashQuery(p.input) : null;
  const mention = slash === null ? mentionAt(p.input, caret) : null;
  const mentionQuery = mention?.query ?? null;
  useEffect(() => {
    if (mentionQuery === null) return;
    let alive = true;
    const id = window.setTimeout(() => {
      findWorkspaceFiles(mentionQuery, p.conversationId ?? undefined)
        .then((items) => alive && setFileMatches({ query: mentionQuery, items }))
        .catch(() => alive && setFileMatches({ query: mentionQuery, items: [] }));
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [mentionQuery, p.conversationId]);
  const menuItems: MenuItem[] =
    menuClosedFor === p.input
      ? []
      : slash !== null && p.commands
        ? matchCommands(slash, p.commands.available).map((id) => ({ kind: "command" as const, id }))
        : mention && fileMatches
          ? fileMatches.items.slice(0, 8).map((match) => ({ kind: "file" as const, match }))
          : [];
  const menuKind: "command" | "file" | null = menuClosedFor === p.input ? null : slash !== null && p.commands ? "command" : mention ? "file" : null;
  const fileMenuPending = menuKind === "file" && fileMatches?.query !== mentionQuery;
  // Back closes the "/" or "@" menu (like Esc); the text stays
  useBackLayer(menuItems.length > 0, () => setMenuClosedFor(p.input));
  useEffect(() => setMenuIndex(0), [menuKind, slash, mentionQuery]);
  const activeIndex = Math.min(menuIndex, Math.max(0, menuItems.length - 1));

  const runCommand = (id: CommandId) => {
    p.setInput("");
    p.commands?.run(id);
  };
  /** Puts `text` in the chat box with the caret at the end */
  const fillInput = (text: string) => {
    p.setInput(text);
    setCaret(text.length);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(text.length, text.length);
    });
  };
  /** "/btw …" typed: the text goes to the command, not into the chat */
  const typedText = p.commands?.runText ? textCommand(p.input, p.commands.available) : null;
  const submitText = (): boolean => {
    if (!typedText || !p.commands?.runText) return false;
    // "/btw" on its own: wait for the question
    if (!typedText.text) fillInput(`${commandName(typedText.id, lang)} `);
    else {
      p.setInput("");
      p.commands.runText(typedText.id, typedText.text);
    }
    return true;
  };
  const sendClick = () => {
    if (!submitText()) p.onSend();
  };
  const pickItem = (item: MenuItem) => {
    if (item.kind === "command") {
      // A command that takes text: its name goes in the box, the user types the rest
      if (TEXT_COMMANDS.has(item.id) && p.commands?.runText) fillInput(`${commandName(item.id, lang)} `);
      else runCommand(item.id);
      return;
    }
    if (!mention) return;
    const next = insertMention(p.input, mention.start, caret, item.match.path);
    p.setInput(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(next.caret, next.caret);
    });
  };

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

  // Push-to-talk: the transcript is in the input now, send it (same checks as the send button)
  useEffect(() => {
    if (!sendNowRef.current) return;
    sendNowRef.current = false;
    // While the agent works, onSend puts it in the queue
    if (p.input.trim() && p.modelSelector.model.trim()) p.onSend();
  }, [p.input, p.streaming, p.modelSelector.model, p.onSend]);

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
    const skipped: string[] = [];
    for (const file of Array.from(files)) {
      try {
        if (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(file.name)) {
          if (file.size > 120 * 1024 * 1024) {
            skipped.push(file.name);
            continue;
          }
          setVoiceNote({ text: t("Mengambil gambar dari video {name}…", { name: file.name }) });
          const { extractVideoFrames } = await import("../videoFrames");
          const { images, durationSec } = await extractVideoFrames(file);
          if (!images.length) {
            skipped.push(file.name);
            continue;
          }
          loaded.push({ name: file.name, content: "", kind: "video", images, durationSec });
          setVoiceNote(null);
          continue;
        }
        if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
          const { extractImageAttachment } = await import("../videoFrames");
          const img = await extractImageAttachment(file);
          loaded.push({ name: file.name, content: "", kind: "image", images: [img] });
          continue;
        }
        // Only the start is used: never load a whole archive/binary into memory
        const text = await file.slice(0, 80_000).text();
        if (looksBinary(text)) {
          skipped.push(file.name);
          continue;
        }
        loaded.push({ name: file.name, content: text.slice(0, 20_000) });
      } catch {
        skipped.push(file.name);
      }
    }
    if (loaded.length) p.setAttachments((prev) => [...prev, ...loaded].slice(-MAX_ATTACHMENTS));
    if (skipped.length) {
      setVoiceNote({ text: t("File tidak terbaca atau terlalu besar. Dilewati: {names}", { names: skipped.join(", ") }), err: true });
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  const insertTranscript = (text: string) => {
    const clean = text.trim();
    const send = sendAfterRef.current;
    sendAfterRef.current = false;
    if (!clean) {
      setVoiceNote({ text: t("Tidak ada suara yang dikenali."), err: true });
      return;
    }
    if (send) {
      if (!p.modelSelector.model.trim()) setVoiceNote({ text: t("Belum terkirim: pilih model dulu."), err: true });
      else sendNowRef.current = true;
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
        sendAfterRef.current = false;
        setVoiceState("idle");
        setVoiceNote({ text: t("Rekaman terlalu pendek."), err: true });
        return;
      }
      setVoiceState("transcribing");
      try {
        const { text } = await transcribeAudio(blob);
        insertTranscript(text);
      } catch (e) {
        sendAfterRef.current = false;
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
    // Runs until the mic is tapped again / released (push-to-talk), like Groq recording
    rec.continuous = true;
    // e.results holds every phrase so far (continuous mode): keep the latest, insert once when it ends
    let heard = "";
    rec.onresult = (e) => {
      heard = Array.from(e.results)
        .map((r) => r[0]?.transcript ?? "")
        .join(" ")
        .trim();
    };
    rec.onend = () => {
      setVoiceState("idle");
      if (heard) insertTranscript(heard);
      else sendAfterRef.current = false;
    };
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

  const stopVoice = () => {
    if (voiceStateRef.current === "recording") mediaRef.current?.stop();
    else if (voiceStateRef.current === "listening") recRef.current?.stop();
  };

  /** Mic pressed (pointer or Ctrl+Space): stop when already on, else start right away (no speech is lost). */
  const beginPress = (source: "pointer" | "key") => {
    const st = voiceStateRef.current;
    if (st === "transcribing") return;
    if (st === "recording" || st === "listening") {
      pressRef.current = null;
      sendAfterRef.current = false;
      stopVoice();
      return;
    }
    pressRef.current = { at: Date.now(), source };
    sendAfterRef.current = false;
    if (useGroq) void startRecording();
    else startBrowserDictation();
  };

  /** Released: a short tap leaves it running (toggle); after a hold it stops and sends. */
  const endPress = (cancel = false) => {
    const pr = pressRef.current;
    if (!pr) return;
    pressRef.current = null;
    if (pressKind(Date.now() - pr.at) === "tap" && !cancel) return;
    // Still waiting for the mic permission prompt: keep recording, the user taps to finish
    if (voiceStateRef.current !== "recording" && voiceStateRef.current !== "listening") return;
    sendAfterRef.current = !cancel && pttSendEnabled();
    stopVoice();
  };

  const pressRefs = useRef({ beginPress, endPress });
  pressRefs.current = { beginPress, endPress };

  // Hold Ctrl+Space to talk (PC). Not while a dialog (Settings, …) is open.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const pttCombo = loadShortcuts().voicePtt;
      const matched = pttCombo === "Ctrl+Space" ? isPttKey(e) : matchShortcut(e, pttCombo);
      if (!matched) return;
      if (document.querySelector(".modal-backdrop")) return;
      e.preventDefault();
      if (e.repeat) return;
      pressRefs.current.beginPress("key");
    };
    const up = (e: KeyboardEvent) => {
      if (pressRef.current?.source !== "key") return;
      if (shortcutReleased(e, loadShortcuts().voicePtt)) pressRefs.current.endPress();
    };
    const blur = () => {
      if (pressRef.current?.source === "key") pressRefs.current.endPress(true);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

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
              ? t("Input suara (Groq Whisper): klik untuk mulai & selesai, atau tahan sambil bicara lalu lepas untuk kirim (Ctrl+Space)")
              : t("Dikte suara: klik untuk mulai & selesai, atau tahan sambil bicara lalu lepas untuk kirim (Ctrl+Space)")
            : t("Input suara: isi API key Groq di Settings");

  const canSend = (p.input.trim().length > 0 || p.attachments.length > 0) && Boolean(p.modelSelector.model.trim());
  const placeholder = !p.modelSelector.model.trim()
    ? t("Pilih model dulu (kanan bawah), lalu jelaskan tugasnya…")
    : p.mode?.value === "plan"
      ? t("Jelaskan apa yang mau direncanakan…")
      : p.mode?.value === "design"
      ? t("Ceritakan desain yang mau dibuat…")
      : p.variant === "hero"
      ? t("Jelaskan tugas untuk memulai sesi baru…")
      : p.streaming && p.onSteer
        ? coarsePointer()
          ? t("Pesan berikutnya masuk antrean…")
          : t("Enter: masuk antrean · Ctrl+Enter: arahkan sekarang…")
      : p.followUp
        ? t("Tambah lanjutan…")
        : t("Tanya apa saja ke agent…");

  const isPathDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(PATH_DRAG_TYPE);
  /** A file / folder dropped from the right panel: its @mention goes in where the caret is */
  const onDropPath = (e: React.DragEvent) => {
    if (!isPathDrag(e)) return;
    e.preventDefault();
    setDropActive(false);
    const path = e.dataTransfer.getData(PATH_DRAG_TYPE);
    if (!path) return;
    const ta = taRef.current;
    const focused = ta && document.activeElement === ta;
    const start = focused ? ta.selectionStart : p.input.length;
    const end = focused ? ta.selectionEnd : p.input.length;
    const next = dropMention(p.input, start, end, path);
    p.setInput(next.text);
    setMenuClosedFor(next.text);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  return (
    <div
      className={`composer composer-${p.variant} ${dropActive ? "drop-active" : ""}`}
      onDragOver={(e) => {
        if (!isPathDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!dropActive) setDropActive(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={onDropPath}
    >
      {dropActive && <div className="composer-drop-hint">{t("Lepas untuk menyebut file ini di chat")}</div>}
      {p.attachments.length > 0 && (
        <div className="composer-attachments">
          {p.attachments.map((att, idx) => (
            <span className="att-chip" key={`${att.name}-${idx}`}>
              {att.kind === "video" ? <IconPlay size={12} /> : <IconPaperclip size={12} />}
              <span>
                {att.name}
                {att.kind === "video" && att.images?.length ? ` (${t("{n} gambar", { n: att.images.length })})` : ""}
              </span>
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

      {menuKind && (menuItems.length > 0 || (menuKind === "file" && !fileMenuPending)) && (
        <div
          id="composer-menu"
          className={`composer-menu ${p.variant === "hero" ? "down" : "up"}`}
          role="listbox"
          aria-label={menuKind === "command" ? t("Perintah cepat") : t("File di workspace")}
          // Keep the caret in the textarea while clicking an item
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="composer-menu-head">{menuKind === "command" ? t("Perintah cepat") : t("File di workspace")}</div>
          {menuItems.length === 0 && <div className="composer-menu-empty">{t("Tidak ada file yang cocok")}</div>}
          {menuItems.map((item, i) => {
            const active = i === activeIndex;
            if (item.kind === "command") {
              const Icon = COMMAND_ICONS[item.id];
              return (
                <button
                  type="button"
                  key={item.id}
                  role="option"
                  aria-selected={active}
                  className={`composer-menu-item ${active ? "active" : ""}`}
                  onMouseEnter={() => setMenuIndex(i)}
                  onClick={() => pickItem(item)}
                >
                  <Icon size={15} />
                  <span className="cm-main">{commandName(item.id, lang)}</span>
                  <span className="cm-sub">{commandDescription(item.id)}</span>
                </button>
              );
            }
            const { name, dir } = splitPath(item.match.path);
            return (
              <button
                type="button"
                key={item.match.path}
                role="option"
                aria-selected={active}
                className={`composer-menu-item ${active ? "active" : ""}`}
                onMouseEnter={() => setMenuIndex(i)}
                onClick={() => pickItem(item)}
                title={item.match.path}
              >
                {item.match.type === "dir" ? <IconFolder size={15} /> : <IconFile size={15} />}
                <span className="cm-main">{name}</span>
                {dir && <span className="cm-sub">{dir}</span>}
              </button>
            );
          })}
        </div>
      )}

      <textarea
        ref={taRef}
        className="composer-input"
        rows={p.variant === "hero" ? 2 : 1}
        value={p.input}
        placeholder={placeholder}
        onChange={(e) => {
          p.setInput(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        aria-autocomplete="list"
        aria-expanded={menuItems.length > 0}
        aria-controls={menuKind ? "composer-menu" : undefined}
        onKeyDown={(e) => {
          // The "/" or "@" menu is open: arrows move, Enter / Tab pick, Esc closes (unless cycling mode)
          if (menuItems.length > 0 && !e.nativeEvent.isComposing && !matchShortcut(e.nativeEvent, loadShortcuts().cycleMode)) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const n = menuItems.length;
              setMenuIndex((activeIndex + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              return;
            }
            if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
              e.preventDefault();
              pickItem(menuItems[activeIndex]!);
              return;
            }
          }
          if (e.key === "Escape" && menuKind) {
            e.preventDefault();
            setMenuClosedFor(p.input);
            return;
          }
          // Cycle Agent → Rencana → Desain (Shift+Tab by default, customizable in Settings → Pintasan)
          if (p.mode && !e.nativeEvent.isComposing && matchShortcut(e.nativeEvent, loadShortcuts().cycleMode)) {
            e.preventDefault();
            p.mode.onChange(nextMode(p.mode.value));
            return;
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // "/btw question": answered on the side, not sent to the agent
            if (submitText()) return;
            // A command typed in full ("/baru") runs instead of being sent
            const cmd = p.commands ? exactCommand(p.input, p.commands.available) : null;
            if (cmd) runCommand(cmd);
            else if (!canSend) return;
            // Ctrl/⌘+Enter while working: the agent reads it at its next step; plain Enter queues it
            else if ((e.ctrlKey || e.metaKey) && p.streaming && p.onSteer) p.onSteer();
            else p.onSend();
          }
        }}
      />

      <div className="composer-toolbar">
        <div className="composer-tools-left">
          <button
            type="button"
            className="ghost-icon"
            title={t("Lampirkan file, gambar, atau video rekaman layar")}
            aria-label={t("Lampirkan file")}
            onClick={() => fileRef.current?.click()}
          >
            <IconPaperclip size={17} />
          </button>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
          <button
            type="button"
            className={`ghost-icon mic-btn ${busy ? "listening" : ""} ${voiceState === "recording" ? "recording" : ""}`}
            title={micTitle}
            aria-label={t("Input suara")}
            aria-pressed={voiceState === "recording" || voiceState === "listening"}
            aria-keyshortcuts={loadShortcuts().voicePtt || "Control+Space"}
            disabled={voiceState === "transcribing"}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              // Keep the caret in the textarea; capture so releasing outside the button still counts
              e.preventDefault();
              e.currentTarget.setPointerCapture?.(e.pointerId);
              beginPress("pointer");
            }}
            onPointerUp={() => endPress()}
            onPointerCancel={() => endPress(true)}
            onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => {
              // Pointer presses are handled above; this is Enter / Space on the focused button
              if (e.detail === 0) toggleVoice();
            }}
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
          {p.mode && <ModePicker mode={p.mode.value} onChange={p.mode.onChange} planModel={p.mode.planModel} placement={p.variant === "hero" ? "down" : "up"} />}
          {p.mode?.value === "design" && <DesignPicker value={p.mode.design} onChange={p.mode.onDesign} placement={p.variant === "hero" ? "down" : "up"} />}
          {p.accessMode && (
            <AccessModePicker
              mode={p.accessMode.mode}
              workspaceName={p.accessMode.workspaceName}
              onChange={p.accessMode.onChange}
              placement={p.variant === "hero" ? "down" : "up"}
            />
          )}
          {p.commands && !p.input && !p.streaming && voiceState === "idle" && !voiceNote && (
            <span className="composer-hint" aria-hidden="true">
              {t("/ perintah · @ file")}
            </span>
          )}
        </div>

        <div className="composer-tools-right">
          <ModelSelector {...p.modelSelector} placement={p.variant === "hero" ? "down" : "up"} />
          {p.streaming ? (
            <>
              {canSend && (
                <button
                  type="button"
                  className="send-btn queue ready"
                  onClick={sendClick}
                  title={typedText ? t("Tanya sambilan") : t("Masukkan ke antrean (dikirim setelah balasan selesai)")}
                  aria-label={typedText ? t("Tanya sambilan") : t("Masukkan ke antrean")}
                >
                  <IconArrowUp size={16} />
                </button>
              )}
              <button type="button" className="send-btn stop" onClick={p.onStop} title={t("Hentikan")} aria-label={t("Hentikan")}>
                <span className="stop-square" />
              </button>
            </>
          ) : (
            <button
              type="button"
              className={`send-btn ${canSend ? "ready" : ""}`}
              disabled={!canSend}
              onClick={sendClick}
              title={!p.modelSelector.model.trim() ? t("Pilih model terlebih dahulu") : typedText ? t("Tanya sambilan") : t("Kirim")}
              aria-label={typedText ? t("Tanya sambilan") : t("Kirim")}
            >
              <IconArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
