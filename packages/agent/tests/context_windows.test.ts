/** Context window per model (plan item 33 parts 5 + 6): settings → env → learned → known → 128 000. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import {
  contextWindowFromError,
  contextWindowInfo,
  contextWindowsFromList,
  knownContextWindow,
  learnContextWindow,
  learnFromError,
  modelKey,
  resetContextWindows,
  setContextWindowStore,
} from "../src/context_windows.js";

const savedEnv = process.env.LLM_CONTEXT_WINDOW;
afterEach(() => {
  resetContextWindows();
  setContextWindowStore(null);
  if (savedEnv === undefined) delete process.env.LLM_CONTEXT_WINDOW;
  else process.env.LLM_CONTEXT_WINDOW = savedEnv;
});

describe("where the size comes from", () => {
  it("the user's setting wins, then the .env variable", () => {
    expect(contextWindowInfo({ contextWindow: 12_345 }, "gpt-4o")).toEqual({ tokens: 12_345, source: "settings" });
    process.env.LLM_CONTEXT_WINDOW = "55555";
    expect(contextWindowInfo({}, "gpt-4o")).toEqual({ tokens: 55_555, source: "env" });
    process.env.LLM_CONTEXT_WINDOW = "bukan-angka";
    expect(contextWindowInfo({}, "gpt-4o").source).not.toBe("env");
  });

  it("learned sizes beat the built-in list; unknown models get the default", () => {
    expect(contextWindowInfo({}, "my-org/custom-9")).toEqual({ tokens: 128_000, source: "default" });
    expect(learnContextWindow("my-org/custom-9", 65_536)).toBe(true);
    expect(learnContextWindow("my-org/custom-9", 65_536)).toBe(false); // no change
    expect(contextWindowInfo({}, "my-org/custom-9")).toEqual({ tokens: 65_536, source: "provider" });
    expect(contextWindowInfo({}, "openai/my-org/custom-9")).toEqual({ tokens: 65_536, source: "provider" }); // the same name anywhere
    // The provider's number wins over the built-in list for a known model
    expect(learnContextWindow("gpt-4o", 200_000)).toBe(true);
    expect(contextWindowInfo({}, "gpt-4o")).toEqual({ tokens: 200_000, source: "provider" });
  });

  it("the built-in list for well-known models", () => {
    expect(knownContextWindow("gpt-4o-mini")).toBe(128_000);
    expect(knownContextWindow("openai/gpt-4.1")).toBe(1_047_576);
    expect(knownContextWindow("claude-sonnet-4.5")).toBe(200_000);
    expect(knownContextWindow("deepseek-chat")).toBe(128_000);
    expect(knownContextWindow("something-new")).toBeUndefined();
    expect(contextWindowInfo({}, "gpt-4o-mini")).toEqual({ tokens: 128_000, source: "known" });
  });

  it("a size too small or too big is not learned", () => {
    expect(learnContextWindow("x", 12)).toBe(false);
    expect(learnContextWindow("x", 999_999_999)).toBe(false);
    expect(learnContextWindow("  ", 50_000)).toBe(false);
    expect(contextWindowInfo({}, "x").source).toBe("default");
  });

  it("the learned sizes are saved and come back after a reload", () => {
    const store: RaffiaStore = createRaffiaDb(":memory:");
    try {
      setContextWindowStore(store);
      learnContextWindow("saved-model", 99_999);
      setContextWindowStore(store); // a reload of the same database
      expect(contextWindowInfo({}, "saved-model")).toEqual({ tokens: 99_999, source: "provider" });
      expect(store.getSetting("contextWindows.v1")).toContain("saved-model");
    } finally {
      store.close();
    }
  });
});

describe("sizes from the provider", () => {
  it("a model list (OpenRouter / vLLM / Gemini style)", () => {
    expect(
      contextWindowsFromList({
        data: [
          { id: "a/big", context_length: 200_000 },
          { id: "b/big", context_window: 131_072 },
          { id: "c/big", top_provider: { context_length: 65_536 } },
          { id: "models/d/small", max_model_len: 32_000 },
          { id: "e/broken", context_length: "banyak" },
          { id: "f/broken", context_length: 3 },
        ],
      })
    ).toEqual({ "a/big": 200_000, "b/big": 131_072, "c/big": 65_536, "d/small": 32_000 });
    expect(contextWindowsFromList("bukan json")).toEqual({});
    expect(contextWindowsFromList([{ name: "g/x", inputTokenLimit: 12_000 }])).toEqual({ "g/x": 12_000 });
  });

  it("an error that names the limit is remembered; other errors are not", () => {
    expect(contextWindowFromError("This model's maximum context length is 131072 tokens")).toBe(131_072);
    expect(contextWindowFromError("maximum context length is 8,192 tokens for this model")).toBe(8_192);
    expect(contextWindowFromError("context window exceeded")).toBeUndefined();
    expect(contextWindowFromError("connection refused")).toBeUndefined();
    expect(learnFromError("error-model", "maximum context length is 200000 tokens")).toBe(200_000);
    expect(contextWindowInfo({}, "error-model")).toEqual({ tokens: 200_000, source: "provider" });
    expect(learnFromError("error-model", "500 internal error")).toBeUndefined();
    expect(learnFromError("error-model", "a token was lost somewhere")).toBeUndefined();
  });

  it("the model name is compared lower case and without the models/ prefix", () => {
    expect(modelKey("  Models/GPT-4o-mini ")).toBe("gpt-4o-mini");
    expect(modelKey("OpenAI/GPT-4o")).toBe("openai/gpt-4o");
  });
});
