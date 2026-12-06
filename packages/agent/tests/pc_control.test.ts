import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  matchApps,
  parseStartApps,
  parseWingetTable,
  pcStatus,
  pcTool,
  setPcPlatformForTests,
  setPcRunnerForTests,
  validPackageId,
  WINGET,
  type PcRun,
} from "../src/pc_control.js";
import { getToolSchemas, isConcurrencySafe, runTool, BUILTIN_TOOL_NAMES, type ToolContext } from "../src/tools.js";
import { DEFAULT_SETTINGS, getSettings, normalizePc, resetSettings, setSettingsForTests } from "../src/settings.js";

const SEARCH_OUT = [
  "   - \r   \\ \r   | \r",
  "Name                 Id                       Version  Match         Source",
  "--------------------------------------------------------------------------------",
  "VLC                  XPDM1ZW6815MQM           Unknown                msstore",
  "VLC media player     VideoLAN.VLC             3.0.21   Moniker: vlc  winget",
  "VLC media player Ni… VideoLAN.VLC.Nightly     4.0.0    Tag: vlc      winget",
  "",
].join("\n");

// Indonesian Windows: translated headers, no Match column
const LIST_OUT_ID = ["Nama              Id            Versi   Sumber", "---------------------------------------------", "VLC media player  VideoLAN.VLC  3.0.21  winget", ""].join("\r\n");

const START_APPS = JSON.stringify([
  { Name: "VLC media player", AppID: "{6D809377-6AF0-444B-8957-A3773F02200E}\\VideoLAN\\VLC\\vlc.exe" },
  { Name: "Notepad", AppID: "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App" },
  { Name: "Calculator", AppID: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
  { Name: "Visual Studio Code", AppID: "Microsoft.VisualStudioCode" },
  { Name: "Visual Studio 2022", AppID: "VisualStudio.2022" },
]);

type Call = { file: string; args: string[] };

function fake(handler: (file: string, args: string[]) => Partial<PcRun>) {
  const calls: Call[] = [];
  setPcRunnerForTests(async (file, args) => {
    calls.push({ file, args });
    return { code: 0, stdout: "", stderr: "", ...handler(file, args) };
  });
  return calls;
}

describe("winget table parsing", () => {
  it("reads name, id, version and source by column position (spinner lines ignored)", () => {
    const rows = parseWingetTable(SEARCH_OUT);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ name: "VLC", id: "XPDM1ZW6815MQM", version: "Unknown", source: "msstore", truncated: false });
    expect(rows[1]).toMatchObject({ name: "VLC media player", id: "VideoLAN.VLC", version: "3.0.21", source: "winget" });
    expect(rows[2]).toMatchObject({ id: "VideoLAN.VLC.Nightly", truncated: true });
  });

  it("works with translated headers and CRLF", () => {
    expect(parseWingetTable(LIST_OUT_ID)).toEqual([{ name: "VLC media player", id: "VideoLAN.VLC", version: "3.0.21", source: "winget", truncated: false }]);
  });

  it("returns nothing for 'no package found'", () => {
    expect(parseWingetTable("No package found matching input criteria.\n")).toEqual([]);
  });

  it("checks package ids", () => {
    expect(validPackageId("VideoLAN.VLC")).toBe(true);
    expect(validPackageId("9NBLGGH4NNS1")).toBe(true);
    expect(validPackageId("Foo; rm -rf /")).toBe(false);
    expect(validPackageId("--source")).toBe(false);
    expect(validPackageId("a..b")).toBe(false);
  });
});

describe("Start Menu apps", () => {
  it("parses Get-StartApps JSON (one object or a list), sorted, without duplicates", () => {
    const apps = parseStartApps(START_APPS);
    expect(apps.map((a) => a.name)).toEqual(["Calculator", "Notepad", "Visual Studio 2022", "Visual Studio Code", "VLC media player"]);
    expect(parseStartApps(JSON.stringify({ Name: "Notepad", AppID: "x" }))).toHaveLength(1);
    expect(parseStartApps("not json")).toEqual([]);
  });

  it("matches exact, then starts-with, then all words", () => {
    const apps = parseStartApps(START_APPS);
    expect(matchApps(apps, "notepad").map((a) => a.name)).toEqual(["Notepad"]);
    expect(matchApps(apps, "VLC").map((a) => a.name)).toEqual(["VLC media player"]);
    expect(matchApps(apps, "visual studio").map((a) => a.name)).toHaveLength(2);
    expect(matchApps(apps, "studio code").map((a) => a.name)).toEqual(["Visual Studio Code"]);
  });
});

describe("pc tool", () => {
  beforeEach(() => {
    resetSettings();
    setPcPlatformForTests("win32");
  });
  afterEach(() => {
    setPcRunnerForTests(null);
    setPcPlatformForTests(null);
    resetSettings();
  });

  it("is off by default and hidden from the model until turned on (Windows only)", async () => {
    expect(DEFAULT_SETTINGS.pc).toMatchObject({ enabled: false, askInstall: true, control: false, askSteps: "every" });
    expect(DEFAULT_SETTINGS.pc.blockedApps).toEqual(expect.arrayContaining(["KeePass", "Bitwarden", "KlikBCA"]));
    expect(BUILTIN_TOOL_NAMES).toContain("pc");
    expect(getToolSchemas().some((t) => t.function.name === "pc")).toBe(false);
    expect((await runTool("pc", { action: "list_apps" }, {})).output).toMatch(/Kendali PC sedang mati/);
    setSettingsForTests({ pc: { enabled: true } });
    expect(getToolSchemas().some((t) => t.function.name === "pc")).toBe(true);
    setPcPlatformForTests("linux");
    expect(getToolSchemas().some((t) => t.function.name === "pc")).toBe(false);
    expect((await runTool("pc", { action: "list_apps" }, { lang: "en" })).output).toMatch(/only available on Windows/);
  });

  it("normalizes settings", () => {
    expect(normalizePc({ enabled: "yes" as unknown as boolean, askInstall: false })).toEqual({ ...DEFAULT_SETTINGS.pc, enabled: false, askInstall: false });
    expect(normalizePc({ control: true, askSteps: "nope" as never, blockedApps: [" KeePass ", "", 3 as never, "KeePass"] })).toMatchObject({ control: true, askSteps: "every", blockedApps: ["KeePass"] });
    expect(normalizePc({ askSteps: "risky" }).askSteps).toBe("risky");
    setSettingsForTests({ pc: { enabled: true } });
    expect(getSettings().pc).toEqual({ ...DEFAULT_SETTINGS.pc, enabled: true });
  });

  it("only reads run in parallel", () => {
    expect(isConcurrencySafe("pc", { action: "list_apps" })).toBe(true);
    expect(isConcurrencySafe("pc", { action: "find_package" })).toBe(true);
    expect(isConcurrencySafe("pc", { action: "install_package" })).toBe(false);
    expect(isConcurrencySafe("pc", { action: "open_app" })).toBe(false);
  });

  describe("turned on", () => {
    beforeEach(() => setSettingsForTests({ pc: { enabled: true } }));

    it("lists and filters installed apps", async () => {
      const calls = fake(() => ({ stdout: START_APPS }));
      const all = await pcTool({ action: "list_apps" }, {});
      expect(all.output).toMatch(/^5 aplikasi terpasang:/);
      expect(all.output).toContain("Notepad  [app_id: Microsoft.WindowsNotepad_8wekyb3d8bbwe!App]");
      const some = await pcTool({ action: "list_apps", query: "visual" }, { lang: "en" });
      expect(some.output).toMatch(/^2 installed apps match "visual"/);
      // cached for a minute: PowerShell ran once
      expect(calls.filter((c) => c.file === "powershell.exe")).toHaveLength(1);
      expect(calls[0]!.args.join(" ")).toContain("Get-StartApps");
    });

    it("opens an app through shell:AppsFolder, without a shell", async () => {
      const calls = fake((file) => (file === "powershell.exe" ? { stdout: START_APPS } : { code: 1 }));
      const r = await pcTool({ action: "open_app", name: "notepad" }, { mode: "workspace-write" });
      expect(r.output).toBe("Notepad dibuka.");
      expect(calls.at(-1)).toEqual({ file: "explorer.exe", args: ["shell:AppsFolder\\Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"] });
    });

    it("asks which one when several apps match, and opens by app_id", async () => {
      fake((file) => (file === "powershell.exe" ? { stdout: START_APPS } : {}));
      const r = await pcTool({ action: "open_app", name: "visual studio" }, {});
      expect(r.output).toMatch(/Ada 2 aplikasi yang cocok/);
      const ok = await pcTool({ action: "open_app", app_id: "Microsoft.VisualStudioCode" }, {});
      expect(ok.output).toBe("Visual Studio Code dibuka.");
    });

    it("refreshes the cached list once before saying an app is missing", async () => {
      let n = 0;
      const calls = fake((file) => {
        if (file !== "powershell.exe") return {};
        n++;
        return { stdout: n === 1 ? "[]" : START_APPS };
      });
      await pcTool({ action: "list_apps" }, {});
      const r = await pcTool({ action: "open_app", name: "VLC" }, {});
      expect(r.output).toBe("VLC media player dibuka.");
      expect(calls.filter((c) => c.file === "powershell.exe")).toHaveLength(2);
      const miss = await pcTool({ action: "open_app", name: "Spotify" }, {});
      expect(miss.output).toMatch(/tidak ada di Start Menu.*find_package/);
    });

    it("asks before opening in Read-only mode (yes/no card)", async () => {
      fake((file) => (file === "powershell.exe" ? { stdout: START_APPS } : {}));
      const asked: unknown[] = [];
      const no = await pcTool({ action: "open_app", name: "Calculator" }, { mode: "read-only", confirm: async (...a) => (asked.push(a), false) });
      expect(no.output).toMatch(/tidak mengizinkan membuka Calculator/);
      expect(asked[0]).toMatchObject(["pc", "open_app", { action: "open_app", name: "Calculator" }, "Buka Calculator?", { yesNo: true }]);
      expect(no.outcome).toBe("declined");
    });

    it("opens Windows Settings pages only (ms-settings:)", async () => {
      const calls = fake(() => ({}));
      expect((await pcTool({ action: "open_app", uri: "ms-settings:bluetooth" }, {})).output).toMatch(/dibuka/);
      expect(calls.at(-1)).toEqual({ file: "explorer.exe", args: ["ms-settings:bluetooth"] });
      expect((await pcTool({ action: "open_app", uri: "file:///C:/Windows/System32/cmd.exe" }, {})).output).toMatch(/hanya boleh halaman Pengaturan/);
      expect(calls).toHaveLength(1);
    });

    it("finds packages in winget", async () => {
      const calls = fake(() => ({ stdout: SEARCH_OUT }));
      const r = await pcTool({ action: "find_package", query: "vlc" }, {});
      expect(r.output).toMatch(/^3 hasil winget untuk "vlc"/);
      expect(r.output).toContain("- VLC media player · id: VideoLAN.VLC · versi 3.0.21 · source: winget");
      expect(r.output).toContain("nama terpotong");
      expect(calls[0]).toEqual({ file: "winget", args: ["search", "--query", "vlc", "--count", "15", "--accept-source-agreements", "--disable-interactivity"] });
    });

    it("explains a missing winget and an empty search", async () => {
      fake(() => ({ code: null, missing: true }));
      expect((await pcTool({ action: "find_package", query: "vlc" }, {})).output).toMatch(/App Installer/);
      fake(() => ({ code: WINGET.NO_APPLICATIONS_FOUND, stdout: "No package found matching input criteria." }));
      expect((await pcTool({ action: "find_package", query: "zzz" }, { lang: "en" })).output).toMatch(/No app matches "zzz"/);
    });

    it("installs after the user says yes: Pasang VLC media player versi 3.0.21 dari winget?", async () => {
      const calls = fake((_f, args) => {
        if (args[0] === "search") return { stdout: SEARCH_OUT };
        if (args[0] === "list") return { code: WINGET.NO_APPLICATIONS_FOUND, stdout: "No installed package found matching input criteria." };
        return { code: 0, stdout: "Successfully installed" };
      });
      const asked: unknown[][] = [];
      const r = await pcTool({ action: "install_package", id: "VideoLAN.VLC", source: "winget" }, { mode: "workspace-write", confirm: async (...a) => (asked.push(a), true) });
      expect(asked).toHaveLength(1);
      expect(asked[0]![3]).toBe("Pasang VLC media player versi 3.0.21 dari winget?");
      expect(asked[0]![4]).toMatchObject({ yesNo: true });
      expect(r.outcome).toBeUndefined();
      expect(r.output).toBe('VLC media player berhasil dipasang. Buka dengan open_app name="VLC media player".');
      const install = calls.find((c) => c.args[0] === "install")!;
      expect(install.args).toEqual([
        "install",
        "--id",
        "VideoLAN.VLC",
        "--exact",
        "--source",
        "winget",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
      ]);
    });

    it("does not install when the user says no", async () => {
      const calls = fake((_f, args) => (args[0] === "search" ? { stdout: SEARCH_OUT } : { code: WINGET.NO_APPLICATIONS_FOUND }));
      const r = await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { confirm: async () => false, lang: "en" });
      expect(r.output).toBe("The user chose not to install VLC media player.");
      expect(r.outcome).toBe("declined");
      expect(calls.some((c) => c.args[0] === "install")).toBe(false);
    });

    it("says so when the Ya / Tidak card was not answered in time (not the same as no)", async () => {
      const calls = fake((_f, args) => (args[0] === "search" ? { stdout: SEARCH_OUT } : { code: WINGET.NO_APPLICATIONS_FOUND }));
      const expire: ToolContext["confirm"] = async (_t, _a, _args, _r, extra) => (extra?.onExpire?.(), false);
      const r = await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { confirm: expire });
      expect(r.outcome).toBe("expired");
      expect(r.output).toBe('Pertanyaan "Pasang VLC media player?" tidak dijawab dalam 60 detik, jadi VLC media player tidak dipasang. Tanya pengguna apakah masih mau memasangnya.');
      expect(calls.some((c) => c.args[0] === "install")).toBe(false);
      // Read-only "Buka …?" too
      fake((f) => (f === "powershell.exe" ? { stdout: START_APPS } : { code: 1 }));
      const o = await pcTool({ action: "open_app", name: "Calculator" }, { mode: "read-only", confirm: expire, lang: "en" });
      expect(o.outcome).toBe("expired");
      expect(o.output).toMatch(/not answered within 60 seconds/);
    });

    it("says already installed without asking", async () => {
      const asked: unknown[] = [];
      fake((_f, args) => (args[0] === "search" ? { stdout: SEARCH_OUT } : { stdout: LIST_OUT_ID }));
      const r = await pcTool({ action: "install_package", id: "videolan.vlc" }, { confirm: async (...a) => (asked.push(a), true) });
      expect(r.output).toMatch(/sudah terpasang \(versi 3\.0\.21\)/);
      expect(r.outcome).toBe("unchanged");
      expect(asked).toHaveLength(0);
    });

    it("Full access: asks by default, skips the card only when the user turned askInstall off", async () => {
      const handler = (_f: string, args: string[]) => (args[0] === "search" ? { stdout: SEARCH_OUT } : args[0] === "list" ? { code: WINGET.NO_APPLICATIONS_FOUND } : { code: 0 });
      fake(handler);
      let asked = 0;
      const confirm = async () => (asked++, true);
      await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { mode: "danger-full-access", confirm });
      expect(asked).toBe(1);
      setSettingsForTests({ pc: { askInstall: false } });
      await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { mode: "danger-full-access", confirm });
      expect(asked).toBe(1);
      // The other modes keep asking
      await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { mode: "workspace-write", confirm });
      expect(asked).toBe(2);
    });

    it("refuses bad, cut-off or unknown ids and nobody-to-ask installs", async () => {
      const calls = fake((_f, args) => (args[0] === "search" ? { stdout: SEARCH_OUT } : { code: WINGET.NO_APPLICATIONS_FOUND }));
      expect((await pcTool({ action: "install_package", id: "--override" }, {})).output).toMatch(/tidak valid/);
      expect((await pcTool({ action: "install_package", id: "VideoLAN.VLC.Nigh…" }, {})).output).toMatch(/terpotong/);
      expect((await pcTool({ action: "install_package", id: "VideoLAN.VLC", source: "github" }, {})).output).toMatch(/source harus/);
      expect(calls).toHaveLength(0);
      expect((await pcTool({ action: "install_package", id: "Nope.Nothing" }, {})).output).toMatch(/tidak ditemukan di winget/);
      expect((await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, {})).output).toMatch(/tidak ada yang bisa ditanya/);
      expect(calls.some((c) => c.args[0] === "install")).toBe(false);
    });

    it("explains install failures in plain words", async () => {
      let code = WINGET.INSTALLER_HASH_MISMATCH as number;
      fake((_f, args) => (args[0] === "search" ? { stdout: SEARCH_OUT } : args[0] === "list" ? { code: WINGET.NO_APPLICATIONS_FOUND } : { code, stdout: "Installer failed with exit code: 1602\n" }));
      const yes = async () => true;
      expect((await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { confirm: yes })).output).toMatch(/demi keamanan/);
      code = WINGET.PACKAGE_ALREADY_INSTALLED;
      expect((await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { confirm: yes })).output).toMatch(/sudah terpasang/);
      code = 0x8a150004;
      const r = await pcTool({ action: "install_package", id: "VideoLAN.VLC" }, { confirm: yes, lang: "en" });
      expect(r.output).toMatch(/failed \(code 0x8A150004\)/);
      expect(r.outcome).toBe("failed");
      expect(r.output).toContain("Installer failed with exit code: 1602");
    });
  });

  it("reports status for Settings", async () => {
    setPcPlatformForTests("linux");
    expect(await pcStatus()).toEqual({ platform: "linux", supported: false, winget: false });
    setPcPlatformForTests("win32");
    fake(() => ({ stdout: "v1.9.25200\r\n" }));
    expect(await pcStatus()).toEqual({ platform: "win32", supported: true, winget: true, wingetVersion: "v1.9.25200" });
    fake(() => ({ code: null, missing: true }));
    expect(await pcStatus()).toEqual({ platform: "win32", supported: true, winget: false });
  });
});
