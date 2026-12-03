/**
 * Server-side message localization.
 *
 * Raffia's server messages are written in Indonesian (the source language). For clients that ask for English
 * (`Accept-Language: en`, sent by the web UI from its language setting), messages that reach the screen are
 * translated at the response boundary: JSON error/status fields, approval prompts and chat error events.
 *
 * The catalog (i18n_en.ts) maps the Indonesian text to English. Entries may contain `{name}` placeholders: they
 * match the dynamic part of a message (a path, a command, a number) and that part is itself translated again when
 * it is also a known message (e.g. an access-policy reason inside an approval prompt).
 *
 * Text that is not in the catalog (provider/OS error text, user content) passes through unchanged.
 * Tool output that the model reads stays in Indonesian; the model answers in the user's own language anyway.
 */
import { parseUiLang, type UiLang } from "@raffia/shared";
import { EN } from "./i18n_en.js";

export type { UiLang };

interface Template {
  re: RegExp;
  names: string[];
  en: string;
  /** literal length: longer (more specific) templates are tried first */
  weight: number;
}

const exact = new Map<string, string>();
let templates: Template[] = [];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(id: string, en: string): Template {
  const names: string[] = [];
  let src = "^";
  let last = 0;
  let weight = 0;
  for (const m of id.matchAll(/\{(\w+)\}/g)) {
    const lit = id.slice(last, m.index);
    src += escapeRe(lit);
    weight += lit.length;
    src += "([\\s\\S]*?)";
    names.push(m[1]!);
    last = m.index! + m[0].length;
  }
  const tail = id.slice(last);
  src += escapeRe(tail) + "$";
  weight += tail.length;
  return { re: new RegExp(src), names, en, weight };
}

function add(id: string, en: string): void {
  if (/\{\w+\}/.test(id)) {
    templates.push(compile(id, en));
    templates.sort((a, b) => b.weight - a.weight);
  } else {
    exact.set(id, en);
  }
}

for (const [id, en] of Object.entries(EN)) add(id, en);

/** Teach the catalog a pair known only at runtime (e.g. a DSH plugin's `{ id, en }` approval text). */
export function learn(id: string | undefined, en: string | undefined): void {
  if (!id || !en || id === en || exact.has(id)) return;
  exact.set(id, en);
}

/** The UI language a request asked for (Accept-Language), defaulting to Indonesian. */
export function reqLang(req: { headers: Record<string, string | string[] | undefined> }): UiLang {
  const raw = req.headers["accept-language"];
  return parseUiLang(Array.isArray(raw) ? raw[0] : raw) ?? "id";
}

function translate(text: string, depth: number): string | null {
  const hit = exact.get(text);
  if (hit !== undefined) return hit;
  if (depth > 3) return null;
  for (const t of templates) {
    const m = t.re.exec(text);
    if (!m) continue;
    const vals: Record<string, string> = {};
    t.names.forEach((n, i) => {
      const v = m[i + 1] ?? "";
      vals[n] = translate(v, depth + 1) ?? v;
    });
    return t.en.replace(/\{(\w+)\}/g, (_, n: string) => vals[n] ?? "");
  }
  return null;
}

/** Translate one server message to `lang`. Unknown text is returned unchanged. */
export function localize(text: string, lang: UiLang): string {
  if (lang === "id" || !text) return text;
  const whole = translate(text, 0);
  if (whole !== null) return whole;
  if (text.includes("\n")) {
    return text
      .split("\n")
      .map((line) => translate(line, 0) ?? line)
      .join("\n");
  }
  return text;
}

/** JSON fields that carry server messages meant for the screen. */
const MESSAGE_FIELDS = new Set(["error", "lastError", "reason", "fallback", "warnings", "message", "output", "notice"]);

/** Localize message fields anywhere inside a JSON response body (returns a copy when something changed). */
export function localizeBody<T>(body: T, lang: UiLang): T {
  if (lang === "id") return body;
  const walk = (v: unknown, field: string | null): unknown => {
    if (typeof v === "string") return field && MESSAGE_FIELDS.has(field) ? localize(v, lang) : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, field && MESSAGE_FIELDS.has(field) ? field : null));
    if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(body, null) as T;
}

/** Message of a caught error, translated to `lang` when the catalog knows it. */
export function errMsg(e: unknown, lang: UiLang | undefined): string {
  const msg = (e as Error)?.message ?? String(e);
  return lang && lang !== "id" ? localize(msg, lang) : msg;
}

/** Pick the Indonesian or English variant of a message written inline. */
export function pick(lang: UiLang | undefined, id: string, en: string): string {
  return lang === "en" ? en : id;
}

/** For tests: every catalog entry keeps the same placeholders in both languages. */
export function catalogProblems(): string[] {
  const problems: string[] = [];
  const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const [id, en] of Object.entries(EN)) {
    if (!en.trim()) problems.push(`empty translation: ${id}`);
    if (names(id) !== names(en)) problems.push(`placeholder mismatch: ${id}`);
    if (/\}\{/.test(id)) problems.push(`adjacent placeholders cannot be matched: ${id}`);
  }
  return problems;
}

/** For tests only: reset runtime-learned pairs. */
export function _resetLearned(): void {
  exact.clear();
  templates = [];
  for (const [id, en] of Object.entries(EN)) add(id, en);
}
