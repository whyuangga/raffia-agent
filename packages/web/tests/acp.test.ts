import { describe, expect, it } from "vitest";
import { jetbrainsConfigPath, jetbrainsSnippet, zedSnippet } from "../src/acp";

describe("Settings → Editor (ACP) snippets", () => {
  const win = { command: "C:\\Users\\Budi\\AppData\\Local\\Programs\\Raffia Agent\\Raffia.exe", args: ["acp"] };

  it("Zed: a custom agent_servers entry, Windows paths escaped as JSON", () => {
    const s = zedSnippet(win);
    expect(JSON.parse(s)).toEqual({ agent_servers: { "Raffia Agent": { type: "custom", command: win.command, args: ["acp"], env: {} } } });
    expect(s).toContain("C:\\\\Users\\\\Budi");
  });

  it("JetBrains: acp.json entry and its location", () => {
    expect(JSON.parse(jetbrainsSnippet({ command: "/usr/bin/raffia", args: ["acp"] }))).toEqual({
      agent_servers: { "Raffia Agent": { command: "/usr/bin/raffia", args: ["acp"], env: {} } },
    });
    expect(jetbrainsConfigPath("win32")).toBe("%USERPROFILE%\\.jetbrains\\acp.json");
    expect(jetbrainsConfigPath("linux")).toBe("~/.jetbrains/acp.json");
  });
});
