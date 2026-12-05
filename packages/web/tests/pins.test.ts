import { describe, expect, it } from "vitest";
import { isPinned, splitPinned } from "../src/pins";

describe("pinned sessions", () => {
  it("knows a pinned session by its pin time", () => {
    expect(isPinned({ pinnedAt: 1700000000000 })).toBe(true);
    expect(isPinned({ pinnedAt: null })).toBe(false);
    expect(isPinned({})).toBe(false);
    expect(isPinned({ pinnedAt: 0 })).toBe(false);
  });

  it("moves pinned sessions to the top and keeps the list order in both parts", () => {
    const list = [
      { id: "a", pinnedAt: null },
      { id: "b", pinnedAt: 5 },
      { id: "c" },
      { id: "d", pinnedAt: 2 },
    ];
    const { pinned, rest } = splitPinned(list);
    expect(pinned.map((c) => c.id)).toEqual(["b", "d"]);
    expect(rest.map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("handles a workspace with no pins or only pins", () => {
    expect(splitPinned([{ id: "a" }]).pinned).toEqual([]);
    expect(splitPinned([{ id: "a", pinnedAt: 1 }]).rest).toEqual([]);
  });
});
