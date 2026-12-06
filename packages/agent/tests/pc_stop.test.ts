/** Kendali PC's stop (desktop shortcut Ctrl+Alt+Shift+Backspace → POST /api/pc/stop) ends a reply that operates an app. */
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { resetPcControlForTests, setPcPlatformForTests, setPcRunnerForTests } from "../src/pc_control.js";
import { decodeUiaRequest } from "../src/pc_ui.js";

const disposers: (() => void)[] = [];
const savedToken = process.env.RAFFIA_AUTH_TOKEN;
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  setPcRunnerForTests(null);
  setPcPlatformForTests(null);
  resetPcControlForTests();
  if (savedToken === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedToken;
});

describe("Kendali PC stop", () => {
  it("POST /api/pc/stop aborts the reply operating an app and tells the app why", async () => {
    delete process.env.RAFFIA_AUTH_TOKEN;
    setPcPlatformForTests("win32");
    const ops: string[] = [];
    setPcRunnerForTests(async (_file, args) => {
      const req = decodeUiaRequest(args) as { op: string };
      ops.push(req.op);
      const w = { hwnd: 100, title: "Untitled - Notepad", process: "Notepad", procId: 11 };
      const out =
        req.op === "read"
          ? { ok: true, window: w, items: [{ path: "0", type: "Button", name: "Simpan", enabled: true }] }
          : { ok: true, cursor: { x: 5, y: 5 }, foreground: { hwnd: 100, title: w.title, process: "Notepad" }, windowAlive: true };
      return { code: 0, stdout: JSON.stringify(out), stderr: "" };
    });
    // read → click → click → click … (the stop must end it)
    const steps: StreamChatFn = async function* (msgs, tools) {
      const done = msgs.filter((m) => m.role === "tool").length;
      if (tools.some((t) => t.function.name === "pc") && done < 6) {
        yield { type: "tool_call", name: "pc", args: done === 0 ? { action: "read_window", window: "100" } : { action: "click", ref: 1 } };
        yield { type: "done", text: "" };
      } else {
        yield { type: "text", text: "Selesai" };
        yield { type: "done", text: "Selesai" };
      }
    };
    const store = createRaffiaDb(":memory:");
    const server: Server = createServer({ store, streamFn: steps, plugins: null, mcp: null, scheduler: null }).listen(0);
    await new Promise((r) => server.once("listening", r));
    disposers.push(() => server.close());
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    const patched = await fetch(`${base}/api/settings/builtin`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pc: { enabled: true, control: true } }) });
    expect(patched.status).toBe(200);

    // Nothing operating yet
    expect(await (await fetch(`${base}/api/pc/stop`, { method: "POST" })).json()).toEqual({ ok: true, stopped: 0 });

    const res = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", message: "klik simpan" }) });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let sse = "";
    const answered = new Set<string>();
    let stopped: unknown = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse += dec.decode(value, { stream: true });
      for (const m of sse.matchAll(/"type":"confirm_request","id":"([^"]+)"/g)) {
        if (answered.has(m[1]!)) continue;
        answered.add(m[1]!);
        if (answered.size === 1) {
          await fetch(`${base}/api/confirm/${m[1]}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved: true }) });
        } else {
          // Second card: the user presses the shortcut instead of answering
          stopped = await (await fetch(`${base}/api/pc/stop`, { method: "POST" })).json();
        }
      }
    }
    expect(stopped).toEqual({ ok: true, stopped: 1 });
    expect(sse).toContain('"type":"notice","code":"pc_stopped"');
    expect(sse).not.toContain("Selesai");
    expect(ops.filter((o) => o !== "list")).toEqual(["read", "click"]);
    // The stop closed the open card: that step reads "stopped", not "declined"
    expect(sse).toContain('"outcome":"stopped"');
    expect(sse).not.toContain('"outcome":"declined"');
  });
});
