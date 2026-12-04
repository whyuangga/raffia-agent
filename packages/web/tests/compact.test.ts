import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMessage } from "@raffia/shared";
import { contextTokens, estimateTokens } from "../src/format";
import { CompactMarker } from "../src/components/Thread";
import { setLangPref } from "../src/i18n";

describe("auto-summary of long chats", () => {
  const msgs: ChatMessage[] = [
    { role: "user", content: "a".repeat(4000), turnId: 1 },
    { role: "assistant", content: "b".repeat(4000) },
    { role: "user", content: "c".repeat(400), turnId: 3, compactedBefore: 800 },
    { role: "assistant", content: "d".repeat(400) },
  ];

  it("the context ring counts the summary + the newer messages only", () => {
    expect(estimateTokens(msgs)).toBe(2200);
    expect(contextTokens(msgs)).toBe(200 + 200);
    // no summary yet: everything counts
    expect(contextTokens(msgs.map(({ compactedBefore: _c, ...m }) => m))).toBe(2200);
  });

  it("shows a marker where the summary ends", () => {
    setLangPref("id");
    const html = renderToStaticMarkup(createElement(CompactMarker));
    expect(html).toContain("compact-marker");
    expect(html).toContain("📝 Percakapan sebelumnya diringkas");
    setLangPref("en");
    expect(renderToStaticMarkup(createElement(CompactMarker))).toContain("Earlier conversation summarized");
    setLangPref("auto");
  });
});
