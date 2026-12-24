import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SHORTCUTS } from "@raffia/shared";
import { eventToCombo, loadShortcuts, matchShortcut, saveShortcuts, shortcutReleased } from "../src/shortcuts";
import { isImageFile, isVideoFile } from "../src/videoFrames";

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

describe("Batch #57 web UI (#5, #8, #9, #16, #17, #18, #19, #21, #22)", () => {
  it("#8 customizes keyboard shortcuts, matches keyboard events, and restores defaults", () => {
    storage();
    const initial = loadShortcuts();
    expect(initial.newChat).toBe(DEFAULT_SHORTCUTS.newChat);
    expect(initial.splitChats).toBe(DEFAULT_SHORTCUTS.splitChats);
    expect(initial.quickLauncher).toBe(DEFAULT_SHORTCUTS.quickLauncher);

    saveShortcuts({ ...initial, newChat: "Ctrl+Alt+N" });
    const updated = loadShortcuts();
    expect(updated.newChat).toBe("Ctrl+Alt+N");

    const fakeEvent = {
      ctrlKey: true,
      metaKey: false,
      altKey: true,
      shiftKey: false,
      key: "n",
      code: "KeyN",
    };
    expect(eventToCombo(fakeEvent)).toBe("Ctrl+Alt+N");
    expect(matchShortcut(fakeEvent, updated.newChat)).toBe(true);

    saveShortcuts({ ...DEFAULT_SHORTCUTS });
    expect(loadShortcuts().newChat).toBe(DEFAULT_SHORTCUTS.newChat);

    // Custom push-to-talk keyup release detection (#8)
    expect(
      shortcutReleased(
        { ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, key: "v", code: "KeyV" },
        "Alt+V"
      )
    ).toBe(true);
    expect(
      shortcutReleased(
        { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: "Alt", code: "AltLeft" },
        "Alt+V"
      )
    ).toBe(true);
    expect(
      shortcutReleased(
        { ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, key: "Shift", code: "ShiftLeft" },
        "Alt+V"
      )
    ).toBe(false);
  });

  it("#21 detects video screen-recordings and image attachments accurately", () => {
    expect(isVideoFile({ name: "demo.mp4", type: "video/mp4" } as File)).toBe(true);
    expect(isVideoFile({ name: "screen-recording.webm", type: "" } as File)).toBe(true);
    expect(isVideoFile({ name: "clip.mov", type: "video/quicktime" } as File)).toBe(true);
    expect(isVideoFile({ name: "notes.md", type: "text/markdown" } as File)).toBe(false);

    expect(isImageFile({ name: "shot.png", type: "image/png" } as File)).toBe(true);
    expect(isImageFile({ name: "photo.webp", type: "" } as File)).toBe(true);
    expect(isImageFile({ name: "demo.mp4", type: "video/mp4" } as File)).toBe(false);
  });

  it("#8 & #9 renders ShortcutsPane and SshPane cleanly in both Indonesian and English", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: ShortcutsPane } = await import("../src/components/settings/ShortcutsPane");
    const { default: SshPane } = await import("../src/components/settings/SshPane");

    setLangPref("id");
    const idShortcuts = renderToStaticMarkup(createElement(ShortcutsPane));
    expect(idShortcuts).toContain("Pintasan keyboard");
    expect(idShortcuts).toContain("Peluncur cepat");
    expect(idShortcuts).toContain("Buka chat berdampingan");

    const idSsh = renderToStaticMarkup(createElement(SshPane, { onTargetsChanged: () => {} }));
    expect(idSsh).toContain("Tambah server SSH");
    expect(idSsh).toContain("walau laptop ini ditutup");

    setLangPref("en");
    const enShortcuts = renderToStaticMarkup(createElement(ShortcutsPane));
    expect(enShortcuts).toContain("Keyboard shortcuts");
    expect(enShortcuts).toContain("Quick launcher");
    expect(enShortcuts).toContain("Split chat side by side");

    const enSsh = renderToStaticMarkup(createElement(SshPane, { onTargetsChanged: () => {} }));
    expect(enSsh).toContain("Add SSH server");
    expect(enSsh).toContain("even if you close this laptop");
  });

  it("#18, #19, & #22 renders SplitChats, QuickLauncher, and PluginPanelView in Indonesian and English", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: SplitChats } = await import("../src/components/SplitChats");
    const { default: QuickLauncher } = await import("../src/components/QuickLauncher");
    const { default: PluginPanelView } = await import("../src/components/PluginPanelView");

    const sessions = [
      { id: "c1", title: "Audit Backend", model: "gpt-4o", createdAt: 1, updatedAt: 2 },
      { id: "c2", title: "Desain UI", model: "gpt-4o", createdAt: 1, updatedAt: 3 },
    ];

    setLangPref("id");
    const idSplit = renderToStaticMarkup(
      createElement(SplitChats, {
        paneIds: ["c2"],
        primaryId: "c1",
        conversations: sessions,
        runningIds: new Set(["c2"]),
        model: "gpt-4o",
        onChangePanes: () => {},
        onPromotePrimary: () => {},
        onConversationsChanged: () => {},
      })
    );
    expect(idSplit).toContain("Audit Backend");
    expect(idSplit).toContain("Desain UI");
    expect(idSplit).toContain("Kirim pesan di panel ini");

    const idLauncher = renderToStaticMarkup(
      createElement(QuickLauncher, {
        open: true,
        standalone: false,
        conversations: sessions,
        runningIds: new Set(["c1"]),
        model: "gpt-4o",
        onClose: () => {},
        onOpenConversation: () => {},
      })
    );
    expect(idLauncher).toContain("Peluncur cepat");
    expect(idLauncher).toContain("Mulai tugas baru dari mana saja");

    const idPanel = renderToStaticMarkup(
      createElement(PluginPanelView, {
        panel: { id: "demo:live", pluginName: "demo", title: "Metrics" },
      })
    );
    expect(idPanel).toContain("Metrics");
    expect(idPanel).toContain("Muat ulang panel");

    setLangPref("en");
    const enLauncher = renderToStaticMarkup(
      createElement(QuickLauncher, {
        open: true,
        standalone: false,
        conversations: sessions,
        runningIds: new Set(["c1"]),
        model: "gpt-4o",
        onClose: () => {},
        onOpenConversation: () => {},
      })
    );
    expect(enLauncher).toContain("Quick launcher");
    expect(enLauncher).toContain("Start a new task from anywhere");
  });

  it("#16 shows 'Jadikan skill' / 'Save as skill' on assistant replies with tool steps or long procedural answers", async () => {
    storage();
    const { setLangPref, i18nReady } = await import("../src/i18n");
    await i18nReady();
    const { default: Message } = await import("../src/components/Message");

    setLangPref("id");
    // Short conversational answer with zero tool steps -> does NOT clutter with Jadikan skill
    const shortHtml = renderToStaticMarkup(
      createElement(Message, {
        message: { role: "assistant", content: "Halo! Ada yang bisa dibantu?" },
        onSaveAsSkill: () => {},
      })
    );
    expect(shortHtml).not.toContain("Jadikan skill");

    // Procedural reply (>= 400 chars) without summaryCard -> DOES offer Jadikan skill
    const proceduralHtml = renderToStaticMarkup(
      createElement(Message, {
        message: { role: "assistant", content: "Langkah migrasi database:\n" + "1. Backup skema produksi terlebih dahulu.\n".repeat(12) },
        onSaveAsSkill: () => {},
      })
    );
    expect(proceduralHtml).toContain("Jadikan skill");

    // Reply with tool activities (even 1-2 steps, below summaryCard threshold) -> DOES offer Save as skill
    setLangPref("en");
    const stepHtml = renderToStaticMarkup(
      createElement(Message, {
        message: {
          role: "assistant",
          content: "Checked the config.",
          activities: [{ name: "read_file", args: { path: "package.json" }, ok: true, output: "{}" }],
        },
        onSaveAsSkill: () => {},
      })
    );
    expect(stepHtml).toContain("Save as skill");
  });
});
