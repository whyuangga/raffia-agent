/** Plain-language tool steps, their summary and "Worked for" (steps.ts). */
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
  return import("../src/steps");
}

const step = (name: string, args: Record<string, unknown>, status: ToolActivity["status"] = "done"): ToolActivity => ({ name, args, status });

describe("tool steps in plain words", () => {
  it("Kendali PC: install, open, find and list apps", async () => {
    const { stepLabel } = await load("id");
    expect(stepLabel(step("pc", { action: "install_package", id: "VideoLAN.VLC", name: "VLC media player" }, "running"))).toBe("Memasang VLC media player");
    expect(stepLabel(step("pc", { action: "install_package", id: "VideoLAN.VLC" }))).toBe("Dipasang VideoLAN.VLC");
    // The label follows how it ended: the user said no, did not answer, it failed, it was already there
    const vlc = { action: "install_package", name: "VLC" };
    expect(stepLabel({ ...step("pc", vlc), outcome: "declined" })).toBe("Tidak jadi dipasang: VLC");
    expect(stepLabel({ ...step("pc", vlc), outcome: "expired" })).toBe("Tidak dijawab, tidak dipasang: VLC");
    expect(stepLabel({ ...step("pc", vlc), outcome: "failed" })).toBe("Gagal memasang VLC");
    expect(stepLabel({ ...step("pc", vlc), outcome: "unchanged" })).toBe("Sudah terpasang: VLC");
    expect(stepLabel({ ...step("pc", { action: "open_app", name: "Paint" }), outcome: "failed" })).toBe("Gagal membuka Paint");
    expect(stepLabel(step("pc", { action: "open_app", name: "Notepad" }))).toBe("Dibuka aplikasi Notepad");
    expect(stepLabel(step("pc", { action: "open_app", uri: "ms-settings:bluetooth" }, "running"))).toBe("Membuka aplikasi ms-settings:bluetooth");
    expect(stepLabel(step("pc", { action: "find_package", query: "vlc" }))).toBe("Dicari aplikasi “vlc”");
    expect(stepLabel(step("pc", { action: "list_apps" }))).toBe("Dilihat aplikasi terpasang");
    expect(stepLabel(step("pc", { action: "list_apps" }, "running"))).toBe("Melihat aplikasi terpasang");
    vi.resetModules();
    const en = await load("en");
    expect(en.stepLabel(step("pc", { action: "install_package", name: "VLC" }, "running"))).toBe("Installing VLC");
    expect(en.stepLabel(step("pc", { action: "list_apps", query: "studio" }))).toBe("Checked installed apps “studio”");
    expect(en.stepLabel({ ...step("pc", { action: "install_package", name: "VLC" }), outcome: "declined" })).toBe("Not installed (declined): VLC");
  });

  it("Kendali PC tahap 3a: operating apps, in plain words", async () => {
    const { stepLabel } = await load("id");
    const done = (args: Record<string, unknown>, output: string, outcome?: ToolActivity["outcome"]): ToolActivity => ({ name: "pc", args, status: "done", output, ...(outcome ? { outcome } : {}) });
    expect(stepLabel(step("pc", { action: "list_windows" }, "running"))).toBe("Melihat jendela yang terbuka");
    expect(stepLabel(step("pc", { action: "read_window", window: "notepad" }))).toBe("Dibaca jendela “notepad”");
    expect(stepLabel(step("pc", { action: "read_window", window: "13042" }, "running"))).toBe("Membaca isi jendela");
    expect(stepLabel(step("pc", { action: "click", ref: 3 }, "running"))).toBe("Mengklik di aplikasi");
    expect(stepLabel(step("pc", { action: "type", ref: 2, text: "daftar belanja" }, "running"))).toBe("Mengetik “daftar belanja”");
    expect(stepLabel(step("pc", { action: "press_keys", keys: "ctrl+s" }, "running"))).toBe("Menekan ctrl+s");
    // Done: the tool's own first sentence
    expect(stepLabel(done({ action: "click", ref: 3 }, "“Simpan” diklik. Jalankan read_window untuk melihat hasilnya."))).toBe("“Simpan” diklik");
    expect(stepLabel(done({ action: "press_keys", keys: "ctrl+s" }, "Ctrl+S ditekan. Di depan sekarang: \"Save As\"."))).toBe("Ctrl+S ditekan");
    expect(stepLabel(done({ action: "click", ref: 3 }, "x", "declined"))).toBe("Langkah ditolak");
    expect(stepLabel(done({ action: "click", ref: 3 }, "x", "expired"))).toBe("Tidak dijawab, langkah dilewati");
    expect(stepLabel(done({ action: "click", ref: 3 }, "x", "stopped"))).toBe("Kendali PC dihentikan");
    expect(stepLabel(step("pc", { action: "handoff", reason: "masukkan password" }, "running"))).toBe("Menunggu kamu: masukkan password");
    expect(stepLabel(done({ action: "handoff", reason: "masukkan password" }, "ok"))).toBe("Kamu mengambil alih: masukkan password");
  });

  it("Kendali PC tahap 3b: scroll, drag, right-click and wait, in plain words", async () => {
    const { stepLabel, pcControlling } = await load("id");
    const done = (args: Record<string, unknown>, output: string, outcome?: ToolActivity["outcome"]): ToolActivity => ({ name: "pc", args, status: "done", output, ...(outcome ? { outcome } : {}) });
    expect(stepLabel(step("pc", { action: "click", ref: 3, button: "right" }, "running"))).toBe("Klik kanan di aplikasi");
    expect(stepLabel(step("pc", { action: "scroll", direction: "down" }, "running"))).toBe("Menggulir di aplikasi");
    expect(stepLabel(step("pc", { action: "drag", ref: 1, to_ref: 2 }, "running"))).toBe("Menyeret di aplikasi");
    expect(stepLabel(step("pc", { action: "wait", text: "Selesai" }, "running"))).toBe("Menunggu “Selesai”");
    expect(stepLabel(step("pc", { action: "wait", seconds: 3 }, "running"))).toBe("Menunggu sebentar");
    expect(stepLabel(done({ action: "scroll" }, "Digulir ke bawah 1 halaman (posisi 40%). Jalankan read_window untuk melihat hasilnya."))).toBe("Digulir ke bawah 1 halaman (posisi 40%)");
    expect(stepLabel(done({ action: "wait", text: "Selesai" }, "“Selesai” muncul setelah 12 detik. Jalankan read_window."))).toBe("“Selesai” muncul setelah 12 detik");
    expect(stepLabel(done({ action: "drag", ref: 1, to_ref: 2 }, "x", "declined"))).toBe("Langkah ditolak");
    expect(pcControlling([step("pc", { action: "scroll" }, "running")])).toBe(true);
    expect(pcControlling([step("pc", { action: "wait", text: "Selesai" }, "running")])).toBe(true);
  });

  it("Kendali PC tahap 4: the screenshot fallback, in plain words", async () => {
    const { stepLabel, pcControlling } = await load("id");
    expect(stepLabel(step("pc", { action: "screenshot", window: "300" }, "running"))).toBe("Mengambil gambar jendela");
    expect(stepLabel(step("pc", { action: "screenshot", window: "300" }))).toBe("Diambil gambar jendela (dengan kotak bernomor)");
    expect(stepLabel({ name: "pc", args: { action: "screenshot" }, status: "done", output: "Model ini (deepseek-chat) tidak bisa melihat gambar. Screenshot tidak diambil; pakai read_window.", outcome: "failed" })).toBe(
      "Model ini (deepseek-chat) tidak bisa melihat gambar"
    );
    expect(stepLabel({ name: "pc", args: { action: "click", x: 300, y: 200 }, status: "done", output: "Diklik di titik (300, 200). Ambil screenshot lagi untuk melihat hasilnya." })).toBe("Diklik di titik (300, 200)");
    expect(pcControlling([step("pc", { action: "screenshot" }, "running")])).toBe(true);
  });

  it("Kendali PC tahap 4 in English", async () => {
    const { stepLabel } = await load("en");
    expect(stepLabel(step("pc", { action: "screenshot" }, "running"))).toBe("Taking a picture of the window");
    expect(stepLabel(step("pc", { action: "screenshot" }))).toBe("Pictured the window (with numbered boxes)");
  });

  it("shows the “Agent mengendalikan PC” bar only while a reply operates an app", async () => {
    const { pcControlling } = await load("en");
    expect(pcControlling([])).toBe(false);
    expect(pcControlling([step("pc", { action: "open_app", name: "Notepad" }), step("pc", { action: "list_windows" })])).toBe(false);
    expect(pcControlling([step("pc", { action: "read_window", window: "1" }, "running")])).toBe(true);
    expect(pcControlling([step("pc", { action: "click", ref: 1 }), step("read_file", { path: "a" })])).toBe(true);
    expect(pcControlling([step("pc", { action: "click", ref: 1 }), { ...step("pc", { action: "click", ref: 2 }), outcome: "stopped" }])).toBe(false);
  });

  it("says what happens now and what was done, with short names", async () => {
    const { stepLabel } = await load("id");
    expect(stepLabel(step("read_file", { path: "docs/laporan.docx" }, "running"))).toBe("Membaca laporan.docx");
    expect(stepLabel(step("read_file", { path: "docs\\laporan.docx" }))).toBe("Dibaca laporan.docx");
    expect(stepLabel(step("edit_file", { path: "src/app.ts" }))).toBe("Diedit app.ts");
    expect(stepLabel(step("move_file", { from: "a/x.txt", to: "b/y.txt" }))).toBe("Dipindahkan x.txt ke y.txt");
    expect(stepLabel(step("web_search", { query: "berita hari ini" }, "running"))).toBe("Mencari di web “berita hari ini”");
    expect(stepLabel(step("web_fetch", { url: "https://www.kompas.com/tren/abc?x=1" }))).toBe("Dibuka kompas.com/tren/abc");
    expect(stepLabel(step("shell", { command: "npm   test" }))).toBe("Dijalankan npm test");
    expect(stepLabel(step("mcp__notion__create_page", { title: "x" }))).toBe("Dipakai notion · create page");
    // unknown tools / missing arguments keep the technical label
    expect(stepLabel(step("memory", { action: "list" }))).toBe("memory(list)");
    expect(stepLabel(step("read_file", {}))).toBe("Read");

    const en = await (async () => {
      vi.resetModules();
      return load("en");
    })();
    expect(en.stepLabel(step("read_file", { path: "a/b.md" }, "running"))).toBe("Reading b.md");
    expect(en.stepLabel(step("write_file", { path: "out.csv" }))).toBe("Wrote out.csv");
    expect(en.stepLabel(step("search_files", { pattern: "TODO" }))).toBe("Searched for “TODO”");
  });

  it("sums up a reply's steps, each file once", async () => {
    const { stepsSummary } = await load("id");
    const acts = [
      step("read_file", { path: "a.md" }),
      step("read_file", { path: "a.md" }),
      step("read_file", { path: "b.md" }),
      step("search_files", { pattern: "x" }),
      step("web_search", { query: "y" }),
      step("edit_file", { path: "a.md" }),
      step("write_file", { path: "a.md" }),
      step("shell", { command: "ls" }),
      step("memory", { action: "list" }),
    ];
    expect(stepsSummary(acts)).toBe("2 file dibaca, 2 pencarian, 1 file diubah, 1 perintah, 1 langkah lain");
    expect(stepsSummary([step("memory", {}), step("list_tasks", {})])).toBe("2 langkah");

    vi.resetModules();
    const en = await load("en");
    expect(en.stepsSummary(acts)).toBe("2 files read, 2 searches, 1 file changed, 1 command, 1 other step");
    expect(en.stepsSummary([step("web_fetch", { url: "https://a.b" })])).toBe("1 web page opened");
  });

  it("formats the work time and only shows it when it means something", async () => {
    const { formatWorked, showWorked } = await load("id");
    expect(formatWorked(400)).toBe("1 dtk");
    expect(formatWorked(45_200)).toBe("45 dtk");
    expect(formatWorked(134_000)).toBe("2 mnt 14 dtk");
    expect(formatWorked(120_000)).toBe("2 mnt");
    expect(formatWorked(3_780_000)).toBe("1 jam 3 mnt");
    expect(showWorked(5_000, 2)).toBe(true);
    expect(showWorked(5_000, 0)).toBe(false); // a quick plain answer
    expect(showWorked(12_000, 0)).toBe(true);
    expect(showWorked(500, 3)).toBe(false);
    expect(showWorked(undefined, 3)).toBe(false);

    vi.resetModules();
    const en = await load("en");
    expect(en.formatWorked(134_000)).toBe("2m 14s");
    expect(en.formatWorked(3_780_000)).toBe("1h 3m");
  });

  it("decides which replies get the summary card", async () => {
    const { isLongTask } = await load("id");
    expect(isLongTask(5, 2_000)).toBe(true);
    expect(isLongTask(2, 61_000)).toBe(true);
    expect(isLongTask(4, 30_000)).toBe(false);
    expect(isLongTask(4, undefined)).toBe(false);
  });

  it("lists the changed files once, with summed line counts (older replies)", async () => {
    const { changedFiles } = await load("id");
    const diff = (path: string, kind: "create" | "edit" | "delete" | "move", added: number, removed: number, newPath?: string) => ({
      path,
      absPath: "/ws/" + path,
      kind,
      added,
      removed,
      hunks: [],
      ...(newPath ? { newPath } : {}),
    });
    const acts: ToolActivity[] = [
      { ...step("write_file", { path: "laporan.md" }), diffs: [diff("laporan.md", "create", 10, 0)] },
      { ...step("edit_file", { path: "src/app.ts" }), diffs: [diff("src/app.ts", "edit", 3, 1)] },
      { ...step("edit_file", { path: "laporan.md" }), diffs: [diff("laporan.md", "edit", 2, 1)] },
      { ...step("delete_file", { path: "old.txt" }), diffs: [diff("old.txt", "delete", 0, 4)] },
      { ...step("move_file", { from: "a.txt", to: "docs/a.txt" }), diffs: [diff("a.txt", "move", 0, 0, "docs/a.txt")] },
      { ...step("edit_file", { path: "C:/luar/x.txt" }), diffs: [diff("C:\\luar\\x.txt", "edit", 1, 0)] },
    ];
    // result files of the turn come first (newest first); one was made by a shell command
    const out = changedFiles(acts, ["docs/a.txt", "build.log", "laporan.md", "src/app.ts"]);
    expect(out.map((f) => [f.path, f.kind, f.added, f.removed, f.openable])).toEqual([
      ["docs/a.txt", "edit", 0, 0, true],
      ["build.log", "edit", 0, 0, true],
      // a new file: what is left after its edits (10 + 2 - 1), counted once
      ["laporan.md", "create", 11, 0, true],
      ["src/app.ts", "edit", 3, 1, true],
      ["old.txt", "delete", 0, 4, false],
      ["C:/luar/x.txt", "edit", 1, 0, false],
    ]);
    expect(changedFiles([step("read_file", { path: "a" })], undefined)).toEqual([]);
    expect(out[0].from).toBe("a.txt");
    // made and deleted again in the same reply: not listed
    const tmp: ToolActivity[] = [
      { ...step("write_file", { path: "tmp.txt" }), diffs: [diff("tmp.txt", "create", 10, 0)] },
      { ...step("delete_file", { path: "tmp.txt" }), diffs: [diff("tmp.txt", "delete", 0, 10)] },
    ];
    expect(changedFiles(tmp, undefined)).toEqual([]);
  });

  it("takes the server's before/after changes as they are, and the card counts that list", async () => {
    const { changedFiles, stepsSummary } = await load("id");
    const acts: ToolActivity[] = [
      { ...step("write_file", { path: "a.txt" }), diffs: [{ path: "a.txt", absPath: "/ws/a.txt", kind: "create", added: 8, removed: 3, hunks: [] }] },
      step("shell", { command: "make" }),
    ];
    const out = changedFiles(acts, ["out.log", "a.txt"], [
      { path: "out.log", kind: "create", added: 3 },
      { path: "a.txt", kind: "create", added: 5 },
      { path: "src/b.ts", from: "b.ts", kind: "edit" },
      { path: "old.txt", kind: "delete", removed: 4 },
    ]);
    expect(out).toEqual([
      { path: "out.log", kind: "create", added: 3, removed: 0, openable: true },
      { path: "a.txt", kind: "create", added: 5, removed: 0, openable: true },
      { path: "src/b.ts", from: "b.ts", kind: "edit", added: 0, removed: 0, openable: false },
      { path: "old.txt", kind: "delete", added: 0, removed: 4, openable: false },
    ]);
    // everything put back in the end: nothing to list
    expect(changedFiles(acts, undefined, [])).toEqual([]);
    expect(stepsSummary(acts, out.length)).toBe("4 file diubah, 1 perintah");
    expect(stepsSummary(acts, 0)).toBe("1 perintah");
  });

  it("reads the proposed plan and labels the plan steps", async () => {
    const { planOf, stepLabel, stepsSummary } = await load("id");
    const plan = step("propose_plan", { summary: " Rapikan  folder ", tasks: ["Baca isi", "", "Pindahkan file"], files: ["a.md"], notes: "x" });
    expect(planOf([step("read_file", { path: "a" }), plan])).toEqual({ summary: "Rapikan folder", tasks: ["Baca isi", "Pindahkan file"], files: ["a.md"] });
    // still running, rejected or incomplete plans don't make a card
    expect(planOf([{ ...plan, status: "running" }])).toBeNull();
    expect(planOf([{ ...plan, output: "Rencana belum lengkap: isi `summary`" }])).toBeNull();
    expect(planOf([step("propose_plan", { summary: "x", tasks: [] })])).toBeNull();
    expect(stepLabel({ ...plan, status: "running" })).toBe("Menyusun rencana");
    expect(stepLabel(step("update_plan", { done: [1, 2] }))).toBe("Tugas 2 selesai");
    // plan bookkeeping isn't counted as work
    expect(stepsSummary([step("read_file", { path: "a" }), plan, step("update_plan", { done: [1] })])).toBe("1 file dibaca");
    expect(stepsSummary([plan])).toBe("1 langkah");
  });
});

