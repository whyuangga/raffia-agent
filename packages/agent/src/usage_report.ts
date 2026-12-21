/** Usage page (Settings → Pemakaian): tokens per day and per model over the last N days, from usage_daily. */
import type { UsageDay, UsageModel, UsageReport } from "@raffia/shared";
import { localDay, type UsageRow } from "./db.js";

export const USAGE_RANGES = [7, 30, 90] as const;

/** The days of the range, oldest first (today included) */
export function rangeDays(days: number, now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
    out.push(localDay(d));
  }
  return out;
}

export function buildUsageReport(rows: UsageRow[], days: number, providerName: (id: string) => string, now: Date = new Date()): UsageReport {
  const range = rangeDays(days, now);
  const byDay = new Map<string, UsageDay>(range.map((day) => [day, { day, input: 0, output: 0, calls: 0 }]));
  const byModel = new Map<string, UsageModel>();
  const total = { input: 0, output: 0, cached: 0, cacheBase: 0, calls: 0 };
  for (const r of rows) {
    const d = byDay.get(r.day);
    if (!d) continue;
    d.input += r.input;
    d.output += r.output;
    d.calls += r.calls;
    const key = `${r.providerId}\u0000${r.model}`;
    const m = byModel.get(key) ?? { providerId: r.providerId, providerName: providerName(r.providerId), model: r.model, input: 0, output: 0, cached: 0, cacheBase: 0, calls: 0 };
    m.input += r.input;
    m.output += r.output;
    m.cached += r.cached;
    m.cacheBase += r.cacheBase;
    m.calls += r.calls;
    if (r.estimated) m.estimated = true;
    byModel.set(key, m);
    total.input += r.input;
    total.output += r.output;
    total.cached += r.cached;
    total.cacheBase += r.cacheBase;
    total.calls += r.calls;
  }
  return {
    days: [...byDay.values()],
    models: [...byModel.values()].sort((a, b) => b.input + b.output - (a.input + a.output)),
    total,
  };
}
