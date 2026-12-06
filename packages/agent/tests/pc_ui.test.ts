import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  UIA_SCRIPT,
  decodeUiaRequest,
  denyList,
  denyReason,
  ensureUiaScript,
  maskCards,
  parseKeys,
  parseUiReply,
  riskyDrag,
  riskyKeys,
  riskyName,
  secretField,
  sendKeysText,
  uiaArgs,
  type KeyCombo,
} from "../src/pc_ui.js";

describe("keyboard", () => {
  const keys = (s: string) => parseKeys(s) as KeyCombo[];

  it("turns shortcuts into SendKeys with a tidy label", () => {
    expect(keys("ctrl+s")).toEqual([{ send: "^s", label: "Ctrl+S", norm: "ctrl+s" }]);
    expect(keys("Alt+F4")).toEqual([{ send: "%{F4}", label: "Alt+F4", norm: "alt+f4" }]);
    expect(keys("shift+ctrl+n")[0]).toMatchObject({ send: "^+n", label: "Ctrl+Shift+N", norm: "ctrl+shift+n" });
    expect(keys("control+enter")[0]).toMatchObject({ send: "^{ENTER}", label: "Ctrl+Enter" });
    expect(keys("tab tab enter").map((k) => k.send).join("")).toBe("{TAB}{TAB}{ENTER}");
    expect(keys("esc, f5")).toHaveLength(2);
    expect(keys("ctrl+[")[0]!.send).toBe("^{[}");
  });

  it("refuses the Windows key, unknown keys and long sequences", () => {
    expect(parseKeys("win+r")).toEqual({ error: "win" });
    expect(parseKeys("ctrl+meta+x")).toEqual({ error: "win" });
    expect(parseKeys("ctrl+banana")).toEqual({ error: "ctrl+banana" });
    expect(parseKeys("s+ctrl")).toEqual({ error: "s+ctrl" });
    expect(parseKeys("   ")).toEqual({ error: "empty" });
    expect(parseKeys(Array(13).fill("tab").join(" "))).toEqual({ error: "too_many" });
  });

  it("escapes text so it is typed literally", () => {
    expect(sendKeysText("50% off (now) {x} [y] a+b ~^")).toBe("50{%} off {(}now{)} {{}x{}} {[}y{]} a{+}b {~}{^}");
    expect(sendKeysText("line1\r\nline2\tend")).toBe("line1{ENTER}line2{TAB}end");
  });

  it("marks sending, closing and deleting shortcuts as risky", () => {
    expect(riskyKeys(keys("enter"))).toBe(true);
    expect(riskyKeys(keys("alt+f4"))).toBe(true);
    expect(riskyKeys(keys("tab tab ctrl+enter"))).toBe(true);
    expect(riskyKeys(keys("delete"))).toBe(true);
    expect(riskyKeys(keys("ctrl+s"))).toBe(false);
    expect(riskyKeys(keys("tab ctrl+a ctrl+c"))).toBe(false);
  });
});

describe("risky buttons", () => {
  it("knows Indonesian and English names", () => {
    for (const n of ["Kirim", "Send", "Hapus file", "Delete", "Bayar sekarang", "Beli", "Checkout", "Close", "Tutup", "Sign out", "Uninstall", "Jangan simpan", "Don't save", "Post", "Transfer"]) {
      expect(riskyName(n), n).toBe(true);
    }
    for (const n of ["Simpan", "Save", "Sign in", "Masuk", "Cari", "Bold", "File", "Kirimkan?", "Format"]) {
      if (n === "Kirimkan?" || n === "Format") expect(riskyName(n), n).toBe(true);
      else expect(riskyName(n), n).toBe(false);
    }
  });
});

describe("risky drags (tahap 3b)", () => {
  it("asks always when dropping on the Recycle Bin or when a name sounds risky", () => {
    expect(riskyDrag("laporan.docx", "Recycle Bin")).toBe(true);
    expect(riskyDrag("laporan.docx", "Tempat Sampah")).toBe(true);
    expect(riskyDrag("Hapus", "Dokumen")).toBe(true);
    expect(riskyDrag("laporan.docx", "Kirim ke")).toBe(true);
    expect(riskyDrag("laporan.docx", "Dokumen")).toBe(false);
    expect(riskyDrag("Kartu tugas", "Selesai")).toBe(false);
    // Whole words only: "Cabinet" is not a bin
    expect(riskyDrag("foto.jpg", "Cabinet")).toBe(false);
  });
});

describe("password and code fields", () => {
  it("finds password, OTP and PIN fields", () => {
    expect(secretField({ type: "Edit", name: "Anything", password: true })).toBe("password");
    expect(secretField({ type: "Edit", name: "Password" })).toBe("password");
    expect(secretField({ type: "Edit", name: "Kata sandi" })).toBe("password");
    expect(secretField({ type: "Edit", name: "Kode OTP" })).toBe("otp");
    expect(secretField({ type: "Edit", name: "", aid: "verificationCode" })).toBe("otp");
    expect(secretField({ type: "Edit", name: "Verification code" })).toBe("otp");
    expect(secretField({ type: "Edit", name: "PIN" })).toBe("otp");
    expect(secretField({ type: "Edit", name: "Search" })).toBe(null);
    expect(secretField({ type: "Edit", name: "Passport number" })).toBe(null);
    // Buttons and links about passwords are fine to click
    expect(secretField({ type: "Button", name: "Forgot password?" })).toBe(null);
  });
});

describe("blocked apps", () => {
  const d = denyList(["KeePassXC", "Keeper Password Manager", "KlikBCA", "Internet Banking"], [4242]);

  it("never touches Raffia, sign-in prompts or the user's list", () => {
    expect(denyReason({ procId: 4242, process: "whatever", title: "x" }, d)).toBe("self");
    expect(denyReason({ procId: 1, process: "Raffia", title: "Raffia" }, d)).toBe("self");
    expect(denyReason({ procId: 1, process: "Raffia Agent", title: "" }, d)).toBe("self");
    expect(denyReason({ procId: 1, process: "CredentialUIBroker", title: "Windows Security" }, d)).toBe("system");
    expect(denyReason({ procId: 1, process: "KeePassXC", title: "Passwords.kdbx" }, d)).toBe("blocked");
    expect(denyReason({ procId: 1, process: "ApplicationFrameHost", title: "KlikBCA Individual" }, d)).toBe("blocked");
    expect(denyReason({ procId: 1, process: "BRImo", title: "BRI Internet Banking" }, d)).toBe("blocked");
  });

  it("never touches a web browser: websites go through the browser plugin (its site blocklist applies there)", () => {
    for (const p of ["chrome", "msedge", "brave", "firefox", "opera", "vivaldi", "Helium"]) {
      expect(denyReason({ procId: 1, process: p, title: "Beranda - YouTube" }, d)).toBe("browser");
    }
    // Before the user's list: a bank site in a browser is "use the browser tool", where it is blocked by site
    expect(denyReason({ procId: 1, process: "chrome", title: "KlikBCA Individual - Google Chrome" }, d)).toBe("browser");
    // Apps built on web tech are not browsers
    expect(denyReason({ procId: 1, process: "WhatsApp", title: "WhatsApp" }, d)).toBe(null);
    expect(denyReason({ procId: 1, process: "Code", title: "index.ts - Visual Studio Code" }, d)).toBe(null);
    // The script gets the same list
    expect(d.browsers).toEqual(expect.arrayContaining(["chrome", "msedge", "firefox"]));
  });

  it("matches whole words only", () => {
    expect(denyReason({ procId: 1, process: "vlc", title: "Goalkeeper training.mp4 - VLC" }, d)).toBe(null);
    expect(denyReason({ procId: 1, process: "notepad", title: "keepassxc-notes.txt - Notepad" }, d)).toBe("blocked");
    expect(denyReason({ procId: 1, process: "notepad", title: "Untitled - Notepad" }, d)).toBe(null);
  });
});

describe("screen text", () => {
  it("masks card numbers", () => {
    expect(maskCards("Kartu 4111 1111 1111 1111 berlaku")).toBe("Kartu •••• berlaku");
    expect(maskCards("Order 1234567890123")).toBe("Order 1234567890123");
  });
});

describe("script and replies", () => {
  it("sends the request as base64 JSON after -File (never as code)", () => {
    const args = uiaArgs("C:\\t\\uia.ps1", { op: "type", text: "'; Remove-Item C:\\ -Recurse #" });
    expect(args.slice(0, 7)).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", "C:\\t\\uia.ps1"]);
    expect(args[7]).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(decodeUiaRequest(args)).toEqual({ op: "type", text: "'; Remove-Item C:\\ -Recurse #" });
  });

  it("is plain ASCII with balanced braces and every op handled", () => {
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(UIA_SCRIPT)).toBe(true);
    const code = UIA_SCRIPT.replace(/'[^'\n]*'/g, "''");
    const count = (c: string) => code.split(c).length - 1;
    expect(count("{")).toBe(count("}"));
    expect(count("(")).toBe(count(")"));
    for (const op of ["list", "read", "focus", "click", "type", "keys", "scroll", "drag", "wait", "snap", "point"]) expect(UIA_SCRIPT).toContain(`'${op}' {`);
    expect(UIA_SCRIPT).toContain("IsPassword) { Fail 'password'");
  });

  it("writes the script once, with a BOM and Windows line ends", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "uia-"));
    const file = ensureUiaScript(dir);
    expect(existsSync(file)).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain("\r\n");
    expect(ensureUiaScript(dir)).toBe(file);
  });

  it("parses the reply even after warnings, and single objects as lists", () => {
    expect(parseUiReply('WARNING: something\n{"ok":true,"windows":{"hwnd":1,"title":"A","process":"a","procId":2}}')?.windows).toHaveLength(1);
    expect(parseUiReply('{"ok":false,"error":"stale"}')).toEqual({ ok: false, error: "stale" });
    expect(parseUiReply("")).toBe(null);
    expect(parseUiReply("not json")).toBe(null);
    expect(parseUiReply('{"nope":1}')).toBe(null);
  });
});
