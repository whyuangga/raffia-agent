import { describe, expect, it } from "vitest";
import {
  MAX_PENDING_MESSAGES,
  NEW_CHAT_KEY,
  enqueue,
  moveQueue,
  prepend,
  queueOf,
  queuePreview,
  queuedMessage,
  removeQueued,
  takeFirst,
  unreadSteers,
  type Queues,
} from "../src/queue";

const texts = (q: Queues, key: string | null) => queueOf(q, key).map((m) => m.text);

describe("message queue", () => {
  it("keeps the order per session and allows at most MAX_PENDING_MESSAGES", () => {
    let q: Queues = {};
    for (let i = 1; i <= MAX_PENDING_MESSAGES; i++) q = enqueue(q, "s1", queuedMessage(`m${i}`))!;
    expect(texts(q, "s1")).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(enqueue(q, "s1", queuedMessage("m6"))).toBeNull();
    // Another session has its own queue
    q = enqueue(q, "s2", queuedMessage("lain"))!;
    expect(texts(q, "s2")).toEqual(["lain"]);
    expect(texts(q, "s1")).toHaveLength(5);
  });

  it("takes the first one out, and removes / edits by id", () => {
    let q: Queues = {};
    const a = queuedMessage("a");
    const b = queuedMessage("b", [{ name: "x.txt", content: "x" }]);
    q = enqueue(enqueue(q, "s", a)!, "s", b)!;
    expect(a.id).not.toBe(b.id);
    const first = takeFirst(q, "s")!;
    expect(first.item.text).toBe("a");
    expect(texts(first.rest, "s")).toEqual(["b"]);
    q = removeQueued(first.rest, "s", b.id);
    expect(q).toEqual({});
    expect(takeFirst(q, "s")).toBeNull();
    expect(removeQueued(q, "s", "nope")).toBe(q);
  });

  it("puts unread steering back in front, even over the limit", () => {
    let q: Queues = {};
    for (let i = 1; i <= MAX_PENDING_MESSAGES; i++) q = enqueue(q, "s", queuedMessage(`m${i}`))!;
    q = prepend(q, "s", [queuedMessage("arah")]);
    expect(texts(q, "s")[0]).toBe("arah");
    expect(texts(q, "s")).toHaveLength(MAX_PENDING_MESSAGES + 1);
    expect(prepend(q, "s", [])).toBe(q);
  });

  it("moves a new chat's queue to its session", () => {
    let q: Queues = enqueue({}, null, queuedMessage("pertama"))!;
    expect(Object.keys(q)).toEqual([NEW_CHAT_KEY]);
    q = moveQueue(q, NEW_CHAT_KEY, "s9");
    expect(Object.keys(q)).toEqual(["s9"]);
    expect(texts(q, "s9")).toEqual(["pertama"]);
    expect(moveQueue(q, NEW_CHAT_KEY, "s9")).toBe(q);
  });

  it("shows a one-line preview", () => {
    expect(queuePreview(queuedMessage("baris satu\n\n  baris dua"))).toBe("baris satu baris dua");
    expect(queuePreview(queuedMessage("x".repeat(200)), 10)).toBe(`${"x".repeat(9)}…`);
    expect(queuePreview(queuedMessage("", [{ name: "a.ts", content: "" }]))).toBe("a.ts");
  });
});

describe("steering not read in time", () => {
  it("is what was handed over minus what the agent read (each read once)", () => {
    expect(unreadSteers(["a", "b", "a"], ["a"])).toEqual(["b", "a"]);
    expect(unreadSteers(["a"], ["a", "a"])).toEqual([]);
    expect(unreadSteers([], ["x"])).toEqual([]);
    // Read before the hand-over answer came back: nothing left over
    expect(unreadSteers(["x"], ["x"])).toEqual([]);
  });
});
