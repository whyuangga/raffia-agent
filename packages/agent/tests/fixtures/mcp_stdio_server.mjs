// Tiny MCP server over stdio for tests/mcp.test.ts.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "stdio-fixture", version: "1.2.3" }, { instructions: "Use add to add numbers." });
server.registerTool(
  "add",
  { description: "Add two numbers", inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] })
);
server.registerTool("env", { description: "Read FIXTURE_VALUE", inputSchema: {} }, async () => ({
  content: [{ type: "text", text: process.env.FIXTURE_VALUE ?? "(unset)" }],
}));
process.stderr.write("fixture ready\n");
await server.connect(new StdioServerTransport());
