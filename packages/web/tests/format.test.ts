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
