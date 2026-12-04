import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acpCommand, isAcpLaunch } from "../src/acp-args";

describe("Raffia acp (code editors)", () => {
  it("recognises `Raffia acp` / `--acp`, also next to Chromium switches", () => {
    expect(isAcpLaunch(["C:\\Raffia\\Raffia.exe", "acp"])).toBe(true);
    expect(isAcpLaunch(["/opt/Raffia Agent/raffia", "--no-sandbox", "acp"])).toBe(true);
    expect(isAcpLaunch(["electron", ".", "--acp"])).toBe(true);
    expect(isAcpLaunch(["C:\\Raffia\\Raffia.exe"])).toBe(false);
    expect(isAcpLaunch(["C:\\Raffia\\Raffia.exe", "--hidden"])).toBe(false);
    // the executable itself may live in a folder called acp
    expect(isAcpLaunch(["acp"])).toBe(false);
  });

  it("points editors at the AppImage file when there is one", () => {
    expect(acpCommand("/tmp/.mount_Raffia/raffia", "/home/a/Apps/Raffia-Agent.AppImage")).toEqual({
      command: "/home/a/Apps/Raffia-Agent.AppImage",
      args: ["acp", "--no-sandbox"],
    });
    expect(isAcpLaunch(["/tmp/.mount_Raffia/raffia", "acp", "--no-sandbox"])).toBe(true);
    expect(acpCommand("C:\\Users\\a\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe", undefined)).toEqual({
      command: "C:\\Users\\a\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe",
      args: ["acp"],
    });
  });

  it("acp-entry runs the agent's bridge on stdin/stdout (as ELECTRON_RUN_AS_NODE does)", async () => {
    const entry = path.resolve(__dirname, "..", "dist", "acp-entry.js");
    const bridge = path.resolve(__dirname, "..", "..", "agent", "dist", "acp", "main.js");
    const fs = await import("node:fs");
    if (!fs.existsSync(entry) || !fs.existsSync(bridge)) return; // needs `npm run build`
    const child = spawn(process.execPath, [entry], { env: { ...process.env, RAFFIA_AGENT_ACP: bridge, RAFFIA_APP_VERSION: "1.2.3" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`);
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (out.includes("\n")) {
          clearInterval(t);
          resolve();
        }
      }, 20);
    });
    child.stdin.end();
    const code = await new Promise<number | null>((r) => child.on("exit", r));
    const msg = JSON.parse(out.split("\n")[0]);
    expect(msg.result.agentInfo).toEqual({ name: "raffia-agent", title: "Raffia Agent", version: "1.2.3" });
    expect(code).toBe(0);
  });
});
