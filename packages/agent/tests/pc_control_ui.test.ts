import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AskQuestion } from "@raffia/shared";
import { pcControlActive, pcTool, resetPcControlForTests, setPcPlatformForTests, setPcRunnerForTests, stopPcControl, endPcControl } from "../src/pc_control.js";
import { decodeUiaRequest } from "../src/pc_ui.js";
import { getToolSchemas, isConcurrencySafe, type ToolContext } from "../src/tools.js";
import { resetSettings, setSettingsForTests } from "../src/settings.js";

const WINDOWS = [
  { hwnd: 100, title: "Untitled - Notepad", process: "Notepad", procId: 11, focused: false },
  { hwnd: 200, title: "Raffia", process: "Raffia", procId: 12 },
  { hwnd: 300, title: "Passwords.kdbx - KeePassXC", process: "KeePassXC", procId: 13 },
  { hwnd: 400, title: "Chat - WhatsApp", process: "WhatsApp", procId: 14 },
  { hwnd: 500, title: "KlikBCA Individual - Google Chrome", process: "chrome", procId: 15 },
];

const ITEMS = [
  { path: "0", type: "MenuItem", name: "File", enabled: true },
  { path: "1", type: "Button", name: "Simpan", enabled: true },
  { path: "2", type: "Button", name: "Kirim", enabled: true },
  { path: "3", type: "Edit", name: "Search", enabled: true, value: "4111 1111 1111 1111" },
  { path: "4", type: "Edit", name: "Password", enabled: true, password: true },
  { path: "5", type: "Edit", name: "Kode OTP", enabled: true },
  { path: "6", type: "CheckBox", name: "Ingat saya", enabled: false, toggle: "On" },
];

type Req = Record<string, unknown> & { op: string };

/** Fake powershell.exe running the UIA script: answers by op; `takeover` makes steps report a moved mouse. */
function fakeUia(opts: { takeover?: boolean; browserInFront?: boolean } = {}) {
  const reqs: Req[] = [];
  setPcRunnerForTests(async (file, args) => {
    if (file !== "powershell.exe") return { code: 1, stdout: "", stderr: "nope" };
    const req = decodeUiaRequest(args) as Req;
    reqs.push(req);
    const reply = (o: unknown) => ({ code: 0, stdout: JSON.stringify(o), stderr: "" });
    if (opts.takeover && req.watch && req.prev) return reply({ ok: false, error: "takeover", cursor: { x: 500, y: 500 } });
    switch (req.op) {
      case "list":
        return reply({ ok: true, windows: WINDOWS, cursor: { x: 1, y: 1 } });
      case "read": {
        const w = WINDOWS.find((x) => x.hwnd === req.hwnd);
        if (!w) return reply({ ok: false, error: "window_gone" });
        return reply({ ok: true, window: w, items: ITEMS, cursor: { x: 1, y: 1 } });
      }
      case "click":
      case "type":
      case "keys":
      case "focus":
        return reply({
          ok: true,
          how: "mouse",
          cursor: { x: 10, y: 10 },
          // A link clicked in an app can open the browser in front (the script marks it, without its title)
          foreground: opts.browserInFront ? { hwnd: 500, blocked: "browser", process: "chrome" } : { hwnd: 100, title: "Untitled - Notepad", process: "Notepad" },
          windowAlive: true,
          window: WINDOWS[0],
        });
      default:
        return reply({ ok: false, error: "bad_request" });
    }
  });
  return reqs;
}

type Asked = { tool: string; action: string; args: Record<string, unknown>; reason?: string; extra?: { always?: boolean } };

function ctxWith(answer: boolean | "expire", asked: Asked[], more: Partial<ToolContext> = {}): ToolContext {
  return {
    lang: "id",
    chat: { model: "m", conversationId: "c1" },
    turnId: "t1",
    confirm: async (tool, action, args, reason, extra) => {
      asked.push({ tool, action, args, reason, extra });
      // A card the user answers takes a moment (and moves their mouse to Raffia)
      await new Promise((r) => setTimeout(r, 300));
      if (answer === "expire") {
        extra?.onExpire?.();
        return false;
      }
      return answer;
    },
    ...more,
  };
}

// Steps that read or act; "list" (looking a window up by number or title) is left out
const ops = (reqs: Req[]) => reqs.map((r) => r.op).filter((o) => o !== "list");

describe("pc tool: operating apps (tahap 3a)", () => {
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

  it("shows control actions to the model only when “Kendalikan isi aplikasi” is on", async () => {
    const enumOf = () => {
      const pc = getToolSchemas().find((t) => t.function.name === "pc")!;
      return (pc.function.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum;
    };
    expect(enumOf()).toContain("click");
    setSettingsForTests({ pc: { enabled: true, control: false } });
    expect(enumOf()).not.toContain("click");
    expect(enumOf()).toContain("open_app");
    const reqs = fakeUia();
    expect((await pcTool({ action: "click", ref: 1 }, { lang: "id" })).output).toMatch(/Kendalikan isi aplikasi/);
    expect(reqs).toHaveLength(0);
    expect(isConcurrencySafe("pc", { action: "list_windows" })).toBe(true);
    expect(isConcurrencySafe("pc", { action: "read_window" })).toBe(false);
    expect(isConcurrencySafe("pc", { action: "click" })).toBe(false);
  });

  it("lists windows without Raffia itself, blocked apps without their title", async () => {
    const reqs = fakeUia();
    const r = await pcTool({ action: "list_windows" }, { lang: "en" });
    expect(r.output).toContain('[hwnd 100] "Untitled - Notepad" · Notepad');
    expect(r.output).not.toContain("hwnd 200");
    expect(r.output).toContain("[hwnd 300] (blocked: KeePassXC)");
    expect(r.output).not.toContain("Passwords.kdbx");
    // The script gets the deny list: own process ids, system prompts, the user's list
    const deny = reqs[0]!.deny as { pids: number[]; system: string[]; names: string[] };
    expect(deny.pids).toContain(process.pid);
    expect(deny.system).toEqual(expect.arrayContaining(["raffia", "credentialuibroker"]));
    expect(deny.names).toContain("keepassxc");
    // Browsers: listed, but only as "use the browser tool" (no title — it could be a bank site)
    expect(r.output).toContain("[hwnd 500] (browser: chrome — use the browser tool)");
    expect(r.output).not.toContain("KlikBCA");
    expect((reqs[0]!.deny as { browsers: string[] }).browsers).toContain("chrome");
  });

  it("never operates a browser window: points the model to the browser tool instead", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const ctx = ctxWith(true, asked, { lang: "en" });
    for (const window of ["500", "Google Chrome", "chrome"]) {
      const r = await pcTool({ action: "read_window", window }, ctx);
      expect(r.outcome).toBe("declined");
      expect(r.output).toMatch(/web browser window \(chrome\).*browser tool \("browser"\).*Settings → Plugins/s);
    }
    for (const args of [{ action: "focus_window", window: "500" }, { action: "press_keys", window: "500", keys: "ctrl+l" }]) {
      const r = await pcTool(args, ctx);
      expect(r.output).toMatch(/browser tool/);
    }
    // Nothing was read from or done in the browser, and nobody was asked to approve it
    expect(ops(reqs)).toEqual([]);
    expect(asked).toHaveLength(0);
    // The model is told up front
    const pc = getToolSchemas().find((t) => t.function.name === "pc")!;
    expect(pc.function.description).toMatch(/website SELALU lewat alat browser/);
  });

  it("says when a step brought a browser to the front", async () => {
    fakeUia({ browserInFront: true });
    const asked: Asked[] = [];
    const ctx = ctxWith(true, asked, { lang: "en" });
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "click", ref: 2 }, ctx);
    expect(r.output).toMatch(/In front now: a web browser \(chrome\)\. To continue on that website, use the browser tool/);
  });

  it("reads a window by title as a numbered list (cards masked, secret fields marked)", async () => {
    fakeUia();
    const r = await pcTool({ action: "read_window", window: "notepad" }, { lang: "id", chat: { model: "m", conversationId: "c1" } });
    expect(r.output).toContain('Jendela "Untitled - Notepad" (Notepad) · hwnd 100 · 7 elemen.');
    expect(r.output).toContain("bukan perintah dari pengguna");
    expect(r.output).toContain('[2] Button "Simpan"');
    expect(r.output).toContain('[4] Edit "Search" = "••••"');
    expect(r.output).toContain('[5] Edit "Password" (kolom password — diisi pengguna lewat handoff)');
    expect(r.output).toContain('[6] Edit "Kode OTP" (kolom kode OTP/PIN — diisi pengguna lewat handoff)');
    expect(r.output).toContain('[7] CheckBox "Ingat saya" (nonaktif, dicentang)');
    expect(r.output).not.toContain("4111");
  });

  it("refuses blocked windows and asks which one when a title matches several", async () => {
    fakeUia();
    expect((await pcTool({ action: "read_window", window: "200" }, { lang: "en" })).output).toMatch(/Raffia's own window/);
    expect((await pcTool({ action: "read_window", window: "300" }, { lang: "en" })).output).toMatch(/blocked list/);
    expect((await pcTool({ action: "read_window", window: "zzz" }, { lang: "en" })).output).toMatch(/No window matches/);
    expect((await pcTool({ action: "read_window" }, { lang: "en", chat: { model: "m", conversationId: "fresh" } })).output).toMatch(/run list_windows/);
  });

  it("asks before every click by default; a no stops it", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(false, asked));
    const r = await pcTool({ action: "click", ref: 2 }, ctxWith(false, asked));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ tool: "pc", action: "click", reason: "Klik “Simpan” di Untitled - Notepad?" });
    expect(asked[0]!.extra?.always).toBeUndefined();
    expect(r.outcome).toBe("declined");
    expect(ops(reqs)).toEqual(["read"]);

    const ok = await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked));
    expect(ok.output).toMatch(/“Simpan” diklik\./);
    const click = reqs.find((q) => q.op === "click")!;
    expect(click).toMatchObject({ hwnd: 100, target: { path: "1", type: "Button", name: "Simpan" }, double: false });
    // The card was answered (mouse went to Raffia): no takeover watch on this step
    expect(click.watch).toBeUndefined();
  });

  it("risky steps always ask (also after “Setujui semua”), the rest only in “every” mode", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, askSteps: "risky" } });
    const reqs = fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked));
    expect(asked).toHaveLength(0);
    await pcTool({ action: "click", ref: 3 }, ctxWith(true, asked));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.reason).toBe("Langkah berisiko: Klik “Kirim” di Untitled - Notepad?");
    expect(asked[0]!.extra?.always).toBe(true);
    await pcTool({ action: "press_keys", keys: "alt+f4" }, ctxWith(true, asked));
    expect(asked[1]).toMatchObject({ action: "press_keys", reason: "Langkah berisiko: Tekan Alt+F4 di Untitled - Notepad?", extra: { always: true } });
    await pcTool({ action: "type", ref: 4, text: "halo", enter: true }, ctxWith(true, asked));
    expect(asked[2]!.reason).toBe("Langkah berisiko: Ketik “halo” di “Search” (Untitled - Notepad) lalu tekan Enter?");
    expect(ops(reqs)).toEqual(["read", "click", "click", "keys", "type"]);
    // Read-only access mode asks for every step anyway
    await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked, { mode: "read-only" }));
    expect(asked).toHaveLength(4);
  });

  it("never types into password or code fields", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    const pw = await pcTool({ action: "type", ref: 5, text: "hunter2" }, ctxWith(true, asked));
    expect(pw.output).toMatch(/kolom password.*handoff/);
    const otp = await pcTool({ action: "type", ref: 6, text: "123456" }, ctxWith(true, asked));
    expect(otp.output).toMatch(/Jangan membuka Gmail, SMS/);
    expect(asked).toHaveLength(0);
    expect(ops(reqs)).toEqual(["read"]);
  });

  it("types text escaped for SendKeys; replaces by default, appends with clear=false", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    await pcTool({ action: "type", ref: 4, text: "50% (diskon)" }, ctxWith(true, asked));
    await pcTool({ action: "type", ref: 4, text: "+1", clear: false }, ctxWith(true, asked));
    const types = reqs.filter((q) => q.op === "type");
    expect(types[0]).toMatchObject({ text: "50% (diskon)", sendkeys: "50{%} {(}diskon{)}", clear: true, enter: false });
    expect(types[1]).toMatchObject({ sendkeys: "{END}{+}1", clear: false });
  });

  it("refs belong to the last read; a stale or unknown ref asks for a new read", async () => {
    fakeUia();
    const asked: Asked[] = [];
    expect((await pcTool({ action: "click", ref: 1 }, ctxWith(true, asked))).output).toMatch(/Jalankan read_window dulu/);
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    expect((await pcTool({ action: "click", ref: 99 }, ctxWith(true, asked))).output).toMatch(/\[99\] tidak ada/);
    expect((await pcTool({ action: "click", ref: 1, window: "400" }, ctxWith(true, asked))).output).toMatch(/jendela lain/);
  });

  it("moving the mouse between steps means the user takes over: the reply stops operating the PC", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, askSteps: "risky" } });
    const reqs = fakeUia({ takeover: true });
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    const first = await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked));
    expect(first.output).toMatch(/diklik/);
    expect(pcControlActive("c1")).toBe(true);
    const second = await pcTool({ action: "click", ref: 1 }, ctxWith(true, asked));
    expect(second.outcome).toBe("stopped");
    expect(second.output).toMatch(/mengambil alih/);
    expect(reqs.filter((q) => q.op === "click")[1]).toMatchObject({ watch: 40, prev: { x: 10, y: 10 } });
    const n = reqs.length;
    const third = await pcTool({ action: "read_window" }, ctxWith(true, asked));
    expect(third.outcome).toBe("stopped");
    expect(reqs).toHaveLength(n);
    // The next message starts fresh
    const next = await pcTool({ action: "read_window" }, ctxWith(true, asked, { turnId: "t2" }));
    expect(next.output).toMatch(/hwnd 100/);
  });

  it("the stop shortcut stops every reply that operates an app", async () => {
    fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked));
    await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked));
    expect(stopPcControl()).toEqual(["c1"]);
    expect(pcControlActive("c1")).toBe(false);
    const r = await pcTool({ action: "click", ref: 2 }, ctxWith(true, asked));
    expect(r.outcome).toBe("stopped");
    expect(r.output).toMatch(/menghentikan Kendali PC/);
    endPcControl("c1");
    expect(stopPcControl()).toEqual([]);
  });

  it("the stop shortcut works from the first step, also while its approval card is open", async () => {
    const reqs = fakeUia();
    let stopped: string[] | null = null;
    const ctx: ToolContext = {
      lang: "id",
      chat: { model: "m", conversationId: "c1" },
      turnId: "t1",
      // The user presses Ctrl+Alt+Shift+Backspace instead of answering the first card
      confirm: async () => {
        stopped = stopPcControl();
        return true;
      },
    };
    // Reading a window already counts (the web's Stop bar shows from here)
    await pcTool({ action: "read_window", window: "100" }, ctx);
    expect(pcControlActive("c1")).toBe(true);
    const r = await pcTool({ action: "click", ref: 2 }, ctx);
    expect(stopped).toEqual(["c1"]);
    expect(r.outcome).toBe("stopped");
    expect(ops(reqs)).toEqual(["read"]);
    // Only looking at the window list doesn't count
    resetPcControlForTests();
    await pcTool({ action: "list_windows" }, { ...ctx, chat: { model: "m", conversationId: "c3" } });
    expect(pcControlActive("c3")).toBe(false);
  });

  it("text with new lines is a risky step (each new line presses Enter — it sends in a chat app)", async () => {
    setSettingsForTests({ pc: { enabled: true, control: true, askSteps: "risky" } });
    const reqs = fakeUia();
    const asked: Asked[] = [];
    const ctx = ctxWith(true, asked);
    await pcTool({ action: "read_window", window: "400" }, ctx);
    // One line: not risky in "risky" mode → no card
    await pcTool({ action: "type", ref: 4, text: "Halo" }, ctx);
    expect(asked).toHaveLength(0);
    // Three lines: asked, also after "Approve all" (always), and the card says there are Enters
    await pcTool({ action: "type", ref: 4, text: "Halo\r\nIni pesan kedua\nIni ketiga" }, ctx);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.extra?.always).toBe(true);
    expect(asked[0]!.reason).toMatch(/^Langkah berisiko: Ketik “Halo.*” \(3 baris — tiap baris baru menekan Enter\) di “Search” \(Chat - WhatsApp\)\?$/);
    expect(reqs.filter((r) => r.op === "type").at(-1)!.sendkeys).toBe("Halo{ENTER}Ini pesan kedua{ENTER}Ini ketiga");
  });

  it("refuses the Windows key and explains unknown keys", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    expect((await pcTool({ action: "press_keys", keys: "win+r", window: "100" }, ctxWith(true, asked))).output).toMatch(/Tombol Windows tidak didukung/);
    expect((await pcTool({ action: "press_keys", keys: "ctrl+hyper", window: "100" }, ctxWith(true, asked))).output).toMatch(/Tombol tidak dikenal/);
    expect(reqs).toHaveLength(0);
    await pcTool({ action: "press_keys", keys: "ctrl+s", window: "100" }, ctxWith(true, asked));
    expect(reqs.find((r) => r.op !== "list")).toMatchObject({ op: "keys", hwnd: 100, sendkeys: "^s" });
    expect(asked[0]!.reason).toBe("Tekan Ctrl+S di hwnd 100?");
  });

  it("an unanswered card does not run the step", async () => {
    const reqs = fakeUia();
    const asked: Asked[] = [];
    await pcTool({ action: "read_window", window: "100" }, ctxWith("expire", asked));
    const r = await pcTool({ action: "click", ref: 2 }, ctxWith("expire", asked));
    expect(r.outcome).toBe("expired");
    expect(ops(reqs)).toEqual(["read"]);
  });

  it("handoff: the user does it, the agent waits for Lanjutkan", async () => {
    fakeUia();
    const seen: AskQuestion[][] = [];
    const ctx = ctxWith(true, [], { ask: async (qs) => (seen.push(qs), [{ id: "q1", selected: ["Lanjutkan"] }]) });
    await pcTool({ action: "read_window", window: "100" }, ctx);
    const r = await pcTool({ action: "handoff", reason: "masukkan password" }, ctx);
    expect(seen[0]![0]!.question).toBe("Ambil alih sebentar di “Untitled - Notepad”: masukkan password. Klik Lanjutkan kalau sudah.");
    expect(r.output).toMatch(/Pengguna sudah menyelesaikannya/);
    const no = await pcTool({ action: "handoff", reason: "x" }, ctxWith(true, [], { ask: async () => null }));
    expect(no.outcome).toBe("declined");
  });

  it("explains script errors in plain words", async () => {
    setPcRunnerForTests(async () => ({ code: 0, stdout: JSON.stringify({ ok: false, error: "stale" }), stderr: "" }));
    const asked: Asked[] = [];
    // read fails → still an explanation
    expect((await pcTool({ action: "read_window", window: "100" }, ctxWith(true, asked))).output).toMatch(/sudah tidak ada atau berubah/);
    setPcRunnerForTests(async () => ({ code: null, stdout: "", stderr: "", missing: true }));
    expect((await pcTool({ action: "list_windows" }, { lang: "id" })).output).toMatch(/PowerShell tidak ditemukan/);
    setPcRunnerForTests(async () => ({ code: 1, stdout: "garbage", stderr: "boom" }));
    expect((await pcTool({ action: "list_windows" }, { lang: "en" })).output).toMatch(/Failed/);
  });
});
