/** Kendali PC tahap 3b: scroll, drag, right-click menus, wait, and the live view — with a fake UIA script. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pcTool, resetPcControlForTests, setPcPlatformForTests, setPcRunnerForTests, stopPcControl, type PcRun } from "../src/pc_control.js";
import { decodeUiaRequest } from "../src/pc_ui.js";
import { getToolSchemas, type ToolContext } from "../src/tools.js";
import { resetSettings, setSettingsForTests } from "../src/settings.js";

const WINDOWS = [
  { hwnd: 100, title: "Dokumen - File Explorer", process: "explorer", procId: 11 },
  { hwnd: 500, title: "KlikBCA Individual - Google Chrome", process: "chrome", procId: 15 },
];

const ITEMS = [
  { path: "0", type: "ListItem", name: "laporan.docx", enabled: true },
  { path: "1", type: "TreeItem", name: "Arsip", enabled: true },
  { path: "2", type: "ListItem", name: "Recycle Bin", enabled: true },
  { path: "3", type: "List", name: "Items View", enabled: true },
];

/** A right-click menu: its own window (hwnd 900) of the same app */
const MENU = [
  { path: "@900/0", type: "MenuItem", name: "Buka", enabled: true, popup: true },
  { path: "@900/1", type: "MenuItem", name: "Hapus", enabled: true, popup: true },
];

type Req = Record<string, unknown> & { op: string };

interface FakeOpts {
  menuOpen?: () => boolean;
  scroll?: { before: number | null; position: number | null; how?: string } | { error: string };
  wait?: Record<string, unknown>;
  /** wait: hang until the stop aborts the script */
  hang?: boolean;
  dragError?: string;
}

function fakeUia(o: FakeOpts = {}) {
  const reqs: Req[] = [];
  setPcRunnerForTests(async (file, args, opts): Promise<PcRun> => {
    const req = decodeUiaRequest(args) as Req;
    reqs.push(req);
    const reply = (x: unknown): PcRun => ({ code: 0, stdout: JSON.stringify(x), stderr: "" });
    const after = { cursor: { x: 10, y: 10 }, foreground: { hwnd: 100, title: WINDOWS[0]!.title, process: "explorer" }, windowAlive: true, shot: req.shot ? "SU1H" : null };
    switch (req.op) {
      case "list":
        return reply({ ok: true, windows: WINDOWS, cursor: { x: 1, y: 1 } });
      case "read": {
        const w = WINDOWS.find((x) => x.hwnd === req.hwnd);
        if (!w) return reply({ ok: false, error: "window_gone" });
        const open = o.menuOpen?.() ?? false;
        return reply({ ok: true, window: w, items: open ? [...MENU, ...ITEMS] : ITEMS, popups: open ? 1 : 0, cursor: { x: 1, y: 1 }, shot: req.shot ? "SU1H" : null });
      }
      case "click":
      case "focus":
      case "keys":
        return reply({ ok: true, how: "mouse", ...after });
      case "scroll":
        if (o.scroll && "error" in o.scroll) return reply({ ok: false, error: o.scroll.error });
        return reply({ ok: true, how: o.scroll?.how ?? "scroll", before: o.scroll ? o.scroll.before : 0, position: o.scroll ? o.scroll.position : 40, ...after });
      case "drag":
        if (o.dragError) return reply({ ok: false, error: "not_clickable", message: o.dragError });
        return reply({ ok: true, how: "mouse", ...after });
      case "wait":
        if (o.hang) {
          return await new Promise<PcRun>((resolve) => {
            if (opts.signal?.aborted) return resolve({ code: null, stdout: "", stderr: "", aborted: true });
            opts.signal?.addEventListener("abort", () => resolve({ code: null, stdout: "", stderr: "", aborted: true }), { once: true });
          });
        }
        return reply({ ok: true, met: true, waitedMs: 12_000, found: { type: "Text", name: "Selesai" }, ...after, ...(o.wait ?? {}) });
      default:
        return reply({ ok: false, error: "bad_request" });
    }
  });
  return reqs;
}

type Asked = { action: string; args: Record<string, unknown>; reason?: string; extra?: { always?: boolean } };

function ctxWith(asked: Asked[], more: Partial<ToolContext> = {}): ToolContext {
  return {
    lang: "id",
    chat: { model: "m", conversationId: "c1" },
    turnId: "t1",
    confirm: async (_tool, action, args, reason, extra) => {
      asked.push({ action, args, reason, extra });
      await new Promise((r) => setTimeout(r, 300));
      return true;
    },
    ...more,
  };
}

const acts = (reqs: Req[]) => reqs.filter((r) => r.op !== "list");

describe("pc tool: tahap 3b", () => {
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

  it("offers scroll, drag, wait and the right mouse button to the model", () => {
    const pc = getToolSchemas().find((t) => t.function.name === "pc")!;
    const props = (pc.function.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.action!.enum).toEqual(expect.arrayContaining(["scroll", "drag", "wait"]));
    expect(props.button!.enum).toEqual(["left", "right"]);
    expect(props.direction!.enum).toEqual(["up", "down", "left", "right"]);
    expect(props.until!.enum).toEqual(["appears", "gone", "window"]);
    expect(props.to_ref).toBeDefined();
    expect(pc.function.description).toContain("klik kanan");
  });

  it("right-clicks, then reads and clicks the menu that opened (risky items still always ask)", async () => {
    let menu = false;
    const reqs = fakeUia({ menuOpen: () => menu });
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "click", ref: 1, button: "right" }, ctx);
    expect(asked[0]!.reason).toBe("Klik kanan “laporan.docx” di Dokumen - File Explorer?");
    expect(asked[0]!.extra?.always).toBeUndefined();
    const click = acts(reqs).find((q) => q.op === "click")!;
    expect(click.button).toBe("right");
    expect(click.double).toBe(false);
    expect(r.output).toMatch(/diklik kanan/);
    expect(r.output).toContain("(di menu)");

    menu = true;
    const read = await pcTool({ action: "read_window" }, ctx);
    expect(read.output).toContain('[1] MenuItem "Buka" (di menu)');
    expect(read.output).toContain('[2] MenuItem "Hapus" (di menu)');
    expect(read.output).toMatch(/Ada menu\/pop-up yang terbuka/);

    await pcTool({ action: "click", ref: 2 }, ctx);
    expect(asked[1]!.reason).toMatch(/^Langkah berisiko: Klik “Hapus”/);
    expect(asked[1]!.extra?.always).toBe(true);
    const menuClick = acts(reqs).filter((q) => q.op === "click")[1]!;
    expect((menuClick.target as { path: string }).path).toBe("@900/1");
    expect(menuClick.button).toBeUndefined();
  });

  it("scrolls the biggest area or a given list, and says where it is", async () => {
    const reqs = fakeUia({ scroll: { before: 0, position: 40 } });
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "scroll", amount: 2 }, ctx);
    expect(asked[0]!.reason).toBe("Gulir ke bawah 2 halaman di Dokumen - File Explorer?");
    expect(asked[0]!.extra?.always).toBeUndefined();
    const sc = acts(reqs).find((q) => q.op === "scroll")!;
    expect(sc).toMatchObject({ hwnd: 100, direction: "down", amount: 2 });
    expect(sc.target).toBeUndefined();
    expect(r.output).toMatch(/^Digulir ke bawah 2 halaman \(posisi 40%\)/);
    // The refs of the window stay usable
    const r2 = await pcTool({ action: "scroll", ref: 4, direction: "up", amount: 50 }, ctx);
    const sc2 = acts(reqs).filter((q) => q.op === "scroll")[1]!;
    expect(sc2).toMatchObject({ direction: "up", amount: 10, target: { path: "3", name: "Items View" } });
    expect(r2.output).toMatch(/Digulir ke atas 10 halaman/);
    expect((await pcTool({ action: "scroll", direction: "sideways" }, ctx)).output).toMatch(/direction harus/);
  });

  it("tells when the list did not move, when the wheel was used, and when nothing scrolls", async () => {
    const asked: Asked[] = [];
    const ctx = ctxWith(asked, { lang: "en" });
    fakeUia({ scroll: { before: 100, position: 100 } });
    await pcTool({ action: "read_window", window: "100" }, ctx);
    expect((await pcTool({ action: "scroll" }, ctx)).output).toMatch(/^It did not move: already at the end/);
    fakeUia({ scroll: { before: null, position: null, how: "wheel" } });
    expect((await pcTool({ action: "scroll" }, ctx)).output).toMatch(/with the mouse wheel/);
    fakeUia({ scroll: { error: "not_scrollable" } });
    const r = await pcTool({ action: "scroll", ref: 4 }, ctx);
    expect(r.outcome).toBe("failed");
    expect(r.output).toMatch(/Nothing scrolls that way at \[4\]/);
  });

  it("drags one element onto another; onto the Recycle Bin is a risky step", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "drag", ref: 1, to_ref: 2 }, ctx);
    expect(asked[0]!.reason).toBe("Seret “laporan.docx” ke “Arsip” di Dokumen - File Explorer?");
    expect(asked[0]!.extra?.always).toBeUndefined();
    const dr = acts(reqs).find((q) => q.op === "drag")!;
    expect(dr).toMatchObject({ hwnd: 100, target: { path: "0" }, to: { path: "1", name: "Arsip" } });
    expect(r.output).toMatch(/^“laporan.docx” diseret ke “Arsip”/);

    await pcTool({ action: "drag", ref: 1, to_ref: 3 }, ctx);
    expect(asked[1]!.reason).toMatch(/^Langkah berisiko: Seret “laporan.docx” ke “Recycle Bin”/);
    expect(asked[1]!.extra?.always).toBe(true);

    expect((await pcTool({ action: "drag", ref: 1 }, ctx)).output).toMatch(/Isi to_ref/);
    expect((await pcTool({ action: "drag", ref: 1, to_ref: 1 }, ctx)).output).toMatch(/sama/);
    expect((await pcTool({ action: "drag", ref: 1, to_ref: 9 }, ctx)).output).toMatch(/\[9\] tidak ada/);
  });

  it("names the covered end when a drag can't reach it", async () => {
    fakeUia({ dragError: "to" });
    const ctx = ctxWith([]);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "drag", ref: 1, to_ref: 2 }, ctx);
    expect(r.outcome).toBe("failed");
    expect(r.output).toMatch(/Elemen \[2\] tertutup/);
  });

  it("waits for a text without a card, and says when it did not come", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const ctx = ctxWith(asked);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "wait", text: "Selesai" }, ctx);
    expect(asked).toHaveLength(0);
    const w = acts(reqs).find((q) => q.op === "wait")!;
    expect(w).toMatchObject({ hwnd: 100, until: "appears", text: "Selesai", waitMs: 30_000 });
    expect(r.output).toMatch(/^“Selesai” muncul setelah 12 detik/);

    fakeUia({ wait: { met: false, waitedMs: 120_000, found: null } });
    const late = await pcTool({ action: "wait", text: "Memproses", until: "gone", seconds: 500 }, ctx);
    expect(late.outcome).toBe("unchanged");
    expect(late.output).toMatch(/Setelah 120 detik, “Memproses” masih ada/);
    expect((await pcTool({ action: "wait", text: "x", until: "later" }, ctx)).output).toMatch(/until harus/);
  });

  it("waits for a window to open (no window needed yet)", async () => {
    const reqs = fakeUia({ wait: { opened: { hwnd: 777, title: "Untitled - Notepad", process: "Notepad" }, found: null, waitedMs: 2_400 } });
    const r = await pcTool({ action: "wait", text: "Notepad", until: "window", seconds: 20 }, ctxWith([]));
    const w = reqs.find((q) => q.op === "wait")!;
    expect(w).toMatchObject({ hwnd: 0, until: "window", waitMs: 20_000 });
    expect(r.output).toContain('Jendela "Untitled - Notepad" (Notepad, hwnd 777) terbuka setelah 2 detik');
    expect(r.output).toContain("read_window window=777");
  });

  it("waits plain seconds without the script", async () => {
    const reqs = fakeUia();
    const t0 = Date.now();
    const r = await pcTool({ action: "wait", seconds: 1 }, ctxWith([]));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(950);
    expect(reqs).toHaveLength(0);
    expect(r.output).toMatch(/^Sudah menunggu 1 detik/);
  });

  it("the stop shortcut ends a running wait right away", async () => {
    fakeUia({ hang: true });
    const ctx = ctxWith([]);
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const pending = pcTool({ action: "wait", text: "Selesai", seconds: 120 }, ctx);
    await new Promise((r) => setTimeout(r, 50));
    expect(stopPcControl()).toEqual(["c1"]);
    const r = await pending;
    expect(r.outcome).toBe("stopped");
  });

  it("refuses to wait on a browser window", async () => {
    const reqs = fakeUia();
    const r = await pcTool({ action: "wait", text: "Berhasil", window: "500" }, ctxWith([]));
    expect(r.outcome).toBe("declined");
    expect(r.output).toMatch(/alat browser/);
    expect(reqs.some((q) => q.op === "wait")).toBe(false);
  });

  it("live view: steps bring a picture of the window for the right panel, not for the model", async () => {
    const reqs = fakeUia();
    const ctx = ctxWith([]);
    const read = await pcTool({ action: "read_window", window: "100" }, ctx);
    expect(read.view).toEqual({ data: "SU1H", mimeType: "image/jpeg", caption: "di Dokumen - File Explorer · membaca jendela", url: "Dokumen - File Explorer · explorer" });
    expect(read.output).not.toContain("SU1H");
    const click = await pcTool({ action: "click", ref: 2 }, ctx);
    expect(click.view?.caption).toBe("di Dokumen - File Explorer · klik “Arsip”");
    const scroll = await pcTool({ action: "scroll" }, ctx);
    expect(scroll.view?.caption).toBe("di Dokumen - File Explorer · gulir ke bawah");
    // Only steps on the window ask for the picture; looking windows up does not
    expect(reqs.filter((q) => q.op === "list").every((q) => q.shot === undefined)).toBe(true);
    expect(acts(reqs).every((q) => q.shot === 480)).toBe(true);
  });

  it("live view off: no picture is taken at all", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, liveView: false } });
    const reqs = fakeUia();
    const ctx = ctxWith([]);
    const read = await pcTool({ action: "read_window", window: "100" }, ctx);
    const click = await pcTool({ action: "click", ref: 1 }, ctx);
    expect(read.view).toBeUndefined();
    expect(click.view).toBeUndefined();
    expect(reqs.every((q) => q.shot === undefined)).toBe(true);
  });
});
