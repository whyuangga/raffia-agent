import { randomBytes } from "node:crypto";
import type { ScheduleInboxAction, ScheduleInboxItem, UiLang } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { pick } from "./i18n.js";

/**
 * #5 Kotak hasil untuk tugas terjadwal (Scheduled task result inbox).
 *
 * Every finished scheduled run lands here:
 * - Runs with no findings and zero changed files are auto-archived (`status: "archived"`, `autoArchived: true`).
 * - Runs with findings or errors stay `pending` until the user chooses Terima (`accept`), Minta revisi (`revise`), or Buang (`discard`).
 */

const STORE_KEY = "schedule_inbox";
const MAX_INBOX_ITEMS = 100;

export const NO_FINDINGS_MARKERS = ["[TIDAK_ADA_TEMUAN]", "[NO_FINDINGS]"] as const;

const NO_FINDINGS_PHRASES = [
  /\btidak ada temuan\b/i,
  /\btidak ditemukan masalah\b/i,
  /\btidak ada masalah\b/i,
  /\bsemua(?:nya)? aman\b/i,
  /\btidak ada yang perlu (?:diperhatikan|ditindaklanjuti|diperbaiki)\b/i,
  /\bno findings\b/i,
  /\bnothing to report\b/i,
  /\bno issues found\b/i,
  /\beverything looks good\b/i,
];

const FINDING_ALERT_WORDS = /\b(gagal|error|bug|kerentanan|masalah ditemukan|perlu perhatian|warning|failed|critical|vulnerability)\b/i;

export function stripNoFindingsMarker(text: string): string {
  let out = text;
  for (const m of NO_FINDINGS_MARKERS) {
    out = out.split(m).join("");
  }
  return out.trim();
}

export function hasNoFindings(replyText: string, changedFilesCount: number, hadError = false): boolean {
  if (hadError || changedFilesCount > 0) return false;
  const raw = replyText.trim();
  if (!raw) return true;
  for (const marker of NO_FINDINGS_MARKERS) {
    if (raw.toUpperCase().includes(marker)) return true;
  }
  if (raw.length <= 600 && !FINDING_ALERT_WORDS.test(raw)) {
    return NO_FINDINGS_PHRASES.some((re) => re.test(raw));
  }
  return false;
}

function summarizeReply(text: string, lang?: UiLang): string {
  const clean = stripNoFindingsMarker(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return pick(lang, "Tidak ada temuan baru.", "No new findings.");
  return clean.length > 280 ? `${clean.slice(0, 279)}…` : clean;
}

export class ScheduleInbox {
  private items: ScheduleInboxItem[] = [];

  constructor(private readonly store: RaffiaStore | null | undefined) {
    this.load();
  }

  load(): void {
    this.items = [];
    const raw = this.store?.getSetting(STORE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as ScheduleInboxItem[];
      if (Array.isArray(parsed)) {
        this.items = parsed.filter((x) => x && typeof x.id === "string" && typeof x.conversationId === "string");
      }
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    if (this.items.length > MAX_INBOX_ITEMS) {
      this.items = this.items.slice(0, MAX_INBOX_ITEMS);
    }
    this.store?.setSetting(STORE_KEY, JSON.stringify(this.items));
  }

  list(): ScheduleInboxItem[] {
    return this.items.map((x) => ({ ...x }));
  }

  get(id: string): ScheduleInboxItem | undefined {
    const found = this.items.find((x) => x.id === id);
    return found ? { ...found } : undefined;
  }

  record(input: {
    taskId: string;
    taskName: string;
    conversationId: string;
    replyText: string;
    changedFilesCount: number;
    hadError?: boolean;
    now?: number;
    lang?: UiLang;
  }): ScheduleInboxItem {
    const auto = hasNoFindings(input.replyText, input.changedFilesCount, Boolean(input.hadError));
    const item: ScheduleInboxItem = {
      id: randomBytes(6).toString("hex"),
      taskId: input.taskId,
      taskName: input.taskName,
      conversationId: input.conversationId,
      createdAt: input.now ?? Date.now(),
      status: auto ? "archived" : "pending",
      ...(auto ? { autoArchived: true } : {}),
      summary: input.hadError
        ? input.replyText.trim().slice(0, 280) || pick(input.lang, "Tugas gagal dijalankan.", "Task failed to run.")
        : summarizeReply(input.replyText, input.lang),
      changedFilesCount: input.changedFilesCount,
      ...(input.hadError ? { hadError: true } : {}),
    };
    this.items.unshift(item);
    this.save();
    return { ...item };
  }

  act(id: string, action: ScheduleInboxAction, revisionNote?: string, lang?: UiLang): ScheduleInboxItem {
    const item = this.items.find((x) => x.id === id);
    if (!item) {
      throw new Error(pick(lang, "Hasil tugas tidak ditemukan.", "Task result not found."));
    }
    if (action === "accept") item.status = "accepted";
    else if (action === "archive") item.status = "archived";
    else if (action === "discard") item.status = "discarded";
    else if (action === "revise") {
      item.status = "revised";
      if (revisionNote?.trim()) item.revisionNote = revisionNote.trim().slice(0, 500);
    }
    this.save();
    return { ...item };
  }
}
