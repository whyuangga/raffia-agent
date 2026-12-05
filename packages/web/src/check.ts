import type { ChatMessage, CheckResult } from "@raffia/shared";
import { t } from "./i18n";
import { changedFiles } from "./steps";

/** A finished run (not "no command found") */
export type CheckDone = Extract<CheckResult, { status: "done" }>;

/** How much of the failing output goes back to the agent (the end: test runners print failures last) */
export const FIX_OUTPUT_CHARS = 2_000;

/** The last turn (from the last message the user sent, steers included) changed files → "Cek sekarang" makes sense */
export function lastTurnChangedFiles(messages: ChatMessage[]): boolean {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && !messages[i].steered) {
      start = i;
      break;
    }
  }
  return messages.slice(start + 1).some((m) => m.role === "assistant" && changedFiles(m.activities ?? [], m.files, m.fileChanges).length > 0);
}

/** The tail of the output, cut at a line start when possible */
export function outputTail(output: string, max = FIX_OUTPUT_CHARS): string {
  const text = output.trim();
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const nl = cut.indexOf("\n");
  return "…\n" + (nl >= 0 && nl < 200 ? cut.slice(nl + 1) : cut);
}

/** The message sent to the agent when the tests failed */
export function fixMessage(r: CheckDone): string {
  const head = r.timedOut
    ? t("Tes proyek (`{command}`) dihentikan karena terlalu lama setelah perubahan tadi. Tolong cari penyebabnya (mis. tes yang menggantung) dan perbaiki, lalu jalankan tesnya lagi.", { command: r.command })
    : t("Tes proyek gagal setelah perubahan tadi (`{command}`, kode keluar {code}). Tolong cari penyebabnya dan perbaiki, lalu jalankan tesnya lagi.", {
        command: r.command,
        code: r.exitCode ?? "?",
      });
  const out = outputTail(r.output);
  if (!out) return head;
  const fence = out.includes("```") ? "~~~~" : "```";
  return `${head}\n\n${t("Output tes (bagian akhir):")}\n${fence}\n${out}\n${fence}`;
}

/** "Cek sekarang" of one session, shown under the reply of turn `turnId` */
export type CheckState = { convId: string; turnId: number } & (
  | { phase: "running" }
  | { phase: "none" }
  | { phase: "error"; message: string }
  /** sent: the fix request went to the agent ("sent") or waits in the queue ("queued"); null = passed */
  | { phase: "done"; result: CheckDone; sent: "sent" | "queued" | null }
);
