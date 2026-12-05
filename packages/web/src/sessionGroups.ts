/**
 * Sidebar sessions grouped by when they were last active: Today, Yesterday, This week (2–6 days ago),
 * This month (7–29 days ago), Older. Based on calendar days in the local time zone, so groups roll over at midnight.
 */
import { t } from "./i18n";

export type TimeGroup = "today" | "yesterday" | "week" | "month" | "older";

const DAY_MS = 86_400_000;

/** Whole calendar days between `ts` and `now` (0 = today; future times count as today). */
export function daysAgo(ts: number, now: number): number {
  const a = new Date(ts).setHours(0, 0, 0, 0);
  const b = new Date(now).setHours(0, 0, 0, 0);
  // Rounded: a day with a daylight-saving switch is 23 or 25 hours long
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

export function timeGroup(ts: number, now: number): TimeGroup {
  const d = daysAgo(ts, now);
  if (d === 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 7) return "week";
  if (d < 30) return "month";
  return "older";
}

/** Items grouped in order of first appearance (the list is already newest first); empty groups are left out. */
export function groupByTime<T extends { updatedAt: number }>(items: T[], now: number): { group: TimeGroup; items: T[] }[] {
  const out: { group: TimeGroup; items: T[] }[] = [];
  for (const it of items) {
    const g = timeGroup(it.updatedAt, now);
    const last = out.find((x) => x.group === g);
    if (last) last.items.push(it);
    else out.push({ group: g, items: [it] });
  }
  return out;
}

export function timeGroupLabel(g: TimeGroup): string {
  switch (g) {
    case "today":
      return t("Hari ini");
    case "yesterday":
      return t("Kemarin");
    case "week":
      return t("Minggu ini");
    case "month":
      return t("Bulan ini");
    case "older":
      return t("Lebih lama");
  }
}
