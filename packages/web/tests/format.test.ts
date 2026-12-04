import { describe, expect, it } from "vitest";
import { parseMcpToolName, toolLabel } from "../src/format";

describe("MCP tool labels", () => {
  it("splits mcp__<server>__<tool> names", () => {
    expect(parseMcpToolName("mcp__framer__create_page")).toEqual({ server: "framer", tool: "create_page" });
    expect(parseMcpToolName("mcp__figma-desktop__get__code")).toEqual({ server: "figma-desktop", tool: "get__code" });
    expect(parseMcpToolName("shell")).toBeNull();
  });

  it("labels MCP tool calls and the management tools", () => {
    expect(toolLabel({ id: "1", name: "mcp__framer__create_page", args: { title: "Home" }, status: "done" } as never)).toBe("framer·create_page(Home)");
    expect(toolLabel({ id: "2", name: "add_mcp_server", args: { catalog_id: "framer" }, status: "done" } as never)).toBe("AddMCP(framer)");
    expect(toolLabel({ id: "3", name: "set_mcp_server", args: { name: "Notion", action: "disable" }, status: "done" } as never)).toBe("SetMCP(disable Notion)");
  });
});

describe("edit tool labels", () => {
  it("labels the file edit tools", () => {
    expect(toolLabel({ name: "edit_file", args: { path: "src/a.ts", edits: [] }, status: "done" })).toBe("Edit(src/a.ts)");
    expect(toolLabel({ name: "write_file", args: { path: "b.md", content: "x" }, status: "done" })).toBe("Write(b.md)");
    expect(toolLabel({ name: "move_file", args: { from: "a", to: "b/a" }, status: "done" })).toBe("Move(a → b/a)");
    expect(toolLabel({ name: "delete_file", args: { path: "old.txt" }, status: "done" })).toBe("Delete(old.txt)");
  });
});

describe("attachment binary detection", () => {
  it("accepts text and rejects binary content", async () => {
    const { looksBinary } = await import("../src/format");
    expect(looksBinary("halo\nini catatan biasa — dengan emoji 🎉")).toBe(false);
    expect(looksBinary("")).toBe(false);
    expect(looksBinary("%PDF-1.7\u0000\u0001")).toBe(true);
    expect(looksBinary("\uFFFD\uFFFDPNG\uFFFD\uFFFD\uFFFD")).toBe(true);
  });
});
