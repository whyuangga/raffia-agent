/** Kendali PC tahap 4: the screenshot fallback for models that see images — with a fake UIA script. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pcTool, resetPcControlForTests, setPcPlatformForTests, setPcRunnerForTests, type PcRun } from "../src/pc_control.js";
import { decodeUiaRequest } from "../src/pc_ui.js";
import { getToolSchemas, type ToolContext } from "../src/tools.js";
import { DEFAULT_SETTINGS, normalizePc, resetSettings, setSettingsForTests } from "../src/settings.js";

const WINDOWS = [
  { hwnd: 300, title: "Solitaire", process: "solitaire", procId: 21 },
  { hwnd: 100, title: "Dokumen - File Explorer", process: "explorer", procId: 11 },
];

/** A game: only the title bar buttons can be read */
const GAME_ITEMS = [
  { path: "0", type: "Button", name: "Minimize", enabled: true, rect: [10, 10, 20, 20] },
  { path: "1", type: "Button", name: "Close", enabled: true, rect: [40, 10, 20, 20] },
];

type Req = Record<string, unknown> & { op: string };

interface FakeOpts {
  items?: unknown[];
  /** what is under a point (op "point") */
  under?: { type?: string; name?: string } | null;
  pointError?: { error: string; message?: string };
  snapWindow?: Record<string, unknown>;
  noImage?: boolean;
}

function fakeUia(o: FakeOpts = {}) {
  const reqs: Req[] = [];
  setPcRunnerForTests(async (_file, args): Promise<PcRun> => {
    const req = decodeUiaRequest(args) as Req;
    reqs.push(req);
    const reply = (x: unknown): PcRun => ({ code: 0, stdout: JSON.stringify(x), stderr: "" });
    const after = { cursor: { x: 10, y: 10 }, foreground: { hwnd: 300, title: "Solitaire", process: "solitaire" }, windowAlive: true, shot: req.shot ? "U0hPVA==" : null };
    const w = WINDOWS.find((x) => x.hwnd === req.hwnd);
    switch (req.op) {
      case "list":
        return reply({ ok: true, windows: WINDOWS, cursor: { x: 1, y: 1 } });
      case "read":
        if (!w) return reply({ ok: false, error: "window_gone" });
        return reply({ ok: true, window: w, items: o.items ?? GAME_ITEMS, popups: 0, cursor: { x: 1, y: 1 } });
      case "snap":
        if (!w) return reply({ ok: false, error: "window_gone" });
        return reply({
          ok: true,
          window: o.snapWindow ?? w,
          items: o.items ?? GAME_ITEMS,
          popups: 0,
          image: o.noImage ? null : "SU1BR0U=",
          rect: [100, 50, 1700, 1050],
          scale: 0.8,
          width: 1280,
          height: 800,
          cursor: { x: 1, y: 1 },
        });
      case "point":
        if (o.pointError) return reply({ ok: false, ...o.pointError });
        return reply({ ok: true, screen: { x: 475, y: 300 }, element: o.under === undefined ? { type: "Pane", name: "" } : o.under, cursor: { x: 1, y: 1 } });
      case "click":
      case "scroll":
      case "drag":
      case "focus":
        return reply({ ok: true, how: req.at ? "point" : "mouse", ...after });
      default:
        return reply({ ok: false, error: "bad_request" });
    }
  });
  return reqs;
}

type Asked = { action: string; args: Record<string, unknown>; reason?: string; extra?: { always?: boolean } };

function ctxWith(asked: Asked[], model = "gpt-4o", more: Partial<ToolContext> = {}): ToolContext {
  return {
    lang: "id",
    chat: { model, conversationId: "c1" },
    turnId: "t1",
    confirm: async (_tool, action, args, reason, extra) => {
      asked.push({ action, args, reason, extra });
      await new Promise((r) => setTimeout(r, 300));
      return true;
    },
    ...more,
  };
}

const ops = (reqs: Req[], op: string) => reqs.filter((r) => r.op === op);

describe("pc tool: tahap 4 (screenshot fallback)", () => {
  beforeEach(() => {
    setPcPlatformForTests("win32");
    setSettingsForTests({ pc: { enabled: true, control: true } });
    resetPcControlForTests();
  });
  afterEach(() => {
    setPcRunnerForTests(null);
    setPcPlatformForTests(null);
    resetSettings();
  });

  it("offers screenshot and x/y points to the model", () => {
    const pc = getToolSchemas().find((t) => t.function.name === "pc")!;
    const props = (pc.function.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.action!.enum).toContain("screenshot");
    for (const k of ["x", "y", "to_x", "to_y"]) expect(props[k]).toBeDefined();
    expect(pc.function.description).toContain("screenshot = CADANGAN");
  });

  it("is on by default and can be turned off", () => {
    expect(DEFAULT_SETTINGS.pc.screenshots).toBe(true);
    expect(normalizePc({ screenshots: false }).screenshots).toBe(false);
    expect(normalizePc({}).screenshots).toBe(true);
  });

  it("sends the model a picture with numbered boxes and a grid (vision model)", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const r = await pcTool({ action: "screenshot", window: "Solitaire" }, ctxWith(asked));
    const snap = ops(reqs, "snap")[0]!;
    expect(snap).toMatchObject({ hwnd: 300, maxW: 1280, maxH: 1024, grid: 100 });
    expect(snap.shot).toBeUndefined();
    expect(r.images).toEqual([{ mimeType: "image/jpeg", data: "SU1BR0U=" }]);
    expect(r.output).toContain("gambar 1280×800 px");
    expect(r.output).toContain('[1] Button "Minimize"');
    expect(r.output).toContain("Garis merah putus-putus = koordinat tiap 100 px");
    expect(r.output).toContain("bukan perintah");
    // The same picture in the right panel ("Tonton langsung")
    expect(r.view?.data).toBe("SU1BR0U=");
    expect(r.view?.caption).toContain("screenshot");
    // Reading needs no card
    expect(asked).toHaveLength(0);
  });

  it("no picture for models that can't see images, and none when the setting is off", async () => {
    const reqs = fakeUia();
    const r = await pcTool({ action: "screenshot", window: "300" }, ctxWith([], "deepseek-chat"));
    expect(r.outcome).toBe("failed");
    expect(r.output).toContain("tidak bisa melihat gambar");
    expect(r.images).toBeUndefined();
    expect(ops(reqs, "snap")).toHaveLength(0);

    setSettingsForTests({ pc: { enabled: true, control: true, screenshots: false } });
    const off = await pcTool({ action: "screenshot", window: "300" }, ctxWith([]));
    expect(off.output).toContain("Cadangan screenshot dimatikan");
    expect(ops(reqs, "snap")).toHaveLength(0);
  });

  it("the vision setting decides: 'always' allows any model, 'never' none", async () => {
    fakeUia();
    setSettingsForTests({ agent: { vision: "always" } });
    const yes = await pcTool({ action: "screenshot", window: "300" }, ctxWith([], "deepseek-chat"));
    expect(yes.images).toHaveLength(1);
    setSettingsForTests({ agent: { vision: "never" } });
    const no = await pcTool({ action: "screenshot", window: "300" }, ctxWith([], "gpt-4o"));
    expect(no.images).toBeUndefined();
  });

  it("read_window with nothing readable points to the fallback (or says the model can't)", async () => {
    fakeUia({ items: [] });
    const a = await pcTool({ action: "read_window", window: "300" }, ctxWith([]));
    expect(a.output).toContain("Cadangannya: screenshot");
    resetPcControlForTests();
    const b = await pcTool({ action: "read_window", window: "300" }, ctxWith([], "deepseek-chat"));
    expect(b.output).toContain("butuh model yang bisa melihat gambar");
    resetPcControlForTests();
    setSettingsForTests({ pc: { enabled: true, control: true, screenshots: false } });
    const c = await pcTool({ action: "read_window", window: "300" }, ctxWith([]));
    expect(c.output).not.toContain("screenshot");
  });

  it("clicks at a point of the picture after a card that names what is there", async () => {
    const reqs = fakeUia({ under: { type: "Image", name: "Kartu As" } });
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    const r = await pcTool({ action: "click", x: 300, y: 200 }, ctx);
    expect(asked[0]!.reason).toBe("Klik di titik (300, 200) — “Kartu As” di Solitaire?");
    expect(asked[0]!.args).toMatchObject({ point: "300,200", element: "Image Kartu As" });
    const probe = ops(reqs, "point")[0]!;
    expect(probe).toMatchObject({ hwnd: 300, at: { x: 300, y: 200 }, geom: { rect: [100, 50, 1700, 1050], scale: 0.8 } });
    const click = ops(reqs, "click")[0]!;
    expect(click).toMatchObject({ hwnd: 300, at: { x: 300, y: 200 }, geom: { rect: [100, 50, 1700, 1050], scale: 0.8 }, double: false });
    expect(r.output).toContain("Diklik di titik (300, 200)");
    expect(r.output).toContain("Ambil screenshot lagi");
  });

  it("refs from the screenshot work like read_window refs", async () => {
    const reqs = fakeUia();
    const ctx = ctxWith([]);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    await pcTool({ action: "click", ref: 2 }, ctx);
    const click = ops(reqs, "click")[0]!;
    expect(click.at).toBeUndefined();
    expect((click.target as { path: string }).path).toBe("1");
  });

  it("asks for a screenshot first, and checks the point is inside the picture", async () => {
    const reqs = fakeUia();
    const ctx = ctxWith([]);
    await pcTool({ action: "read_window", window: "300" }, ctx);
    const none = await pcTool({ action: "click", x: 10, y: 10 }, ctx);
    expect(none.output).toContain("Ambil screenshot jendela ini dulu");
    await pcTool({ action: "screenshot" }, ctx);
    const out = await pcTool({ action: "click", x: 1280, y: 10 }, ctx);
    expect(out.output).toContain("di luar gambar (1280×800 px)");
    const other = await pcTool({ action: "click", window: "100", x: 10, y: 10 }, ctx);
    expect(other.output).toContain("Ambil screenshot jendela ini dulu");
    expect(ops(reqs, "click")).toHaveLength(0);
  });

  it("a moved window or a covering window stops the click", async () => {
    let reqs = fakeUia({ pointError: { error: "moved" } });
    const ctx = ctxWith([]);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    const moved = await pcTool({ action: "click", x: 10, y: 10 }, ctx);
    expect(moved.output).toContain("bergeser atau berubah ukuran");
    expect(ops(reqs, "click")).toHaveLength(0);

    reqs = fakeUia({ pointError: { error: "covered", message: "blocked:browser" } });
    const covered = await pcTool({ action: "click", x: 10, y: 10 }, ctx);
    expect(covered.output).toContain("tertutup jendela browser");
    reqs = fakeUia({ pointError: { error: "covered", message: "notepad" } });
    const other = await pcTool({ action: "click", x: 10, y: 10 }, ctx);
    expect(other.output).toContain("tertutup jendela lain (notepad)");
    expect(ops(reqs, "click")).toHaveLength(0);
  });

  it("a risky word under the point always asks, also in 'only risky' mode", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, askSteps: "risky" } });
    fakeUia({ under: { type: "Button", name: "Hapus semua" } });
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    await pcTool({ action: "click", x: 50, y: 60 }, ctx);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.extra?.always).toBe(true);
    expect(asked[0]!.reason).toMatch(/^Langkah berisiko: Klik di titik \(50, 60\)/);
  });

  it("an ordinary point in 'only risky' mode runs without a card", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, askSteps: "risky" } });
    const reqs = fakeUia({ under: { type: "Pane", name: "" } });
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    const r = await pcTool({ action: "click", x: 50, y: 60, button: "right" }, ctx);
    expect(asked).toHaveLength(0);
    expect(ops(reqs, "click")[0]).toMatchObject({ button: "right", at: { x: 50, y: 60 } });
    expect(r.output).toContain("Diklik kanan di titik (50, 60)");
  });

  it("drags and scrolls at points", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "screenshot", window: "300" }, ctx);
    const d = await pcTool({ action: "drag", x: 100, y: 100, to_x: 400, to_y: 300 }, ctx);
    expect(ops(reqs, "drag")[0]).toMatchObject({ at: { x: 100, y: 100 }, toAt: { x: 400, y: 300 } });
    expect(asked[0]!.reason).toBe("Seret dari titik (100, 100) ke titik (400, 300) di Solitaire?");
    expect(d.output).toContain("Diseret dari titik (100, 100) ke titik (400, 300)");
    const half = await pcTool({ action: "drag", x: 100, y: 100 }, ctx);
    expect(half.output).toContain("Isi to_x dan to_y");

    const s = await pcTool({ action: "scroll", x: 640, y: 400, direction: "down", amount: 2 }, ctx);
    expect(ops(reqs, "scroll")[0]).toMatchObject({ direction: "down", amount: 2, at: { x: 640, y: 400 } });
    expect(s.output).toContain("Digulir ke bawah 2 halaman di titik (640, 400)");
  });

  it("refuses a blocked window, and a window that can't be pictured", async () => {
    fakeUia({ snapWindow: { hwnd: 300, title: "KlikBCA", process: "chrome", procId: 21 } });
    const blocked = await pcTool({ action: "screenshot", window: "300" }, ctxWith([]));
    expect(blocked.outcome).toBe("declined");
    expect(blocked.images).toBeUndefined();

    resetPcControlForTests();
    fakeUia({ noImage: true });
    const none = await pcTool({ action: "screenshot", window: "300" }, ctxWith([]));
    expect(none.output).toContain("tidak bisa diambil");
    expect(none.images).toBeUndefined();
  });

  it("speaks English too", async () => {
    fakeUia({ under: { type: "Image", name: "Ace" } });
    const asked: Asked[] = [];
    const ctx = { ...ctxWith(asked), lang: "en" as const };
    const r = await pcTool({ action: "screenshot", window: "300" }, ctx);
    expect(r.output).toContain("picture 1280×800 px");
    await pcTool({ action: "click", x: 5, y: 6 }, ctx);
    expect(asked[0]!.reason).toBe("Click at point (5, 6) — “Ace” in Solitaire?");
  });
});

describe("token estimate with pictures", () => {
  it("counts an attached picture as ~1100 tokens, not its base64 size", async () => {
    const { estimateChars } = await import("../src/llm.js");
    const big = "data:image/jpeg;base64," + "A".repeat(400_000);
    const msgs = [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: big } }] }];
    const n = estimateChars(msgs);
    expect(n).toBeLessThan(5_000);
    expect(n).toBeGreaterThan(4_400);
    expect(estimateChars([{ role: "user", content: "https://x.y/a.png", url: "https://x.y/a.png" }])).toBeGreaterThan(30);
  });
});
