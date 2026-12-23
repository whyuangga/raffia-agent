import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectCodeLang, findMatchRanges, highlightCode, highlightSearchLayer } from "../src/codeHighlight";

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

describe("Batch #56 web UI (#6, #7, #23, #25, #29, #30, #31)", () => {
  it("#23 highlights code safely without raw HTML injection", () => {
    expect(detectCodeLang("src/app.tsx")).toBe("code");
    expect(detectCodeLang("script.py")).toBe("python");
    expect(detectCodeLang("config.json")).toBe("json");
    expect(detectCodeLang("index.html")).toBe("markup");

    const tsHtml = highlightCode(`const msg = "<script>alert(1)</script>"; // comment\nexport function run() { return 42; }`, "code");
    expect(tsHtml).not.toContain("<script>");
    expect(tsHtml).toContain("&lt;script&gt;");
    expect(tsHtml).toContain('class="tok-kw"');
    expect(tsHtml).toContain('class="tok-st"');
    expect(tsHtml).toContain('class="tok-cm"');
    expect(tsHtml).toContain('class="tok-nm"');

    const hits = findMatchRanges("alpha beta ALPHA", "alpha");
    expect(hits).toEqual([{ start: 0, end: 5 }, { start: 11, end: 16 }]);
    expect(highlightSearchLayer("alpha beta ALPHA", hits, 1)).toContain('class="ce-hit active"');
  });

  it("#23 renders CodeEditor with line numbers and AI conflict warning in ID and EN", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: CodeEditor } = await import("../src/components/CodeEditor");

    setLangPref("id");
    const idHtml = renderToStaticMarkup(
      createElement(CodeEditor, {
        path: "src/index.ts",
        initialContent: "const a = 1;\nconst b = 2;\n",
        initialHash: "abc",
        aiEditing: true,
        reloadKey: 1,
        onSaved: () => {},
        onClose: () => {},
      })
    );
    expect(idHtml).toContain("AI sedang bekerja di folder ini");
    expect(idHtml).toContain("3 baris");

    setLangPref("en");
    const enHtml = renderToStaticMarkup(
      createElement(CodeEditor, {
        path: "src/index.ts",
        initialContent: "const a = 1;\nconst b = 2;\n",
        initialHash: "abc",
        aiEditing: true,
        reloadKey: 1,
        onSaved: () => {},
        onClose: () => {},
      })
    );
    expect(enHtml).toContain("The AI is working in this folder");
    expect(enHtml).toContain("3 lines");
  });

  it("#29 renders CheckRow verification summary card with stale, auto, pass/fail, and actions in ID and EN", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: CheckRow } = await import("../src/components/CheckRow");

    const checks = {
      items: [
        { command: "npm test", status: "passed" as const, exitCode: 0, durationMs: 1200, stale: true, origin: "agent" as const },
        { command: "npm run lint", status: "failed" as const, exitCode: 1, durationMs: 800, output: "Error line 4", origin: "auto" as const },
      ],
    };

    setLangPref("id");
    const idHtml = renderToStaticMarkup(
      createElement(CheckRow, { checks, onRunCheck: () => {}, onFixCheck: () => {} })
    );
    expect(idHtml).toContain("Hasil cek");
    expect(idHtml).toContain("Sudah tidak berlaku · file diubah lagi");
    expect(idHtml).toContain("Minta perbaiki");
    expect(idHtml).toContain("Jalankan cek");

    setLangPref("en");
    const enHtml = renderToStaticMarkup(
      createElement(CheckRow, { checks, onRunCheck: () => {}, onFixCheck: () => {} })
    );
    expect(enHtml).toContain("Checks");
    expect(enHtml).toContain("Stale · files changed since");
    expect(enHtml).toContain("Ask to fix");
    expect(enHtml).toContain("Run check");
  });

  it("#30 & #25 render reply version switcher, Retry button, and No-tools badge", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: Message } = await import("../src/components/Message");
    const { default: RetryMenu } = await import("../src/components/RetryMenu");

    setLangPref("id");
    const msgHtml = renderToStaticMarkup(
      createElement(Message, {
        message: {
          role: "assistant",
          content: "Jawaban versi baru",
          replyModel: "openai/qwen2.5-coder",
          altReplies: [{ model: "ollama/llama3.2", content: "Jawaban lama", createdAt: 1 }],
        },
        onRetry: () => {},
      })
    );
    expect(msgHtml).toContain("2/2 · qwen2.5-coder");
    expect(msgHtml).toContain("Ulangi…");

    const menuHtml = renderToStaticMarkup(
      createElement(RetryMenu, {
        providers: [
          {
            id: "local-1",
            name: "Ollama",
            kind: "ollama",
            baseUrl: "http://127.0.0.1:11434/v1",
            models: ["qwen2.5-coder:7b", "gemma:2b"],
            noTools: ["gemma:2b"],
            enabled: true,
            readOnly: false,
            hasApiKey: false,
            apiKeyHint: "",
            status: "ok",
          },
        ],
        currentModel: "qwen2.5-coder:7b",
        onSelect: () => {},
        onClose: () => {},
      })
    );
    expect(menuHtml).toContain("Tanpa alat");
    // Listed currentModel appears once under its provider rather than duplicated as a top "Sama" row
    expect(menuHtml.split("qwen2.5-coder:7b").length - 1).toBe(1);
  });

  it("#31 ModePicker shows separate Plan model only in Plan mode", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { ModePicker } = await import("../src/components/ChatMode");

    setLangPref("id");
    const planHtml = renderToStaticMarkup(
      createElement(ModePicker, { mode: "plan", planModel: "anthropic/claude-sonnet-4", onChange: () => {} })
    );
    expect(planHtml).toContain("Rencana · claude-sonnet-4");

    const agentHtml = renderToStaticMarkup(
      createElement(ModePicker, { mode: "agent", planModel: "anthropic/claude-sonnet-4", onChange: () => {} })
    );
    expect(agentHtml).not.toContain("claude-sonnet-4");
  });
});
