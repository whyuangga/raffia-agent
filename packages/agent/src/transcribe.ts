/**
 * Voice input: speech → text with Groq's hosted Whisper (OpenAI-compatible transcription API).
 *
 * The web UI records a short clip with MediaRecorder and POSTs the raw audio to /api/transcribe; the server adds the
 * Groq API key (it never reaches the browser) and returns the text, which the composer inserts without sending.
 * Without a key the UI falls back to the browser's own speech recognition (Web Speech API).
 */
import { getSecrets, getSettings } from "./settings.js";

export const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
/** Groq's free-tier upload limit */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export class TranscribeError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = "TranscribeError";
  }
}

/** File extension Groq recognises for a recorder MIME type (it detects the format from the file name). */
export function audioExtension(mime: string): string {
  const m = mime.toLowerCase().split(";")[0]!.trim();
  if (m.includes("webm")) return "webm";
  if (m.includes("ogg") || m.includes("opus")) return "ogg";
  if (m.includes("mp4") || m.includes("m4a") || m.includes("aac")) return "m4a";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("wav")) return "wav";
  if (m.includes("flac")) return "flac";
  return "webm";
}

/**
 * Whisper's prompt biases spelling toward words it has "seen" before the audio. A plain comma list of the user's
 * terms works for any language (and does not force one, unlike a sentence in a given language).
 */
export function vocabularyPrompt(terms: string[]): string {
  const list = terms.map((t) => t.trim()).filter(Boolean);
  return list.length ? `${list.join(", ")}.` : "";
}

export interface TranscribeOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function transcribe(audio: Buffer, mime: string, opts: TranscribeOptions = {}): Promise<string> {
  const key = getSecrets().groqApiKey;
  if (!key) throw new TranscribeError("API key Groq belum diisi. Isi di Settings → Plugins → Input suara.");
  if (!audio.length) throw new TranscribeError("Rekaman kosong.");
  if (audio.length > MAX_AUDIO_BYTES) throw new TranscribeError("Rekaman terlalu besar (maks 25 MB).", 413);

  const { model, language, vocabulary } = getSettings().voice;
  const type = mime.split(";")[0]!.trim() || "audio/webm";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `voice.${audioExtension(mime)}`);
  form.append("model", model);
  form.append("response_format", "json");
  form.append("temperature", "0");
  if (language) form.append("language", language);
  const prompt = vocabularyPrompt(vocabulary);
  if (prompt) form.append("prompt", prompt);

  const f = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await f(GROQ_TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new TranscribeError("Groq tidak menjawab (timeout).", 504);
    throw new TranscribeError("Tidak bisa terhubung ke Groq.", 502);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    let msg = "";
    try {
      msg = String((JSON.parse(detail) as { error?: { message?: string } }).error?.message ?? "");
    } catch {
      msg = detail.slice(0, 200);
    }
    if (res.status === 401 || res.status === 403) throw new TranscribeError("API key Groq ditolak.", 401);
    if (res.status === 429) {
      const after = res.headers.get("retry-after");
      throw new TranscribeError(
        after ? `Batas pemakaian Groq tercapai. Coba lagi dalam ${after} detik.` : "Batas pemakaian Groq tercapai. Coba lagi sebentar lagi.",
        429
      );
    }
    if (res.status === 413) throw new TranscribeError("Rekaman terlalu besar (maks 25 MB).", 413);
    throw new TranscribeError(msg ? `Groq gagal (HTTP ${res.status}): ${msg}` : `Groq gagal (HTTP ${res.status}).`, 502);
  }

  const data = (await res.json().catch(() => ({}))) as { text?: unknown };
  return typeof data.text === "string" ? data.text.trim() : "";
}
