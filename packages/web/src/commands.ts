/**
 * Chat box shortcuts: "/" at the start opens quick commands, "@" opens the workspace file picker.
 * Pure helpers (tested in tests/commands.test.ts); the menu itself lives in Composer.
 */
import type { UiLang } from "@raffia/shared";
import { t } from "./i18n";

export type CommandId = "new" | "plan" | "design" | "goal" | "review" | "compact" | "continue" | "btw" | "settings";

/** Command names in both languages: either name works whatever the UI language, the menu shows the UI one. */
const NAMES: Record<CommandId, { id: string; en: string }> = {
  new: { id: "baru", en: "new" },
  plan: { id: "rencana", en: "plan" },
  design: { id: "desain", en: "design" },
  goal: { id: "goal", en: "goal" },
  review: { id: "periksa", en: "review" },
  compact: { id: "ringkas", en: "compact" },
  continue: { id: "lanjutkan", en: "continue" },
  btw: { id: "btw", en: "btw" },
  settings: { id: "pengaturan", en: "settings" },
};

export const COMMAND_ORDER: CommandId[] = ["new", "plan", "design", "goal", "review", "compact", "continue", "btw", "settings"];

/** Commands followed by text ("/btw why…"): picking one from the menu types its name, Enter sends the text. */
export const TEXT_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>(["btw", "goal"]);

export function commandName(id: CommandId, lang: UiLang): string {
  return `/${lang === "id" ? NAMES[id].id : NAMES[id].en}`;
}

export function commandDescription(id: CommandId): string {
  switch (id) {
    case "new":
      return t("Mulai sesi baru");
    case "plan":
      return t("Nyalakan / matikan Mode Rencana");
    case "design":
      return t("Pindah ke mode Desain dan buka Kanvas");
    case "compact":
      return t("Ringkas percakapan supaya hemat konteks");
    case "continue":
      return t("Minta agent melanjutkan pekerjaannya");
    case "btw":
      return t("Tanya sambilan tanpa mengganggu agent");
    case "goal":
      return t("Kerjakan sampai target tercapai (dicek pemeriksa terpisah)");
    case "review":
      return t("Minta AI memeriksa bug pada semua perubahan yang belum di-commit");
    case "settings":
      return t("Buka Settings");
  }
}

/** The text typed after "/" while the whole input is still a command ("/ri" → "ri"), else null. */
export function slashQuery(input: string): string | null {
  const m = /^\/(\S*)$/.exec(input);
  return m ? m[1]!.toLowerCase() : null;
}

/** Available commands whose name (in either language) starts with `query`, in menu order. */
export function matchCommands(query: string, available: CommandId[]): CommandId[] {
  const q = query.toLowerCase();
  return COMMAND_ORDER.filter((id) => available.includes(id) && (NAMES[id].id.startsWith(q) || NAMES[id].en.startsWith(q)));
}

/** The command typed in full ("/baru", "/NEW "), if it is available. */
export function exactCommand(input: string, available: CommandId[]): CommandId | null {
  const q = slashQuery(input.trim());
  if (q === null || !q) return null;
  return available.find((id) => NAMES[id].id === q || NAMES[id].en === q) ?? null;
}

/**
 * A text command with what follows it ("/btw kenapa?" → { id: "btw", text: "kenapa?" }), else null.
 * "/btw" on its own gives empty text (the app then waits for the question).
 */
export function textCommand(input: string, available: CommandId[]): { id: CommandId; text: string } | null {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(input.trimStart());
  if (!m) return null;
  const q = m[1]!.toLowerCase();
  const id = available.find((c) => TEXT_COMMANDS.has(c) && (NAMES[c].id === q || NAMES[c].en === q));
  return id ? { id, text: (m[2] ?? "").trim() } : null;
}

/** The "@query" being typed at the caret (after a space or at the start), else null. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const start = Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n"), before.lastIndexOf("\t")) + 1;
  const token = before.slice(start);
  if (!token.startsWith("@") || token.includes('"')) return null;
  return { start, query: token.slice(1) };
}

/** Replaces the "@query" word at the caret with the picked path (quoted when it has spaces) and a space. */
export function insertMention(text: string, start: number, caret: number, path: string): { text: string; caret: number } {
  let end = caret;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  const token = mentionToken(path);
  const after = text.slice(end).replace(/^ /, "");
  const next = `${text.slice(0, start)}${token} ${after}`;
  return { text: next, caret: start + token.length + 1 };
}

/** Drag data of a file or folder dragged from the right panel (its workspace path) */
export const PATH_DRAG_TYPE = "application/x-raffia-path";

/** `@path`, quoted when the path has spaces */
export function mentionToken(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/**
 * A file dragged from the right panel (or "Sebut di chat"): its @mention goes in at the selection,
 * with a space on each side so it stays a separate word.
 */
export function dropMention(text: string, start: number, end: number, path: string): { text: string; caret: number } {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  const before = text.slice(0, s);
  const after = text.slice(e);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const token = mentionToken(path);
  const trail = /^\s/.test(after) ? "" : " ";
  return { text: `${before}${lead}${token}${trail}${after}`, caret: s + lead.length + token.length + 1 };
}

/** A user message split into plain text and @mentions (shown as chips in the bubble). */
export function splitMentions(text: string): { text: string; mention?: string }[] {
  const out: { text: string; mention?: string }[] = [];
  const re = /(^|\s)(@(?:"([^"\n]+)"|([^\s"]+)))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    let raw = m[2]!;
    let p = m[3] ?? m[4] ?? "";
    // Sentence punctuation after the path stays plain text
    if (!m[3]) {
      const trimmed = p.replace(/[.,;:!?)\]}'"]+$/, "");
      raw = raw.slice(0, raw.length - (p.length - trimmed.length));
      p = trimmed;
    }
    if (!p) continue;
    const at = m.index! + m[1]!.length;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: raw, mention: p });
    last = at + raw.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** "src/app/main.ts" → { name: "main.ts", dir: "src/app" }; folders keep their trailing "/". */
export function splitPath(p: string): { name: string; dir: string } {
  const trimmed = p.endsWith("/") ? p.slice(0, -1) : p;
  const i = trimmed.lastIndexOf("/");
  const name = trimmed.slice(i + 1) + (p.endsWith("/") ? "/" : "");
  return { name, dir: i >= 0 ? trimmed.slice(0, i) : "" };
}
