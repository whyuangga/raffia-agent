/** Review panel helpers (pure, tested): hunk identity and the chat message made from line comments. */
import type { DiffHunk } from "@raffia/shared";
import { t } from "./i18n";

export interface ReviewComment {
  path: string;
  /** Line number in the new file (or the old file for a removed line) */
  line: number;
  /** The line was removed (number is in the old file) */
  removed: boolean;
  /** The line's text */
  code: string;
  text: string;
}

/** Same hunk = same file, place and lines (a hunk marked "Oke" stays marked until it changes) */
export function hunkKey(path: string, h: DiffHunk): string {
  let x = 5381;
  const s = h.lines.join("\n");
  for (let i = 0; i < s.length; i++) x = ((x << 5) + x + s.charCodeAt(i)) | 0;
  return `${path}|${h.oldStart}|${h.newStart}|${(x >>> 0).toString(36)}`;
}

/** Line numbers of each line of a hunk: [old, new] (null where the line does not exist on that side) */
export function lineNumbers(h: DiffHunk): [number | null, number | null][] {
  let o = h.oldStart;
  let n = h.newStart;
  return h.lines.map((l) => {
    const m = l[0];
    if (m === "+") return [null, n++];
    if (m === "-") return [o++, null];
    return [o++, n++];
  });
}

/** The chat message that asks the AI to act on the comments */
export function reviewMessage(comments: ReviewComment[]): string {
  const parts = comments.map((c, i) => {
    const where = c.removed ? t("baris lama {n}", { n: c.line }) : t("baris {n}", { n: c.line });
    const code = c.code.trim() ? `\n   > ${c.code.trim().slice(0, 300)}` : "";
    return `${i + 1}. \`${c.path}\` ${where}:${code}\n   ${c.text.trim().replace(/\n/g, "\n   ")}`;
  });
  return `${t("Tolong tindak lanjuti komentar review ini pada perubahan di folder kerja:")}\n\n${parts.join("\n\n")}`;
}
