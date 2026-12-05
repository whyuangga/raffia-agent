import { describe, expect, it } from "vitest";
import { menuSide } from "../src/popover";

describe("dropdown side", () => {
  it("keeps the preferred side when it has room", () => {
    // desktop start screen: chat box mid-screen, plenty below
    expect(menuSide("down", 380, 330, 300)).toBe("down");
    expect(menuSide("down", 300, 450)).toBe("down");
    // a bit short below but still usable: the list scrolls instead of jumping over the title
    expect(menuSide("down", 379, 365)).toBe("down");
    // chat box at the bottom of a session: up
    expect(menuSide("up", 700, 40)).toBe("up");
  });

  it("flips when the preferred side would run off the screen", () => {
    // phone start screen: the chat box is at the bottom, ~40px left below it
    expect(menuSide("down", 730, 42)).toBe("up");
    expect(menuSide("up", 60, 600)).toBe("down");
  });

  it("stays put when neither side has more room", () => {
    expect(menuSide("down", 200, 220)).toBe("down");
    expect(menuSide("down", 200, 200)).toBe("down");
    expect(menuSide("down", 240, 180)).toBe("up");
  });
});
