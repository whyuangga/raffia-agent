import { describe, expect, it } from "vitest";
import type { AskQuestion } from "@raffia/shared";
import { collectAnswers, isQuickAsk } from "../src/components/AskCard";
import { toolLabel } from "../src/format";

const q = (id: string, multiple = false): AskQuestion => ({ id, question: `${id}?`, options: [{ label: "A" }, { label: "B" }], multiple, allowCustom: true });

describe("ask_user choice cards", () => {
  it("answers a single one-pick question with one click", () => {
    expect(isQuickAsk([q("q1")])).toBe(true);
    expect(isQuickAsk([q("q1", true)])).toBe(false);
    expect(isQuickAsk([q("q1"), q("q2")])).toBe(false);
  });

  it("sends only when every question has a pick or an own answer", () => {
    const qs = [q("q1"), q("q2", true)];
    expect(collectAnswers(qs, { q1: ["A"] }, {})).toBeNull();
    expect(collectAnswers(qs, { q1: ["A"], q2: [] }, { q2: "   " })).toBeNull();
    expect(collectAnswers(qs, { q1: ["A"], q2: ["A", "B"] }, {})).toEqual([
      { id: "q1", selected: ["A"] },
      { id: "q2", selected: ["A", "B"] },
    ]);
    expect(collectAnswers(qs, {}, { q1: " sendiri ", q2: "juga" })).toEqual([
      { id: "q1", selected: [], custom: "sendiri" },
      { id: "q2", selected: [], custom: "juga" },
    ]);
  });

  it("labels the step with the first question", () => {
    expect(toolLabel({ name: "ask_user", args: { questions: [{ question: "Format?" }] }, status: "done" })).toBe("Ask(Format?)");
    expect(toolLabel({ name: "ask_user", args: { questions: [{ question: "Format?" }, { question: "Gaya?" }] }, status: "done" })).toBe("Ask(Format? (+1))");
  });
});
