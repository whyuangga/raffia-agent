import { t } from "./i18n";

/** A comment on part of a plan card (Rencana mode): the marked text + what the user wants changed. */
export interface PlanComment {
  /** The part of the plan it is about (the selected text, or the whole line) */
  quote: string;
  text: string;
}

const QUOTE_MAX = 240;

/** The quoted part, shortened and on one line */
export function shortQuote(q: string, max = QUOTE_MAX): string {
  const one = q.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * The chat message "Kirim komentar" sends (still in Rencana mode): every comment under its quoted part, plus the
 * task list when the user already edited it on the card, so the AI revises the plan and proposes it again.
 */
export function planCommentMessage(comments: PlanComment[], tasks?: { before: string[]; after: string[] }): string {
  const parts = [t("Revisi rencananya sesuai komentar saya, lalu tampilkan rencana yang sudah diperbarui:")];
  comments.forEach((c, i) => {
    parts.push(`${i + 1}. > ${shortQuote(c.quote)}\n   ${c.text.trim().replace(/\n+/g, "\n   ")}`);
  });
  const after = tasks?.after.map((x) => x.trim()).filter(Boolean);
  if (tasks && after && JSON.stringify(after) !== JSON.stringify(tasks.before)) {
    parts.push(t("Daftar tugas yang sudah saya ubah di kartu:"));
    parts.push(after.map((x, i) => `${i + 1}. ${x}`).join("\n"));
  }
  return parts.join("\n\n");
}

/** The text marked inside `el` (a selection that starts or ends outside it doesn't count), or "" */
export function selectionIn(el: HTMLElement | null): string {
  if (!el || typeof window === "undefined") return "";
  const input = el.querySelector("input, textarea") as HTMLInputElement | HTMLTextAreaElement | null;
  if (input && input.selectionStart !== null && input.selectionEnd !== null && input.selectionEnd > input.selectionStart) {
    return input.value.slice(input.selectionStart, input.selectionEnd);
  }
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return "";
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return "";
  return sel.toString();
}
