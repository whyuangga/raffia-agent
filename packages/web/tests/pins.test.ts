import { describe, expect, it } from "vitest";
import { isPinned, orderWorkspaces, splitPinned } from "../src/pins";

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

describe("pinned workspaces", () => {
  it("puts pinned workspaces above the Default workspace, first pinned first", () => {
    const def = { id: "default" };
    const folders = [
      { id: "kerja", pinnedAt: null },
      { id: "toko", pinnedAt: 300 },
      { id: "kuliah" },
      { id: "rumah", pinnedAt: 100 },
    ];
    expect(orderWorkspaces(def, folders).map((w) => w.id)).toEqual(["rumah", "toko", "default", "kerja", "kuliah"]);
  });

  it("keeps the usual order when nothing is pinned", () => {
    expect(orderWorkspaces({ id: "default" }, [{ id: "a" }, { id: "b" }]).map((w) => w.id)).toEqual(["default", "a", "b"]);
  });
});
