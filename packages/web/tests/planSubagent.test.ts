/** Comments on the plan card (planComments.ts) and subagent rows (steps.ts). */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolActivity } from "@raffia/shared";

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function load(lang: "id" | "en") {
  storage();
  const i18n = await import("../src/i18n");
  i18n.setLangPref(lang);
  return { ...(await import("../src/planComments")), ...(await import("../src/steps")) };
}

describe("plan comments", () => {
  it("builds one message with every comment under its quoted part", async () => {
    const { planCommentMessage } = await load("id");
    const msg = planCommentMessage([
      { quote: "Tambahkan   login\nGoogle", text: "Pakai GitHub saja" },
      { quote: "x".repeat(400), text: "Terlalu panjang\nringkas" },
    ]);
    expect(msg.startsWith("Revisi rencananya sesuai komentar saya")).toBe(true);
    expect(msg).toContain("1. > Tambahkan login Google\n   Pakai GitHub saja");
    expect(msg).toContain("2. > " + "x".repeat(239) + "…\n   Terlalu panjang\n   ringkas");
    expect(msg).not.toContain("Daftar tugas");
  });

  it("adds the task list only when it was edited on the card", async () => {
    const { planCommentMessage } = await load("en");
    const same = planCommentMessage([{ quote: "a", text: "b" }], { before: ["A", "B"], after: ["A", " B ", ""] });
    expect(same).not.toContain("task list");
    const edited = planCommentMessage([{ quote: "a", text: "b" }], { before: ["A", "B"], after: ["A", "C"] });
    expect(edited.startsWith("Revise the plan according to my comments")).toBe(true);
    expect(edited).toContain("The task list as I edited it on the card:\n\n1. A\n2. C");
  });

  it("quotes are shortened to one line", async () => {
    const { shortQuote } = await load("id");
    expect(shortQuote("  a \n b  ")).toBe("a b");
    expect(shortQuote("abcdef", 4)).toBe("abc…");
  });
});

describe("subagent rows", () => {
  const sub = (status: ToolActivity["status"], extra: Partial<ToolActivity> = {}): ToolActivity => ({ name: "subagent", args: { title: "Cari TODO", task: "..." }, status, ...extra });

  it("say what the subagent works on and how it ended", async () => {
    const { stepLabel, stepsSummary } = await load("id");
    expect(stepLabel(sub("running"))).toBe("Subagen: Cari TODO");
    expect(stepLabel(sub("done"))).toBe("Subagen selesai: Cari TODO");
    expect(stepLabel(sub("done", { outcome: "stopped" }))).toBe("Subagen dihentikan: Cari TODO");
    expect(stepLabel(sub("done", { outcome: "failed" }))).toBe("Subagen gagal: Cari TODO");
    expect(stepLabel({ name: "subagent", args: {}, status: "running" })).toBe("Subagen: tugas sampingan");
    expect(stepsSummary([sub("done"), sub("done"), { name: "read_file", args: { path: "a" }, status: "done" }])).toBe("1 file dibaca, 2 subagen");
    vi.resetModules();
    const en = await load("en");
    expect(en.stepLabel(sub("done"))).toBe("Subagent done: Cari TODO");
    expect(en.stepsSummary([sub("done")])).toBe("1 subagent");
  });
});
