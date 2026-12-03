import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { createServer } from "../src/server.js";
import { loadSettings, normalizeVoice, publicSettings, resetSettings, updateSettings, VOCAB_MAX_CHARS } from "../src/settings.js";
import { audioExtension, GROQ_TRANSCRIBE_URL, transcribe, TranscribeError, vocabularyPrompt } from "../src/transcribe.js";
import { localize } from "../src/i18n.js";

interface Captured {
  url: string;
  auth: string | null;
  form: FormData;
}

/** Fake fetch that records the multipart request Groq would receive. */
function fakeGroq(reply: () => Response) {
  const calls: Captured[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), auth: headers.get("authorization"), form: init?.body as FormData });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const AUDIO = Buffer.alloc(4096, 1);

describe("voice settings", () => {
  let prevEnv: string | undefined;
  beforeEach(() => {
    prevEnv = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
  });
  afterEach(() => {
    resetSettings();
    if (prevEnv === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevEnv;
  });

  it("normalizes model and language", () => {
    expect(normalizeVoice(undefined)).toEqual({ model: "whisper-large-v3-turbo", language: "", vocabulary: [] });
    expect(normalizeVoice({ model: "whisper-large-v3", language: " EN " })).toMatchObject({ model: "whisper-large-v3", language: "en" });
    expect(normalizeVoice({ model: "gpt-4o-transcribe" as never, language: "auto" }).model).toBe("whisper-large-v3-turbo");
    expect(normalizeVoice({ language: "auto" }).language).toBe("");
    expect(normalizeVoice({ language: "indonesian" }, { model: "whisper-large-v3", language: "id", vocabulary: [] })).toEqual({
      model: "whisper-large-v3",
      language: "id",
      vocabulary: [],
    });
  });

  it("cleans the custom vocabulary: splits, trims, dedupes, caps the prompt size", () => {
    const v = normalizeVoice({ vocabulary: ["  Raffia ", "FreeLLMAPI, Tailscale", "raffia", "", "Deep  Seek\nHarness", 42 as never] });
    expect(v.vocabulary).toEqual(["Raffia", "FreeLLMAPI", "Tailscale", "Deep Seek", "Harness"]);
    const many = normalizeVoice({ vocabulary: Array.from({ length: 300 }, (_, i) => `istilah-nomor-${i}`) });
    expect(many.vocabulary.length).toBeGreaterThan(10);
    expect(vocabularyPrompt(many.vocabulary).length).toBeLessThanOrEqual(VOCAB_MAX_CHARS);
    expect(normalizeVoice({ vocabulary: "Raffia" as never }, { model: "whisper-large-v3-turbo", language: "", vocabulary: ["x"] }).vocabulary).toEqual(["x"]);
    expect(vocabularyPrompt([])).toBe("");
    expect(vocabularyPrompt(["Raffia", "Tailscale"])).toBe("Raffia, Tailscale.");
  });

  it("stores the Groq key as a secret and only exposes a hint", () => {
    const store: RaffiaStore = createRaffiaDb(":memory:");
    try {
      const pub = updateSettings(store, { voice: { groqApiKey: "gsk_abcdefghijklmnopqrstuvwxyz", language: "id" } });
      expect(pub.voice.hasGroqKey).toBe(true);
      expect(pub.voice.groqKeyHint).not.toContain("abcdefghijklmnop");
      expect(JSON.stringify(pub)).not.toContain("gsk_abcdefghijklmnopqrstuvwxyz");
      expect(pub.voice.language).toBe("id");

      resetSettings();
      loadSettings(store);
      expect(publicSettings().voice.hasGroqKey).toBe(true);
      expect(publicSettings().voice.language).toBe("id");

      // Other patches keep the key; null clears it
      updateSettings(store, { web: { maxResults: 5 } });
      expect(publicSettings().voice.hasGroqKey).toBe(true);
      updateSettings(store, { voice: { groqApiKey: null } });
      expect(publicSettings().voice.hasGroqKey).toBe(false);
    } finally {
      store.close();
    }
  });

  it("falls back to GROQ_API_KEY from .env", () => {
    process.env.GROQ_API_KEY = "gsk_from_env";
    const pub = publicSettings();
    expect(pub.voice.hasGroqKey).toBe(true);
    expect(pub.voice.groqKeyHint).toBe(".env GROQ_API_KEY");
  });
});

describe("transcribe()", () => {
  afterEach(() => resetSettings());

  it("maps recorder MIME types to file extensions Groq accepts", () => {
    expect(audioExtension("audio/webm;codecs=opus")).toBe("webm");
    expect(audioExtension("audio/mp4")).toBe("m4a");
    expect(audioExtension("audio/ogg; codecs=opus")).toBe("ogg");
    expect(audioExtension("audio/mpeg")).toBe("mp3");
    expect(audioExtension("audio/wav")).toBe("wav");
    expect(audioExtension("application/octet-stream")).toBe("webm");
  });

  it("refuses without a key", async () => {
    await expect(transcribe(AUDIO, "audio/webm")).rejects.toBeInstanceOf(TranscribeError);
  });

  it("posts multipart audio + model to Groq and returns the text", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_test", model: "whisper-large-v3", language: "id" } });
    const { f, calls } = fakeGroq(() => json({ text: "  halo raffia, tolong rangkum file ini  " }));
    const text = await transcribe(AUDIO, "audio/webm;codecs=opus", { fetchImpl: f });
    expect(text).toBe("halo raffia, tolong rangkum file ini");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(GROQ_TRANSCRIBE_URL);
    expect(calls[0]!.auth).toBe("Bearer gsk_test");
    const form = calls[0]!.form;
    expect(form.get("model")).toBe("whisper-large-v3");
    expect(form.get("language")).toBe("id");
    expect(form.get("response_format")).toBe("json");
    expect(form.get("prompt")).toBeNull();
    const file = form.get("file") as File;
    expect(file.name).toBe("voice.webm");
    expect(file.size).toBe(AUDIO.length);
  });

  it("sends the custom vocabulary as the Whisper prompt", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_test", vocabulary: ["Raffia", "FreeLLMAPI", "Tailscale"] } });
    const { f, calls } = fakeGroq(() => json({ text: "pakai FreeLLMAPI lewat Tailscale" }));
    await transcribe(AUDIO, "audio/webm", { fetchImpl: f });
    expect(calls[0]!.form.get("prompt")).toBe("Raffia, FreeLLMAPI, Tailscale.");
    expect(publicSettings().voice.vocabulary).toEqual(["Raffia", "FreeLLMAPI", "Tailscale"]);
  });

  it("omits language when set to auto-detect", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_test" } });
    const { f, calls } = fakeGroq(() => json({ text: "hello" }));
    await transcribe(AUDIO, "audio/mp4", { fetchImpl: f });
    expect(calls[0]!.form.get("language")).toBeNull();
    expect(calls[0]!.form.get("model")).toBe("whisper-large-v3-turbo");
    expect((calls[0]!.form.get("file") as File).name).toBe("voice.m4a");
  });

  it("turns Groq errors into clear, translatable messages", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_test" } });
    const run = (r: () => Response) => transcribe(AUDIO, "audio/webm", { fetchImpl: fakeGroq(r).f }).catch((e: TranscribeError) => e);

    const bad = await run(() => json({ error: { message: "Invalid API Key" } }, 401));
    expect(bad).toBeInstanceOf(TranscribeError);
    expect((bad as TranscribeError).status).toBe(401);
    expect(localize((bad as Error).message, "en")).toBe("The Groq API key was rejected.");

    const limited = await run(() => json({ error: { message: "rate limit" } }, 429, { "retry-after": "17" }));
    expect((limited as TranscribeError).status).toBe(429);
    expect(localize((limited as Error).message, "en")).toBe("Groq usage limit reached. Try again in 17 seconds.");

    const other = await run(() => json({ error: { message: "file is not valid audio" } }, 400));
    expect(localize((other as Error).message, "en")).toBe("Groq failed (HTTP 400): file is not valid audio");

    const down = await transcribe(AUDIO, "audio/webm", {
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    }).catch((e: TranscribeError) => e);
    expect(localize((down as Error).message, "en")).toBe("Could not connect to Groq.");
  });

  it("rejects empty audio", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_test" } });
    await expect(transcribe(Buffer.alloc(0), "audio/webm")).rejects.toThrow("Rekaman kosong.");
  });
});

describe("POST /api/transcribe", () => {
  let store: RaffiaStore;
  let server: Server;
  let base: string;
  let groq: ReturnType<typeof fakeGroq>;
  let prevToken: string | undefined;

  beforeEach(() => {
    prevToken = process.env.RAFFIA_AUTH_TOKEN;
    delete process.env.RAFFIA_AUTH_TOKEN;
    store = createRaffiaDb(":memory:");
    groq = fakeGroq(() => json({ text: "buatkan ringkasan" }));
    const app = createServer({ store, plugins: null, scheduler: null, fetchImpl: groq.f });
    server = app.listen(0);
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    resetSettings();
    if (prevToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
    else process.env.RAFFIA_AUTH_TOKEN = prevToken;
  });

  it("reports the voice engine in /api/config and transcribes raw audio", async () => {
    let cfg = await (await fetch(`${base}/api/config`)).json();
    expect(cfg.voice).toBe("browser");

    const noKey = await fetch(`${base}/api/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/webm", "Accept-Language": "en" },
      body: AUDIO,
    });
    expect(noKey.status).toBe(400);
    expect((await noKey.json()).error).toBe("No Groq API key yet. Add it in Settings → Plugins → Voice input.");

    const patch = await fetch(`${base}/api/settings/builtin`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: { groqApiKey: "gsk_route" } }),
    });
    expect((await patch.json()).voice.hasGroqKey).toBe(true);

    cfg = await (await fetch(`${base}/api/config`)).json();
    expect(cfg.voice).toBe("groq");

    const ok = await fetch(`${base}/api/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/ogg;codecs=opus" },
      body: AUDIO,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ text: "buatkan ringkasan" });
    expect(groq.calls).toHaveLength(1);
    expect(groq.calls[0]!.auth).toBe("Bearer gsk_route");
    expect((groq.calls[0]!.form.get("file") as File).name).toBe("voice.ogg");
    expect((groq.calls[0]!.form.get("file") as File).size).toBe(AUDIO.length);
  });

  it("answers an oversized upload with a JSON 413 (not Express's HTML error page)", async () => {
    updateSettings(null, { voice: { groqApiKey: "gsk_route" } });
    const big = await fetch(`${base}/api/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/webm", "Accept-Language": "en" },
      body: new Uint8Array(25 * 1024 * 1024 + 1),
    });
    expect(big.status).toBe(413);
    expect(big.headers.get("content-type")).toContain("application/json");
    expect((await big.json()).error).toBe("The recording is too large (max 25 MB).");
    expect(groq.calls).toHaveLength(0);
  });
});
