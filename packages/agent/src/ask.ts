/**
 * ask_user: the agent asks the user one or more multiple-choice questions and waits for the answer.
 * The app shows them as choice cards (click an option, or write your own answer); code editors (ACP) show
 * each question as a permission prompt whose options are the choices.
 *
 * Unattended runs (scheduled tasks) have nobody to ask: the tool tells the model to decide on its own.
 */
import type { AskAnswer, AskOption, AskQuestion, ToolResult, UiLang } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { pick } from "./i18n.js";

export const MAX_QUESTIONS = 4;
export const MAX_OPTIONS = 6;
/** How long the agent waits for an answer before deciding on its own */
export const ASK_TIMEOUT_MS = 10 * 60 * 1000;

/** What the server hands to the tool: resolves with the answers, or null (skipped / no answer / stopped). */
export type AskFn = (questions: AskQuestion[]) => Promise<AskAnswer[] | null>;

export const askToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Tanya pengguna dengan kartu pilihan (pengguna tinggal klik, atau menulis jawaban sendiri), lalu tunggu jawabannya. " +
        "Pakai HANYA bila permintaan ambigu dan pilihannya benar-benar mengubah hasil (format file, gaya, sasaran, langkah berisiko) — " +
        "jangan untuk hal sepele, jangan menanyakan hal yang bisa kamu cari/baca sendiri, dan jangan bertanya lagi kalau sudah dijawab. " +
        `Maks ${MAX_QUESTIONS} pertanyaan sekaligus, tiap pertanyaan 2–${MAX_OPTIONS} pilihan singkat (taruh pilihan yang kamu sarankan di urutan pertama). ` +
        "Tulis pertanyaan & pilihan dalam bahasa pengguna. Kalau pengguna melewati/tidak menjawab, lanjutkan dengan pilihan paling masuk akal dan sebutkan asumsimu.",
      parameters: {
        type: "object",
        properties: {
          questions: {
            type: "array",
            minItems: 1,
            maxItems: MAX_QUESTIONS,
            items: {
              type: "object",
              properties: {
                question: { type: "string", description: "Pertanyaan singkat dan jelas" },
                options: {
                  type: "array",
                  minItems: 2,
                  maxItems: MAX_OPTIONS,
                  items: {
                    type: "object",
                    properties: {
                      label: { type: "string", description: "Teks tombol (1–5 kata)" },
                      description: { type: "string", description: "Penjelasan singkat (opsional)" },
                    },
                    required: ["label"],
                  },
                },
                multiple: { type: "boolean", description: "true = boleh pilih lebih dari satu" },
                allow_custom: { type: "boolean", description: "Tawarkan kolom jawaban sendiri (default true)" },
              },
              required: ["question", "options"],
            },
          },
        },
        required: ["questions"],
      },
    },
  },
];

const L = (lang: UiLang | undefined, id: string, en: string) => pick(lang, id, en);

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Validate the model's arguments (models send strings for options, numbers as strings, …). */
export function normalizeQuestions(raw: unknown): AskQuestion[] {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: AskQuestion[] = [];
  for (const q of list.slice(0, MAX_QUESTIONS)) {
    if (!q || typeof q !== "object") continue;
    const r = q as Record<string, unknown>;
    const question = clean(r.question, 300);
    const rawOptions = Array.isArray(r.options) ? r.options : [];
    const options: AskOption[] = [];
    const seen = new Set<string>();
    for (const o of rawOptions) {
      const label = clean(typeof o === "string" ? o : (o as Record<string, unknown> | null)?.label, 80);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      const description = typeof o === "object" && o ? clean((o as Record<string, unknown>).description, 200) : "";
      options.push({ label, ...(description ? { description } : {}) });
      if (options.length >= MAX_OPTIONS) break;
    }
    if (!question || options.length < 2) continue;
    out.push({
      id: `q${out.length + 1}`,
      question,
      options,
      ...(r.multiple === true || r.multiple === "true" ? { multiple: true } : {}),
      allowCustom: !(r.allow_custom === false || r.allow_custom === "false"),
    });
  }
  return out;
}

/** Keep only answers that fit the questions (a client may send anything). */
export function normalizeAnswers(questions: AskQuestion[], raw: unknown): AskAnswer[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: AskAnswer[] = [];
  for (const q of questions) {
    const a = list.find((x) => x && typeof x === "object" && (x as AskAnswer).id === q.id) as Partial<AskAnswer> | undefined;
    const labels = new Set(q.options.map((o) => o.label));
    let selected = (Array.isArray(a?.selected) ? a!.selected : []).filter((s): s is string => typeof s === "string" && labels.has(s));
    selected = [...new Set(selected)];
    if (!q.multiple) selected = selected.slice(0, 1);
    const custom = q.allowCustom !== false ? clean(a?.custom, 1000) : "";
    out.push({ id: q.id, selected, ...(custom ? { custom } : {}) });
  }
  return out;
}

/** The answers as the model reads them. */
export function formatAnswers(questions: AskQuestion[], answers: AskAnswer[], lang?: UiLang): string {
  const lines = questions.map((q) => {
    const a = answers.find((x) => x.id === q.id);
    const parts = [...(a?.selected ?? []), ...(a?.custom ? [`"${a.custom}"`] : [])];
    const value = parts.length ? parts.join(", ") : L(lang, "(tidak dijawab — putuskan sendiri)", "(no answer — decide yourself)");
    return `- ${q.question} → ${value}`;
  });
  return `${L(lang, "Jawaban pengguna:", "The user's answers:")}\n${lines.join("\n")}`;
}

export async function askUserTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  const questions = normalizeQuestions(args.questions);
  if (!questions.length) {
    return {
      output: L(
        lang,
        `ask_user butuh minimal 1 pertanyaan dengan 2–${MAX_OPTIONS} pilihan, mis. {"questions":[{"question":"Formatnya?","options":[{"label":"Excel"},{"label":"PDF"}]}]}.`,
        `ask_user needs at least 1 question with 2–${MAX_OPTIONS} options, e.g. {"questions":[{"question":"Which format?","options":[{"label":"Excel"},{"label":"PDF"}]}]}.`
      ),
    };
  }
  if (!ctx.ask || ctx.chat?.scheduled) {
    return {
      output: L(
        lang,
        "Tidak ada pengguna yang bisa ditanya (tugas otomatis). Pilih sendiri yang paling masuk akal dan sebutkan asumsimu di jawaban.",
        "There is nobody to ask (unattended task). Pick the most sensible option yourself and state your assumption in the answer."
      ),
    };
  }
  const answers = await ctx.ask(questions);
  if (ctx.signal?.aborted) return { output: L(lang, "Dibatalkan.", "Cancelled.") };
  if (!answers) {
    return {
      output: L(
        lang,
        "Pengguna melewati pertanyaan ini (atau tidak menjawab). Lanjutkan dengan pilihan yang paling masuk akal dan sebutkan asumsimu singkat.",
        "The user skipped these questions (or did not answer). Continue with the most sensible choice and briefly state your assumption."
      ),
    };
  }
  return { output: formatAnswers(questions, answers, lang) };
}
