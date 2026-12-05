/** Thinking level remembered per model on this device (src/thinking.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadThinking, thinkingKey, withThinking } from "../src/thinking";

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("thinking level per model", () => {
  it("keys by provider and model (the .env provider is 'env')", () => {
    expect(thinkingKey("", " gpt-5 ")).toBe("env:gpt-5");
    expect(thinkingKey("or1", "openai/gpt-5")).toBe("or1:openai/gpt-5");
  });

  it("saves a choice, forgets it on auto, and survives a reload", () => {
    let m = withThinking({}, "env:gpt-5", "high");
    m = withThinking(m, "or1:o3", "low");
    expect(loadThinking()).toEqual({ "env:gpt-5": "high", "or1:o3": "low" });
    m = withThinking(m, "env:gpt-5", "auto");
    expect(m).toEqual({ "or1:o3": "low" });
    expect(loadThinking()).toEqual({ "or1:o3": "low" });
  });

  it("ignores bad stored data", () => {
    store.set("raffia.thinking", JSON.stringify({ a: "high", b: "max", c: 3, d: "auto" }));
    expect(loadThinking()).toEqual({ a: "high" });
    store.set("raffia.thinking", "{oops");
    expect(loadThinking()).toEqual({});
    store.set("raffia.thinking", "[]");
    expect(loadThinking()).toEqual({});
  });

  it("keeps only the 50 most recent models", () => {
    let m = {};
    for (let i = 0; i < 55; i++) m = withThinking(m, `env:m${i}`, "low");
    const keys = Object.keys(m);
    expect(keys).toHaveLength(50);
    expect(keys[0]).toBe("env:m5");
    // Choosing again moves a model to the end, so it is kept
    m = withThinking(m, "env:m5", "high");
    m = withThinking(m, "env:new", "low");
    expect(Object.keys(m)).toContain("env:m5");
    expect(Object.keys(m)).not.toContain("env:m6");
  });
});
