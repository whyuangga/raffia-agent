import { describe, expect, it } from "vitest";
import { HOLD_MS, isPttKey, pressKind } from "../src/ptt";

describe("push-to-talk", () => {
  it("tells a tap (toggle) from a hold (send on release)", () => {
    expect(pressKind(0)).toBe("tap");
    expect(pressKind(HOLD_MS - 1)).toBe("tap");
    expect(pressKind(HOLD_MS)).toBe("hold");
    expect(pressKind(4000)).toBe("hold");
  });

  it("only reacts to Ctrl+Space without other modifiers", () => {
    const k = (o: Partial<KeyboardEvent>) => ({ code: "Space", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, ...o });
    expect(isPttKey(k({}))).toBe(true);
    expect(isPttKey(k({ ctrlKey: false }))).toBe(false);
    expect(isPttKey(k({ shiftKey: true }))).toBe(false);
    expect(isPttKey(k({ altKey: true }))).toBe(false);
    expect(isPttKey(k({ code: "KeyM" }))).toBe(false);
  });
});
