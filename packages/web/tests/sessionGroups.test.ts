import { describe, expect, it } from "vitest";
import { daysAgo, groupByTime, timeGroup } from "../src/sessionGroups";

// Wednesday 10 June 2026, 09:30 local time
const NOW = new Date(2026, 5, 10, 9, 30).getTime();
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();

describe("sessions grouped by time", () => {
  it("counts calendar days, not 24-hour blocks", () => {
    expect(daysAgo(at(2026, 5, 10, 0), NOW)).toBe(0);
    expect(daysAgo(at(2026, 5, 9, 23), NOW)).toBe(1); // late last night is "yesterday"
    expect(daysAgo(at(2026, 4, 31), NOW)).toBe(10);
    expect(daysAgo(NOW + 3_600_000, NOW)).toBe(0); // clock skew: a future time is today
  });

  it("puts each session in its period", () => {
    expect(timeGroup(at(2026, 5, 10, 1), NOW)).toBe("today");
    expect(timeGroup(at(2026, 5, 9), NOW)).toBe("yesterday");
    expect(timeGroup(at(2026, 5, 8), NOW)).toBe("week");
    expect(timeGroup(at(2026, 5, 4), NOW)).toBe("week");
    expect(timeGroup(at(2026, 5, 3), NOW)).toBe("month");
    expect(timeGroup(at(2026, 4, 12), NOW)).toBe("month");
    expect(timeGroup(at(2026, 4, 11), NOW)).toBe("older");
    expect(timeGroup(at(2025, 0, 1), NOW)).toBe("older");
  });

  it("keeps the list order and leaves out empty groups", () => {
    const list = [
      { id: "a", updatedAt: at(2026, 5, 10, 8) },
      { id: "b", updatedAt: at(2026, 5, 10, 7) },
      { id: "c", updatedAt: at(2026, 5, 6) },
      { id: "d", updatedAt: at(2025, 11, 1) },
    ];
    expect(groupByTime(list, NOW).map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([
      ["today", ["a", "b"]],
      ["week", ["c"]],
      ["older", ["d"]],
    ]);
    expect(groupByTime([], NOW)).toEqual([]);
  });
});
